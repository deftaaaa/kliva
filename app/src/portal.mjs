// Everything that needs an account: sign up / log in, the dashboard (licences for buyers, songs,
// sales and payouts for artists), profile and payout details, the public catalog, song pages,
// and the admin payouts page.
import { config, TIERS } from "./config.mjs";
import { newId, songView, liveSongs, getSong } from "./db.mjs";
import { page, notFound, esc, idr, requestContext } from "./views.mjs";
import { track } from "./analytics.mjs";
import { search } from "./search.mjs";
import {
  createUser, userByEmail, getUser, login, startSession, endSession, endAllSessions, loadUser, requireUser, safeNext,
  passwordProblem, makeToken, useToken, claimByEmail, tooManyTries, resetTries, hashPassword, checkPassword, isAdmin,
} from "./auth.mjs";
import { sendEmail, mails, emailEnabled } from "./mailer.mjs";
import { checkImage } from "./uploads.mjs";
import { avatar, parseLinks } from "./music.mjs";
import { notify } from "./notify.mjs";
import { unreadCount, heldForArtist, dashboardCustom } from "./custom.mjs";
import { artistTaskCount, ratingSummary } from "./trust.mjs";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const date = (s) => s ? new Date(s.replace(" ", "T") + (s.includes("Z") ? "" : "Z")).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";

// A page with the account nav. wide=true for grids.
export const shell = (_req, title, body, opts = {}) => page(title, body, opts);

export const artistForUser = (db, user) => user ? db.prepare("SELECT * FROM artists WHERE user_id = ? ORDER BY created_at LIMIT 1").get(user.id) : null;

export function artistMoney(db, artistId) {
  // Custom orders count only once released (buyer accepted); until then they are "held".
  const { earned, sales } = db.prepare(`SELECT COALESCE(SUM(o.artist_share_idr),0) AS earned, COUNT(*) AS sales FROM orders o
    JOIN songs s ON s.id = o.song_id WHERE s.artist_id = ? AND o.status = 'paid' AND (o.kind = 'fixed' OR o.released_at IS NOT NULL)`).get(artistId);
  const { paid } = db.prepare("SELECT COALESCE(SUM(amount_idr),0) AS paid FROM payouts WHERE artist_id = ?").get(artistId);
  return { earned, sales, paid, balance: earned - paid, held: heldForArtist(db, artistId).held };
}

const payoutInfo = (a) => { try { return JSON.parse(a?.payout_info || "{}"); } catch { return {}; } };

