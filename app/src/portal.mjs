// Everything that needs an account: sign up / log in, the dashboard (licences for buyers, songs,
// sales and payouts for artists), profile and payout details, the public catalog, song pages,
// and the admin payouts page.
import { config, TIERS } from "./config.mjs";
import { newId, songView, liveSongs, getSong } from "./db.mjs";
import { page, notFound, esc, idr } from "./views.mjs";
import { search } from "./search.mjs";
import {
  createUser, userByEmail, getUser, login, startSession, endSession, endAllSessions, loadUser, requireUser, safeNext,
  passwordProblem, makeToken, useToken, claimByEmail, tooManyTries, resetTries, hashPassword, checkPassword, isAdmin,
} from "./auth.mjs";
import { sendEmail, mails, emailEnabled } from "./mailer.mjs";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const date = (s) => s ? new Date(s.replace(" ", "T") + (s.includes("Z") ? "" : "Z")).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";

const NAV_CSS = `<style>
nav.sub{display:flex;gap:18px;flex-wrap:wrap;align-items:center;margin:10px 0 0;font-size:14px}nav.sub a{color:var(--mut);text-decoration:none}nav.sub a:hover,nav.sub a.on{color:var(--fg)}
nav.sub form{margin:0}nav.sub button{background:none;border:0;color:var(--mut);font:inherit;cursor:pointer;padding:0}
main.wide{max-width:980px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}.grid .card{margin:0;display:flex;flex-direction:column;gap:6px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0}.stat{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:14px 16px}
.stat b{display:block;font-size:22px}.stat span{color:var(--mut);font-size:13px}.pill{font-size:12px;padding:2px 9px;border-radius:99px;border:1px solid currentColor}
.pill.live{color:#7DFFCF}.pill.pending{color:#FFF19A}.pill.rejected,.pill.failed,.pill.expired{color:#FF8FD0}.pill.paid{color:#7DFFCF}
.filters{display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:10px;align-items:end}.filters label{margin:0}.filters .btn{margin:0}
@media(max-width:700px){.filters{grid-template-columns:1fr 1fr}}
.notice{background:rgba(182,156,255,.12);border:1px solid #B69CFF;padding:12px 14px;border-radius:12px;margin:16px 0}.notice form{display:inline}.notice button{background:none;border:0;color:#B69CFF;text-decoration:underline;font:inherit;cursor:pointer;padding:0}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.row .btn{margin-top:8px}.grid .row{margin-top:auto}.grid .btn{padding:9px 16px;font-size:14px}
</style>`;

export const nav = (user, on = "") => `${NAV_CSS}<nav class="sub">
  <a href="/catalog" class="${on === "catalog" ? "on" : ""}">Catalog</a><a href="/artist" class="${on === "artist" ? "on" : ""}">Sell your music</a>
  ${user ? `<a href="/dashboard" class="${on === "dashboard" ? "on" : ""}">Dashboard</a><form method="post" action="/logout"><button>Log out</button></form>`
    : `<a href="/login" class="${on === "login" ? "on" : ""}">Log in</a><a href="/signup" class="${on === "signup" ? "on" : ""}">Sign up</a>`}</nav>`;

// A page with the account nav. wide=true for grids.
export const shell = (req, title, body, { on = "", wide = false } = {}) => {
  const html = page(title, nav(req.user, on) + body);
  return wide ? html.replace("<main>", '<main class="wide">') : html;
};

export const artistForUser = (db, user) => user ? db.prepare("SELECT * FROM artists WHERE user_id = ? ORDER BY created_at LIMIT 1").get(user.id) : null;

export function artistMoney(db, artistId) {
  const { earned, sales } = db.prepare(`SELECT COALESCE(SUM(o.artist_share_idr),0) AS earned, COUNT(*) AS sales FROM orders o
    JOIN songs s ON s.id = o.song_id WHERE s.artist_id = ? AND o.status = 'paid'`).get(artistId);
  const { paid } = db.prepare("SELECT COALESCE(SUM(amount_idr),0) AS paid FROM payouts WHERE artist_id = ?").get(artistId);
  return { earned, sales, paid, balance: earned - paid };
}

