// Saved songs and collections ("Favorites" plus any playlists a buyer makes for a project), and
// "similar songs" recommendations. Tables live here, not in db.mjs, so this feature stays self-contained.
//
// Saves per song (used by the creator stats dashboard): SELECT COUNT(DISTINCT user_id) FROM collection_songs WHERE song_id = ?
// added_at uses SQLite datetime('now') (UTC, "YYYY-MM-DD HH:MM:SS").
import { newId, liveSongs, getSong } from "./db.mjs";
import { page, notFound, esc } from "./views.mjs";
import { requireUser } from "./auth.mjs";
import { createHash } from "node:crypto";

const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);

export function ensureFavoriteTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS collections (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS collection_songs (
      collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE, song_id TEXT NOT NULL REFERENCES songs(id),
      user_id TEXT NOT NULL REFERENCES users(id), added_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (collection_id, song_id)
    );
    CREATE INDEX IF NOT EXISTS idx_collections_user ON collections(user_id);
    CREATE INDEX IF NOT EXISTS idx_collection_songs_song ON collection_songs(song_id);
    CREATE INDEX IF NOT EXISTS idx_collection_songs_user ON collection_songs(user_id);
  `);
}

// The heart adds to this one. Created on first use.
export function defaultCollection(db, userId) {
  const c = db.prepare("SELECT * FROM collections WHERE user_id = ? AND is_default = 1").get(userId);
  if (c) return c;
  const id = newId("col");
  db.prepare("INSERT INTO collections (id, user_id, name, is_default) VALUES (?, ?, 'Favorites', 1)").run(id, userId);
  return db.prepare("SELECT * FROM collections WHERE id = ?").get(id);
}
export const savedIds = (db, userId) => db.prepare("SELECT DISTINCT song_id FROM collection_songs WHERE user_id = ?").all(userId).map((r) => r.song_id);
export const isSaved = (db, userId, songId) => Boolean(db.prepare("SELECT 1 FROM collection_songs WHERE user_id = ? AND song_id = ? LIMIT 1").get(userId, songId));
const ownCollection = (db, userId, id) => db.prepare("SELECT * FROM collections WHERE id = ? AND user_id = ?").get(id, userId);
const collectionSongs = (db, cid) => {
  const order = db.prepare("SELECT song_id FROM collection_songs WHERE collection_id = ? ORDER BY added_at DESC, rowid DESC").all(cid).map((r) => r.song_id);
  return order.map((id) => getSong(db, id)).filter((s) => s && s.status === "live");
};

// ---------- similar songs ----------
// Content match (genre, mood, shared tags, tempo) plus "people who saved this also saved".
// Cheap enough to run on every song page for a catalogue of a few thousand songs.
export function similarSongs(db, song, n = 6, pool = liveSongs(db)) {
  const tags = new Set(song.tags);
  const cosaves = new Map(db.prepare(`SELECT b.song_id id, COUNT(DISTINCT b.user_id) n FROM collection_songs a JOIN collection_songs b ON b.user_id = a.user_id AND b.song_id != a.song_id
    WHERE a.song_id = ? GROUP BY b.song_id`).all(song.id).map((r) => [r.id, r.n]));
  const lc = (x) => String(x || "").toLowerCase();
  return pool.filter((s) => s.id !== song.id).map((s) => {
    let score = 0; const why = [];
    if (song.genre && lc(s.genre) === lc(song.genre)) { score += 3; why.push(s.genre); }
    if (song.mood && lc(s.mood) === lc(song.mood)) { score += 2; why.push(s.mood.toLowerCase()); }
    const shared = s.tags.filter((t) => tags.has(t));
    score += Math.min(shared.length, 4) * 1.5; if (shared.length) why.push(shared.slice(0, 2).join(", "));
    if (song.bpm && s.bpm) { const d = Math.abs(song.bpm - s.bpm); if (d <= 8) { score += 1.5; why.push(`${s.bpm} BPM`); } else if (d <= 20) score += 0.75; }
    const co = cosaves.get(s.id) || 0; score += Math.min(co, 5) * 1.5; if (co) why.push("saved together");
    if (s.artistId === song.artistId) score -= 1; // the song page already lists more from this artist
    return { ...s, score, reason: why.slice(0, 3).join(" · ") };
  }).filter((s) => s.score >= 2).sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, n);
}

// Heart button. The page marks saved songs after load (/api/saved), so pages stay cacheable per song.
export const heartBtn = (s, cls = "") => `<button class="heart ${cls}" type="button" data-song="${esc(s.id)}" aria-pressed="false" aria-label="Save ${esc(s.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.4-9.3-9.2C1.4 7.9 3.6 4.5 7 4.5c2 0 3.6 1.1 5 2.9 1.4-1.8 3-2.9 5-2.9 3.4 0 5.6 3.4 4.3 6.8-1.8 4.8-9.3 9.2-9.3 9.2z"/></svg></button>`;

export const HEART_CSS = `
.heart{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;flex:none;cursor:pointer;background:rgba(255,255,255,.06);border:1px solid var(--line);color:var(--fgs);transition:transform .2s,color .2s,background .2s}
.heart svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8}.heart:hover{color:var(--fg);transform:scale(1.08)}
.heart[aria-pressed=true]{color:var(--pink);background:rgba(255,143,208,.12);border-color:rgba(255,143,208,.5)}.heart[aria-pressed=true] svg{fill:currentColor}
.heart.big{width:50px;height:50px}.heart.big svg{width:22px;height:22px}
.heart.pop{animation:pop .35s cubic-bezier(.34,1.8,.64,1)}@keyframes pop{50%{transform:scale(1.3)}}
.tile .art .heart.float{position:absolute;left:10px;bottom:10px;background:rgba(6,6,9,.6);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
#toast{position:fixed;left:50%;bottom:90px;transform:translate(-50%,20px);opacity:0;z-index:70;padding:10px 18px;border-radius:99px;background:rgba(14,14,22,.92);border:1px solid var(--line);font-size:14px;white-space:nowrap;transition:opacity .25s,transform .25s;pointer-events:none}
#toast.show{opacity:1;transform:translate(-50%,0);pointer-events:auto}#toast a{margin-left:10px}`;

export const HEART_JS = `<div id="toast" role="status" aria-live="polite"></div><script>{const hs=()=>document.querySelectorAll(".heart[data-song]"),T=document.getElementById("toast");let tt;
const toast=h=>{T.innerHTML=h;T.classList.add("show");clearTimeout(tt);tt=setTimeout(()=>T.classList.remove("show"),3200)};
const mark=ids=>hs().forEach(b=>{const on=ids.has(b.dataset.song);b.setAttribute("aria-pressed",on);b.setAttribute("aria-label",(on?"Remove from saved: ":"Save ")+(b.getAttribute("aria-label")||"").replace(/^(Save |Remove from saved: )/,""))});
let saved=new Set();if(hs().length)fetch("/api/saved").then(r=>r.ok?r.json():{ids:[]}).then(j=>{saved=new Set(j.ids);mark(saved)}).catch(()=>{});
document.addEventListener("click",async e=>{const b=e.target.closest(".heart[data-song]");if(!b)return;e.preventDefault();const id=b.dataset.song,on=!saved.has(id);
 on?saved.add(id):saved.delete(id);mark(saved);b.classList.remove("pop");void b.offsetWidth;if(on)b.classList.add("pop");
 const r=await fetch("/api/saved/"+encodeURIComponent(id),{method:on?"POST":"DELETE"}).catch(()=>null);
 if(r&&r.status===401){location.href="/login?next="+encodeURIComponent(location.pathname+location.search);return}
 if(!r||!r.ok){on?saved.delete(id):saved.add(id);mark(saved);toast("Couldn't save. Try again.");return}
 toast(on?'Saved to Favorites<a href="/collections">View</a>':"Removed from saved")})}</script>`;

export function mountFavorites(app, db) {
  ensureFavoriteTables(db);

  // ---------- JSON API used by the heart buttons ----------
  app.get("/api/saved", (req, res) => res.json({ ids: req.user ? savedIds(db, req.user.id) : [] }));
  app.post("/api/saved/:songId", (req, res) => {
    if (!req.user) return res.status(401).json({ error: "login required" });
    const s = getSong(db, req.params.songId);
    if (!s || s.status !== "live") return res.status(404).json({ error: "unknown song" });
    const c = defaultCollection(db, req.user.id);
    db.prepare("INSERT OR IGNORE INTO collection_songs (collection_id, song_id, user_id) VALUES (?, ?, ?)").run(c.id, s.id, req.user.id);
    res.json({ saved: true });
  });
  // Un-hearting removes the song from every collection, so the heart always tells the truth.
  app.delete("/api/saved/:songId", (req, res) => {
    if (!req.user) return res.status(401).json({ error: "login required" });
    db.prepare("DELETE FROM collection_songs WHERE user_id = ? AND song_id = ?").run(req.user.id, req.params.songId);
    res.json({ saved: false });
  });
  app.get("/api/songs/:id/similar", (req, res) => {
    const s = getSong(db, req.params.id);
    if (!s || s.status !== "live") return res.status(404).json({ error: "unknown song" });
    res.json({ songs: similarSongs(db, s).map(({ score, ...x }) => x) });
  });

  // ---------- pages ----------
  const listPage = (req, err = "") => {
    defaultCollection(db, req.user.id);
    const cols = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM collection_songs cs JOIN songs s ON s.id = cs.song_id AND s.status = 'live' WHERE cs.collection_id = c.id) n
      FROM collections c WHERE c.user_id = ? ORDER BY c.is_default DESC, c.created_at DESC`).all(req.user.id);
    const coverOf = (cid) => db.prepare(`SELECT s.id, s.cover_file FROM collection_songs cs JOIN songs s ON s.id = cs.song_id AND s.status = 'live' WHERE cs.collection_id = ? ORDER BY cs.added_at DESC LIMIT 4`).all(cid);
    return page("Saved", `<style>${COL_CSS}</style><span class="eyebrow">Your library</span><h1>Saved <span class="holo">songs</span></h1>
      <p class="mut">Tap the heart on any song to save it to Favorites. Make a collection per client or campaign to keep options together.</p>
      ${err ? `<p class="err">${esc(err)}</p>` : ""}
      <div class="cols">${cols.map((c) => `<a class="col" href="/collections/${esc(c.id)}"><span class="mosaic">${mosaic(coverOf(c.id), c.is_default)}</span><b>${esc(c.name)}</b><span class="mut">${c.n} song${c.n === 1 ? "" : "s"}</span></a>`).join("")}
        <form class="col new" method="post" action="/collections"><label for="newcol">New collection</label><input id="newcol" name="name" maxlength="60" placeholder="e.g. Ramadan campaign" required><button class="btn sm">Create</button></form></div>`,
    { on: "saved", wide: true });
  };
  app.get("/collections", requireUser, (req, res) => res.send(listPage(req)));
  app.post("/collections", requireUser, (req, res) => {
    const name = clean(req.body.name, 60);
    if (!name) return res.status(400).send(listPage(req, "Give the collection a name."));
    if (db.prepare("SELECT COUNT(*) n FROM collections WHERE user_id = ?").get(req.user.id).n >= 100) return res.status(400).send(listPage(req, "You have 100 collections. Delete one to make another."));
    const id = newId("col");
    db.prepare("INSERT INTO collections (id, user_id, name) VALUES (?, ?, ?)").run(id, req.user.id, name);
    const song = clean(req.body.song, 40);
    if (song && getSong(db, song)) db.prepare("INSERT OR IGNORE INTO collection_songs (collection_id, song_id, user_id) VALUES (?, ?, ?)").run(id, song, req.user.id);
    res.redirect(303, song ? `/songs/${encodeURIComponent(song)}?saved=${id}` : `/collections/${id}`);
  });

  app.get("/collections/:id", requireUser, async (req, res) => {
    const c = ownCollection(db, req.user.id, req.params.id);
    if (!c) return res.status(404).send(notFound("Collection"));
    const songs = collectionSongs(db, c.id);
    const { trackRow, MUSIC_CSS, PLAYER } = await import("./music.mjs");
    // Ideas: what's similar to the songs here, minus what's already saved.
    const have = new Set(songs.map((s) => s.id)), pool = liveSongs(db), seen = new Set();
    const ideas = songs.slice(0, 5).flatMap((s) => similarSongs(db, s, 4, pool)).filter((s) => !have.has(s.id) && !seen.has(s.id) && seen.add(s.id)).slice(0, 6);
    res.send(page(c.name, `<style>${MUSIC_CSS}${HEART_CSS}${COL_CSS}</style><p><a href="/collections">← Saved</a></p>
      <span class="eyebrow">Collection</span><h1>${esc(c.name)}</h1><p class="mut">${songs.length} song${songs.length === 1 ? "" : "s"}</p>
      ${songs.length ? `<div>${songs.map((s, i) => trackRow(s, i, `<form method="post" action="/collections/${esc(c.id)}/remove"><input type="hidden" name="song" value="${esc(s.id)}"><button class="linkbtn" aria-label="Remove ${esc(s.title)} from ${esc(c.name)}" title="Remove from this collection">✕</button></form>`)).join("")}</div>`
        : `<div class="card"><p class="mut" style="margin:0">Nothing here yet. Save songs from the catalog with the heart, or use “Add to collection” on a song page.</p><a class="btn" href="/catalog">Browse the catalog</a></div>`}
      ${ideas.length ? `<h2>Ideas for this collection</h2><div>${ideas.map((x, i) => trackRow(x, i)).join("")}</div>` : ""}
      <details class="card" style="margin-top:40px"><summary>Rename or delete</summary>
        <form method="post" action="/collections/${esc(c.id)}/rename" class="row"><input name="name" maxlength="60" value="${esc(c.name)}" required style="max-width:320px"><button class="btn ghost sm">Rename</button></form>
        ${c.is_default ? "" : `<form method="post" action="/collections/${esc(c.id)}/delete"><button class="btn ghost sm">Delete this collection</button></form>`}
      </details>${PLAYER}${HEART_JS}`, { on: "saved", wide: true }));
  });
  app.post("/collections/:id/add", requireUser, (req, res) => {
    const c = ownCollection(db, req.user.id, req.params.id), s = getSong(db, clean(req.body.song, 40));
    if (!c || !s || s.status !== "live") return res.status(404).send(notFound("Collection"));
    db.prepare("INSERT OR IGNORE INTO collection_songs (collection_id, song_id, user_id) VALUES (?, ?, ?)").run(c.id, s.id, req.user.id);
    res.redirect(303, `/songs/${encodeURIComponent(s.id)}?saved=${c.id}`);
  });
  app.post("/collections/:id/remove", requireUser, (req, res) => {
    const c = ownCollection(db, req.user.id, req.params.id);
    if (c) db.prepare("DELETE FROM collection_songs WHERE collection_id = ? AND song_id = ?").run(c.id, clean(req.body.song, 40));
    res.redirect(303, c ? `/collections/${c.id}` : "/collections");
  });
  app.post("/collections/:id/rename", requireUser, (req, res) => {
    const c = ownCollection(db, req.user.id, req.params.id), name = clean(req.body.name, 60);
    if (c && name) db.prepare("UPDATE collections SET name = ? WHERE id = ?").run(name, c.id);
    res.redirect(303, c ? `/collections/${c.id}` : "/collections");
  });
  app.post("/collections/:id/delete", requireUser, (req, res) => {
    const c = ownCollection(db, req.user.id, req.params.id);
    if (c && !c.is_default) { db.prepare("DELETE FROM collection_songs WHERE collection_id = ?").run(c.id); db.prepare("DELETE FROM collections WHERE id = ?").run(c.id); }
    res.redirect(303, "/collections");
  });
}

// "Add to collection" box for the song page.
export const addToCollection = (db, user, song, savedTo) => {
  if (!user) return `<p class="mut" style="font-size:14px;margin-top:10px"><a href="/login?next=${encodeURIComponent(`/songs/${song.id}`)}">Log in</a> to save songs into collections for your projects.</p>`;
  const cols = db.prepare("SELECT c.id, c.name, EXISTS(SELECT 1 FROM collection_songs cs WHERE cs.collection_id = c.id AND cs.song_id = ?) has FROM collections c WHERE c.user_id = ? ORDER BY c.is_default DESC, c.created_at DESC").all(song.id, user.id);
  const savedName = savedTo && cols.find((c) => c.id === savedTo)?.name;
  return `<details class="addto"${savedName ? " open" : ""}><summary>Add to collection</summary>
    ${savedName ? `<p class="ok" style="margin:10px 0 0;font-size:14px">✓ Added to <a href="/collections/${esc(savedTo)}">${esc(savedName)}</a></p>` : ""}
    <div class="row" style="margin-top:8px">${cols.map((c) => c.has ? `<span class="tag" style="text-transform:none">✓ ${esc(c.name)}</span>`
      : `<form method="post" action="/collections/${esc(c.id)}/add"><input type="hidden" name="song" value="${esc(song.id)}"><button class="chip">+ ${esc(c.name)}</button></form>`).join("")}</div>
    <form method="post" action="/collections" class="row" style="margin-top:6px"><input type="hidden" name="song" value="${esc(song.id)}"><input name="name" maxlength="60" placeholder="New collection, e.g. Client X" required style="max-width:280px"><button class="btn ghost sm" style="margin:0">Create and add</button></form></details>`;
};

const mosaic = (rows, fav) => {
  if (!rows.length) return `<span class="empty" aria-hidden="true">${fav ? "♥" : "♪"}</span>`;
  return rows.slice(0, 4).map((r) => r.cover_file ? `<img src="/media/${esc(r.cover_file)}" alt="" loading="lazy">` : `<i style="--h:${createHash("sha1").update(r.id).digest()[0] * 360 / 256}deg"></i>`).join("");
};

export const COL_CSS = `
.cols{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:22px;margin-top:22px}
.col{display:flex;flex-direction:column;gap:4px;padding:12px;border-radius:22px;color:var(--fg);text-decoration:none}.col:hover{background:rgba(255,255,255,.05);color:var(--fg)}
.col .mosaic{display:grid;grid-template-columns:1fr 1fr;aspect-ratio:1;border-radius:18px;overflow:hidden;background:var(--glass);border:1px solid var(--line);margin-bottom:8px}
.col .mosaic img,.col .mosaic i{width:100%;height:100%;object-fit:cover;display:block}.col .mosaic i{background:conic-gradient(from var(--h),#ff8fd0,#b69cff,#6fd6ff,#7dffcf,#fff19a,#ff8fd0)}
.col .mosaic:has(> :only-child)>*{grid-column:1/-1;grid-row:1/-1}
.col .empty{grid-column:1/-1;display:grid;place-items:center;font-size:48px;color:var(--pink);background:radial-gradient(circle,rgba(255,143,208,.18),transparent 70%)}
.col.new{justify-content:center;border:1px dashed var(--line)}.col.new label{margin:0 0 6px}.col.new .btn{margin-top:10px;align-self:flex-start}
.linkbtn{background:none;border:0;color:var(--dim);font:inherit;font-size:15px;cursor:pointer;width:32px;height:32px;border-radius:50%}.linkbtn:hover{background:rgba(255,143,208,.1)}.linkbtn:hover{color:var(--pink)}
.trow form{margin:0}
.addto{margin-top:16px}.addto summary{cursor:pointer;color:var(--fgs);font-size:14px}.addto summary:hover{color:var(--fg)}
.chip{font:inherit;font-size:13px;padding:6px 14px;border-radius:99px;border:1px solid var(--line);background:rgba(255,255,255,.05);color:var(--fg);cursor:pointer}.chip:hover{background:rgba(255,255,255,.1)}`;