export function mountPortal(app, db, deps = {}, upload) {
  const secure = config.baseUrl.startsWith("https://");
  app.use(loadUser(db));
  app.use((req, _res, next) => requestContext.run({ user: req.user, unread: req.user ? unreadCount(db, req.user) : 0 }, next));

  const sendVerify = (u) => sendEmail(mails.verify(u, makeToken(db, u.id, "verify")), deps);

  // ---------- sign up / log in ----------
  const authPage = (req, kind, err = "", v = {}) => {
    const next = esc(safeNext(v.next || req.query.next, ""));
    const signup = kind === "signup";
    return shell(req, signup ? "Create your account" : "Log in", `
    <span class="eyebrow">Account</span><h1>${signup ? "Create your Kliva account" : "Log in to Kliva"}</h1>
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
    track(db, req, "signup", { refId: u.id });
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
  app.post("/verify-email/resend", requireUser, async (req, res) => {
    if (req.user.email_verified_at) return res.redirect(303, "/dashboard");
    const r = await sendVerify(req.user);
    res.redirect(303, r?.sent ? "/dashboard?sent=1" : "/dashboard?sent=0");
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
      WHERE o.user_id = ? AND o.status IN ('paid','pending','refunded') AND (o.kind = 'fixed' OR l.id IS NOT NULL) ORDER BY o.created_at DESC`).all(u.id);

    const banner = req.query.verified ? `<p class="notice">Email confirmed. Anything you bought or uploaded with ${esc(u.email)} is now in your dashboard.</p>`
      : !u.email_verified_at ? (!emailEnabled()
        ? `<div class="notice">Please confirm your email (<b>${esc(u.email)}</b>). Email sending isn't switched on yet, so the link can't reach you. We'll send it as soon as it is.</div>`
        : req.query.sent === "0"
        ? `<div class="notice err">We couldn't send the link to <b>${esc(u.email)}</b> just now. Try again in a minute. <form method="post" action="/verify-email/resend"><button>Send it again</button></form></div>`
        : `<div class="notice">Please confirm your email: we sent a link to <b>${esc(u.email)}</b>. ${req.query.sent ? "Sent again. Check your spam folder too." : `<form method="post" action="/verify-email/resend"><button>Send it again</button></form>`}</div>`) : "";

    const licences = `<h2>Your licences</h2>${orders.length ? `<div class="card"><table><tr><th>Song</th><th>Plan</th><th>Date</th><th></th></tr>
      ${orders.map((o) => `<tr><td>“${esc(o.title)}”<br><span class="mut">${esc(o.artist)}${o.project ? ` · ${esc(o.project)}` : ""}</span></td>
        <td>${esc(TIERS[o.tier]?.name || o.tier)}<br><span class="mut">${idr(o.amount_idr)}</span></td><td>${date(o.paid_at || o.created_at)}</td>
        <td>${o.status === "refunded" ? `<a href="/order/${esc(o.id)}/help"><span class="pill expired">refunded</span></a>` : o.lic_id ? `<a href="/licences/${esc(o.lic_id)}.pdf">PDF</a> · <a href="/verify/${esc(o.lic_id)}">Verify</a><br><span style="font-size:13px"><a href="/order/${esc(o.id)}/invoice">Invoice</a> · <a href="/order/${esc(o.id)}/youtube">YouTube</a> · <a href="/order/${esc(o.id)}/help">Help</a></span>` : `<a href="/order/${esc(o.id)}"><span class="pill pending">waiting for payment</span></a>`}</td></tr>`).join("")}
      </table></div>` : `<div class="card"><p class="mut" style="margin:0">No licences yet. Find a song for your next post or ad.</p><a class="btn" href="/catalog">Browse the catalog</a></div>`}`;

    let music;
    if (!artist) {
      music = `<h2>Sell your music</h2><div class="card"><p style="margin:0">Make music? List your songs on Kliva and earn ${config.artistShare * 100}% of every licence for your first 12 months.</p><a class="btn" href="/artist">Upload your first song</a></div>`;
    } else {
      const m = artistMoney(db, artist.id);
      const songs = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM orders o WHERE o.song_id = s.id AND o.status = 'paid') AS sales,
        (SELECT COALESCE(SUM(o.artist_share_idr),0) FROM orders o WHERE o.song_id = s.id AND o.status = 'paid' AND (o.kind = 'fixed' OR o.released_at IS NOT NULL)) AS earned
        FROM songs s WHERE s.artist_id = ? ORDER BY s.created_at DESC`).all(artist.id);
      const sales = db.prepare(`SELECT o.tier, o.artist_share_idr, o.paid_at, o.buyer_company, o.kind, o.released_at, s.title FROM orders o JOIN songs s ON s.id = o.song_id
        WHERE s.artist_id = ? AND o.status = 'paid' ORDER BY o.paid_at DESC LIMIT 20`).all(artist.id);
      const payouts = db.prepare("SELECT * FROM payouts WHERE artist_id = ? ORDER BY paid_at DESC LIMIT 20").all(artist.id);
      const pi = payoutInfo(artist), tasks = artistTaskCount(db, artist.id), rs = ratingSummary(db, artist.id);
      music = `<h2>Your music · ${esc(artist.name)}${artist.verified ? " ✓" : ""}</h2><p class="mut" style="margin-top:-6px;font-size:14px"><a href="/artists/${esc(artist.id)}">View your public artist page</a> · <a href="/dashboard/profile">Edit photo and bio</a></p>
      <div class="row" style="margin-top:4px"><a class="btn ghost sm" style="margin:0" href="/dashboard/stats">Song stats: plays, saves, licences</a><a class="btn ghost sm" style="margin:0" href="/dashboard/trends">What buyers are looking for</a></div>
      <div class="stats">
        <div class="stat"><b>${songs.filter((s) => s.status === "live").length}</b><span>songs live</span></div>
        <div class="stat"><b>${m.sales}</b><span>licences sold</span></div>
        <div class="stat"><b>${idr(m.earned)}</b><span>earned</span></div>
        <div class="stat"><b class="ok">${idr(m.balance)}</b><span>to be paid out</span></div>
        ${rs.n ? `<a class="stat" href="/artists/${esc(artist.id)}#reviews"><b>★ ${rs.avg.toFixed(1)}</b><span>${rs.n} review${rs.n > 1 ? "s" : ""}</span></a>` : ""}
        ${m.held ? `<div class="stat"><b>${idr(m.held)}</b><span>held until buyers accept custom work</span></div>` : ""}
      </div>
      ${tasks ? `<p class="notice"><b>${tasks}</b> buyer${tasks > 1 ? "s" : ""} need you in Content ID (allowlist a channel or release a claim). <a href="/dashboard/content-id">Open</a></p>` : ""}
      ${pi.account_number ? "" : `<p class="notice">Add your bank or e-wallet details so we can pay you. <a href="/dashboard/profile">Add payout details</a></p>`}
      <div class="card"><div class="row" style="justify-content:space-between"><b>Songs</b><a href="/artist">+ Upload a song</a></div>
      ${songs.length ? `<table><tr><th>Title</th><th>Status</th><th>Sales</th><th>Earned</th></tr>${songs.map((s) => `<tr>
        <td>${s.status === "live" ? `<a href="/songs/${esc(s.id)}">${esc(s.title)}</a>` : esc(s.title)}<br><span class="mut">${esc([s.genre, s.mood, s.bpm && `${s.bpm} BPM`].filter(Boolean).join(" · "))}</span></td>
        <td><span class="pill ${esc(s.status)}">${s.status === "pending" ? "in review" : esc(s.status)}</span>${s.review_note ? `<br><span class="mut" style="font-size:13px">${esc(s.review_note)}</span>` : ""}</td>
        <td>${s.sales}</td><td>${idr(s.earned)}</td></tr>`).join("")}</table>` : `<p class="mut">No songs yet.</p>`}</div>
      <div class="card"><b>Recent sales</b>${sales.length ? `<table><tr><th>Song</th><th>Plan</th><th>Date</th><th>Your share</th></tr>${sales.map((o) => `<tr>
        <td>${esc(o.title)}${o.buyer_company ? `<br><span class="mut">${esc(o.buyer_company)}</span>` : ""}</td><td>${o.kind === "custom" ? "Custom · " : ""}${esc(TIERS[o.tier]?.name || o.tier)}</td><td>${date(o.paid_at)}</td><td>${idr(o.artist_share_idr)}${o.kind === "custom" && !o.released_at ? ` <span class="pill pending">held</span>` : ""}</td></tr>`).join("")}</table>`
        : `<p class="mut">No sales yet. Sales show up here the moment a buyer pays.</p>`}</div>
      <div class="card"><b>Payouts</b> <span class="mut" style="font-size:14px">· sent to ${pi.account_number ? `${esc(pi.bank)} ${esc(maskAcct(pi.account_number))}` : "no account yet"} · <a href="/dashboard/profile">change</a></span>
      ${payouts.length ? `<table><tr><th>Date</th><th>Amount</th><th>Reference</th></tr>${payouts.map((p) => `<tr><td>${date(p.paid_at)}</td><td>${idr(p.amount_idr)}</td><td>${esc(p.reference || "")}</td></tr>`).join("")}</table>`
        : `<p class="mut">We pay out your balance every month by bank transfer or e-wallet.</p>`}</div>`;
    }

    res.send(shell(req, "Dashboard", `<span class="eyebrow">Dashboard</span><h1>Hi, ${esc(u.name)}</h1>${banner}${dashboardCustom(db, u, artist)}${licences}${music}
      <p class="mut" style="margin-top:30px;font-size:14px"><a href="/dashboard/profile">Profile, password and payout details</a> · <a href="/dashboard/billing">Billing, NPWP and YouTube channel</a> · <a href="/dashboard/notifications">Notifications and WhatsApp</a> · <a href="/collections">Saved songs</a>${artist ? ` · <a href="/dashboard/content-id">Content ID and claims</a>` : ""}</p>`, { on: "dashboard", wide: true }));
  });

  // ---------- profile + payout details ----------
  const profileForm = (req, msg = "", err = "") => {
    const artist = artistForUser(db, req.user), pi = payoutInfo(artist);
    return shell(req, "Profile", `<span class="eyebrow">Dashboard</span><h1>Profile</h1>${msg ? `<p class="notice">${esc(msg)}</p>` : ""}${err ? `<p class="err">${esc(err)}</p>` : ""}
    <form class="card" method="post" action="/dashboard/profile" enctype="multipart/form-data">
      <label>Your name<input name="name" required maxlength="100" value="${esc(req.user.name)}"></label>
      <label>Email<input value="${esc(req.user.email)}" disabled></label>
      ${artist ? `<h2 style="margin-bottom:0">Artist profile</h2><p class="mut" style="font-size:14px;margin-top:4px">Public at <a href="/artists/${esc(artist.id)}">your artist page</a> once a song is live.</p>
      <div class="row" style="margin-top:12px">${avatar({ id: artist.id, name: artist.name, photo: artist.photo_file && `/media/${artist.photo_file}` }, 72)}<label style="flex:1;margin:0">Photo (square JPG, PNG or WebP, max 5 MB)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label></div>
      <label>Artist or label name (shown on songs and licences)<input name="artist_name" required maxlength="100" value="${esc(artist.name)}"></label>
      <label>City<input name="location" maxlength="60" placeholder="Bandung, Indonesia" value="${esc(artist.location)}"></label>
      <label>Bio<textarea name="bio" maxlength="800" rows="4" placeholder="Who you are, what you make, who you've worked with">${esc(artist.bio)}</textarea></label>
      ${[["spotify", "Spotify"], ["instagram", "Instagram"], ["youtube", "YouTube"], ["tiktok", "TikTok"], ["website", "Website"]].map(([k, t]) => `<label>${t} link<input name="link_${k}" type="url" maxlength="200" placeholder="https://" value="${esc(parseLinks(artist)[k])}"></label>`).join("")}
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
  app.post("/dashboard/profile", requireUser, (req, res, next) => upload.single("photo")(req, res, (e) => e ? res.status(400).send(profileForm(req, "", e.message)) : next()), (req, res) => {
    const name = clean(req.body.name, 100);
    const imgErr = checkImage(req.file);
    if (imgErr) return res.status(400).send(profileForm(req, "", imgErr));
    if (!name) return res.status(400).send(profileForm(req, "", "Please enter your name."));
    db.prepare("UPDATE users SET name = ? WHERE id = ?").run(name, req.user.id);
    const artist = artistForUser(db, req.user);
    if (artist) {
      const artistName = clean(req.body.artist_name, 100) || artist.name;
      const pi = { bank: clean(req.body.bank, 60), account_number: clean(req.body.account_number, 40).replace(/[^\d+]/g, ""), account_name: clean(req.body.account_name, 100), npwp: clean(req.body.npwp, 30) };
      const links = Object.fromEntries(["spotify", "instagram", "youtube", "tiktok", "website"].map((k) => [k, clean(req.body[`link_${k}`], 200)]).filter(([, u]) => /^https:\/\/[^\s"<>]+$/.test(u)));
      db.prepare("UPDATE artists SET name = ?, payout_info = ?, location = ?, bio = ?, links = ?, photo_file = COALESCE(?, photo_file) WHERE id = ?")
        .run(artistName, JSON.stringify(pi), clean(req.body.location, 60) || null, clean(req.body.bio, 800) || null, JSON.stringify(links), req.file?.filename || null, artist.id);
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
      notify(db, { userId: a.user_id, email: a.email, kind: "payout", url: "/dashboard",
        title: `We sent you ${idr(p.amount_idr)}`, text: p.reference ? `Transfer reference ${p.reference}.` : "It should reach your account within 1 working day.",
        wa: `Kliva sudah mentransfer ${idr(p.amount_idr)} ke rekeningmu.${p.reference ? ` Referensi: ${p.reference}.` : ""} Detail di dashboard:`,
        mail: mails.payout(a, p) }, deps).catch((e) => console.error("payout notify failed:", e.message));
    }
    res.redirect(303, `/admin/payouts?token=${encodeURIComponent(req.query.token)}`);
  });
}

const maskAcct = (n) => String(n).length > 4 ? "•••• " + String(n).slice(-4) : String(n);