const payoutInfo = (a) => { try { return JSON.parse(a?.payout_info || "{}"); } catch { return {}; } };

const songCard = (s) => `<div class="card">
  <b>${esc(s.title)}</b><span class="mut">${esc(s.artist)}${s.genre ? ` · ${esc(s.genre)}` : ""}${s.mood ? ` · ${esc(s.mood)}` : ""}${s.bpm ? ` · ${s.bpm} BPM` : ""}</span>
  ${s.reason ? `<span style="font-size:14px">${s.match ? `<b class="ok">${s.match}% match.</b> ` : ""}${esc(s.reason)}</span>` : ""}
  <div>${s.tags.slice(0, 5).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
  ${s.preview ? `<audio controls preload="none" src="${esc(s.preview)}" style="width:100%"></audio>` : `<span class="mut" style="font-size:13px">Preview coming soon</span>`}
  <div class="row"><a class="btn" href="/checkout/${esc(s.id)}">License from ${idr(Math.min(...Object.values(TIERS).map((t) => t.priceIdr)))}</a><a class="btn ghost" href="/songs/${esc(s.id)}">Details</a></div>
</div>`;

export function mountPortal(app, db, deps = {}) {
  const secure = config.baseUrl.startsWith("https://");
  app.use(loadUser(db));

  const sendVerify = (u) => sendEmail(mails.verify(u, makeToken(db, u.id, "verify")), deps);

  // ---------- sign up / log in ----------
  const authPage = (req, kind, err = "", v = {}) => {
    const next = esc(safeNext(v.next || req.query.next, ""));
    const signup = kind === "signup";
    return shell(req, signup ? "Create your account" : "Log in", `
    <h1>${signup ? "Create your Kliva account" : "Log in to Kliva"}</h1>
    <p class="mut">${signup ? "One account for buying licences and for selling your music." : "See your licences, songs and earnings."}</p>
    ${err ? `<p class="err">${esc(err)}</p>` : ""}
    <form class="card" method="post" action="/${kind}">
      <input type="hidden" name="next" value="${next}">
      ${signup ? `<label>Your name<input name="name" required maxlength="100" autocomplete="name" value="${esc(v.name)}"></label>` : ""}
      <label>Email<input name="email" type="email" required autocomplete="email" value="${esc(v.email)}"></label>
      <label>Password${signup ? " (8+ characters)" : ""}<input name="password" type="password" required minlength="${signup ? 8 : 1}" autocomplete="${signup ? "new-password" : "current-password"}"></label>
      <button class="btn" type="submit">${signup ? "Create account" : "Log in"}</button>
      <p class="mut" style="font-size:14px">${signup ? `Already have an account? <a href="/login${next ? `?next=${encodeURIComponent(safeNext(v.next || req.query.next))}` : ""}">Log in</a>`
        : `New here? <a href="/signup${next ? `?next=${encodeURIComponent(safeNext(v.next || req.query.next))}` : ""}">Create an account</a> · <a href="/forgot">Forgot password?</a>`}</p>
    </form>`, { on: kind });
  };

  app.get("/signup", (req, res) => req.user ? res.redirect(303, safeNext(req.query.next)) : res.send(authPage(req, "signup")));
  app.post("/signup", (req, res) => {
    const v = { name: clean(req.body.name, 100), email: clean(req.body.email, 200).toLowerCase(), next: clean(req.body.next, 300) };
    const pw = String(req.body.password || "");
    const err = !v.name ? "Please enter your name." : !EMAIL.test(v.email) ? "Please enter a valid email." : passwordProblem(pw)
      || (userByEmail(db, v.email) ? "There's already an account with this email. Log in instead." : "");
    if (err) return res.status(400).send(authPage(req, "signup", err, v));
    const u = createUser(db, { ...v, password: pw });
    sendVerify(u);
    startSession(db, res, u.id, secure);
    res.redirect(303, safeNext(v.next));
  });

  app.get("/login", (req, res) => req.user ? res.redirect(303, safeNext(req.query.next)) : res.send(authPage(req, "login")));
  app.post("/login", (req, res) => {
    const v = { email: clean(req.body.email, 200).toLowerCase(), next: clean(req.body.next, 300) };
    const key = `${req.ip}|${v.email}`;
    if (tooManyTries(key)) return res.status(429).send(authPage(req, "login", "Too many attempts. Wait 15 minutes or reset your password.", v));
    const u = login(db, v.email, String(req.body.password || ""));
    if (!u) return res.status(401).send(authPage(req, "login", "Email or password is wrong.", v));
    resetTries(key);
    startSession(db, res, u.id, secure);
    res.redirect(303, safeNext(v.next));
  });
  app.post("/logout", (req, res) => { endSession(db, req, res); res.redirect(303, "/"); });

  // ---------- email verification + password reset ----------
  app.get("/verify-email/:token", (req, res) => {
    const userId = useToken(db, req.params.token, "verify");
    if (!userId) return res.status(400).send(shell(req, "Link expired", `<h1 class="bad">This link has expired or was already used</h1><p class="mut">Log in and ask for a new one from your dashboard.</p>`));
    db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?").run(userId);
    claimByEmail(db, getUser(db, userId));
    res.redirect(303, req.user?.id === userId ? "/dashboard?verified=1" : "/login?next=/dashboard");
  });
  app.post("/verify-email/resend", requireUser, (req, res) => {
    if (!req.user.email_verified_at) sendVerify(req.user);
    res.redirect(303, "/dashboard?sent=1");
  });

  app.get("/forgot", (req, res) => res.send(shell(req, "Reset password", `<h1>Reset your password</h1>
    <p class="mut">We'll email you a link to set a new one.</p>
    <form class="card" method="post" action="/forgot"><label>Email<input name="email" type="email" required autocomplete="email"></label><button class="btn">Send link</button></form>`)));
  app.post("/forgot", (req, res) => {
    const u = userByEmail(db, clean(req.body.email, 200).toLowerCase());
    if (u && !tooManyTries(`reset|${u.email}`)) sendEmail(mails.reset(u, makeToken(db, u.id, "reset")), deps);
    // Same answer either way, so this page can't be used to find out who has an account.
    res.send(shell(req, "Check your email", `<h1>Check your email</h1><p class="mut">If there's an account for that address, a reset link is on its way. It works for 2 hours.</p>
      ${emailEnabled() ? "" : `<p class="err">Email sending isn't switched on yet, so the link won't arrive. Contact us and we'll reset it by hand.</p>`}`));
  });
  const resetForm = (req, err = "") => shell(req, "New password", `<h1>Choose a new password</h1>${err ? `<p class="err">${esc(err)}</p>` : ""}
    <form class="card" method="post"><label>New password (8+ characters)<input name="password" type="password" required minlength="8" autocomplete="new-password"></label><button class="btn">Save password</button></form>`);
  app.get("/reset/:token", (req, res) => res.send(resetForm(req)));
  app.post("/reset/:token", (req, res) => {
    const pw = String(req.body.password || "");
    const problem = passwordProblem(pw);
    if (problem) return res.status(400).send(resetForm(req, problem));
    const userId = useToken(db, req.params.token, "reset");
    if (!userId) return res.status(400).send(shell(req, "Link expired", `<h1 class="bad">This link has expired or was already used</h1><p><a href="/forgot">Ask for a new one</a></p>`));
    db.prepare("UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?").run(hashPassword(pw), userId);
    claimByEmail(db, getUser(db, userId)); // the reset link proved they own the email
    endAllSessions(db, userId);
    startSession(db, res, userId, secure);
    res.redirect(303, "/dashboard");
  });

  // ---------- dashboard ----------
  app.get("/dashboard", requireUser, (req, res) => {
    const u = req.user;
    const artist = artistForUser(db, u);
    const orders = db.prepare(`SELECT o.*, s.title, a.name AS artist, l.id AS lic_id FROM orders o JOIN songs s ON s.id = o.song_id
      JOIN artists a ON a.id = s.artist_id LEFT JOIN licences l ON l.order_id = o.id
      WHERE o.user_id = ? AND o.status IN ('paid','pending') ORDER BY o.created_at DESC`).all(u.id);

    const banner = req.query.verified ? `<p class="notice">Email confirmed. Anything you bought or uploaded with ${esc(u.email)} is now in your dashboard.</p>`
      : !u.email_verified_at ? `<div class="notice">Please confirm your email: we sent a link to <b>${esc(u.email)}</b>. ${req.query.sent ? "Sent again." : `<form method="post" action="/verify-email/resend"><button>Send it again</button></form>`}</div>` : "";

    const licences = `<h2>Your licences</h2>${orders.length ? `<div class="card"><table><tr><th>Song</th><th>Plan</th><th>Date</th><th></th></tr>
      ${orders.map((o) => `<tr><td>“${esc(o.title)}”<br><span class="mut">${esc(o.artist)}${o.project ? ` · ${esc(o.project)}` : ""}</span></td>
        <td>${esc(TIERS[o.tier]?.name || o.tier)}<br><span class="mut">${idr(o.amount_idr)}</span></td><td>${date(o.paid_at || o.created_at)}</td>
        <td>${o.lic_id ? `<a href="/licences/${esc(o.lic_id)}.pdf">PDF</a> · <a href="/verify/${esc(o.lic_id)}">Verify</a>` : `<a href="/order/${esc(o.id)}"><span class="pill pending">waiting for payment</span></a>`}</td></tr>`).join("")}
      </table></div>` : `<div class="card"><p class="mut" style="margin:0">No licences yet. Find a song for your next post or ad.</p><a class="btn" href="/catalog">Browse the catalog</a></div>`}`;

    let music;
    if (!artist) {
      music = `<h2>Sell your music</h2><div class="card"><p style="margin:0">Make music? List your songs on Kliva and earn ${config.artistShare * 100}% of every licence for your first 12 months.</p><a class="btn" href="/artist">Upload your first song</a></div>`;
    } else {
      const m = artistMoney(db, artist.id);
      const songs = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM orders o WHERE o.song_id = s.id AND o.status = 'paid') AS sales,
        (SELECT COALESCE(SUM(o.artist_share_idr),0) FROM orders o WHERE o.song_id = s.id AND o.status = 'paid') AS earned
        FROM songs s WHERE s.artist_id = ? ORDER BY s.created_at DESC`).all(artist.id);
      const sales = db.prepare(`SELECT o.tier, o.artist_share_idr, o.paid_at, o.buyer_company, s.title FROM orders o JOIN songs s ON s.id = o.song_id
        WHERE s.artist_id = ? AND o.status = 'paid' ORDER BY o.paid_at DESC LIMIT 20`).all(artist.id);
      const payouts = db.prepare("SELECT * FROM payouts WHERE artist_id = ? ORDER BY paid_at DESC LIMIT 20").all(artist.id);
      const pi = payoutInfo(artist);
      music = `<h2>Your music · ${esc(artist.name)}</h2>
      <div class="stats">
        <div class="stat"><b>${songs.filter((s) => s.status === "live").length}</b><span>songs live</span></div>
        <div class="stat"><b>${m.sales}</b><span>licences sold</span></div>
        <div class="stat"><b>${idr(m.earned)}</b><span>earned (${config.artistShare * 100}% share)</span></div>
        <div class="stat"><b class="ok">${idr(m.balance)}</b><span>to be paid out</span></div>
      </div>
      ${pi.account_number ? "" : `<p class="notice">Add your bank or e-wallet details so we can pay you. <a href="/dashboard/profile">Add payout details</a></p>`}
      <div class="card"><div class="row" style="justify-content:space-between"><b>Songs</b><a href="/artist">+ Upload a song</a></div>
      ${songs.length ? `<table><tr><th>Title</th><th>Status</th><th>Sales</th><th>Earned</th></tr>${songs.map((s) => `<tr>
        <td>${s.status === "live" ? `<a href="/songs/${esc(s.id)}">${esc(s.title)}</a>` : esc(s.title)}<br><span class="mut">${esc([s.genre, s.mood, s.bpm && `${s.bpm} BPM`].filter(Boolean).join(" · "))}</span></td>
        <td><span class="pill ${esc(s.status)}">${s.status === "pending" ? "in review" : esc(s.status)}</span>${s.review_note ? `<br><span class="mut" style="font-size:13px">${esc(s.review_note)}</span>` : ""}</td>
        <td>${s.sales}</td><td>${idr(s.earned)}</td></tr>`).join("")}</table>` : `<p class="mut">No songs yet.</p>`}</div>
      <div class="card"><b>Recent sales</b>${sales.length ? `<table><tr><th>Song</th><th>Plan</th><th>Date</th><th>Your share</th></tr>${sales.map((o) => `<tr>
        <td>${esc(o.title)}${o.buyer_company ? `<br><span class="mut">${esc(o.buyer_company)}</span>` : ""}</td><td>${esc(TIERS[o.tier]?.name || o.tier)}</td><td>${date(o.paid_at)}</td><td>${idr(o.artist_share_idr)}</td></tr>`).join("")}</table>`
        : `<p class="mut">No sales yet. Sales show up here the moment a buyer pays.</p>`}</div>
      <div class="card"><b>Payouts</b> <span class="mut" style="font-size:14px">· sent to ${pi.account_number ? `${esc(pi.bank)} ${esc(maskAcct(pi.account_number))}` : "no account yet"} · <a href="/dashboard/profile">change</a></span>
      ${payouts.length ? `<table><tr><th>Date</th><th>Amount</th><th>Reference</th></tr>${payouts.map((p) => `<tr><td>${date(p.paid_at)}</td><td>${idr(p.amount_idr)}</td><td>${esc(p.reference || "")}</td></tr>`).join("")}</table>`
        : `<p class="mut">We pay out your balance every month by bank transfer or e-wallet.</p>`}</div>`;
    }

    res.send(shell(req, "Dashboard", `<h1>Hi, ${esc(u.name)}</h1>${banner}${licences}${music}
      <p class="mut" style="margin-top:30px;font-size:14px"><a href="/dashboard/profile">Profile, password and payout details</a></p>`, { on: "dashboard", wide: true }));
  });

  // ---------- profile + payout details ----------
  const profileForm = (req, msg = "", err = "") => {
    const artist = artistForUser(db, req.user), pi = payoutInfo(artist);
    return shell(req, "Profile", `<h1>Profile</h1>${msg ? `<p class="notice">${esc(msg)}</p>` : ""}${err ? `<p class="err">${esc(err)}</p>` : ""}
    <form class="card" method="post" action="/dashboard/profile">
      <label>Your name<input name="name" required maxlength="100" value="${esc(req.user.name)}"></label>
      <label>Email<input value="${esc(req.user.email)}" disabled></label>
      ${artist ? `<label>Artist or label name (shown on songs and licences)<input name="artist_name" required maxlength="100" value="${esc(artist.name)}"></label>
      <h2 style="margin-bottom:0">Payout details</h2><p class="mut" style="margin-top:4px;font-size:14px">Where we send your earnings. Only Kliva admins can see this.</p>
      <label>Bank or e-wallet<input name="bank" maxlength="60" placeholder="BCA, Mandiri, GoPay, OVO…" value="${esc(pi.bank)}"></label>
      <label>Account or phone number<input name="account_number" maxlength="40" inputmode="numeric" value="${esc(pi.account_number)}"></label>
      <label>Account holder name<input name="account_name" maxlength="100" value="${esc(pi.account_name)}"></label>
      <label>NPWP (optional, for tax)<input name="npwp" maxlength="30" value="${esc(pi.npwp)}"></label>` : ""}
      <button class="btn">Save</button>
    </form>
    <form class="card" method="post" action="/dashboard/password"><b>Change password</b>
      <label>Current password<input name="current" type="password" required autocomplete="current-password"></label>
      <label>New password (8+ characters)<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
      <button class="btn ghost">Change password</button>
    </form>`, { on: "dashboard" });
  };
  app.get("/dashboard/profile", requireUser, (req, res) => res.send(profileForm(req)));
  app.post("/dashboard/profile", requireUser, (req, res) => {
    const name = clean(req.body.name, 100);
    if (!name) return res.status(400).send(profileForm(req, "", "Please enter your name."));
    db.prepare("UPDATE users SET name = ? WHERE id = ?").run(name, req.user.id);
    const artist = artistForUser(db, req.user);
    if (artist) {
      const artistName = clean(req.body.artist_name, 100) || artist.name;
      const pi = { bank: clean(req.body.bank, 60), account_number: clean(req.body.account_number, 40).replace(/[^\d+]/g, ""), account_name: clean(req.body.account_name, 100), npwp: clean(req.body.npwp, 30) };
      db.prepare("UPDATE artists SET name = ?, payout_info = ? WHERE id = ?").run(artistName, JSON.stringify(pi), artist.id);
    }
    req.user = getUser(db, req.user.id);
    res.send(profileForm(req, "Saved."));
  });
  app.post("/dashboard/password", requireUser, (req, res) => {
    const row = userByEmail(db, req.user.email), pw = String(req.body.password || "");
    if (!checkPassword(String(req.body.current || ""), row.password_hash)) return res.status(400).send(profileForm(req, "", "Your current password is wrong."));
    const problem = passwordProblem(pw);
    if (problem) return res.status(400).send(profileForm(req, "", problem));
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(pw), req.user.id);
    endAllSessions(db, req.user.id);
    startSession(db, res, req.user.id, secure);
    res.send(profileForm(req, "Password changed. Other devices were logged out."));
  });

  // ---------- catalog + song pages ----------
  app.get("/catalog", async (req, res) => {
    const all = liveSongs(db);
    const q = clean(req.query.q, 100).toLowerCase(), genre = clean(req.query.genre, 40), mood = clean(req.query.mood, 40), brief = clean(req.query.brief, 500);
    const opts = (k) => [...new Set(all.map((s) => s[k]).filter(Boolean))].sort();
    let songs = all.slice().reverse(), lead = "";
    if (brief) {
      const r = await search(brief, all, deps);
      const byId = new Map(all.map((s) => [s.id, s]));
      songs = r.results.map((x) => byId.get(x.id) && { ...byId.get(x.id), match: x.match, reason: x.reason }).filter(Boolean);
      lead = `<p class="mut">Best fits for “${esc(brief)}” · ${r.engine === "grok" ? "AI search" : "keyword search"}</p>`;
    } else {
      if (genre) songs = songs.filter((s) => s.genre === genre);
      if (mood) songs = songs.filter((s) => s.mood === mood);
      if (q) songs = songs.filter((s) => [s.title, s.artist, s.genre, s.mood, ...s.tags].join(" ").toLowerCase().includes(q));
    }
    const sel = (name, list, cur) => `<select name="${name}"><option value="">Any ${name}</option>${list.map((x) => `<option ${x === cur ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
    res.send(shell(req, "Catalog", `<h1>Find a song</h1>
      <form class="card" method="get" action="/catalog"><label>Describe your content and let AI pick<input name="brief" maxlength="500" placeholder="30 second TikTok ad for a coffee brand, upbeat" value="${esc(brief)}"></label><button class="btn">Find songs</button></form>
      <form class="filters" method="get" action="/catalog"><label>Search<input name="q" placeholder="title, artist, tag" value="${esc(q)}"></label>
        <label>Genre${sel("genre", opts("genre"), genre)}</label><label>Mood${sel("mood", opts("mood"), mood)}</label><button class="btn ghost">Filter</button></form>
      ${lead || `<p class="mut">${songs.length} song${songs.length === 1 ? "" : "s"}${q || genre || mood ? ` · <a href="/catalog">clear filters</a>` : ""}</p>`}
      ${songs.length ? `<div class="grid">${songs.map(songCard).join("")}</div>` : `<p class="mut">Nothing matches yet. Try fewer filters.</p>`}`, { on: "catalog", wide: true }));
  });

  app.get("/songs/:id", (req, res) => {
    const s = getSong(db, req.params.id);
    if (!s || s.status !== "live") return res.status(404).send(notFound("Song"));
    const more = db.prepare(`SELECT s2.*, a.name AS artist FROM songs s1 JOIN songs s2 ON s2.artist_id = s1.artist_id JOIN artists a ON a.id = s2.artist_id
      WHERE s1.id = ? AND s2.id != s1.id AND s2.status = 'live' ORDER BY s2.created_at DESC LIMIT 3`).all(s.id).map(songView);
    res.send(shell(req, `${s.title} by ${s.artist}`, `<h1>${esc(s.title)}</h1>
      <p class="mut">${esc(s.artist)} · ${esc([s.genre, s.mood, s.bpm && `${s.bpm} BPM`].filter(Boolean).join(" · "))}</p>
      <div>${s.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
      ${s.preview ? `<audio controls src="${esc(s.preview)}" style="width:100%;margin-top:16px"></audio>` : ""}
      <div class="card"><b>One licence covers the song and the recording.</b> No extra fees to labels or collecting societies for the uses below.
        ${Object.values(TIERS).map((t) => `<p><b>${esc(t.name)} · ${idr(t.priceIdr)}</b><br><span class="mut">${esc(t.usage)} ${esc(t.term)}.</span></p>`).join("")}
        <a class="btn" href="/checkout/${esc(s.id)}">License this song</a></div>
      ${more.length ? `<h2>More from ${esc(s.artist)}</h2><div class="grid">${more.map(songCard).join("")}</div>` : ""}`, { on: "catalog" }));
  });

  // ---------- admin: payouts ----------
  app.get("/admin/payouts", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const tok = esc(req.query.token);
    const artists = db.prepare("SELECT * FROM artists ORDER BY name").all().map((a) => ({ ...a, m: artistMoney(db, a.id), pi: payoutInfo(a) })).filter((a) => a.m.earned > 0);
    res.send(page("Payouts", `<p><a href="/admin?token=${tok}">← Review queue</a></p><h1>Artist payouts</h1>
      <p class="mut">Send the transfer from the bank first, then record it here. The artist gets an email.</p>
      ${artists.map((a) => `<div class="card"><b>${esc(a.name)}</b> &lt;${esc(a.email)}&gt;<br>
        <span class="mut">Earned ${idr(a.m.earned)} · paid ${idr(a.m.paid)} · </span><b class="ok">owed ${idr(a.m.balance)}</b><br>
        <span class="mut">${a.pi.account_number ? `${esc(a.pi.bank)} ${esc(a.pi.account_number)} a.n. ${esc(a.pi.account_name)}${a.pi.npwp ? ` · NPWP ${esc(a.pi.npwp)}` : ""}` : "No payout details yet"}</span>
        ${a.m.balance > 0 ? `<form method="post" action="/admin/payouts?token=${tok}" class="row"><input type="hidden" name="artist_id" value="${esc(a.id)}">
          <input name="amount" type="number" min="1" max="${a.m.balance}" value="${a.m.balance}" style="max-width:180px"><input name="reference" placeholder="Transfer reference" style="max-width:220px"><button class="btn">Record payout</button></form>` : ""}</div>`).join("")
        || `<p class="mut">No artist has earnings yet.</p>`}`));
  });
  app.post("/admin/payouts", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const a = db.prepare("SELECT * FROM artists WHERE id = ?").get(clean(req.body.artist_id, 40));
    const amount = Math.round(Number(req.body.amount));
    if (a && amount > 0 && amount <= artistMoney(db, a.id).balance) {
      const p = { id: newId("pay"), amount_idr: amount, reference: clean(req.body.reference, 100) || null };
      db.prepare("INSERT INTO payouts (id, artist_id, amount_idr, reference) VALUES (?, ?, ?, ?)").run(p.id, a.id, p.amount_idr, p.reference);
      sendEmail(mails.payout(a, p), deps);
    }
    res.redirect(303, `/admin/payouts?token=${encodeURIComponent(req.query.token)}`);
  });
}

const maskAcct = (n) => String(n).length > 4 ? "•••• " + String(n).slice(-4) : String(n);
