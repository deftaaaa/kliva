// Admin pages for running the business: /admin/analytics (funnel), /admin/health (errors, backups),
// and /admin/backup (download, used by the nightly GitHub Action). All need the admin token, given as
// ?token= or an "x-admin-token" header.
import { isAdmin } from "./auth.mjs";
import { page, notFound, esc, idr } from "./views.mjs";
import { report } from "./analytics.mjs";
import { recentErrors, resolveError } from "./monitoring.mjs";
import { listBackups, backupArchive, backupNow } from "./backup.mjs";

const tokenOf = (req) => req.get("x-admin-token") || req.query.token || "";
const guard = (req, res, next) => (isAdmin(tokenOf(req)) ? next() : res.status(404).send(notFound()));
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");
const fmt = (n) => Number(n || 0).toLocaleString("id-ID");
const ago = (iso) => {
  const m = Math.round((Date.now() - Date.parse(iso.endsWith("Z") ? iso : iso.replace(" ", "T") + "Z")) / 60000);
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

const OPS_CSS = `<style>
.fn{display:grid;grid-template-columns:minmax(150px,220px) 1fr auto;gap:6px 14px;align-items:center;margin-top:8px}
.fn .bar{height:22px;border-radius:0 4px 4px 0;background:var(--lilac);min-width:2px}
.fn .track{background:rgba(255,255,255,.05);border-radius:0 4px 4px 0}
.fn .n{font:500 14px "Geist Mono",monospace;text-align:right;white-space:nowrap}
.fn .drop{grid-column:2/4;font-size:12.5px;color:var(--fgs);margin:-2px 0 6px}
.fn .drop.worst{color:var(--butter)}
.tabs a{margin-right:14px}.tabs a.on{color:var(--fg);font-weight:600}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
td.r,th.r{text-align:right;font-family:"Geist Mono",monospace}
details pre{white-space:pre-wrap;font-size:12px;color:var(--fgs);max-height:240px;overflow:auto}
</style>`;

export function mountOps(app, db) {
  app.get("/admin/analytics", guard, (req, res) => {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const r = report(db, days);
    const tok = encodeURIComponent(tokenOf(req));
    const top = r.funnel[0].visitors || 1;
    // Biggest drop between two steps = the next thing to fix.
    let worst = -1, worstLoss = -1;
    r.funnel.forEach((s, i) => { if (i && r.funnel[i - 1].visitors) { const loss = 1 - s.visitors / r.funnel[i - 1].visitors; if (loss > worstLoss) { worstLoss = loss; worst = i; } } });
    const funnel = r.funnel.map((s, i) => `
      <span>${esc(s.label)}</span>
      <div class="track"><div class="bar" style="width:${Math.max(0.5, (s.visitors / top) * 100)}%" title="${esc(s.label)}: ${fmt(s.visitors)} visitors (${pct(s.visitors, top)} of all visitors)"></div></div>
      <span class="n">${fmt(s.visitors)}</span>
      ${i < r.funnel.length - 1 ? `<span class="drop ${i + 1 === worst ? "worst" : ""}">↓ ${pct(r.funnel[i + 1].visitors, s.visitors)} continue${i + 1 === worst ? " · biggest drop-off" : ""}</span>` : ""}`).join("");
    const table = (head, rows, empty) => rows.length ? `<table><tr>${head.map(([h, c]) => `<th class="${c || ""}">${h}</th>`).join("")}</tr>${rows.join("")}</table>` : `<p class="mut">${empty}</p>`;
    res.send(page("Analytics", `${OPS_CSS}<p><a href="/admin?token=${tok}">← Admin</a> · <a href="/admin/health?token=${tok}">Errors &amp; backups</a></p>
      <span class="eyebrow">Analytics</span><h1>Where people stop before paying</h1>
      <p class="tabs">${[7, 30, 90].map((d) => `<a class="${d === days ? "on" : ""}" href="?token=${tok}&days=${d}">Last ${d} days</a>`).join("")}</p>
      <div class="stats"><div class="stat"><b>${fmt(r.funnel[0].visitors)}</b><span>visitors</span></div><div class="stat"><b>${fmt(r.previewers)}</b><span>played a preview</span></div><div class="stat"><b>${fmt(r.revenue.n)}</b><span>paid orders</span></div>
        <div class="stat"><b>${idr(r.revenue.idr)}</b><span>revenue</span></div><div class="stat"><b>${pct(r.funnel.at(-1).visitors, r.funnel[0].visitors)}</b><span>visitor → buyer</span></div></div>
      <div class="card"><b>Funnel</b> <span class="mut" style="font-size:13px">unique visitors who reached each step</span><div class="fn">${funnel}</div></div>
      <div class="card"><b>Where visitors come from</b> <span class="mut" style="font-size:13px">utm_source, or the referring site. Add <code>?utm_source=instagram</code> to links you share.</span>
        ${table([["Source"], ["Visitors", "r"], ["Bought", "r"]], r.sources.map((x) => `<tr><td>${esc(x.src)}</td><td class="r">${fmt(x.visitors)}</td><td class="r">${fmt(x.buyers)}</td></tr>`), "No visits yet.")}</div>
      <div class="card"><b>Searches with no results</b> <span class="mut" style="font-size:13px">songs people want that Kliva doesn't have yet</span>
        ${table([["Search"], ["Times", "r"]], r.empty.map((x) => `<tr><td>${esc(x.q)}</td><td class="r">${fmt(x.n)}</td></tr>`), "None. Every search found something.")}</div>
      <div class="card"><b>Top searches</b>
        ${table([["Search"], ["Times", "r"], ["Fewest results", "r"]], r.searches.map((x) => `<tr><td>${esc(x.q)}</td><td class="r">${fmt(x.n)}</td><td class="r">${fmt(x.min_results)}</td></tr>`), "No searches yet.")}</div>
      <div class="card"><b>Most viewed songs</b>
        ${table([["Song"], ["Viewers", "r"], ["Opened checkout", "r"]], r.songs.map((x) => `<tr><td><a href="${esc(x.path)}">${esc(x.title || x.path)}</a></td><td class="r">${fmt(x.viewers)}</td><td class="r">${fmt(x.checkouts)}</td></tr>`), "No song views yet.")}</div>
      <div class="card"><b>By day</b>
        ${table([["Day"], ["Visitors", "r"], ["Payments started", "r"], ["Paid", "r"]], r.daily.slice().reverse().map((x) => `<tr><td>${esc(x.d)}</td><td class="r">${fmt(x.visitors)}</td><td class="r">${fmt(x.orders)}</td><td class="r">${fmt(x.paid)}</td></tr>`), "No data yet.")}</div>
      <p class="mut" style="font-size:13px">First-party analytics: no IP addresses, no third-party trackers. Bots and browsers with Do Not Track are not counted.</p>`, { wide: true, meta: { noindex: true } }));
  });

  app.get("/admin/health", guard, (req, res) => {
    const tok = encodeURIComponent(tokenOf(req));
    const errors = recentErrors();
    const backups = listBackups();
    const counts = db.prepare(`SELECT (SELECT COUNT(*) FROM songs WHERE status = 'live') songs, (SELECT COUNT(*) FROM users) users,
      (SELECT COUNT(*) FROM orders WHERE status = 'paid') paid, (SELECT COUNT(*) FROM licences) licences`).get();
    res.send(page("Errors & backups", `${OPS_CSS}<p><a href="/admin?token=${tok}">← Admin</a> · <a href="/admin/analytics?token=${tok}">Analytics</a></p>
      <span class="eyebrow">Health</span><h1>Errors &amp; backups</h1>
      <div class="stats"><div class="stat"><b>${errors.length}</b><span>open errors</span></div><div class="stat"><b>${backups[0] ? ago(backups[0].at) : "never"}</b><span>last backup</span></div>
        <div class="stat"><b>${fmt(counts.songs)}</b><span>live songs</span></div><div class="stat"><b>${fmt(counts.licences)}</b><span>licences issued</span></div></div>
      <h2>Errors</h2><p class="mut" style="font-size:14px">Each new error is emailed to ${esc(process.env.ALERT_EMAIL || "the contact email")} at most once an hour. Mark it fixed once it's dealt with; it reopens if it happens again.</p>
      ${errors.map((e) => `<div class="card"><div class="row" style="justify-content:space-between"><div><span class="pill ${e.source === "server" ? "failed" : "pending"}">${esc(e.source)}</span> <b>${esc(e.message)}</b></div>
        <form method="post" action="/admin/health/resolve?token=${tok}"><input type="hidden" name="fp" value="${esc(e.fingerprint)}"><button class="btn ghost sm" style="margin:0">Mark fixed</button></form></div>
        <p class="mut" style="font-size:13px;margin-top:8px">${fmt(e.count)}× · last ${esc(ago(e.last_seen))} · first ${esc(e.first_seen)} UTC · ${esc(e.path || "")}</p>
        ${e.stack ? `<details><summary class="mut" style="font-size:13px">Stack trace</summary><pre>${esc(e.stack)}</pre></details>` : ""}</div>`).join("") || `<div class="card"><p class="mut" style="margin:0">No open errors.</p></div>`}
      <h2>Backups</h2><p class="mut" style="font-size:14px">A copy of the database is made every day and the last 14 are kept on the server. Every night GitHub also downloads an encrypted copy (with the licence signing key) and keeps it 30 days. Fly keeps daily snapshots of the whole disk, including audio.</p>
      <div class="card">${backups.length ? `<table><tr><th>File</th><th class="r">Size</th><th>Made</th></tr>${backups.map((b) => `<tr><td><code>${esc(b.file)}</code></td><td class="r">${(b.bytes / 1024).toFixed(0)} KB</td><td>${esc(ago(b.at))}</td></tr>`).join("")}</table>` : `<p class="mut">No backups yet.</p>`}
        <form method="post" action="/admin/backup/now?token=${tok}" style="display:inline"><button class="btn ghost sm">Back up now</button></form> <a class="btn ghost sm" href="/admin/backup?token=${tok}">Download backup</a></div>`, { wide: true, meta: { noindex: true } }));
  });

  app.post("/admin/health/resolve", guard, (req, res) => { resolveError(String(req.body.fp || "")); res.redirect(303, `/admin/health?token=${encodeURIComponent(tokenOf(req))}`); });
  app.post("/admin/backup/now", guard, (req, res) => { backupNow(db); res.redirect(303, `/admin/health?token=${encodeURIComponent(tokenOf(req))}`); });
  app.get("/admin/backup", guard, (_req, res) => {
    const name = `kliva-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
    res.type("application/gzip").set({ "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" }).send(backupArchive(db));
  });
}
