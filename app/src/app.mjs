import express from "express";
import path from "node:path";
import { mkdirSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { config, TIERS } from "./config.mjs";
import { newId, getSong, liveSongs } from "./db.mjs";
import { search } from "./search.mjs";
import { mountPortal, shell, artistForUser } from "./portal.mjs";
import { mountMusic } from "./music.mjs";
import { mountAgreement, AGREEMENT_PATH, AGREEMENT_VERSION } from "./agreement.mjs";
import { makeUpload, checkImage } from "./uploads.mjs";
import { isAdmin } from "./auth.mjs";
import { sendEmail, mails, emailTransport } from "./mailer.mjs";
import { createPayment, providerName, midtransSignatureOk, midtransStatus } from "./payments.mjs";
import { issueLicence, checkLicence, licencePdf, signingKeys } from "./licence.mjs";
import { page, notFound, esc, idr } from "./views.mjs";
import { mountCustom } from "./custom.mjs";
import { mountLegal } from "./legal.mjs";
import { mountSeo, decorateLanding, NOINDEX, OG_IMAGE } from "./seo.mjs";
import { initAnalytics, clientEventHandler, track, trackForOrder } from "./analytics.mjs";
import { initMonitoring, reportError, clientErrorHandler } from "./monitoring.mjs";
import { mountOps } from "./ops.mjs";
import { CLIENT_JS } from "./client-script.mjs";
import { readFileSync } from "node:fs";
import { notify } from "./notify.mjs";
import { mountInbox } from "./inbox.mjs";
import { mountFavorites } from "./favorites.mjs";
import { mountPwa } from "./pwa.mjs";
import { mountStats, visitorId, logSearch } from "./stats.mjs";
import { mountTrust, onLicenceIssued, orderTrustLinks, normalizeChannel } from "./trust.mjs";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);

