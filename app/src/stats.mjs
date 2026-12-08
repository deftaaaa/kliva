// Creator stats and demand insights.
// - song_events: song page views and plays (one per visitor, song and day), so creators see how
//   people find and use their songs. Bots and the artist's own visits are not counted.
// - searches: what buyers search for, so creators can see what music is in demand.
// - Saves come from the favourites feature (collection_songs) when it exists.
// Pages: /dashboard/stats (per-song numbers) and /dashboard/trends (what buyers are looking for).
import { randomBytes } from "node:crypto";
import { config } from "./config.mjs";
import { page, esc, idr } from "./views.mjs";
import { requireUser } from "./auth.mjs";
import { cover, MUSIC_CSS } from "./music.mjs";

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|curl|wget|python|node-fetch|undici/i;
const TRACKED = /^\/($|songs\/|artists\/|catalog|checkout\/|api\/(search|events|e)$)/; // only pages that count something get the cookie (stats + funnel analytics)
const VID = /^[A-Za-z0-9_-]{12,40}$/;
export const STATS = {
  minSearchers: Number(process.env.TRENDS_MIN_SEARCHERS || 2), // hide terms fewer people searched, so one brand's brief never shows
  weakMatch: 70, // a search whose best result scored below this is "not well served"
  // Same weights as the "Kliva Pulse" proposal: a licence says more than a play.
  weights: { licence: 10, save: 3, play: 1, search: 2 },
};

