// Music-app style building blocks and public pages: cover art, artist avatars, verified badge,
// track rows with a shared bottom player, the catalog, song pages and artist profiles.
import { createHash } from "node:crypto";
import { TIERS } from "./config.mjs";
import { liveSongs, getSong, artistSongs } from "./db.mjs";
import { page, notFound, esc, idr } from "./views.mjs";
import { songMeta, artistMeta, catalogMeta } from "./seo.mjs";
import { search } from "./search.mjs";
import { isAdmin } from "./auth.mjs";
import { heartBtn, HEART_CSS, HEART_JS, COL_CSS, similarSongs, addToCollection } from "./favorites.mjs";
import { recordEvent, logSearch } from "./stats.mjs";
import { songRequestCard } from "./custom.mjs";
import { reviewsSection, ratingSummary, ratingLine } from "./trust.mjs";

const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const minPrice = () => Math.min(...Object.values(TIERS).map((t) => t.priceIdr));
const hue = (id) => createHash("sha1").update(String(id)).digest()[0] * 360 / 256;
const initials = (s) => String(s || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
export const parseLinks = (a) => { try { return JSON.parse(a?.links || "{}"); } catch { return {}; } };

// Cover art: the uploaded image, or generated holographic art that is unique per song.
export const cover = (s, size = 56, cls = "") => s.cover
  ? `<img class="cover ${cls}" src="${esc(s.cover)}" alt="" width="${size}" height="${size}" loading="lazy">`
  : `<span class="cover gen ${cls}" style="--h:${hue(s.id)}deg;width:${size}px;height:${size}px;font-size:${Math.round(size * 0.3)}px" aria-hidden="true"><b>${esc(initials(s.title))}</b></span>`;
export const avatar = (a, size = 32) => a.photo
  ? `<img class="avatar" src="${esc(a.photo)}" alt="" width="${size}" height="${size}" loading="lazy">`
  : `<span class="avatar gen" style="--h:${hue(a.id)}deg;width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px" aria-hidden="true">${esc(initials(a.name))}</span>`;
export const badge = (on) => on ? `<span class="vbadge" title="Verified artist: Kliva checked who owns the rights"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 1l2.6 2.2 3.4-.4.9 3.3 3 1.6-1.2 3.2 1.2 3.2-3 1.6-.9 3.3-3.4-.4L12 23l-2.6-2.2-3.4.4-.9-3.3-3-1.6 1.2-3.2L2.1 9.9l3-1.6.9-3.3 3.4.4z"/><path fill="#060609" d="M10.6 15.6l-3.2-3.2 1.4-1.4 1.8 1.8 4.6-4.6 1.4 1.4z"/></svg><span class="sr">Verified</span></span>` : "";
const artistLink = (s) => `<a class="alink" href="/artists/${esc(s.artistId)}">${esc(s.artist)}</a>${badge(s.verified)}`;
const playBtn = (s, cls = "") => s.preview
  ? `<button class="play ${cls}" type="button" data-id="${esc(s.id)}" data-src="${esc(s.preview)}" data-title="${esc(s.title)}" data-artist="${esc(s.artist)}" data-cover="${esc(s.cover || "")}" data-h="${hue(s.id)}" aria-label="Play ${esc(s.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-play" d="M8 5v14l11-7z"/><path class="i-pause" d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg></button>`
  : `<span class="play off ${cls}" title="Preview coming soon" aria-label="No preview yet"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span>`;
const meta = (s) => [s.genre, s.mood, s.bpm && `${s.bpm} BPM`].filter(Boolean).map(esc).join(" · ");

export const songTile = (s) => `<article class="tile">
  <div class="art"><a href="/songs/${esc(s.id)}" tabindex="-1">${cover(s, 400, "big")}</a>${heartBtn(s, "float")}${playBtn(s, "float")}</div>
  <a class="t" href="/songs/${esc(s.id)}">${esc(s.title)}</a>
  <div class="by">${artistLink(s)}</div>
  ${s.reason ? `<p class="why">${s.match ? `<b class="ok">${s.match}% match</b> · ` : ""}${esc(s.reason)}</p>` : `<p class="why mut">${meta(s)}</p>`}
  <a class="btn sm" href="/checkout/${esc(s.id)}">License · from ${idr(minPrice())}</a>
</article>`;

export const trackRow = (s, i, extra = "") => `<div class="trow">
  <span class="num">${i + 1}</span>${playBtn(s)}${cover(s, 44)}
  <div class="tt"><a href="/songs/${esc(s.id)}">${esc(s.title)}</a><span class="mut">${esc([s.performer && s.performer !== s.artist ? `feat. ${s.performer}` : "", s.composer ? `written by ${s.composer}` : ""].filter(Boolean).join(" · ") || s.artist)}</span></div>
  <span class="mut hide-sm">${meta(s)}</span>
  <div class="ta">${heartBtn(s)}${extra}<a class="btn ghost sm" href="/checkout/${esc(s.id)}">License</a></div>
</div>`;

export const MUSIC_CSS = `
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.cover{display:block;border-radius:10px;object-fit:cover;flex:none;background:#111}
.cover.big{width:100%;height:auto;aspect-ratio:1;border-radius:18px}
.cover.gen{display:grid;place-items:center;position:relative;overflow:hidden;color:rgba(6,6,9,.78);font-family:Unbounded,sans-serif;font-weight:700;letter-spacing:-.04em;
 background:radial-gradient(circle at 25% 20%,hsl(calc(var(--h) + 40deg) 100% 82%),transparent 55%),radial-gradient(circle at 80% 85%,hsl(calc(var(--h) + 160deg) 100% 76%),transparent 60%),conic-gradient(from var(--h),#ff8fd0,#b69cff,#6fd6ff,#7dffcf,#fff19a,#ff8fd0)}
.cover.gen::after{content:"";position:absolute;inset:0;background:repeating-radial-gradient(circle at 50% 50%,rgba(255,255,255,.18) 0 1px,transparent 1px 9px);mix-blend-mode:overlay}
.cover.gen.big{width:100%!important;height:auto!important;aspect-ratio:1;font-size:clamp(36px,6vw,64px)!important}
.avatar{border-radius:50%;object-fit:cover;flex:none;display:inline-grid;place-items:center;font:700 14px Unbounded,sans-serif;color:#0b0a12;background:conic-gradient(from var(--h),#ff8fd0,#b69cff,#6fd6ff,#7dffcf,#fff19a,#ff8fd0)}
.vbadge{display:inline-flex;vertical-align:-3px;margin-left:5px;color:var(--cyan)}
.alink{color:var(--fgs);text-decoration:none}.alink:hover{color:var(--fg);text-decoration:underline}
.play{width:40px;height:40px;border-radius:50%;border:0;display:grid;place-items:center;flex:none;cursor:pointer;background:var(--fg);color:#060609;transition:transform .2s}
.play:hover{transform:scale(1.08)}.play svg{width:18px;height:18px;fill:currentColor}.play .i-pause{display:none}.play.on .i-pause{display:block}.play.on .i-play{display:none}
.play.off{background:rgba(255,255,255,.08);color:var(--dim);cursor:default}.play.off:hover{transform:none}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:22px}
.tile{display:flex;flex-direction:column;gap:4px;padding:12px;border-radius:22px;transition:background .25s}.tile:hover{background:rgba(255,255,255,.05)}
.tile .art{position:relative;margin-bottom:8px}.tile .art a{text-decoration:none;display:block}.tile .play.float{position:absolute;right:10px;bottom:10px;width:48px;height:48px;background:var(--holo);background-size:220% 100%;box-shadow:0 10px 30px -8px rgba(182,156,255,.8);opacity:0;transform:translateY(6px);transition:opacity .25s,transform .25s}
.tile:hover .play.float,.tile .play.float.on,.tile .play.float:focus-visible{opacity:1;transform:none}.tile .play.off.float{display:none}
@media(hover:none){.tile .play.float{opacity:1;transform:none}}
.tile .t{font-weight:600;color:var(--fg);text-decoration:none;font-size:16px}.tile .by{font-size:14px}.tile .why{font-size:13px;margin:2px 0 0}.tile .btn{margin-top:10px;align-self:flex-start}
.trow{display:grid;grid-template-columns:24px 40px 44px 1fr auto auto;gap:14px;align-items:center;padding:10px 12px;border-radius:14px}.trow:hover{background:rgba(255,255,255,.05)}
.trow .ta{display:flex;align-items:center;gap:8px}.trow .ta .heart{width:36px;height:36px}
.trow .num{color:var(--dim);font:500 13px "Geist Mono",monospace;text-align:right}.trow .tt{display:flex;flex-direction:column;line-height:1.35}.trow .tt a{color:var(--fg);text-decoration:none;font-weight:600}.trow .tt .mut{font-size:13px}.trow .btn{margin:0}
@media(max-width:700px){.trow{grid-template-columns:40px 44px 1fr auto;gap:12px;padding:10px 6px}.trow .num,.trow .hide-sm,.trow .ta .btn{display:none}}
.hero{display:grid;grid-template-columns:260px 1fr;gap:36px;align-items:end;margin:30px 0 10px}.hero .cover.big{box-shadow:0 30px 80px -30px rgba(182,156,255,.55)}
.hero h1{margin:6px 0 10px;font-size:clamp(34px,5vw,64px)}.hero .who{display:flex;align-items:center;gap:10px;font-size:15px}.hero .who a{color:var(--fg);font-weight:600;text-decoration:none}
.hero .acts{display:flex;gap:12px;align-items:center;margin-top:18px}.hero .acts .play{width:56px;height:56px;background:var(--holo);background-size:220% 100%}.hero .acts .play svg{width:24px;height:24px}.hero .acts .btn{margin:0}
.ahero{grid-template-columns:200px 1fr}.ahero .avatar{width:200px!important;height:200px!important;font-size:64px!important;box-shadow:0 30px 80px -30px rgba(111,214,255,.5)}
@media(max-width:760px){.hero,.ahero{grid-template-columns:1fr;gap:18px}.hero .cover.big{max-width:260px}.ahero .avatar{width:140px!important;height:140px!important;font-size:44px!important}}
.credits{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px}.credits div>span:first-child{display:block;font:500 11px "Geist Mono",monospace;letter-spacing:.06em;text-transform:uppercase;color:var(--dim);margin-bottom:2px}
.rights{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}.rights span{font-size:13px;padding:5px 12px;border-radius:99px;border:1px solid rgba(125,255,207,.4);color:var(--mint)}
.links{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}.links a{font-size:14px;padding:6px 14px;border-radius:99px;border:1px solid var(--line);background:rgba(255,255,255,.05);color:var(--fg);text-decoration:none}.links a:hover{background:rgba(255,255,255,.1)}
.vline{display:inline-flex;align-items:center;gap:6px;font-size:14px;color:var(--fgs)}.vline .vbadge{margin:0}
/* bottom player shared by every play button */
#mp{position:fixed;left:50%;bottom:14px;transform:translate(-50%,140%);width:min(720px,calc(100% - 24px));z-index:60;display:flex;align-items:center;gap:12px;padding:8px 14px 8px 8px;border-radius:999px;background:rgba(14,14,22,.82);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid var(--line);visibility:hidden;transition:transform .4s cubic-bezier(.2,1,.3,1),visibility 0s .4s}
#mp.show{transform:translate(-50%,0);visibility:visible;transition:transform .4s cubic-bezier(.2,1,.3,1)}#mp .cover{border-radius:50%}#mp .info{flex:1;line-height:1.25;overflow:hidden}#mp .info b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#mp .info span{font-size:13px;color:var(--fgs)}
#mp progress{width:28%;height:4px;appearance:none;border:0;border-radius:4px;background:rgba(255,255,255,.15);overflow:hidden}#mp progress::-webkit-progress-bar{background:rgba(255,255,255,.15)}#mp progress::-webkit-progress-value{background:var(--holo)}#mp progress::-moz-progress-bar{background:var(--holo)}
@media(max-width:560px){#mp progress{display:none}}
`;

export const PLAYER = `<div id="mp" role="region" aria-label="Player"><span id="mpc"></span><div class="info"><b id="mpt"></b><span id="mpa"></span></div><progress id="mpp" max="1" value="0"></progress>
<button class="play" id="mpb" type="button" aria-label="Pause"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-play" d="M8 5v14l11-7z"/><path class="i-pause" d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg></button></div>
<script>{const A=new Audio(),mp=document.getElementById("mp"),mb=document.getElementById("mpb");let cur=null;
const sync=()=>{document.querySelectorAll(".play[data-src]").forEach(b=>b.classList.toggle("on",!A.paused&&b.dataset.src===cur));mb.classList.toggle("on",!A.paused);mb.setAttribute("aria-label",A.paused?"Play":"Pause")};
document.addEventListener("click",e=>{const b=e.target.closest(".play[data-src]");if(!b)return;e.preventDefault();
 if(cur===b.dataset.src){A.paused?A.play():A.pause();return}cur=b.dataset.src;A.src=cur;A.play();
 document.getElementById("mpt").textContent=b.dataset.title;document.getElementById("mpa").textContent=b.dataset.artist;
 document.getElementById("mpc").innerHTML=b.dataset.cover?'<img class="cover" width="44" height="44" alt="" src="'+b.dataset.cover.replace(/"/g,"")+'">':'<span class="cover gen" style="--h:'+(+b.dataset.h)+'deg;width:44px;height:44px"></span>';mp.classList.add("show")});
mb.addEventListener("click",()=>A.paused?A.play():A.pause());["play","pause","ended"].forEach(t=>A.addEventListener(t,sync));
const sent=new Set();let curId="";document.addEventListener("click",e=>{const b=e.target.closest(".play[data-src]");if(b)curId=b.dataset.id||""},true);
A.addEventListener("timeupdate",()=>{document.getElementById("mpp").value=A.duration?A.currentTime/A.duration:0;
 if(curId&&A.currentTime>=5&&!sent.has(curId)){sent.add(curId);const body=JSON.stringify({song:curId,kind:"play"});navigator.sendBeacon?navigator.sendBeacon("/api/events",new Blob([body],{type:"application/json"})):fetch("/api/events",{method:"POST",headers:{"Content-Type":"application/json"},body,keepalive:true})}})}</script>`;

// A page with the music styles and the bottom player.
const mpage = (title, body, opts) => page(title, `<style>${MUSIC_CSS}${HEART_CSS}${COL_CSS}</style>${body}${PLAYER}${HEART_JS}`, opts);

export function mountMusic(app, db, deps = {}) {
  app.get("/catalog", async (req, res) => {
    const all = liveSongs(db);
    const q = clean(req.query.q, 100).toLowerCase(), genre = clean(req.query.genre, 40), mood = clean(req.query.mood, 40), brief = clean(req.query.brief, 500);
    const opts = (k) => [...new Set(all.map((s) => s[k]).filter(Boolean))].sort();
    let songs = all.slice().reverse(), lead = "";
    if (brief) {
      const r = await search(brief, all, deps);
      const byId = new Map(all.map((s) => [s.id, s]));
      songs = r.results.map((x) => byId.get(x.id) && { ...byId.get(x.id), match: x.match, reason: x.reason }).filter(Boolean);
      logSearch(db, req, { source: "brief", query: brief, results: r.results });
      lead = `<p class="mut">Best fits for “${esc(brief)}” · ${r.engine === "grok" ? "AI search" : "keyword search"} · <a href="/catalog">see all songs</a></p>`;
    } else {
      if (genre) songs = songs.filter((s) => s.genre === genre);
      if (mood) songs = songs.filter((s) => s.mood === mood);
      if (q) songs = songs.filter((s) => [s.title, s.artist, s.genre, s.mood, s.composer, s.producer, s.performer, ...s.tags].join(" ").toLowerCase().includes(q));
      logSearch(db, req, { source: "filter", query: q, genre, mood, results: songs });
    }
    const sel = (name, list, cur) => `<select name="${name}"><option value="">Any ${name}</option>${list.map((x) => `<option ${x === cur ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
    const artists = db.prepare(`SELECT a.id, a.name, a.photo_file, a.verified, COUNT(s.id) n FROM artists a JOIN songs s ON s.artist_id = a.id AND s.status = 'live'
      GROUP BY a.id ORDER BY a.verified DESC, n DESC, a.name LIMIT 8`).all();
    res.send(mpage("Catalog", `<span class="eyebrow">Catalog</span><h1>Find a <span class="holo">song</span></h1>
      <form class="card hb" method="get" action="/catalog"><label>Describe your content and let AI pick<input name="brief" maxlength="500" placeholder="30 second TikTok ad for a coffee brand, upbeat" value="${esc(brief)}"></label><button class="btn">Find songs</button></form>
      ${!brief && !q && !genre && !mood && artists.length ? `<h2>Artists</h2><div class="arow">${artists.map((a) => `<a href="/artists/${esc(a.id)}">${avatar({ id: a.id, name: a.name, photo: a.photo_file && `/media/${a.photo_file}` }, 96)}<b>${esc(a.name)}${badge(a.verified)}</b><span class="mut">${a.n} song${a.n === 1 ? "" : "s"}</span></a>`).join("")}</div>
        <style>.arow{display:flex;gap:18px;overflow-x:auto;padding:4px 2px 12px}.arow a{display:flex;flex-direction:column;align-items:center;gap:6px;min-width:120px;text-align:center;text-decoration:none;color:var(--fg);font-size:14px}.arow a:hover b{text-decoration:underline}.arow .mut{font-size:12.5px}</style>` : ""}
      <h2>Songs</h2>
      <form class="filters" method="get" action="/catalog"><label>Search<input name="q" placeholder="title, artist, writer, tag" value="${esc(q)}"></label>
        <label>Genre${sel("genre", opts("genre"), genre)}</label><label>Mood${sel("mood", opts("mood"), mood)}</label><button class="btn ghost">Filter</button></form>
      ${lead || `<p class="mut">${songs.length} song${songs.length === 1 ? "" : "s"}${q || genre || mood ? ` · <a href="/catalog">clear filters</a>` : ""}</p>`}
      ${songs.length ? `<div class="tiles">${songs.map(songTile).join("")}</div>` : `<p class="mut">Nothing matches yet. Try fewer filters.</p>`}`, { on: "catalog", wide: true, meta: brief || q || genre || mood ? { ...catalogMeta(), noindex: true } : catalogMeta() }));
  });

  app.get("/songs/:id", (req, res) => {
    const s = getSong(db, req.params.id);
    if (!s || s.status !== "live") return res.status(404).send(notFound("Song"));
    recordEvent(db, req, s.id, "view");
    const more = artistSongs(db, s.artistId).filter((x) => x.id !== s.id).slice(0, 5);
    const sold = db.prepare("SELECT COUNT(*) n FROM orders WHERE song_id = ? AND status = 'paid'").get(s.id).n;
    const similar = similarSongs(db, s, 4);
    res.send(mpage(`${s.title} by ${s.artist}`, `
      <section class="hero"><div>${cover(s, 260, "big")}</div><div>
        <span class="eyebrow" style="margin:0">Song</span><h1>${esc(s.title)}</h1>
        <div class="who">${avatar({ id: s.artistId, name: s.artist, photo: s.artistPhoto }, 28)}${artistLink(s)}<span class="mut">· ${esc([s.year, s.genre, s.mood, s.bpm && `${s.bpm} BPM`].filter(Boolean).join(" · "))}</span></div>
        <div class="acts">${playBtn(s)}<a class="btn" href="/checkout/${esc(s.id)}">License this song</a>${heartBtn(s, "big")}</div>
        <div style="margin-top:14px">${s.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
        ${addToCollection(db, req.user, s, clean(req.query.saved, 40))}
      </div></section>
      ${s.description ? `<p class="mut" style="margin-top:22px;max-width:62ch">${esc(s.description)}</p>` : ""}
      <div class="card"><b>Credits</b><div class="credits" style="margin-top:12px">
        <div><span>Performed by</span>${esc(s.performer || s.artist)}</div>
        <div><span>Written by</span>${esc(s.composer || s.artist)}</div>
        ${s.producer ? `<div><span>Produced by</span>${esc(s.producer)}</div>` : ""}
        <div><span>Rights holder</span>${esc(s.artist)}${badge(s.verified)}</div>
      </div>
      <div class="rights"><span>✓ Composition cleared</span><span>✓ Master recording cleared</span>${sold ? `<span>Licensed ${sold}×</span>` : ""}</div></div>
      <div class="card"><b>One licence covers the song and the recording.</b> <span class="mut">No extra fees to labels or collecting societies for the uses below.</span>
        ${Object.entries(TIERS).map(([k, t]) => `<div class="row" style="justify-content:space-between;border-top:1px solid var(--line);margin-top:14px;padding-top:14px"><div style="flex:1;min-width:220px"><b>${esc(t.name)} · ${idr(t.priceIdr)}</b><br><span class="mut" style="font-size:14px">${esc(t.usage)} ${esc(t.term)}.</span></div><a class="btn ghost sm" style="margin:0" href="/checkout/${esc(s.id)}?tier=${k}">Choose</a></div>`).join("")}</div>
      ${songRequestCard(db, s)}
      ${similar.length ? `<h2>Similar songs</h2><p class="mut" style="margin-top:-6px;font-size:14px">Same feel, different artists. Handy when you need options for a client.</p><div class="tiles">${similar.map(songTile).join("")}</div>` : ""}
      ${more.length ? `<h2>More from ${esc(s.artist)}</h2><div>${more.map((x, i) => trackRow(x, i)).join("")}</div>` : ""}`, { on: "catalog", wide: true, meta: songMeta(s) }));
  });

  app.get("/artists/:id", (req, res) => {
    const a = db.prepare("SELECT * FROM artists WHERE id = ?").get(req.params.id);
    const songs = a ? artistSongs(db, a.id) : [];
    if (!a || !songs.length) return res.status(404).send(notFound("Artist"));
    const links = parseLinks(a);
    const sold = db.prepare("SELECT COUNT(*) n FROM orders o JOIN songs s ON s.id = o.song_id WHERE s.artist_id = ? AND o.status = 'paid'").get(a.id).n;
    const L = [["spotify", "Spotify"], ["instagram", "Instagram"], ["youtube", "YouTube"], ["tiktok", "TikTok"], ["website", "Website"]].filter(([k]) => /^https:\/\//.test(links[k] || ""));
    res.send(mpage(a.name, `
      <section class="hero ahero"><div>${avatar({ id: a.id, name: a.name, photo: a.photo_file && `/media/${a.photo_file}` }, 200)}</div><div>
        ${a.verified ? `<span class="vline">${badge(true)} Verified artist</span>` : `<span class="eyebrow" style="margin:0">Artist</span>`}
        <h1>${esc(a.name)}</h1>
        <p class="mut">${esc([a.location, `${songs.length} song${songs.length === 1 ? "" : "s"} on Kliva`, sold ? `licensed ${sold}×` : ""].filter(Boolean).join(" · "))}</p>
        ${ratingSummary(db, a.id).n ? `<p><a href="#reviews" style="text-decoration:none;color:var(--fg)">${ratingLine(ratingSummary(db, a.id))}</a></p>` : ""}
        <div class="acts">${playBtn(songs[0])}<a class="btn ghost" href="#songs">See songs</a></div>
      </div></section>
      ${a.bio || L.length ? `<div class="card"><b>About</b>${a.bio ? `<p style="margin-top:8px;white-space:pre-line">${esc(a.bio)}</p>` : ""}${L.length ? `<div class="links">${L.map(([k, t]) => `<a href="${esc(links[k])}" rel="noopener nofollow" target="_blank">${t} ↗</a>`).join("")}</div>` : ""}</div>` : ""}
      <h2 id="songs">Songs</h2><div>${songs.map((x, i) => trackRow(x, i)).join("")}</div>
      ${reviewsSection(db, a.id)}
      ${a.verified ? `<p class="mut" style="font-size:14px;margin-top:22px">${badge(true)} Kliva checked that ${esc(a.name)} controls both the composition and the master recording of every song here.</p>` : ""}`, { on: "catalog", wide: true, meta: artistMeta(a, songs, links) }));
  });

  // Admin: mark artists as verified after checking their rights paperwork.
  app.get("/admin/artists", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const tok = esc(req.query.token);
    const rows = db.prepare(`SELECT a.*, (SELECT COUNT(*) FROM songs s WHERE s.artist_id = a.id) n FROM artists a WHERE a.email NOT LIKE '%.invalid' ORDER BY a.verified, a.created_at DESC`).all();
    res.send(mpage("Artists", `<p><a href="/admin?token=${tok}">← Review queue</a></p><h1>Artists</h1><p class="mut">Verify an artist once you've checked they own the composition and master rights. The badge shows on their profile, songs and the catalog.</p>
      ${rows.map((a) => `<div class="card row" style="justify-content:space-between"><div class="row">${avatar({ id: a.id, name: a.name, photo: a.photo_file && `/media/${a.photo_file}` }, 44)}<div><b>${esc(a.name)}</b>${badge(a.verified)}<br><span class="mut" style="font-size:14px">${esc(a.email)} · ${a.n} songs</span></div></div>
        <form method="post" action="/admin/artists/${esc(a.id)}?token=${tok}"><button class="btn ${a.verified ? "ghost" : ""} sm" style="margin:0" name="verified" value="${a.verified ? 0 : 1}">${a.verified ? "Remove badge" : "Verify"}</button></form></div>`).join("") || `<p class="mut">No artists yet.</p>`}`));
  });
  app.post("/admin/artists/:id", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    db.prepare("UPDATE artists SET verified = ? WHERE id = ?").run(req.body.verified === "1" ? 1 : 0, req.params.id);
    res.redirect(303, `/admin/artists?token=${encodeURIComponent(req.query.token)}`);
  });
}