export function createApp(db, deps = {}) {
  const app = express();
  const uploadDir = path.join(config.dataDir, "uploads");
  mkdirSync(uploadDir, { recursive: true });
  const upload = makeUpload(uploadDir);

  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Fly's proxy: real client IP and https scheme
  initMonitoring(db, deps);
  initAnalytics(db);
  app.use(express.json({ limit: "100kb" }));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));
  app.use(visitorId); // anonymous id so stats count each person once per day; also the funnel analytics visitor
  app.use((req, res, next) => { if (NOINDEX.test(req.path)) res.set("X-Robots-Tag", "noindex"); next(); });
  app.get("/k.js", (_req, res) => res.type("application/javascript").set("Cache-Control", "public, max-age=3600").send(CLIENT_JS));
  app.get(OG_IMAGE, (_req, res) => res.sendFile(path.resolve(path.dirname(config.websiteFile), "og.png"), { maxAge: "7d" }));
  app.post("/api/e", clientEventHandler(db));
  app.post("/api/client-errors", clientErrorHandler);
  mountSeo(app, db);
  app.use("/media", express.static(uploadDir, { fallthrough: false, maxAge: "1d", setHeaders: (r) => r.set("X-Content-Type-Options", "nosniff") }));
  mountPortal(app, db, deps, upload);
  mountInbox(app, db, deps); // notifications inbox + settings, push subscriptions
  mountFavorites(app, db, deps); // saved songs, collections, similar songs
  mountPwa(app); // manifest, service worker, icons, offline page
  mountMusic(app, db, deps); // accounts, dashboard, catalog (sets req.user)
  mountStats(app, db, { artistForUser }); // creator stats + demand insights
  mountAgreement(app);
  const custom = mountCustom(app, db, deps); // chat + custom requests (/requests)
  app.locals.custom = custom;
  mountTrust(app, db, deps); // reviews, help + refunds, invoices, YouTube allowlist

  // ---------- website + API ----------
  // Landing page with SEO tags and /k.js added; read once per process.
  let landing = null;
  app.get("/", (_req, res) => {
    if (!existsSync(config.websiteFile)) return res.redirect("/artist");
    landing ??= decorateLanding(readFileSync(config.websiteFile, "utf8"));
    res.type("html").send(landing);
  });
  app.get("/api/health", (_req, res) => {
    try { db.prepare("SELECT 1").get(); } catch (e) { reportError(e, { path: "/api/health" }); return res.status(503).json({ ok: false, db: "down" }); }
    res.json({ ok: true, search: config.xaiKey ? "grok" : "keyword", payments: providerName() });
  });
  app.get("/api/songs", (_req, res) => res.json({ songs: liveSongs(db) }));
  app.post("/api/search", async (req, res) => {
    const brief = clean(req.body?.brief, 500);
    if (!brief) return res.status(400).json({ error: "Describe what you need music for." });
    const r = await search(brief, liveSongs(db), deps);
    logSearch(db, req, { source: "brief", query: brief, results: r.results });
    res.json(r);
  });
  app.get("/licence-public-key.pem", (_req, res) => res.type("text/plain").send(signingKeys().publicPem));

  // ---------- artist upload ----------
  const artistForm = (req, err = "", v = {}) => shell(req, "List your songs", `
    <span class="eyebrow">For artists and labels</span><h1>List your song on Kliva</h1>
    <p class="mut">Non-exclusive. You keep your rights. Early partners get ${config.artistShare * 100}% of every licence for 12 months. We review every song before it goes live.</p>
    ${err ? `<p class="err">${esc(err)}</p>` : ""}
    <form class="card" method="post" action="/artist" enctype="multipart/form-data">
      <label>Artist or label name<input name="artist" required maxlength="100" value="${esc(v.artist ?? artistForUser(db, req.user)?.name ?? "")}"></label>
      <p class="mut" style="font-size:14px;margin:6px 0 0">Signed in as ${esc(req.user.email)}. Payouts and updates go here.</p>
      <label>Song title<input name="title" required maxlength="120" value="${esc(v.title)}"></label>
      <label>Genre<input name="genre" maxlength="40" placeholder="Pop, Indie, Funk…" value="${esc(v.genre)}"></label>
      <label>Mood<input name="mood" maxlength="40" placeholder="Upbeat, Calm, Warm…" value="${esc(v.mood)}"></label>
      <label>BPM<input name="bpm" type="number" min="30" max="250" value="${esc(v.bpm)}"></label>
      <label>Tags, comma separated (what is it good for?)<input name="tags" maxlength="300" placeholder="coffee, morning, travel vlog" value="${esc(v.tags)}"></label>
      <label>Audio file (MP3 or WAV, max 40 MB)<input name="audio" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav" required></label>
      <label>Cover art (square JPG, PNG or WebP, max 5 MB, optional)<input name="cover" type="file" accept="image/jpeg,image/png,image/webp"></label>
      <h2 style="margin-bottom:0">Credits</h2><p class="mut" style="font-size:14px;margin-top:4px">Shown on the song page and the licence. Leave blank if it's you.</p>
      <label>Performed by<input name="performer" maxlength="120" placeholder="e.g. Nadia feat. Raka" value="${esc(v.performer)}"></label>
      <label>Written by (composer / lyricist)<input name="composer" maxlength="160" value="${esc(v.composer)}"></label>
      <label>Produced by<input name="producer" maxlength="120" value="${esc(v.producer)}"></label>
      <label>Release year<input name="release_year" type="number" min="1950" max="2100" value="${esc(v.release_year)}"></label>
      <label>About this song (optional)<textarea name="description" maxlength="500" rows="3" placeholder="The story, the vibe, what it works well for">${esc(v.description)}</textarea></label>
      <label>Is this song registered with YouTube Content ID (for example through your distributor)?<select name="content_id"><option value="0">No / not sure</option><option value="1" ${v.content_id === "1" ? "selected" : ""}>Yes</option></select></label>
      <label>If yes, which distributor? (optional)<input name="cid_provider" maxlength="60" placeholder="DistroKid, CD Baby, TuneCore…" value="${esc(v.cid_provider)}"></label>
      <p class="mut" style="font-size:13px;margin:4px 0 0">Buyers pay to use your song without claims. If it's in Content ID you'll allowlist their channels from your dashboard.</p>
      <label class="chk"><input type="checkbox" name="owns_composition" value="1" required> I own or control the composition (songwriting) rights.</label>
      <label class="chk"><input type="checkbox" name="owns_master" value="1" required> I own or control the master recording rights.</label>
      <label class="chk"><input type="checkbox" name="agree" value="1" required> I let Kliva license this song non-exclusively on my behalf.</label>
      <button class="btn" type="submit">Submit for review</button>
    </form>`);
  // Uploading needs an account, so artists can follow review status, sales and payouts.
  const needLogin = (req, res, next) => req.user ? next() : res.redirect(303, `/signup?next=${encodeURIComponent("/artist")}`);
  app.get("/artist", needLogin, (req, res) => res.send(artistForm(req)));
  app.post("/artist", needLogin, (req, res, next) => upload.fields([{ name: "audio", maxCount: 1 }, { name: "cover", maxCount: 1 }])(req, res, (e) => e ? res.status(400).send(artistForm(req, e.message, req.body || {})) : next()), (req, res) => {
    const b = req.body;
    req.file = req.files?.audio?.[0]; const coverFile = req.files?.cover?.[0];
    const v = { performer: clean(b.performer, 120), composer: clean(b.composer, 160), producer: clean(b.producer, 120), release_year: clean(b.release_year, 4), description: clean(b.description, 500),
      artist: clean(b.artist, 100), email: req.user.email, title: clean(b.title, 120), genre: clean(b.genre, 40), mood: clean(b.mood, 40), bpm: clean(b.bpm, 3), tags: clean(b.tags, 300), content_id: b.content_id === "1" ? "1" : "0", cid_provider: clean(b.cid_provider, 60) };
    const err = !v.artist || !v.title ? "Artist name and song title are required."
      : !EMAIL.test(v.email) ? "Please enter a valid email."
      : !req.file ? "Please attach an MP3 or WAV file."
      : !(b.owns_composition && b.owns_master && b.agree) ? "Please confirm you control both rights." : checkImage(coverFile);
    if (err) return res.status(400).send(artistForm(req, err, v));
    let artist = artistForUser(db, req.user);
    if (!artist) {
      const old = db.prepare("SELECT * FROM artists WHERE email = ?").get(v.email);
      if (old && !req.user.email_verified_at) return res.status(400).send(artistForm(req, "This email already has songs on Kliva. Confirm your email first (check your inbox, or resend from your dashboard) to connect them.", v));
      if (old) { db.prepare("UPDATE artists SET user_id = ? WHERE id = ?").run(req.user.id, old.id); artist = old; }
      else { const id = newId("art"); db.prepare("INSERT INTO artists (id, name, email, user_id) VALUES (?, ?, ?, ?)").run(id, v.artist, v.email, req.user.id); artist = { id }; }
    }
    const id = newId("song");
    const tags = v.tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 12);
    const bpm = Number(v.bpm) >= 30 && Number(v.bpm) <= 250 ? Math.round(Number(v.bpm)) : null;
    const year = Number(v.release_year) >= 1950 && Number(v.release_year) <= 2100 ? Number(v.release_year) : null;
    db.prepare(`INSERT INTO songs (id, artist_id, title, genre, mood, bpm, tags, audio_file, owns_composition, owns_master, status, cover_file, performer, composer, producer, release_year, description, content_id, cid_provider)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, artist.id, v.title, v.genre || null, v.mood || null, bpm, JSON.stringify(tags), req.file.filename,
      coverFile?.filename || null, v.performer || v.artist, v.composer || v.artist, v.producer || null, year, v.description || null, Number(v.content_id), v.content_id === "1" ? v.cid_provider || null : null);
    res.status(201).send(shell(req, "Thanks", `<h1>Thanks, “${esc(v.title)}” is in review.</h1>
      <p class="mut">We'll email ${esc(v.email)} when it goes live in search. Reference: <code>${id}</code></p>
      <a class="btn" href="/dashboard">Go to your dashboard</a> <a class="btn ghost" href="/artist">Add another song</a>`));
  });

  // ---------- checkout ----------
  const checkoutForm = (song, err = "", v = {}) => page(`License ${song.title}`, `
    <span class="eyebrow">Checkout</span><h1>License “${esc(song.title)}”</h1>
    <p class="mut">by ${esc(song.artist)} · ${esc(song.genre || "")}${song.bpm ? ` · ${song.bpm} BPM` : ""}. One licence covers the composition and the recording.</p>
    ${song.preview ? `<audio controls src="${esc(song.preview)}" style="width:100%"></audio>` : ""}
    ${err ? `<p class="err">${esc(err)}</p>` : ""}
    <form class="card" method="post" action="/checkout/${esc(song.id)}">
      ${Object.entries(TIERS).map(([k, t], i) => `<label class="tier"><input type="radio" name="tier" value="${k}" ${(v.tier ? v.tier === k : i === 0) ? "checked" : ""}>
        <b>${esc(t.name)} · ${idr(t.priceIdr)}</b><br><span class="mut">${esc(t.usage)} ${esc(t.term)}.</span></label>`).join("")}
      <label>Your name<input name="name" required maxlength="100" value="${esc(v.name)}"></label>
      <label>Email (we send the licence here)<input name="email" type="email" required value="${esc(v.email)}"></label>
      <label>Company or brand (optional, shown on the licence)<input name="company" maxlength="120" value="${esc(v.company)}"></label>
      <label>Project (optional)<input name="project" maxlength="200" placeholder="e.g. Ramadan TikTok campaign" value="${esc(v.project)}"></label>
      <label>YouTube channel to allowlist (optional)<input name="channel" maxlength="200" placeholder="https://www.youtube.com/@yourbrand" value="${esc(v.channel)}"></label>
      <p class="mut" style="font-size:13px;margin:4px 0 0">So your video isn't hit by a Content ID claim. You can add more channels after paying.</p>
      <label class="chk"><input type="checkbox" name="agree" value="1" required ${v.agree ? "checked" : ""}> I agree to the <a href="${AGREEMENT_PATH}" target="_blank">Kliva Licence Agreement v${AGREEMENT_VERSION}</a> (Perjanjian Lisensi), the <a href="/syarat" target="_blank">Terms</a> and the <a href="/refund" target="_blank">Refund policy</a>.</label>
      <p class="mut" style="font-size:13px">Prices in IDR. The agreement is in Indonesian; the Indonesian text is the binding one.</p>
      <button class="btn" type="submit">Continue to payment</button>
      <p class="mut" style="font-size:13px">Payment by ${providerName() === "midtrans" ? "Midtrans (QRIS, GoPay, virtual account)" : "test mode, no real money"}.</p>
    </form>`);
  app.get("/checkout/:songId", (req, res) => {
    const song = getSong(db, req.params.songId);
    if (!song || song.status !== "live") return res.status(404).send(notFound("Song"));
    const bill = req.user ? (() => { try { return JSON.parse(db.prepare("SELECT billing FROM users WHERE id = ?").get(req.user.id)?.billing || "{}"); } catch { return {}; } })() : {};
    track(db, req, "checkout_view", { refId: song.id, props: { tier: req.query.tier || null } });
    res.send(checkoutForm(song, "", req.user ? { name: req.user.name, email: req.user.email, company: bill.company, channel: bill.channel, tier: TIERS[req.query.tier] ? req.query.tier : "" } : { tier: TIERS[req.query.tier] ? req.query.tier : "" }));
  });
  app.post("/checkout/:songId", async (req, res) => {
    const song = getSong(db, req.params.songId);
    if (!song || song.status !== "live") return res.status(404).send(notFound("Song"));
    const v = { tier: clean(req.body.tier, 20), name: clean(req.body.name, 100), email: clean(req.body.email, 200).toLowerCase(), company: clean(req.body.company, 120), project: clean(req.body.project, 200), channel: clean(req.body.channel, 200) };
    const tier = TIERS[v.tier];
    const channel = v.channel ? normalizeChannel(v.channel) : null;
    v.agree = req.body.agree === "1";
    const err = !tier ? "Pick a plan." : !v.name ? "Your name is required." : !EMAIL.test(v.email) ? "Please enter a valid email." : !v.agree ? "Please agree to the licence agreement."
      : v.channel && !channel ? "Paste a YouTube channel link like https://www.youtube.com/@name, or leave it empty." : "";
    if (err) return res.status(400).send(checkoutForm(song, err, v));
    const order = { id: newId("ord"), amount_idr: tier.priceIdr, buyer_name: v.name, buyer_email: v.email };
    db.prepare(`INSERT INTO orders (id, song_id, tier, amount_idr, artist_share_idr, buyer_name, buyer_email, buyer_company, project, provider, user_id, yt_channel)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(order.id, song.id, v.tier, tier.priceIdr, Math.floor(tier.priceIdr * Math.round(config.artistShare * 100) / 100),
      v.name, v.email, v.company || null, v.project || null, providerName(), req.user?.id || null, channel);
    track(db, req, "order_created", { refId: order.id, props: { song: song.id, tier: v.tier, amount: tier.priceIdr } });
    try {
      const { redirectUrl, ref } = await createPayment(order, song, deps);
      if (ref) db.prepare("UPDATE orders SET provider_ref = ? WHERE id = ?").run(ref, order.id);
      res.redirect(303, redirectUrl);
    } catch (e) {
      reportError(e, { path: `checkout ${song.id}` });
      db.prepare("UPDATE orders SET status = 'failed' WHERE id = ?").run(order.id);
      res.status(502).send(checkoutForm(song, "We couldn't start the payment. Please try again in a minute.", v));
    }
  });

  const markPaid = (orderId) => {
    const { changes } = db.prepare("UPDATE orders SET status = 'paid', paid_at = datetime('now') WHERE id = ? AND status = 'pending'").run(orderId);
    // Custom orders: the money is held and the licence waits for the buyer to accept the delivery.
    if (db.prepare("SELECT kind FROM orders WHERE id = ?").get(orderId)?.kind === "custom") { if (changes) custom.onPaid(orderId); return null; }
    const lic = issueLicence(db, orderId);
    if (changes) {
      const o = db.prepare("SELECT song_id, tier, amount_idr FROM orders WHERE id = ?").get(orderId);
      trackForOrder(db, "paid", orderId, { song: o?.song_id, tier: o?.tier, amount: o?.amount_idr });
      onLicenceIssued(db, orderId, deps);
      notifyPaid(orderId, lic).catch((e) => reportError(e, { path: "notifyPaid" }));
    }
    return lic;
  };
  // Licence PDF to the buyer, "you made a sale" to the artist. Runs after the response; never blocks payment.
  const notifyPaid = async (orderId, lic) => {
    const o = db.prepare(`SELECT o.*, s.title, s.artist_id FROM orders o JOIN songs s ON s.id = o.song_id WHERE o.id = ?`).get(orderId);
    const tierName = TIERS[o.tier]?.name || o.tier;
    await notify(db, { userId: o.user_id, email: o.buyer_email, kind: "licence", url: `/order/${o.id}`,
      title: `Your licence for "${o.title}" is ready`, text: `${tierName} plan · licence ${lic.id}. Download the PDF any time.`,
      wa: `Lisensi "${o.title}" (${tierName}) sudah terbit. Nomor lisensi ${lic.id}. Unduh PDF-nya di sini:`,
      mail: mails.licence(o, lic, await licencePdf(lic)) }, deps);
    const a = db.prepare("SELECT * FROM artists WHERE id = ?").get(o.artist_id);
    if (a && !a.email.endsWith(".invalid")) await notify(db, { userId: a.user_id, email: a.email, kind: "sale", url: "/dashboard",
      title: `You made a sale: "${o.title}"`, text: `${tierName} plan · your share ${idr(o.artist_share_idr)}.`,
      wa: `Lagu "${o.title}" baru saja dilisensikan (${tierName}). Bagianmu: ${idr(o.artist_share_idr)}. Lihat pendapatanmu:`,
      mail: mails.sale(a, { ...o, tierName }, o.artist_share_idr) }, deps);
  };

  // Mock gateway, development only.
  app.get("/pay/mock/:orderId", (req, res) => {
    const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(req.params.orderId);
    if (!config.allowMockPayments || !o || o.provider !== "mock") return res.status(404).send(notFound("Payment"));
    res.send(page("Test payment", `<h1>Test payment</h1><p class="mut">No real money moves. This page stands in for Midtrans while no keys are set.</p>
      <div class="card"><p>Order <code>${esc(o.id)}</code><br><b>${idr(o.amount_idr)}</b></p>
      <form method="post"><button class="btn" type="submit">Pay (test)</button></form></div>`));
  });
  app.post("/pay/mock/:orderId", (req, res) => {
    const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(req.params.orderId);
    if (!config.allowMockPayments || !o || o.provider !== "mock") return res.status(404).send(notFound("Payment"));
    markPaid(o.id);
    res.redirect(303, `/order/${o.id}`);
  });

  // Midtrans HTTP notification. Set this URL as "Payment Notification URL" in the Midtrans dashboard.
  app.post("/api/payments/midtrans/notify", (req, res) => {
    const n = req.body || {};
    if (!midtransSignatureOk(n)) return res.status(401).json({ error: "bad signature" });
    const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(String(n.order_id));
    if (!o) return res.status(404).json({ error: "unknown order" });
    if (Math.round(Number(n.gross_amount)) !== o.amount_idr) return res.status(400).json({ error: "amount mismatch" });
    const status = midtransStatus(n);
    if (n.payment_type) db.prepare("UPDATE orders SET payment_type = ? WHERE id = ?").run(clean(n.payment_type, 30), o.id);
    if (status === "paid") markPaid(o.id);
    else if (status !== "pending" && o.status === "pending") db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(status, o.id);
    res.json({ ok: true });
  });

  app.get("/order/:orderId", (req, res) => {
    const o = db.prepare("SELECT o.*, s.title FROM orders o JOIN songs s ON s.id = o.song_id WHERE o.id = ?").get(req.params.orderId);
    if (!o) return res.status(404).send(notFound("Order"));
    if (o.kind === "custom" && o.status !== "pending") return res.redirect(303, `/requests/${o.request_id}`);
    const lic = db.prepare("SELECT id FROM licences WHERE order_id = ?").get(o.id);
    const body = o.status === "refunded"
      ? `<h1>Refunded</h1><p>“${esc(o.title)}”, ${idr(o.refunded_idr)} ${o.refund_status === "sent" ? "was sent back" : "is on its way back"} to you. The licence is cancelled.</p><p><a href="/order/${esc(o.id)}/help">Details</a> · <a href="/order/${esc(o.id)}/invoice">Invoice</a></p>`
      : lic
      ? `<h1 class="ok">Paid. Your licence is ready.</h1><p>“${esc(o.title)}”, ${esc(TIERS[o.tier]?.name)} plan, ${idr(o.amount_idr)}.</p>
         <a class="btn" href="/licences/${lic.id}.pdf">Download licence (PDF)</a> <a class="btn ghost" href="/verify/${lic.id}">Verify page</a>
         <p class="mut">Licence ID <code>${lic.id}</code>. We also emailed it to ${esc(o.buyer_email)}. Keep this page's link: it's your receipt.</p>
         ${orderTrustLinks(o)}
         ${req.user ? `<p><a href="/dashboard">See all your licences</a></p>` : `<p class="mut"><a href="/signup?next=/dashboard">Create an account</a> with ${esc(o.buyer_email)} to keep all your licences in one place.</p>`}`
      : o.status === "pending"
        ? `<h1>Waiting for payment…</h1><p class="mut">This page refreshes by itself. If you already paid, it can take a minute.</p><script>setTimeout(()=>location.reload(),4000)</script>`
        : `<h1 class="bad">Payment ${esc(o.status)}</h1><p><a href="/checkout/${esc(o.song_id)}">Try again</a></p>`;
    res.send(shell(req, "Your order", body));
  });

  // ---------- licences ----------
  const getLic = (id) => db.prepare("SELECT * FROM licences WHERE id = ?").get(id);
  app.get("/licences/:id.pdf", async (req, res) => {
    const row = getLic(req.params.id);
    if (!row) return res.status(404).send(notFound("Licence"));
    res.type("application/pdf").set("Content-Disposition", `inline; filename="kliva-licence-${row.id}.pdf"`).send(await licencePdf(row));
  });
  app.get("/api/licences/:id", (req, res) => {
    const r = checkLicence(getLic(req.params.id));
    if (!r.found) return res.status(404).json({ found: false });
    const { licensee, ...pub } = r.licence; // licensee email stays private
    res.json({ ...r, licence: { ...pub, licensee: { name: licensee.name, company: licensee.company } } });
  });
  app.get("/verify", (req, res) => req.query.id ? res.redirect(`/verify/${encodeURIComponent(clean(req.query.id, 40))}`) : res.send(page("Verify a licence", `
    <h1>Verify a Kliva licence</h1><form class="card" method="get"><label>Licence ID<input name="id" placeholder="KLV-…" required></label><button class="btn">Check</button></form>`)));
  app.get("/verify/:id", (req, res) => {
    const r = checkLicence(getLic(req.params.id));
    if (!r.found) return res.status(404).send(page("Not found", `<h1 class="bad">No licence with this ID</h1><p class="mut">Check the ID on the PDF, or the licence may be fake.</p>`));
    const L = r.licence;
    const channels = r.valid ? db.prepare("SELECT channel_url FROM whitelists WHERE order_id = ? AND status IN ('requested','done','not_needed') ORDER BY created_at").all(L.order_id) : [];
    res.send(page(`Licence ${L.licence_id}`, `
      <h1 class="${r.valid ? "ok" : "bad"}">${r.valid ? "✓ Valid licence" : r.signatureOk ? "Licence " + esc(r.status) : "✗ Signature does not match"}</h1>
      <div class="card"><table>
        <tr><th>Licence ID</th><td><code>${esc(L.licence_id)}</code></td></tr>
        <tr><th>Song</th><td>“${esc(L.song.title)}” by ${esc(L.song.artist)}</td></tr>
        <tr><th>Licensee</th><td>${esc([L.licensee.name, L.licensee.company].filter(Boolean).join(", "))}</td></tr>
        <tr><th>Plan</th><td>${esc(TIERS[L.tier]?.name || L.tier)}: ${esc(L.usage)}</td></tr>
        ${L.custom ? `<tr><th>Custom work</th><td>${esc(L.custom.description)}</td></tr>` : ""}
        <tr><th>Term</th><td>${esc(L.term)}</td></tr>
        <tr><th>Issued</th><td>${esc(L.issued_at.slice(0, 10))}</td></tr>
        ${channels.length ? `<tr><th>YouTube channels</th><td>${channels.map((c) => `<a href="${esc(c.channel_url)}" rel="noopener nofollow" target="_blank">${esc(c.channel_url.replace("https://www.youtube.com/", ""))}</a>`).join("<br>")}</td></tr>` : ""}
      </table></div>
      <p class="mut" style="font-size:13px">Signed with Ed25519. Public key: <a href="/licence-public-key.pem">/licence-public-key.pem</a></p>`));
  });

  // ---------- admin: approve uploads ----------
  app.get("/admin", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const songs = db.prepare("SELECT s.*, a.name AS artist, a.email FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.status = 'pending' ORDER BY s.created_at").all();
    const orders = db.prepare("SELECT o.*, s.title FROM orders o JOIN songs s ON s.id = o.song_id ORDER BY o.created_at DESC LIMIT 50").all();
    const tok = esc(req.query.token);
    res.send(page("Admin", `<p class="mut" style="font-size:14px">Search: ${config.xaiKey ? `AI (Grok, ${esc(config.grokModel)})` : "keyword fallback. Add the GitHub secret XAI_API_KEY and redeploy to turn on AI search."} · Email: ${emailTransport() || "off (set SMTP_USER + SMTP_PASS, or RESEND_API_KEY)"}</p>
      <p><a href="/admin/payouts?token=${tok}">Artist payouts →</a> · <a href="/admin/artists?token=${tok}">Verify artists →</a> · <a href="/admin/requests?token=${tok}">Custom requests and disputes →</a> · <a href="/admin/trust?token=${tok}">Help, refunds, claims, faktur →</a> · <a href="/admin/analytics?token=${tok}">Analytics →</a> · <a href="/admin/health?token=${tok}">Errors &amp; backups →</a></p><h1>Songs waiting for review (${songs.length})</h1>
      ${songs.map((s) => `<div class="card"><b>${esc(s.title)}</b> · ${esc(s.artist)} &lt;${esc(s.email)}&gt;<br>
        ${s.cover_file ? `<img src="/media/${esc(s.cover_file)}" alt="" width="72" height="72" style="float:right;border-radius:10px;object-fit:cover">` : ""}
        <span class="mut">${esc(s.genre || "")} ${esc(s.mood || "")} ${s.bpm || ""} BPM · performed by ${esc(s.performer || "")} · written by ${esc(s.composer || "")}${s.producer ? ` · produced by ${esc(s.producer)}` : ""}</span> ${JSON.parse(s.tags).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
        ${s.audio_file ? `<audio controls src="/media/${esc(s.audio_file)}" style="width:100%;margin-top:8px"></audio>` : ""}
        <form method="post" action="/admin/songs/${esc(s.id)}?token=${tok}" style="display:flex;gap:8px">
          <button class="btn" name="status" value="live">Approve</button><input name="note" maxlength="300" placeholder="Reason if rejecting (sent to the artist)" style="margin-top:20px"><button class="btn ghost" name="status" value="rejected">Reject</button></form></div>`).join("") || `<p class="mut">Nothing to review.</p>`}
      <h1>Recent orders</h1><div class="card"><table><tr><th>Order</th><th>Song</th><th>Amount</th><th>Artist share</th><th>Status</th></tr>
      ${orders.map((o) => `<tr><td><a href="/order/${esc(o.id)}">${esc(o.id)}</a><br><span class="mut">${esc(o.buyer_email)}</span></td><td>${esc(o.title)}</td><td>${idr(o.amount_idr)}</td><td>${idr(o.artist_share_idr)}</td><td>${esc(o.status)}</td></tr>`).join("")}</table></div>`));
  });
  app.post("/admin/songs/:id", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const status = req.body.status === "live" ? "live" : "rejected";
    const note = status === "rejected" ? clean(req.body.note, 300) || null : null;
    const before = db.prepare("SELECT s.*, a.name AS artist_name, a.email, a.user_id AS user_id_artist FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.id = ?").get(req.params.id);
    db.prepare("UPDATE songs SET status = ?, review_note = ? WHERE id = ?").run(status, note, req.params.id);
    if (before && before.status !== status) notify(db, { userId: before.user_id_artist, email: before.email, kind: "review",
      url: status === "live" ? `/songs/${before.id}` : "/dashboard",
      title: status === "live" ? `"${before.title}" is live on Kliva` : `"${before.title}" needs changes`,
      text: status === "live" ? "It now shows in search and the catalog." : note || "Open your dashboard to see why.",
      wa: status === "live" ? `Lagu "${before.title}" sudah lolos review dan tayang di katalog Kliva:` : `Lagu "${before.title}" belum bisa tayang.${note ? ` Alasan: ${note}.` : ""} Cek dashboard kamu:`,
      mail: mails.songReviewed({ name: before.artist_name, email: before.email }, before, status, note) }, deps).catch((e) => console.error("review notify failed:", e.message));
    res.redirect(303, `/admin?token=${encodeURIComponent(req.query.token)}`);
  });

  mountLegal(app);
  mountOps(app, db);

  app.use((_req, res) => res.status(404).send(notFound()));
  app.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) reportError(err, { path: `${req.method} ${req.originalUrl}` });
    res.status(status).send(page("Error", status >= 500 ? `<h1>Something went wrong</h1><p class="mut">We've been notified and will look into it. Please try again in a minute.</p>` : `<h1>That didn't work</h1><p class="mut">Please check the page and try again.</p>`));
  });
  return app;
}