export function ensureStatsTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS song_events (
      id INTEGER PRIMARY KEY, song_id TEXT NOT NULL REFERENCES songs(id), kind TEXT NOT NULL, -- view | play
      visitor TEXT NOT NULL, user_id TEXT, day TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_song_events_daily ON song_events(song_id, kind, visitor, day);
    CREATE INDEX IF NOT EXISTS idx_song_events_song ON song_events(song_id, kind, created_at);
    CREATE TABLE IF NOT EXISTS searches (
      id INTEGER PRIMARY KEY, visitor TEXT NOT NULL, source TEXT NOT NULL, -- brief | filter
      query TEXT, genre TEXT, mood TEXT, results INTEGER NOT NULL DEFAULT 0, top_match INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_searches_created ON searches(created_at);
  `);
}

// Anonymous visitor id in a first-party cookie, used only to count each person once per day.
export const visitorId = (req, res, next) => {
  const m = /(?:^|;\s*)kv_vid=([^;]+)/.exec(req.headers.cookie || "");
  req.isBot = BOT.test(req.headers["user-agent"] || "") || !req.headers["user-agent"];
  if (m && VID.test(m[1])) req.visitor = m[1];
  else {
    req.visitor = randomBytes(12).toString("base64url");
    if (!req.isBot && TRACKED.test(req.path)) res.append("Set-Cookie", `kv_vid=${req.visitor}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${req.secure || req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`);
  }
  next();
};

const ownerOf = (db, songId) => db.prepare("SELECT a.user_id FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.id = ? AND s.status = 'live'").get(songId);

// Records a view or play. Returns true when it counted (first of the day for this visitor).
export function recordEvent(db, req, songId, kind) {
  if (!["view", "play"].includes(kind) || req.isBot || !req.visitor) return false;
  const song = ownerOf(db, songId);
  if (!song || (req.user && song.user_id === req.user.id)) return false; // artists playing their own song don't count
  const { changes } = db.prepare("INSERT OR IGNORE INTO song_events (song_id, kind, visitor, user_id, day) VALUES (?, ?, ?, ?, date('now'))")
    .run(songId, kind, req.visitor, req.user?.id || null);
  return changes > 0;
}

export function logSearch(db, req, { source, query = "", genre = "", mood = "", results = [] }) {
  if (req.isBot || !req.visitor || !(query || genre || mood)) return;
  const top = results.reduce((m, r) => Math.max(m, Number(r.match) || 0), 0);
  db.prepare("INSERT INTO searches (visitor, source, query, genre, mood, results, top_match) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(req.visitor, source, query.slice(0, 500) || null, genre || null, mood || null, results.length, source === "brief" ? top : null);
}

// ---------- numbers ----------
const RANGES = { 7: "7 days", 30: "30 days", 90: "90 days" };
const since = (days, offset = 0) => `datetime('now', '-${days * (offset + 1)} days')`;
const until = (days, offset = 0) => offset ? `datetime('now', '-${days * offset} days')` : "datetime('now', '+1 minute')";
const hasTable = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));

// Per-song counts for one window. offset=1 is the window before it (for "vs previous period").
function songCounts(db, artistId, days, offset = 0) {
  const from = since(days, offset), to = until(days, offset);
  const saves = hasTable(db, "collection_songs")
    ? `(SELECT COUNT(DISTINCT c.user_id) FROM collection_songs c WHERE c.song_id = s.id AND c.added_at >= ${from} AND c.added_at < ${to})`
    : "0";
  return db.prepare(`SELECT s.id,
      (SELECT COUNT(*) FROM song_events e WHERE e.song_id = s.id AND e.kind = 'view' AND e.created_at >= ${from} AND e.created_at < ${to}) views,
      (SELECT COUNT(*) FROM song_events e WHERE e.song_id = s.id AND e.kind = 'play' AND e.created_at >= ${from} AND e.created_at < ${to}) plays,
      ${saves} saves,
      (SELECT COUNT(*) FROM orders o WHERE o.song_id = s.id AND o.status = 'paid' AND o.paid_at >= ${from} AND o.paid_at < ${to}) licences,
      (SELECT COALESCE(SUM(o.artist_share_idr),0) FROM orders o WHERE o.song_id = s.id AND o.status = 'paid' AND o.paid_at >= ${from} AND o.paid_at < ${to}) earned
    FROM songs s WHERE s.artist_id = ? AND s.status = 'live'`).all(artistId);
}

const totalSaves = (db, songId) => hasTable(db, "collection_songs") ? db.prepare("SELECT COUNT(DISTINCT user_id) n FROM collection_songs WHERE song_id = ?").get(songId).n : 0;

export function artistStats(db, artistId, days) {
  const songs = db.prepare("SELECT s.*, a.name AS artist FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.artist_id = ? AND s.status = 'live' ORDER BY s.created_at DESC").all(artistId);
  const cur = new Map(songCounts(db, artistId, days).map((r) => [r.id, r]));
  const prev = songCounts(db, artistId, days, 1);
  const sum = (rows, k) => rows.reduce((t, r) => t + r[k], 0);
  const keys = ["views", "plays", "saves", "licences", "earned"];
  const totals = Object.fromEntries(keys.map((k) => [k, sum([...cur.values()], k)]));
  const before = Object.fromEntries(keys.map((k) => [k, sum(prev, k)]));
  const rows = songs.map((s) => ({ ...s, ...cur.get(s.id), savedTotal: totalSaves(db, s.id),
    allTime: db.prepare("SELECT COUNT(*) n, COALESCE(SUM(artist_share_idr),0) earned FROM orders WHERE song_id = ? AND status = 'paid'").get(s.id) }));
  // Daily series for the chart: one bar per day, zero-filled.
  const day = (metric) => {
    const q = metric === "licences"
      ? `SELECT date(o.paid_at) d, COUNT(*) n FROM orders o JOIN songs s ON s.id = o.song_id WHERE s.artist_id = ? AND o.status = 'paid' AND o.paid_at >= ${since(days)} GROUP BY d`
      : metric === "saves"
        ? (hasTable(db, "collection_songs") ? `SELECT date(c.added_at) d, COUNT(DISTINCT c.user_id || c.song_id) n FROM collection_songs c JOIN songs s ON s.id = c.song_id WHERE s.artist_id = ? AND c.added_at >= ${since(days)} GROUP BY d` : null)
        : `SELECT e.day d, COUNT(*) n FROM song_events e JOIN songs s ON s.id = e.song_id WHERE s.artist_id = ? AND e.kind = '${metric === "views" ? "view" : "play"}' AND e.created_at >= ${since(days)} GROUP BY d`;
    const got = new Map(q ? db.prepare(q).all(artistId).map((r) => [r.d, r.n]) : []);
    return Array.from({ length: days }, (_, i) => {
      const d = new Date(Date.now() - (days - 1 - i) * 864e5).toISOString().slice(0, 10);
      return { d, n: got.get(d) || 0 };
    });
  };
  return { rows, totals, before, day };
}

// ---------- demand ----------
const STOP = new Set(`a an and are as at be but by for from has have in into is it its of on or that the this to was were will with
 you your our we i my me want need looking some something song songs music track tracks like more very just about over under
 second seconds sec detik video videos content konten untuk yang dan dengan di ke dari ini itu buat bikin mau cari lagu musik
 sebuah atau juga ada aja saja nya kami kita saya aku`.split(/\s+/));
export const terms = (q) => [...new Set(String(q || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)))];

export function demand(db, days = 30) {
  const rows = db.prepare(`SELECT visitor, source, query, genre, mood, results, top_match, created_at >= ${since(days)} AS recent
    FROM searches WHERE created_at >= ${since(days, 1)}`).all();
  const bump = (map, key, r) => {
    if (!key) return;
    const t = map.get(key) || { term: key, now: new Set(), prev: new Set(), weak: 0, briefs: 0 };
    (r.recent ? t.now : t.prev).add(r.visitor);
    if (r.recent && r.source === "brief") { t.briefs++; if ((r.top_match ?? 100) < STATS.weakMatch || !r.results) t.weak++; }
    map.set(key, t);
  };
  const words = new Map(), genres = new Map(), moods = new Map();
  for (const r of rows) {
    for (const w of terms(r.query)) bump(words, w, r);
    bump(genres, r.genre?.toLowerCase(), r); bump(moods, r.mood?.toLowerCase(), r);
  }
  const live = db.prepare("SELECT genre, mood, tags FROM songs WHERE status = 'live'").all();
  const supply = (term) => live.filter((s) => [s.genre, s.mood, ...JSON.parse(s.tags || "[]")].some((x) => String(x || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(term))).length;
  const finish = (map) => [...map.values()].filter((t) => t.now.size >= STATS.minSearchers).map((t) => {
    const now = t.now.size, prev = t.prev.size, songs = supply(t.term);
    return { term: t.term, searchers: now, prev, change: prev ? Math.round((now - prev) / prev * 100) : null,
      songs, gap: songs === 0 || (t.briefs > 0 && t.weak / t.briefs >= 0.5) };
  }).sort((a, b) => b.searchers - a.searchers || a.term.localeCompare(b.term));
  // What sells: genre/mood score from licences, saves and plays in the window, per live song (so a crowded genre doesn't win by size alone).
  const W = STATS.weights;
  const saveJoin = hasTable(db, "collection_songs") ? `(SELECT COUNT(*) FROM collection_songs c WHERE c.song_id = s.id AND c.added_at >= ${since(days)})` : "0";
  const perSong = db.prepare(`SELECT s.genre, s.mood,
      (SELECT COUNT(*) FROM orders o WHERE o.song_id = s.id AND o.status = 'paid' AND o.paid_at >= ${since(days)}) lic,
      (SELECT COUNT(*) FROM song_events e WHERE e.song_id = s.id AND e.kind = 'play' AND e.created_at >= ${since(days)}) plays,
      ${saveJoin} saves
    FROM songs s WHERE s.status = 'live'`).all();
  const heat = (k) => {
    const m = new Map();
    for (const s of perSong) {
      if (!s[k]) continue;
      const key = s[k].toLowerCase(), g = m.get(key) || { name: s[k], songs: 0, score: 0, lic: 0 };
      g.songs++; g.lic += s.lic; g.score += s.lic * W.licence + s.saves * W.save + s.plays * W.play;
      m.set(key, g);
    }
    for (const t of (k === "genre" ? genres : moods).values()) { const g = m.get(t.term); if (g) g.score += t.now.size * W.search; }
    return [...m.values()].map((g) => ({ ...g, perSong: g.score / g.songs })).filter((g) => g.score > 0).sort((a, b) => b.perSong - a.perSong).slice(0, 6);
  };
  return { words: finish(words).slice(0, 20), genres: heat("genre"), moods: heat("mood"), total: new Set(rows.filter((r) => r.recent).map((r) => r.visitor)).size };
}

// ---------- views ----------
const num = (n) => Number(n).toLocaleString("id-ID");
const delta = (now, prev) => {
  if (!prev && !now) return `<span class="dl">no change</span>`;
  if (!prev) return `<span class="dl up">new</span>`;
  const p = Math.round((now - prev) / prev * 100);
  return p === 0 ? `<span class="dl">no change</span>` : `<span class="dl ${p > 0 ? "up" : "down"}">${p > 0 ? "▲" : "▼"} ${Math.abs(p)}%</span>`;
};

export const STATS_CSS = `
.seg{display:inline-flex;gap:4px;padding:4px;border-radius:99px;border:1px solid var(--line);background:rgba(255,255,255,.04)}
.seg a{padding:6px 14px;border-radius:99px;color:var(--fgs);text-decoration:none;font-size:14px}.seg a:hover{color:var(--fg)}.seg a.on{background:rgba(182,156,255,.16);color:var(--fg)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0}
.kpi{background:var(--glass);border:1px solid var(--line);border-radius:20px;padding:16px 18px;text-decoration:none;color:var(--fg);display:block}
.kpi.on{border-color:rgba(182,156,255,.6);background:rgba(182,156,255,.08)}.kpi:hover{border-color:rgba(255,255,255,.3)}
.kpi span{display:block;color:var(--fgs);font-size:13px}.kpi b{display:block;white-space:nowrap;font:500 clamp(20px,2.2vw,26px) "Geist Mono",monospace;letter-spacing:-.02em;margin:4px 0 2px}.kpi.money b{color:var(--mint);font-size:clamp(18px,1.6vw,20px);line-height:32px}
.dl{font:500 12px "Geist Mono",monospace;color:var(--dim)}.dl.up{color:var(--mint)}.dl.down{color:#ff7a8a}
.chart{position:relative;margin-top:8px}.chart svg{display:block;width:100%;height:auto;overflow:visible}
.chart .bar{fill:var(--lilac);pointer-events:none}.chart .hit{fill:transparent;cursor:default}.chart .hit:hover+.bar,.chart .hit:focus+.bar{fill:#d4c6ff}.chart .hit:focus{outline:none}
.chart .ax{fill:var(--dim);font:11px "Geist Mono",monospace}.chart .gl{stroke:rgba(255,255,255,.08);stroke-width:1}
.tip{position:absolute;pointer-events:none;transform:translate(-50%,-100%);background:#1b1924;border:1px solid var(--line);border-radius:10px;padding:6px 10px;font-size:12.5px;white-space:nowrap;opacity:0;transition:opacity .12s}.tip b{font:600 15px "Geist Mono",monospace;display:block}.tip span{color:var(--fgs)}
.sgrid td,.sgrid th{white-space:nowrap}.sgrid td.n,.sgrid th.n{text-align:right;font-family:"Geist Mono",monospace}.sgrid .song{display:flex;align-items:center;gap:10px;white-space:normal;min-width:180px}
.sgrid .song a{color:var(--fg);text-decoration:none;font-weight:600}.sgrid th a{color:inherit;text-decoration:none}.sgrid th a.on{color:var(--fg)}
.tscroll{overflow-x:auto}
.funnel{display:flex;flex-wrap:wrap;gap:6px 0;align-items:center;font-size:15px;color:var(--fgs)}.funnel b{color:var(--fg);font-family:"Geist Mono",monospace;font-weight:500}.funnel i{font-style:normal;color:var(--dim);margin:0 10px}
.terms{display:flex;flex-direction:column;gap:2px}.term{display:grid;grid-template-columns:minmax(120px,190px) 1fr 270px;gap:14px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line)}
.term .t{font-weight:600}.term .track{display:block}.term .meter{display:block;height:8px;border-radius:0 4px 4px 0;background:var(--lilac);min-width:4px}.term .meta{font:500 12.5px "Geist Mono",monospace;color:var(--fgs);text-align:right}
.flag{font:500 11px "Geist Mono",monospace;letter-spacing:.06em;text-transform:uppercase;padding:2px 8px;border-radius:99px;border:1px solid #fff19a;color:#fff19a;margin-left:8px;white-space:nowrap}
.hot{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}.hot .card{margin:0}
.hot ol{margin:10px 0 0;padding-left:20px}.hot li{margin:6px 0}.hot li span{color:var(--fgs);font-size:13.5px}
@media(max-width:600px){.chart .ax{font-size:22px}.sgrid .song{min-width:150px}.term{grid-template-columns:1fr;gap:2px}.term .track{display:none}.term .meta{text-align:left}}
`;

// Bar chart, one series, one bar per day. Server-rendered SVG with a hover/focus tooltip.
const barChart = (series, label) => {
  const W = 720, H = 180, padL = 28, padB = 22, n = series.length, gap = 2;
  const max = Math.max(1, ...series.map((p) => p.n)), top = Math.ceil(max / (max > 4 ? 4 : 1)) * (max > 4 ? 4 : 1);
  const bw = (W - padL) / n, y = (v) => H - padB - (v / top) * (H - padB - 8);
  const fmt = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const ticks = [0, top / 2, top].filter((v, i, a) => Number.isInteger(v) && a.indexOf(v) === i);
  const xs = [0, Math.floor((n - 1) / 2), n - 1];
  const r = Math.min(4, (bw - gap) / 2);
  const bars = series.map((p, i) => {
    const x = padL + i * bw + gap / 2, w = Math.max(1, bw - gap), yy = y(p.n), h = H - padB - yy;
    const path = p.n ? `M${x},${H - padB}V${yy + r}q0,-${r} ${r},-${r}h${w - 2 * r}q${r},0 ${r},${r}V${H - padB}Z` : "";
    return `<rect class="hit" x="${padL + i * bw}" y="0" width="${bw}" height="${H - padB}" tabindex="0" data-v="${p.n}" data-d="${esc(fmt(p.d))}" aria-label="${esc(fmt(p.d))}: ${p.n} ${esc(label)}"></rect>${path ? `<path class="bar" d="${path}"></path>` : `<path class="bar"></path>`}`;
  }).join("");
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)} per day">
    ${ticks.map((v) => `<line class="gl" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"></line><text class="ax" x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
    ${bars}
    ${xs.map((i, k) => `<text class="ax" x="${padL + i * bw + bw / 2}" y="${H - 6}" text-anchor="${k === 0 ? "start" : k === 2 ? "end" : "middle"}">${esc(fmt(series[i].d))}</text>`).join("")}
  </svg><div class="tip" role="status"><b></b><span></span></div></div>
  <script>{const c=document.currentScript.previousElementSibling,t=c.querySelector(".tip"),L=${JSON.stringify(label)};
  const show=e=>{const h=e.target.closest(".hit");if(!h){t.style.opacity=0;return}const b=h.getBoundingClientRect(),r=c.getBoundingClientRect();
  t.querySelector("b").textContent=h.dataset.v;t.querySelector("span").textContent=L+" · "+h.dataset.d;t.style.left=(b.left-r.left+b.width/2)+"px";t.style.top=(h.nextElementSibling.getBoundingClientRect().top-r.top-6)+"px";t.style.opacity=1};
  c.addEventListener("pointerover",show);c.addEventListener("focusin",show);c.addEventListener("pointerleave",()=>t.style.opacity=0);c.addEventListener("focusout",()=>t.style.opacity=0)}</script>`;
};

const statsPage = (title, body) => page(title, `<style>${MUSIC_CSS}${STATS_CSS}</style>${body}`, { on: "dashboard", wide: true });
const tabs = (on) => `<div class="seg" style="margin-top:6px"><a href="/dashboard/stats" class="${on === "stats" ? "on" : ""}">Your stats</a><a href="/dashboard/trends" class="${on === "trends" ? "on" : ""}">What buyers want</a></div>`;

export function mountStats(app, db, { artistForUser }) {
  ensureStatsTables(db);

  // Plays come from the bottom player, after 5 seconds of listening.
  app.post("/api/events", (req, res) => {
    const songId = String(req.body?.song || "").slice(0, 60), kind = req.body?.kind === "play" ? "play" : "";
    if (!kind || !songId) return res.status(400).json({ error: "bad event" });
    res.json({ counted: recordEvent(db, req, songId, kind) });
  });

  const noArtist = (req, res) => res.send(statsPage("Stats", `<span class="eyebrow">Creator stats</span><h1>Your song stats</h1>
    <div class="card"><p style="margin:0">Upload a song to see how many people view, play, save and license it, plus what buyers are searching for.</p><a class="btn" href="/artist">Upload your first song</a></div>`));

  app.get("/dashboard/stats", requireUser, (req, res) => {
    const artist = artistForUser(db, req.user);
    if (!artist) return noArtist(req, res);
    const days = RANGES[req.query.range] ? Number(req.query.range) : 30;
    const metric = ["views", "plays", "saves", "licences", "earned"].includes(req.query.m) ? req.query.m : "plays";
    const sort = ["views", "plays", "saves", "licences", "earned"].includes(req.query.sort) ? req.query.sort : "plays";
    const { rows, totals: T, before: B, day } = artistStats(db, artist.id, days);
    const q = (o) => "?" + new URLSearchParams({ range: days, m: metric, sort, ...o });
    const names = { views: "Page views", plays: "Plays", saves: "Saves", licences: "Licences", earned: "Earned" };
    const chartMetric = metric === "earned" ? "licences" : metric;
    const series = day(chartMetric);
    const sorted = rows.slice().sort((a, b) => b[sort] - a[sort] || b.plays - a.plays);
    const conv = (a, b) => a ? `${Math.round(b / a * 1000) / 10}%` : "–";
    const th = (k, t) => `<th class="n"><a class="${sort === k ? "on" : ""}" href="${q({ sort: k })}#songs">${t}${sort === k ? " ↓" : ""}</a></th>`;
    res.send(statsPage("Your stats", `<span class="eyebrow">Creator stats · ${esc(artist.name)}</span><h1>How your songs are doing</h1>${tabs("stats")}
      <div class="row" style="margin-top:22px;justify-content:space-between"><div class="seg" aria-label="Time range">${Object.entries(RANGES).map(([k, t]) => `<a href="${q({ range: k })}" class="${Number(k) === days ? "on" : ""}">${t}</a>`).join("")}</div>
        <span class="mut" style="font-size:13px">Compared with the ${RANGES[days]} before</span></div>
      <div class="kpis">${Object.entries(names).map(([k, t]) => `<a class="kpi ${k === "earned" ? "money" : ""} ${k === metric ? "on" : ""}" href="${q({ m: k })}" aria-current="${k === metric}">
        <span>${t}</span><b>${k === "earned" ? idr(T[k]) : num(T[k])}</b>${delta(T[k], B[k])}</a>`).join("")}</div>
      <div class="card"><div class="row" style="justify-content:space-between"><b>${names[chartMetric]} per day</b><span class="mut" style="font-size:13px">${chartMetric === "saves" && !rows.some((r) => r.savedTotal) ? "Saves start counting once buyers can save songs" : "Hover or tap a bar for the number"}</span></div>
        ${barChart(series, names[chartMetric].toLowerCase())}
        <details style="margin-top:10px"><summary class="mut" style="font-size:13px;cursor:pointer">Show as table</summary><table><tr><th>Day</th><th class="n">${names[chartMetric]}</th></tr>${series.slice().reverse().map((p) => `<tr><td>${p.d}</td><td class="n">${p.n}</td></tr>`).join("")}</table></details></div>
      <div class="card"><b>From first listen to licence</b><p class="funnel" style="margin:10px 0 0"><span><b>${num(T.views)}</b> opened a song page</span><i>→</i><span><b>${num(T.plays)}</b> played</span><i>→</i><span><b>${num(T.saves)}</b> saved</span><i>→</i><span><b>${num(T.licences)}</b> licensed</span></p>
        <p class="mut" style="font-size:13.5px;margin:10px 0 0">${T.plays ? `${conv(T.plays, T.licences)} of plays turned into a licence.` : "No plays yet in this period."} Each person counts once per song per day. Your own plays don't count.</p></div>
      <h2 id="songs">Per song</h2>
      ${rows.length ? `<div class="card tscroll"><table class="sgrid"><tr><th>Song</th>${th("views", "Views")}${th("plays", "Plays")}${th("saves", "Saves")}${th("licences", "Licences")}${th("earned", "Earned")}<th class="n">Play → licence</th></tr>
        ${sorted.map((s) => `<tr><td><div class="song">${cover({ id: s.id, title: s.title, cover: s.cover_file && `/media/${s.cover_file}` }, 40)}<div><a href="/songs/${esc(s.id)}">${esc(s.title)}</a><br><span class="mut" style="font-size:12.5px">All time: ${s.allTime.n} licence${s.allTime.n === 1 ? "" : "s"} · ${idr(s.allTime.earned)} · saved by ${s.savedTotal}</span></div></div></td>
          <td class="n">${num(s.views)}</td><td class="n">${num(s.plays)}</td><td class="n">${num(s.saves)}</td><td class="n">${num(s.licences)}</td><td class="n" style="color:var(--mint)">${idr(s.earned)}</td><td class="n">${conv(s.plays, s.licences)}</td></tr>`).join("")}
      </table></div>` : `<div class="card"><p class="mut" style="margin:0">No live songs yet. Stats start when your first song is approved.</p></div>`}
      <p class="mut" style="font-size:13.5px">Earned is your ${Math.round(config.artistShare * 100)}% share of paid licences. <a href="/dashboard">Back to dashboard</a></p>`));
  });

  app.get("/dashboard/trends", requireUser, (req, res) => {
    const artist = artistForUser(db, req.user);
    if (!artist) return noArtist(req, res);
    const d = demand(db, 30);
    const max = Math.max(1, ...d.words.map((w) => w.searchers));
    const gaps = d.words.filter((w) => w.gap).slice(0, 6);
    const list = (rows, empty) => rows.length ? `<ol>${rows.map((g) => `<li>${esc(g.name)} <span>· ${g.lic ? `${g.lic} licence${g.lic === 1 ? "" : "s"} · ` : ""}${g.songs} song${g.songs === 1 ? "" : "s"} on Kliva</span></li>`).join("")}</ol>` : `<p class="mut" style="margin:10px 0 0">${empty}</p>`;
    res.send(statsPage("What buyers want", `<span class="eyebrow">Demand · last 30 days</span><h1>What buyers are looking for</h1>${tabs("trends")}
      <p class="mut" style="margin-top:18px;max-width:64ch">What brands and creators typed into Kliva search, and which styles get licensed most per song. Use it to pick your next song, or to tag the songs you already have with the words buyers use.</p>
      ${gaps.length ? `<div class="card hb"><b>Wanted, but few songs fit</b><p class="mut" style="font-size:14px;margin:6px 0 10px">Buyers searched for these, but few or no songs on Kliva fit. A good song here has little competition.</p>
        <div class="row">${gaps.map((g) => `<span class="tag" style="font-size:12.5px;padding:5px 12px;color:var(--fg)">${esc(g.term)} · ${g.searchers} searchers</span>`).join("")}</div></div>` : ""}
      <div class="card"><div class="row" style="justify-content:space-between"><b>Top search words</b><span class="mut" style="font-size:13px">${num(d.total)} people searched · change vs the 30 days before</span></div>
        ${d.words.length ? `<div class="terms" style="margin-top:8px">${d.words.map((w) => `<div class="term"><span class="t">${esc(w.term)}${w.gap ? `<span class="flag">few songs</span>` : ""}</span>
          <span class="track" aria-hidden="true"><span class="meter" style="width:${Math.round(w.searchers / max * 100)}%"></span></span>
          <span class="meta">${w.searchers} searchers · ${w.songs} song${w.songs === 1 ? "" : "s"} · ${w.change === null ? `<span class="dl up">new</span>` : delta(w.searchers, w.prev)}</span></div>`).join("")}</div>`
        : `<p class="mut" style="margin:10px 0 0">Not enough searches yet. We only show a word once at least ${STATS.minSearchers} different people searched for it, so no single buyer's brief is visible.</p>`}</div>
      <div class="hot"><div class="card"><b>Genres that sell</b><p class="mut" style="font-size:13px;margin:4px 0 0">Ranked by licences, saves, plays and searches per song</p>${list(d.genres, "No genre data yet.")}</div>
        <div class="card"><b>Moods that sell</b><p class="mut" style="font-size:13px;margin:4px 0 0">Ranked by licences, saves, plays and searches per song</p>${list(d.moods, "No mood data yet.")}</div></div>
      <p class="mut" style="font-size:13.5px;margin-top:22px">Searches are anonymous. <a href="/dashboard/stats">See your own song stats</a></p>`));
  });
}
