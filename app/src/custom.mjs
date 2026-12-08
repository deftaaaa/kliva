// Custom requests: a buyer asks an artist for a custom version of a song over a 1-on-1 chat, the artist
// sends a priced offer, the buyer pays it through Midtrans, and Kliva holds the artist's share until the
// buyer accepts the delivery (or stays silent for CUSTOM.reviewDays). Then the licence is issued and the
// clean file unlocks. Design doc: https://claude.ai/artifact/HupJuXW8iFXdD3W6qVs4As
//
// Money: the buyer pays Kliva's merchant account as for fixed-price licences. "Held" is bookkeeping only:
// a custom order's artist share counts towards the artist's balance once orders.released_at is set.
// Refunds are recorded here (orders.refund_status = 'due') and sent by an admin from the Midtrans
// dashboard or by bank transfer (virtual-account payments cannot be refunded through Midtrans).
import path from "node:path";
import { mkdirSync, createReadStream, existsSync, readFileSync, unlinkSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import multer from "multer";
import { config, TIERS, CUSTOM } from "./config.mjs";
import { newId, getSong } from "./db.mjs";
import { page, notFound, esc, idr } from "./views.mjs";
import { requireUser, isAdmin } from "./auth.mjs";
import { sendEmail, mails } from "./mailer.mjs";
import { notify } from "./notify.mjs";
import { createPayment, providerName } from "./payments.mjs";
import { issueLicence, licencePdf } from "./licence.mjs";
import { onLicenceIssued, requestTrust, ratingSummary, ratingLine } from "./trust.mjs";

const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const ms = (s) => s ? Date.parse(s.includes("T") ? s : s.replace(" ", "T") + "Z") : NaN;
const DAY = 864e5, HOUR = 36e5;
const when = (s) => s ? new Date(ms(s)).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }) : "";
const day = (s) => s ? new Date(ms(s)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Jakarta" }) : "";
const left = (untilMs, now = Date.now()) => {
  const d = untilMs - now;
  if (d <= 0) return "now";
  return d >= 2 * DAY ? `${Math.floor(d / DAY)} days` : d >= HOUR ? `${Math.floor(d / HOUR)} hours` : `${Math.max(1, Math.floor(d / 60e3))} min`;
};

export const STATUS = {
  open: ["Waiting for a quote", "pending"], offered: ["Offer sent", "pending"], in_progress: ["In progress", "live"],
  delivered: ["Delivered, waiting for review", "pending"], completed: ["Completed", "live"], disputed: ["In dispute", "failed"],
  declined: ["Declined", "failed"], expired: ["Expired", "expired"], cancelled: ["Cancelled", "expired"], refunded: ["Refunded", "failed"],
};
const PAID = ["in_progress", "delivered", "disputed"];
// Song art: the cover image, or the holographic tile the app uses when there is none.
const art = (file, size = 48) => file ? `<img class="art" src="/media/${esc(file)}" alt="" width="${size}" height="${size}">` : `<span class="art" style="width:${size}px;height:${size}px" aria-hidden="true"></span>`;
const pill = (s) => `<span class="pill ${STATUS[s]?.[1] || ""}">${esc(STATUS[s]?.[0] || s)}</span>`;

// ---------- contact masking (keeps deals on Kliva) ----------
const RULES = {
  phone: /(?:\+?62|\b0)[\s.\-]?8[\d\s.\-]{6,14}\d/g,
  email: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  contact: /\b(?:https?:\/\/)?(?:www\.)?(?:wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|t\.me|telegram\.me|line\.me|m\.me|instagram\.com|ig\.me)\/\S*/gi,
  handle: /(^|[\s(])@[A-Za-z0-9_.]{3,30}/g,
  url: /\bhttps?:\/\/\S+/gi,
};
// Before payment everything that could take the deal elsewhere is hidden; after payment links are allowed
// (references, Drive folders) but phone numbers, emails and chat-app links stay hidden.
export function maskContacts(text, paid = false) {
  let out = String(text), n = 0;
  const hide = (re, keepLead = false) => { out = out.replace(re, (m, lead) => { n++; return (keepLead && typeof lead === "string" ? lead : "") + "•••"; }); };
  hide(RULES.contact); hide(RULES.email); hide(RULES.phone);
  if (!paid) { hide(RULES.url); hide(RULES.handle, true); }
  return { text: out, masked: n > 0 };
}

// ---------- queries ----------
const getReq = (db, id) => db.prepare(`SELECT r.*, s.title AS song_title, s.cover_file, a.name AS artist_name, a.user_id AS artist_user_id, a.email AS artist_email,
  u.name AS buyer_name, u.email AS buyer_email FROM custom_requests r JOIN songs s ON s.id = r.song_id JOIN artists a ON a.id = r.artist_id
  JOIN users u ON u.id = r.buyer_user_id WHERE r.id = ?`).get(id);
const openOffer = (db, rid) => db.prepare("SELECT * FROM offers WHERE request_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1").get(rid);
const acceptedOffer = (db, rid) => db.prepare("SELECT * FROM offers WHERE request_id = ? AND status = 'accepted' ORDER BY created_at DESC LIMIT 1").get(rid);
const paidOrder = (db, rid) => db.prepare("SELECT * FROM orders WHERE request_id = ? AND kind = 'custom' AND status IN ('paid','refunded') ORDER BY paid_at DESC LIMIT 1").get(rid);
const lastDelivery = (db, rid) => db.prepare("SELECT * FROM deliveries WHERE request_id = ? ORDER BY version DESC LIMIT 1").get(rid);
const roleOf = (r, user) => !user || !r ? null : r.buyer_user_id === user.id ? "buyer" : r.artist_user_id === user.id ? "artist" : null;

export function unreadCount(db, user) {
  if (!user) return 0;
  return db.prepare(`SELECT COUNT(*) n FROM custom_requests r JOIN artists a ON a.id = r.artist_id WHERE
    (r.buyer_user_id = ? AND EXISTS (SELECT 1 FROM messages m WHERE m.request_id = r.id AND m.sender != 'buyer' AND m.created_at > COALESCE(r.buyer_seen_at, '')))
    OR (a.user_id = ? AND EXISTS (SELECT 1 FROM messages m WHERE m.request_id = r.id AND m.sender != 'artist' AND m.created_at > COALESCE(r.artist_seen_at, '')))`).get(user.id, user.id).n;
}

// Artist money from custom orders that are paid but not yet released (shown as "held").
export const heldForArtist = (db, artistId) => db.prepare(`SELECT COALESCE(SUM(o.artist_share_idr),0) AS held, COUNT(*) AS n FROM orders o JOIN custom_requests r ON r.id = o.request_id
  WHERE r.artist_id = ? AND o.kind = 'custom' AND o.status = 'paid' AND o.released_at IS NULL`).get(artistId);

const acceptsRequests = (a) => a && a.user_id && a.custom_enabled && !a.custom_away;
const artistTypes = (a) => { try { return JSON.parse(a?.custom_types || "[]"); } catch { return []; } };

// ---------- the module ----------
export function mountCustom(app, db, deps = {}) {
  const privDir = path.join(config.dataDir, "private");
  mkdirSync(privDir, { recursive: true });
  const upload = multer({
    storage: multer.diskStorage({ destination: privDir, filename: (_q, f, cb) => cb(null, randomBytes(12).toString("hex") + (/\.wav$/i.test(f.originalname) ? ".wav" : ".mp3")) }),
    limits: { fileSize: 60 * 1024 * 1024, files: 2 },
    fileFilter: (_q, f, cb) => cb(null, /^audio\/(mpeg|mp3|wav|x-wav|wave)$/.test(f.mimetype) && /\.(mp3|wav)$/i.test(f.originalname)),
  });
  // Every custom-request email also lands in the inbox, WhatsApp and push (kind "request"), per the person's settings.
  const mail = (to, subject, text) => {
    if (!to || to.endsWith(".invalid")) return null;
    const url = (text.match(/\/requests\/[\w-]+/) || [])[0] || "/requests";
    const short = text.replace(/^Hi [^\n]*,\n\n/, "").split("\n\n")[0].replace(/https?:\/\/\S+/g, "").trim().slice(0, 240);
    return notify(db, { email: to, kind: "request", title: subject, text: short, url, mail: mails.custom(to, subject, text) }, deps).catch((e) => console.error("request notify failed:", e.message));
  };
  const link = (r) => `${config.baseUrl}/requests/${r.id}`;
  const touch = (rid) => db.prepare("UPDATE custom_requests SET updated_at = ? WHERE id = ?").run(iso(), rid);
  const say = (rid, sender, body, kind = "text", refId = null, masked = 0) => {
    db.prepare("INSERT INTO messages (id, request_id, sender, kind, body, ref_id, masked, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(newId("msg"), rid, sender, kind, body, refId, masked ? 1 : 0, iso());
    touch(rid);
  };
  const setStatus = (rid, status, extra = {}) => {
    const cols = Object.keys(extra);
    db.prepare(`UPDATE custom_requests SET status = ?, updated_at = ?${cols.map((c) => `, ${c} = ?`).join("")} WHERE id = ?`).run(status, iso(), ...cols.map((c) => extra[c]), rid);
  };

  // ----- state changes shared by routes, payment webhook, sweep and admin -----
  const onPaid = (orderId) => {
    const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    const r = o && getReq(db, o.request_id);
    if (!r || !["open", "offered"].includes(r.status)) return; // already handled, or request was closed meanwhile (admin refunds)
    const offer = db.prepare("SELECT * FROM offers WHERE id = ?").get(o.offer_id);
    db.prepare("UPDATE offers SET status = 'superseded' WHERE request_id = ? AND status = 'open' AND id != ?").run(r.id, offer.id);
    db.prepare("UPDATE offers SET status = 'accepted' WHERE id = ?").run(offer.id);
    const due = iso(Date.now() + offer.delivery_days * DAY);
    setStatus(r.id, "in_progress", { due_at: due });
    say(r.id, "system", `Paid ${idr(o.amount_idr)}. Kliva holds the money until ${r.buyer_name} accepts the result. Deadline: ${day(due)}.`, "system");
    mail(r.buyer_email, `Payment received: custom "${r.song_title}"`, `Hi ${r.buyer_name},\n\nWe received ${idr(o.amount_idr)}. ${r.artist_name} has until ${day(due)} to deliver. Kliva holds the money until you accept the result.\n\n${link(r)}`);
    mail(r.artist_email, `Paid: start on "${r.song_title}" for ${r.buyer_name}`, `Hi ${r.artist_name},\n\n${r.buyer_name} paid your offer. Please deliver by ${day(due)}. Your ${Math.round(CUSTOM.artistShare * 100)}% (${idr(o.artist_share_idr)}) is released when the buyer accepts.\n\n${link(r)}`);
  };

  const complete = async (rid, how) => {
    const r = getReq(db, rid), o = paidOrder(db, rid), d = lastDelivery(db, rid), offer = acceptedOffer(db, rid);
    if (!r || !o || o.status !== "paid") return null;
    db.prepare("UPDATE orders SET released_at = ? WHERE id = ? AND released_at IS NULL").run(iso(), o.id);
    setStatus(rid, "completed", { completed_at: iso() });
    const lic = issueLicence(db, o.id, {
      request_id: r.id, description: `Custom version of "${r.song_title}": ${offer?.deliverables || r.brief}`.slice(0, 400),
      deliverable_sha256: d?.final_sha256 || null,
    });
    onLicenceIssued(db, o.id, deps);
    say(rid, "system", `${how} Licence ${lic.id} is issued and the full-quality file is unlocked.`, "system", lic.id);
    const pdf = await licencePdf(lic).catch(() => null);
    sendEmail(mails.licence({ buyer_email: r.buyer_email, buyer_name: r.buyer_name, title: `${r.song_title} (custom)` }, lic, pdf), deps);
    mail(r.artist_email, `Released: ${idr(o.artist_share_idr)} for "${r.song_title}"`, `Hi ${r.artist_name},\n\nThe custom work for ${r.buyer_name} is complete. ${idr(o.artist_share_idr)} moved to your balance and goes out with the next payout.\n\n${config.baseUrl}/dashboard`);
    return lic;
  };

  const refund = (rid, why) => {
    const r = getReq(db, rid), o = paidOrder(db, rid);
    if (!r) return;
    if (o) db.prepare("UPDATE orders SET status = 'refunded', refunded_idr = amount_idr, refund_status = 'due' WHERE id = ?").run(o.id);
    setStatus(rid, "refunded");
    say(rid, "system", `${why} ${o ? `${idr(o.amount_idr)} will be refunded to ${r.buyer_name}, usually within 7 working days.` : ""}`, "system");
    if (o) {
      mail(r.buyer_email, `Refund on the way: custom "${r.song_title}"`, `Hi ${r.buyer_name},\n\n${why} We will refund ${idr(o.amount_idr)}, usually within 7 working days. Card, e-wallet and QRIS payments go back automatically; for bank transfers we will ask for your account number.\n\n${link(r)}`);
      mail(r.artist_email, `Request closed: "${r.song_title}"`, `Hi ${r.artist_name},\n\n${why} The buyer is refunded.\n\n${link(r)}`);
    }
  };

  // Timers: unanswered requests and offers expire; delivered work is accepted after the review window.
  const sweep = async (now = Date.now()) => {
    for (const r of db.prepare("SELECT * FROM custom_requests WHERE status = 'open'").all()) {
      if (now - ms(r.created_at) > CUSTOM.replyHours * HOUR) {
        setStatus(r.id, "expired");
        say(r.id, "system", `No quote within ${CUSTOM.replyHours} hours, so this request closed. Nothing was charged.`, "system");
        const full = getReq(db, r.id);
        mail(full.buyer_email, `No reply yet on "${full.song_title}"`, `Hi ${full.buyer_name},\n\n${full.artist_name} didn't reply within ${CUSTOM.replyHours} hours, so your request closed. Nothing was charged. Find similar songs: ${config.baseUrl}/catalog`);
      }
    }
    for (const ofr of db.prepare("SELECT * FROM offers WHERE status = 'open'").all()) {
      if (now > ms(ofr.valid_until)) {
        db.prepare("UPDATE offers SET status = 'expired' WHERE id = ?").run(ofr.id);
        const r = db.prepare("SELECT status FROM custom_requests WHERE id = ?").get(ofr.request_id);
        if (r?.status === "offered") { setStatus(ofr.request_id, "expired"); say(ofr.request_id, "system", "The offer expired without payment. Nothing was charged.", "system"); }
      }
    }
    for (const r of db.prepare("SELECT * FROM custom_requests WHERE status = 'delivered'").all()) {
      if (now - ms(r.delivered_at) > CUSTOM.reviewDays * DAY) await complete(r.id, `No reply within ${CUSTOM.reviewDays} days, so the delivery was accepted automatically.`);
    }
  };
  const timer = setInterval(() => sweep().catch((e) => console.error("custom sweep failed:", e.message)), 10 * 60e3);
  timer.unref();

  // ---------- pages ----------
  const load = (req, res) => {
    const r = getReq(db, req.params.id), role = roleOf(r, req.user);
    if (!role) { res.status(404).send(notFound("Request")); return {}; }
    return { r, role };
  };
  const back = (res, r, hash = "") => res.redirect(303, `/requests/${r.id}${hash}`);
  const fail = (res, r, msg) => res.redirect(303, `/requests/${r.id}?err=${encodeURIComponent(msg)}`);

  // Buyer: request form from a song page.
  const requestForm = (req, s, a, err = "", v = {}) => page(`Custom version of ${s.title}`, `
    <p><a href="/songs/${esc(s.id)}">← ${esc(s.title)}</a></p>
    <span class="eyebrow">Custom request</span><h1>Ask ${esc(a.name)} for a custom version</h1>
    <p class="mut">Nothing is charged now. ${esc(a.name)} replies with a price, a deadline and how many revisions are included. You pay only if you accept, and Kliva holds the money until you approve the result.</p>
    ${err ? `<p class="err">${esc(err)}</p>` : ""}
    <form class="card" method="post" action="/songs/${esc(s.id)}/request">
      <div class="row" style="gap:14px">${art(s.cover?.replace("/media/", ""), 56)}<div><b>${esc(s.title)}</b><br><span class="mut">${esc(a.name)}</span></div></div>
      <label>What do you need?</label><div class="chips">${artistTypes(a).filter((t) => CUSTOM.types[t]).map((t) => `<label class="chip"><input type="checkbox" name="types" value="${t}" ${(v.types || []).includes(t) ? "checked" : ""}>${esc(CUSTOM.types[t])}</label>`).join("")}</div>
      <label>Describe it<textarea name="brief" required minlength="20" maxlength="2000" rows="5" placeholder="e.g. 30-second Instagram ad for our coffee shop. Start from the chorus, no vocals, fade out at the end.">${esc(v.brief)}</textarea></label>
      <div class="two"><label>Where will you use it?<select name="usage_tier">${Object.entries(TIERS).map(([k, t]) => `<option value="${k}" ${v.usage_tier === k ? "selected" : ""}>${esc(t.name)}: ${esc(t.usage)}</option>`).join("")}</select></label>
      <label>Needed by (optional)<input name="wanted_by" type="date" value="${esc(v.wanted_by)}"></label></div>
      <div class="two"><label>Budget (optional)<select name="budget">${["", "Under Rp 500rb", "Rp 500rb – 1,5jt", "Rp 1,5jt – 5jt", "Over Rp 5jt"].map((b) => `<option ${v.budget === b ? "selected" : ""} value="${esc(b)}">${b || "Not sure"}</option>`).join("")}</select></label>
      <label>Company or brand (optional)<input name="company" maxlength="120" value="${esc(v.company)}"></label></div>
      <p class="notice" style="font-size:14px">${esc(a.name)} usually starts from ${idr(a.custom_min_idr)}. Please keep the conversation on Kliva: phone numbers and links are hidden until you pay, and only payments on Kliva get a licence and a refund guarantee.</p>
      <button class="btn">Send to ${esc(a.name)}</button>
    </form>`);

  const songAndArtist = (id) => {
    const s = getSong(db, id);
    const a = s && db.prepare("SELECT * FROM artists WHERE id = ?").get(s.artistId);
    return { s, a };
  };
  app.get("/songs/:id/request", requireUser, (req, res) => {
    const { s, a } = songAndArtist(req.params.id);
    if (!s || s.status !== "live") return res.status(404).send(notFound("Song"));
    if (!acceptsRequests(a)) return res.status(409).send(page("Not available", `<h1>${esc(a?.name || "This artist")} isn't taking custom requests right now</h1><p><a href="/songs/${esc(s.id)}">Back to the song</a></p>`));
    res.send(requestForm(req, s, a));
  });
  app.post("/songs/:id/request", requireUser, (req, res) => {
    const { s, a } = songAndArtist(req.params.id);
    if (!s || s.status !== "live") return res.status(404).send(notFound("Song"));
    if (!acceptsRequests(a)) return res.status(409).send(notFound("Artist"));
    const types = [].concat(req.body.types || []).map(String).filter((t) => CUSTOM.types[t]);
    const v = { types, brief: clean(req.body.brief, 2000), usage_tier: clean(req.body.usage_tier, 20), wanted_by: clean(req.body.wanted_by, 10), budget: clean(req.body.budget, 40), company: clean(req.body.company, 120) };
    const everPaid = db.prepare("SELECT 1 FROM orders WHERE user_id = ? AND status = 'paid' LIMIT 1").get(req.user.id);
    const openN = db.prepare("SELECT COUNT(*) n FROM custom_requests WHERE buyer_user_id = ? AND status IN ('open','offered')").get(req.user.id).n;
    const err = a.user_id === req.user.id ? "This is your own song."
      : v.brief.length < 20 ? "Please describe what you need in a few sentences." : !TIERS[v.usage_tier] ? "Pick where you'll use it."
      : v.wanted_by && !/^\d{4}-\d{2}-\d{2}$/.test(v.wanted_by) ? "Pick a valid date."
      : !everPaid && openN >= CUSTOM.maxOpenForNewBuyer ? `You already have ${openN} open requests. Wait for a reply, or close one first.` : "";
    if (err) return res.status(400).send(requestForm(req, s, a, err, v));
    const id = newId("req");
    const brief = maskContacts(v.brief, false);
    db.prepare(`INSERT INTO custom_requests (id, buyer_user_id, artist_id, song_id, types, brief, usage_tier, wanted_by, budget, company, buyer_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, req.user.id, a.id, s.id, JSON.stringify(types), brief.text, v.usage_tier, v.wanted_by || null, v.budget || null, v.company || null, iso(), iso(), iso());
    say(id, "system", `Request sent. ${a.name} has ${CUSTOM.replyHours} hours to reply with an offer.`, "system");
    const r = getReq(db, id);
    mail(r.artist_email, `New custom request for "${s.title}"`, `Hi ${a.name},\n\n${req.user.name}${v.company ? ` (${v.company})` : ""} wants a custom version of "${s.title}":\n\n${brief.text}\n\nUse: ${TIERS[v.usage_tier].name}${v.wanted_by ? ` · needed by ${v.wanted_by}` : ""}${v.budget ? ` · budget ${v.budget}` : ""}\n\nReply with an offer within ${CUSTOM.replyHours} hours: ${link(r)}`);
    res.redirect(303, `/requests/${id}`);
  });

  // Inbox for both sides.
  app.get("/requests", requireUser, async (req, res) => {
    await sweep();
    const u = req.user;
    const rows = db.prepare(`SELECT r.*, s.title AS song_title, s.cover_file, a.name AS artist_name, a.user_id AS artist_user_id, b.name AS buyer_name,
      (SELECT body FROM messages m WHERE m.request_id = r.id AND m.kind != 'system' ORDER BY created_at DESC LIMIT 1) AS last_msg
      FROM custom_requests r JOIN songs s ON s.id = r.song_id JOIN artists a ON a.id = r.artist_id JOIN users b ON b.id = r.buyer_user_id
      WHERE r.buyer_user_id = ? OR a.user_id = ? ORDER BY r.updated_at DESC LIMIT 200`).all(u.id, u.id);
    const unread = (r, role) => db.prepare(`SELECT 1 FROM messages WHERE request_id = ? AND sender != ? AND created_at > ? LIMIT 1`).get(r.id, role, (role === "buyer" ? r.buyer_seen_at : r.artist_seen_at) || "");
    const item = (r) => {
      const role = roleOf(r, u), other = role === "buyer" ? r.artist_name : r.buyer_name;
      const urgent = r.status === "open" && role === "artist" ? `<span class="pill failed">reply in ${left(ms(r.created_at) + CUSTOM.replyHours * HOUR)}</span>`
        : r.status === "in_progress" && role === "artist" ? `<span class="pill pending">due ${day(r.due_at)}</span>` : "";
      return `<a class="req${unread(r, role) ? " new" : ""}" href="/requests/${esc(r.id)}"><span class="av">${esc(other.slice(0, 1).toUpperCase())}</span>
        <span class="rq"><b>${esc(other)}</b> <span class="mut">· ${esc(r.song_title)} · ${role === "buyer" ? "you asked" : "asked you"}</span><br>
        <span class="mut one">${esc(r.last_msg || r.brief)}</span></span><span class="rs">${pill(r.status)}${urgent}</span></a>`;
    };
    const mine = rows.filter((r) => roleOf(r, u) === "artist"), asked = rows.filter((r) => roleOf(r, u) === "buyer");
    res.send(page("Messages", `<span class="eyebrow">Messages</span><h1>Custom requests</h1>
      <p class="mut">One conversation per request. Offers, payments and deliveries all happen here.</p>
      ${mine.length ? `<h2>Requests to you</h2><div class="inbox">${mine.map(item).join("")}</div><p style="font-size:14px"><a href="/dashboard/custom">Custom request settings</a></p>` : ""}
      <h2>Your requests</h2>${asked.length ? `<div class="inbox">${asked.map(item).join("")}</div>` : `<div class="card"><p class="mut" style="margin:0">Need a 15-second cut, a version without vocals or a jingle? Open any song and choose "Request a custom version".</p><a class="btn" href="/catalog">Browse the catalog</a></div>`}`,
      { on: "messages", wide: true }));
  });

  // The conversation.
  app.get("/requests/:id", requireUser, async (req, res) => {
    await sweep();
    const { r, role } = load(req, res); if (!r) return;
    db.prepare(`UPDATE custom_requests SET ${role}_seen_at = ? WHERE id = ?`).run(iso(), r.id);
    const msgs = db.prepare("SELECT * FROM messages WHERE request_id = ? ORDER BY created_at, rowid").all(r.id);
    const offers = Object.fromEntries(db.prepare("SELECT * FROM offers WHERE request_id = ?").all(r.id).map((o) => [o.id, o]));
    const dels = Object.fromEntries(db.prepare("SELECT * FROM deliveries WHERE request_id = ?").all(r.id).map((d) => [d.id, d]));
    const order = paidOrder(db, r.id), acc = acceptedOffer(db, r.id), offer = openOffer(db, r.id), last = lastDelivery(db, r.id);
    const lic = order && db.prepare("SELECT id FROM licences WHERE order_id = ?").get(order.id);
    const other = role === "buyer" ? r.artist_name : r.buyer_name;
    const paid = PAID.includes(r.status) || r.status === "completed";

    const offerCard = (o) => `<div class="offer hb${o.status !== "open" ? " old" : ""}"><span class="mono mut" style="font-size:11px">Offer from ${esc(r.artist_name)} · ${esc(o.status === "open" ? `valid until ${day(o.valid_until)}` : o.status)}</span>
      <b>${esc(o.deliverables)}</b><span class="price">${idr(o.price_idr)}</span>
      <div class="kv"><span>Delivery</span><b>${o.delivery_days} day${o.delivery_days > 1 ? "s" : ""} after payment</b></div>
      <div class="kv"><span>Revisions</span><b>${o.revisions}</b></div><div class="kv"><span>Licence</span><b>${esc(TIERS[o.usage_tier]?.name)}: ${esc(TIERS[o.usage_tier]?.term)}</b></div>
      ${o.note ? `<p class="mut" style="font-size:14px;margin:6px 0 0">${esc(o.note)}</p>` : ""}
      ${o.status === "open" && role === "buyer" ? `<form method="post" action="/requests/${esc(r.id)}/offers/${esc(o.id)}/accept" class="row"><button class="btn sm">Accept and pay ${idr(o.price_idr)}</button><a class="btn ghost sm" href="#composer">Ask for changes</a></form>` : ""}
      ${o.status === "open" && role === "artist" ? `<p class="mut" style="font-size:13px;margin:6px 0 0">Waiting for ${esc(r.buyer_name)} to pay. You'll receive ${idr(Math.floor(o.price_idr * CUSTOM.artistShare))}.</p>` : ""}</div>`;
    const deliveryCard = (d) => `<div class="offer"><span class="mono mut" style="font-size:11px">Delivery · version ${d.version}</span>
      <audio controls controlsList="nodownload" preload="none" src="/requests/${esc(r.id)}/files/${esc(d.id)}/preview"></audio>
      ${d.note ? `<p style="font-size:14px;margin:6px 0 0">${esc(d.note)}</p>` : ""}
      ${r.status === "completed" || role === "artist" ? `<a href="/requests/${esc(r.id)}/files/${esc(d.id)}/final">Download full quality</a>` : `<span class="mut" style="font-size:13px">Preview only. The full-quality file unlocks when you accept.</span>`}</div>`;
    const bubble = (m) => m.kind === "system" ? `<div class="sys">${esc(m.body)}${m.ref_id && lic ? ` <a href="/licences/${esc(lic.id)}.pdf">Licence PDF</a>` : ""}<br><span>${when(m.created_at)}</span></div>`
      : m.kind === "offer" ? offerCard(offers[m.ref_id]) : m.kind === "delivery" ? deliveryCard(dels[m.ref_id])
      : `<div class="m${m.sender === role ? " me" : ""}">${esc(m.body)}<span class="t">${when(m.created_at)}${m.sender !== role ? ` · <form method="post" action="/requests/${esc(r.id)}/messages/${esc(m.id)}/report"><button title="Report this message">${m.reported ? "reported" : "report"}</button></form>` : ""}</span></div>
         ${m.masked ? `<div class="warn">Contact details are hidden. ${paid ? "Keep files and payments on Kliva." : "Pay on Kliva so your money is held safely and your licence is valid."}</div>` : ""}`;

    // Actions depend on role and status.
    let acts = "";
    const reviewLeft = r.delivered_at ? left(ms(r.delivered_at) + CUSTOM.reviewDays * DAY) : "";
    const late = r.due_at && Date.now() > ms(r.due_at) + CUSTOM.lateGraceDays * DAY;
    if (role === "artist" && ["open", "offered"].includes(r.status)) acts = `<details class="card" ${r.status === "open" ? "open" : ""}><summary><b>${offer ? "Send a new offer" : "Send an offer"}</b></summary>
      <form method="post" action="/requests/${esc(r.id)}/offer">
        <label>What you'll deliver<input name="deliverables" required maxlength="200" placeholder="30s and 15s cuts without vocals, WAV"></label>
        <div class="two"><label>Price (Rp)<input name="price" type="number" required min="${CUSTOM.minPriceIdr}" step="1000" value="${esc(offer?.price_idr || "")}" data-share="${CUSTOM.artistShare}" oninput="this.form.querySelector('.earn b').textContent='Rp '+Math.floor((+this.value||0)*${CUSTOM.artistShare}).toLocaleString('id-ID')"></label>
        <label>Delivery (days after payment)<input name="days" type="number" required min="1" max="60" value="${esc(offer?.delivery_days || 3)}"></label></div>
        <div class="two"><label>Revisions included<input name="revisions" type="number" required min="0" max="5" value="${esc(offer?.revisions ?? 2)}"></label>
        <label>Licence<select name="usage_tier">${Object.entries(TIERS).map(([k, t]) => `<option value="${k}" ${(offer?.usage_tier || r.usage_tier) === k ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label></div>
        <label>Note (optional)<input name="note" maxlength="300"></label>
        <p class="earn">You receive <b>${idr(Math.floor((offer?.price_idr || 0) * CUSTOM.artistShare))}</b> <span class="mut">(price minus Kliva's ${Math.round((1 - CUSTOM.artistShare) * 100)}% commission)</span></p>
        <button class="btn">Send offer</button></form>
      <form method="post" action="/requests/${esc(r.id)}/decline" style="margin-top:10px"><button class="linkbtn bad">Decline this request</button></form></details>`;
    if (role === "artist" && r.status === "in_progress") acts = `<form class="card" method="post" action="/requests/${esc(r.id)}/deliver" enctype="multipart/form-data">
      <b>Deliver${last ? ` version ${last.version + 1}` : ""}</b> <span class="mut">· due ${day(r.due_at)}${r.revisions_used ? ` · revision ${r.revisions_used} of ${acc?.revisions}` : ""}</span>
      <label>Preview for the buyer (MP3 or WAV). Tip: export a lower-quality or voice-tagged version.<input type="file" name="preview" accept=".mp3,.wav" required></label>
      <label>Full-quality file (optional, unlocks when accepted; leave empty to use the preview file)<input type="file" name="final" accept=".mp3,.wav"></label>
      <label>Note to ${esc(r.buyer_name)}<input name="note" maxlength="500"></label>
      <p class="mut" style="font-size:14px">${esc(r.buyer_name)} then has ${CUSTOM.reviewDays} days to accept or ask for a revision. Silence counts as accepted.</p>
      <button class="btn">Send to ${esc(r.buyer_name)}</button></form>
      <form method="post" action="/requests/${esc(r.id)}/withdraw" onsubmit="return confirm('Cancel and refund the buyer?')"><button class="linkbtn bad">I can't do this: cancel and refund the buyer</button></form>`;
    if (role === "buyer" && r.status === "delivered") acts = `<div class="card"><p class="timer">Accepted automatically in ${reviewLeft} if you don't reply.</p>
      <form method="post" action="/requests/${esc(r.id)}/accept"><button class="btn">Accept and get the licence</button></form>
      ${r.revisions_used < (acc?.revisions || 0) ? `<form method="post" action="/requests/${esc(r.id)}/revision"><label>What should change? (${acc.revisions - r.revisions_used} revision${acc.revisions - r.revisions_used > 1 ? "s" : ""} left)<input name="note" required maxlength="500"></label><button class="btn ghost">Ask for a revision</button></form>`
        : `<p class="mut" style="font-size:14px">No revisions left in this offer. Ask ${esc(r.artist_name)} in the chat for a new offer if you need more changes.</p>`}</div>`;
    if (role === "buyer" && ["open", "offered"].includes(r.status)) acts += `<form method="post" action="/requests/${esc(r.id)}/cancel"><button class="linkbtn">Close this request</button></form>`;
    if (role === "buyer" && r.status === "in_progress" && late) acts += `<form class="card" method="post" action="/requests/${esc(r.id)}/cancel"><p>${esc(r.artist_name)} is more than ${CUSTOM.lateGraceDays} days late. You can cancel for a full refund.</p><button class="btn ghost">Cancel and get a refund</button></form>`;
    if (["in_progress", "delivered"].includes(r.status)) acts += `<details style="margin-top:12px"><summary class="mut" style="font-size:14px;cursor:pointer">Something wrong? Open a dispute</summary>
      <form class="card" method="post" action="/requests/${esc(r.id)}/dispute"><p class="mut" style="font-size:14px">The timers stop and a Kliva admin reads the brief, the offer, this chat and the files, then decides: release the money, a partial refund, or a full refund.</p>
      <label>What happened?<textarea name="reason" required minlength="10" maxlength="1000" rows="3"></textarea></label><button class="btn ghost">Open dispute</button></form></details>`;

    const steps = [["Request sent", true], ["Offer accepted and paid", paid], ["In progress", ["delivered", "completed"].includes(r.status) || r.status === "in_progress"], ["Delivered", ["delivered", "completed"].includes(r.status)], ["Completed, licence issued", r.status === "completed"]];
    const nowIdx = steps.findLastIndex((s) => s[1]);
    const side = `<aside class="card side"><div class="row" style="gap:12px">${art(r.cover_file)}<div><b>${esc(r.song_title)}</b><br><span class="mut" style="font-size:14px">custom · ${esc(r.artist_name)}</span></div></div>
      <div style="margin:12px 0">${pill(r.status)}</div>
      <ol class="steps">${steps.map(([t, done], i) => `<li class="${done ? (i === nowIdx && r.status !== "completed" ? "now" : "done") : ""}">${esc(t)}${i === 2 && r.due_at && r.status === "in_progress" ? `<span>due ${day(r.due_at)}</span>` : ""}</li>`).join("")}</ol>
      <div class="kv"><span>Brief</span>${JSON.parse(r.types || "[]").length ? `<b>${esc(JSON.parse(r.types).map((t) => CUSTOM.types[t]).filter(Boolean).join(", "))}</b>` : ""}</div><p style="font-size:14px;white-space:pre-wrap">${esc(r.brief)}</p>
      <div class="kv"><span>Use</span><b>${esc(TIERS[r.usage_tier]?.name)}</b></div>${r.wanted_by ? `<div class="kv"><span>Needed by</span><b>${esc(r.wanted_by)}</b></div>` : ""}${r.budget ? `<div class="kv"><span>Budget</span><b>${esc(r.budget)}</b></div>` : ""}
      ${order ? `<div class="kv"><span>Paid</span><b>${idr(order.amount_idr)}</b></div>${role === "artist" ? `<div class="kv"><span>Your share</span><b>${idr(order.artist_share_idr)}${order.released_at ? "" : " (held)"}</b></div>` : ""}` : ""}
      ${lic ? `<a class="btn sm" href="/licences/${esc(lic.id)}.pdf">Licence PDF</a> <a href="/verify/${esc(lic.id)}">Verify</a>` : ""}
      ${PAID.includes(r.status) && role === "buyer" ? `<p class="shield">Kliva holds your money until you accept the result.</p>` : ""}</aside>`;

    const canWrite = !["declined", "expired", "cancelled"].includes(r.status);
    res.send(page(`${other} · ${r.song_title}`, `<p><a href="/requests">← Messages</a></p>
      <div class="chatwrap"><section><h1 style="font-size:28px;margin-top:6px">${esc(other)}</h1>
      ${req.query.err ? `<p class="err">${esc(req.query.err)}</p>` : ""}
      <div class="msgs">${msgs.map(bubble).join("")}</div>
      ${acts}
      <div id="reviews">${requestTrust(db, r, role, order)}</div>
      ${canWrite ? `<form id="composer" class="composer" method="post" action="/requests/${esc(r.id)}/messages"><textarea name="body" required maxlength="2000" rows="2" placeholder="Write a message…"></textarea><button class="btn sm">Send</button></form>` : ""}
      </section>${side}</div>`, { on: "messages", wide: true }));
  });

  // ----- actions -----
  app.post("/requests/:id/messages", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    const body = clean(req.body.body, 2000);
    if (!body) return back(res, r);
    if (["declined", "expired", "cancelled"].includes(r.status)) return fail(res, r, "This request is closed.");
    if (role === "buyer" && !db.prepare("SELECT 1 FROM offers WHERE request_id = ? LIMIT 1").get(r.id)
      && db.prepare("SELECT COUNT(*) n FROM messages WHERE request_id = ? AND sender = 'buyer'").get(r.id).n >= CUSTOM.maxMessagesBeforeOffer) return fail(res, r, "Please wait for an offer before sending more messages.");
    const m = maskContacts(body, PAID.includes(r.status) || r.status === "completed");
    say(r.id, role, m.text, "text", null, m.masked);
    // At most one email per 30 minutes per side about new messages.
    const to = role === "buyer" ? "artist" : "buyer", lastMail = r[`${to}_mailed_at`];
    if (!lastMail || Date.now() - ms(lastMail) > 30 * 60e3) {
      db.prepare(`UPDATE custom_requests SET ${to}_mailed_at = ? WHERE id = ?`).run(iso(), r.id);
      mail(to === "buyer" ? r.buyer_email : r.artist_email, `New message about "${r.song_title}"`, `${role === "buyer" ? r.buyer_name : r.artist_name} wrote:\n\n${m.text}\n\nReply: ${link(r)}`);
    }
    back(res, r, "#composer");
  });
  app.post("/requests/:id/messages/:mid/report", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    db.prepare("UPDATE messages SET reported = 1 WHERE id = ? AND request_id = ? AND sender != ?").run(req.params.mid, r.id, role);
    back(res, r);
  });

  app.post("/requests/:id/offer", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    if (role !== "artist" || !["open", "offered"].includes(r.status)) return fail(res, r, "You can't send an offer now.");
    const o = { price: Math.round(Number(req.body.price)), days: Math.round(Number(req.body.days)), revisions: Math.round(Number(req.body.revisions)), tier: clean(req.body.usage_tier, 20), what: clean(req.body.deliverables, 200), note: clean(req.body.note, 300) };
    const err = !(o.price >= CUSTOM.minPriceIdr && o.price <= 1_000_000_000) ? `The price must be at least ${idr(CUSTOM.minPriceIdr)}.`
      : !(o.days >= 1 && o.days <= 60) ? "Delivery must be 1 to 60 days." : !(o.revisions >= 0 && o.revisions <= 5) ? "Revisions must be 0 to 5."
      : !TIERS[o.tier] ? "Pick a licence." : !o.what ? "Say what you'll deliver." : "";
    if (err) return fail(res, r, err);
    db.prepare("UPDATE offers SET status = 'superseded' WHERE request_id = ? AND status = 'open'").run(r.id);
    const id = newId("ofr");
    db.prepare("INSERT INTO offers (id, request_id, price_idr, delivery_days, revisions, usage_tier, deliverables, note, valid_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, r.id, o.price, o.days, o.revisions, o.tier, maskContacts(o.what).text, o.note ? maskContacts(o.note).text : null, iso(Date.now() + CUSTOM.offerDays * DAY), iso());
    setStatus(r.id, "offered");
    say(r.id, "artist", "", "offer", id);
    mail(r.buyer_email, `${r.artist_name} sent you an offer: ${idr(o.price)}`, `Hi ${r.buyer_name},\n\n${r.artist_name} offers: ${o.what}\nPrice ${idr(o.price)} · delivery ${o.days} days after payment · ${o.revisions} revisions · ${TIERS[o.tier].name} licence.\n\nThe offer is valid for ${CUSTOM.offerDays} days: ${link(r)}`);
    back(res, r);
  });
  app.post("/requests/:id/decline", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    if (role !== "artist" || !["open", "offered"].includes(r.status)) return fail(res, r, "You can't decline now.");
    db.prepare("UPDATE offers SET status = 'withdrawn' WHERE request_id = ? AND status = 'open'").run(r.id);
    setStatus(r.id, "declined");
    say(r.id, "system", `${r.artist_name} declined this request. Nothing was charged.`, "system");
    mail(r.buyer_email, `${r.artist_name} can't take this request`, `Hi ${r.buyer_name},\n\n${r.artist_name} declined your custom request for "${r.song_title}". Nothing was charged. Similar songs: ${config.baseUrl}/catalog`);
    back(res, r);
  });

  app.post("/requests/:id/offers/:oid/accept", requireUser, async (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    const o = db.prepare("SELECT * FROM offers WHERE id = ? AND request_id = ?").get(req.params.oid, r.id);
    if (role !== "buyer" || r.status !== "offered" || o?.status !== "open" || Date.now() > ms(o.valid_until)) return fail(res, r, "This offer can't be paid any more.");
    const order = { id: newId("ord"), amount_idr: o.price_idr, buyer_name: r.buyer_name, buyer_email: r.buyer_email };
    db.prepare(`INSERT INTO orders (id, song_id, tier, amount_idr, artist_share_idr, buyer_name, buyer_email, buyer_company, project, provider, user_id, kind, request_id, offer_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom', ?, ?)`).run(order.id, r.song_id, o.usage_tier, o.price_idr, Math.floor(o.price_idr * CUSTOM.artistShare),
      r.buyer_name, r.buyer_email, r.company, `Custom: ${o.deliverables}`.slice(0, 200), providerName(), req.user.id, r.id, o.id);
    try {
      const { redirectUrl, ref } = await createPayment(order, { id: r.id, title: `Custom ${r.song_title}` }, deps);
      if (ref) db.prepare("UPDATE orders SET provider_ref = ? WHERE id = ?").run(ref, order.id);
      res.redirect(303, redirectUrl);
    } catch (e) {
      console.error("createPayment (custom) failed:", e.message);
      db.prepare("UPDATE orders SET status = 'failed' WHERE id = ?").run(order.id);
      fail(res, r, "We couldn't start the payment. Please try again in a minute.");
    }
  });

  app.post("/requests/:id/cancel", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    if (role !== "buyer") return fail(res, r, "Only the buyer can close this request.");
    if (["open", "offered"].includes(r.status)) {
      db.prepare("UPDATE offers SET status = 'withdrawn' WHERE request_id = ? AND status = 'open'").run(r.id);
      setStatus(r.id, "cancelled");
      say(r.id, "system", `${r.buyer_name} closed this request. Nothing was charged.`, "system");
      return back(res, r);
    }
    if (r.status === "in_progress" && r.due_at && Date.now() > ms(r.due_at) + CUSTOM.lateGraceDays * DAY) {
      refund(r.id, `The work was more than ${CUSTOM.lateGraceDays} days late and ${r.buyer_name} cancelled.`);
      return back(res, r);
    }
    fail(res, r, "Paid work can only be cancelled when it's late. Open a dispute if something is wrong.");
  });
  app.post("/requests/:id/withdraw", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    if (role !== "artist" || r.status !== "in_progress") return fail(res, r, "You can't cancel now.");
    refund(r.id, `${r.artist_name} cancelled the work.`);
    back(res, r);
  });

  const deliverFields = upload.fields([{ name: "preview", maxCount: 1 }, { name: "final", maxCount: 1 }]);
  app.post("/requests/:id/deliver", requireUser, (req, res, next) => deliverFields(req, res, (e) => e ? res.redirect(303, `/requests/${encodeURIComponent(req.params.id)}?err=${encodeURIComponent(e.message)}`) : next()), (req, res) => {
    const files = [req.files?.preview?.[0], req.files?.final?.[0]].filter(Boolean);
    const drop = () => files.forEach((f) => { try { unlinkSync(f.path); } catch {} });
    const { r, role } = load(req, res); if (!r) return drop();
    if (role !== "artist" || r.status !== "in_progress") { drop(); return fail(res, r, "You can't deliver now."); }
    const preview = req.files?.preview?.[0], final = req.files?.final?.[0] || preview;
    if (!preview) { drop(); return fail(res, r, "Add a preview file (MP3 or WAV)."); }
    const version = (lastDelivery(db, r.id)?.version || 0) + 1, id = newId("dlv");
    const sha = createHash("sha256").update(readFileSync(final.path)).digest("hex");
    db.prepare("INSERT INTO deliveries (id, request_id, version, preview_file, final_file, final_sha256, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, r.id, version, preview.filename, final.filename, sha, clean(req.body.note, 500) ? maskContacts(clean(req.body.note, 500), true).text : null, iso());
    setStatus(r.id, "delivered", { delivered_at: iso() });
    say(r.id, "artist", "", "delivery", id);
    mail(r.buyer_email, `${r.artist_name} delivered your custom "${r.song_title}"`, `Hi ${r.buyer_name},\n\nVersion ${version} is ready. Listen, then accept it or ask for a revision within ${CUSTOM.reviewDays} days (no reply counts as accepted): ${link(r)}`);
    back(res, r);
  });
  app.post("/requests/:id/accept", requireUser, async (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    if (role !== "buyer" || r.status !== "delivered") return fail(res, r, "There's nothing to accept now.");
    await complete(r.id, `${r.buyer_name} accepted the delivery.`);
    back(res, r);
  });
  app.post("/requests/:id/revision", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    const acc = acceptedOffer(db, r.id), note = clean(req.body.note, 500);
    if (role !== "buyer" || r.status !== "delivered" || !acc || r.revisions_used >= acc.revisions) return fail(res, r, "No revision available.");
    if (!note) return fail(res, r, "Say what should change.");
    const due = iso(Date.now() + Math.min(acc.delivery_days, 3) * DAY);
    setStatus(r.id, "in_progress", { revisions_used: r.revisions_used + 1, due_at: due });
    say(r.id, "buyer", maskContacts(note, true).text);
    say(r.id, "system", `Revision ${r.revisions_used + 1} of ${acc.revisions} requested. New deadline: ${day(due)}.`, "system");
    mail(r.artist_email, `Revision requested: "${r.song_title}"`, `Hi ${r.artist_name},\n\n${r.buyer_name} asked for a revision:\n\n${note}\n\nNew deadline ${day(due)}: ${link(r)}`);
    back(res, r);
  });
  app.post("/requests/:id/dispute", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    const reason = clean(req.body.reason, 1000);
    if (!["in_progress", "delivered"].includes(r.status)) return fail(res, r, "A dispute can only be opened while the money is held.");
    if (reason.length < 10) return fail(res, r, "Tell us what happened in a sentence or two.");
    db.prepare("INSERT INTO disputes (id, request_id, opened_by, reason, prev_status) VALUES (?, ?, ?, ?, ?)").run(newId("dsp"), r.id, role, reason, r.status);
    setStatus(r.id, "disputed");
    say(r.id, "system", `${role === "buyer" ? r.buyer_name : r.artist_name} opened a dispute. Timers are paused and a Kliva admin will review the brief, offer, chat and files, usually within 2 working days.`, "system");
    mail(role === "buyer" ? r.artist_email : r.buyer_email, `Dispute opened: "${r.song_title}"`, `A dispute was opened on this custom request:\n\n${reason}\n\nAdd your side in the chat: ${link(r)}`);
    back(res, r);
  });

  // Files are private: preview for both sides, full quality for the artist, and for the buyer once completed.
  app.get("/requests/:id/files/:did/:kind", requireUser, (req, res) => {
    const { r, role } = load(req, res); if (!r) return;
    const d = db.prepare("SELECT * FROM deliveries WHERE id = ? AND request_id = ?").get(req.params.did, r.id);
    const kind = req.params.kind;
    if (!d || !["preview", "final"].includes(kind) || (kind === "final" && role === "buyer" && r.status !== "completed")) return res.status(404).send(notFound("File"));
    const file = path.join(privDir, path.basename(kind === "final" ? d.final_file : d.preview_file));
    if (!existsSync(file)) return res.status(404).send(notFound("File"));
    res.type(file.endsWith(".wav") ? "audio/wav" : "audio/mpeg").set("X-Content-Type-Options", "nosniff").set("Cache-Control", "private, no-store");
    if (kind === "final") res.set("Content-Disposition", `attachment; filename="kliva-${r.id}-v${d.version}${path.extname(file)}"`);
    createReadStream(file).pipe(res);
  });

  // ---------- artist settings ----------
  const settings = (req, a, msg = "") => page("Custom request settings", `<p><a href="/requests">← Messages</a></p><span class="eyebrow">Dashboard</span><h1>Custom requests</h1>
    ${msg ? `<p class="notice">${esc(msg)}</p>` : ""}
    <form class="card" method="post" action="/dashboard/custom">
      <label class="chk"><input type="checkbox" name="enabled" value="1" ${a.custom_enabled ? "checked" : ""}> Take custom requests (a button appears on your song pages)</label>
      <label class="chk"><input type="checkbox" name="away" value="1" ${a.custom_away ? "checked" : ""}> Away mode: pause new requests for now</label>
      <label>What you accept</label><div class="chips">${Object.entries(CUSTOM.types).map(([k, t]) => `<label class="chip"><input type="checkbox" name="types" value="${k}" ${artistTypes(a).includes(k) ? "checked" : ""}>${esc(t)}</label>`).join("")}</div>
      <div class="two"><label>Prices from (Rp)<input name="min" type="number" min="${CUSTOM.minPriceIdr}" step="50000" value="${a.custom_min_idr}"></label>
      <label>Max jobs at the same time<input name="max_active" type="number" min="1" max="20" value="${a.custom_max_active}"></label></div>
      <p class="mut" style="font-size:14px">You keep ${Math.round(CUSTOM.artistShare * 100)}% of every custom order. Reply to requests within ${CUSTOM.replyHours} hours or they close.</p>
      <button class="btn">Save</button></form>`, { on: "dashboard" });
  const myArtist = (req) => db.prepare("SELECT * FROM artists WHERE user_id = ? ORDER BY created_at LIMIT 1").get(req.user.id);
  app.get("/dashboard/custom", requireUser, (req, res) => { const a = myArtist(req); a ? res.send(settings(req, a)) : res.redirect(303, "/artist"); });
  app.post("/dashboard/custom", requireUser, (req, res) => {
    const a = myArtist(req); if (!a) return res.redirect(303, "/artist");
    const types = [].concat(req.body.types || []).map(String).filter((t) => CUSTOM.types[t]);
    const min = Math.max(CUSTOM.minPriceIdr, Math.round(Number(req.body.min)) || a.custom_min_idr), max = Math.min(20, Math.max(1, Math.round(Number(req.body.max_active)) || 3));
    db.prepare("UPDATE artists SET custom_enabled = ?, custom_away = ?, custom_types = ?, custom_min_idr = ?, custom_max_active = ? WHERE id = ?")
      .run(req.body.enabled ? 1 : 0, req.body.away ? 1 : 0, JSON.stringify(types), min, max, a.id);
    res.send(settings(req, myArtist(req), "Saved."));
  });

  // ---------- admin: disputes, refunds, reported messages ----------
  app.get("/admin/requests", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const tok = esc(req.query.token);
    const disputes = db.prepare(`SELECT d.*, r.song_id, r.brief, r.buyer_user_id FROM disputes d JOIN custom_requests r ON r.id = d.request_id WHERE d.status = 'open' ORDER BY d.created_at`).all();
    const refunds = db.prepare("SELECT o.*, r.id AS rid FROM orders o JOIN custom_requests r ON r.id = o.request_id WHERE o.refund_status = 'due' ORDER BY o.created_at").all();
    const reported = db.prepare("SELECT m.*, r.id AS rid FROM messages m JOIN custom_requests r ON r.id = m.request_id WHERE m.reported = 1 ORDER BY m.created_at DESC LIMIT 50").all();
    const active = db.prepare("SELECT status, COUNT(*) n FROM custom_requests GROUP BY status").all();
    const thread = (rid) => db.prepare("SELECT sender, kind, body, created_at FROM messages WHERE request_id = ? ORDER BY created_at, rowid").all(rid)
      .map((m) => `<div style="font-size:13px"><b>${esc(m.sender)}</b> <span class="mut">${when(m.created_at)}</span> ${esc(m.kind === "text" || m.kind === "system" ? m.body : `[${m.kind}]`)}</div>`).join("");
    res.send(page("Custom requests admin", `<p><a href="/admin?token=${tok}">← Review queue</a> · <a href="/admin/payouts?token=${tok}">Payouts</a></p><h1>Custom requests</h1>
      <p class="mut">${active.map((a) => `${esc(STATUS[a.status]?.[0] || a.status)}: ${a.n}`).join(" · ") || "None yet."}</p>
      <h2>Open disputes (${disputes.length})</h2>${disputes.map((d) => {
        const r = getReq(db, d.request_id), o = paidOrder(db, d.request_id), dl = lastDelivery(db, d.request_id), acc = acceptedOffer(db, d.request_id);
        return `<div class="card"><b>${esc(r.buyer_name)} → ${esc(r.artist_name)} · “${esc(r.song_title)}”</b> <span class="mut">· opened by ${esc(d.opened_by)} ${when(d.created_at)}</span>
          <p><b>Reason:</b> ${esc(d.reason)}</p><p><b>Brief:</b> ${esc(r.brief)}</p><p><b>Offer:</b> ${esc(acc?.deliverables)} · ${idr(o?.amount_idr || 0)} · ${acc?.revisions} revisions</p>
          ${dl ? `<audio controls src="/admin/requests/${esc(r.id)}/file?token=${tok}" style="width:100%"></audio>` : `<p class="mut">Nothing delivered.</p>`}
          <details><summary>Chat</summary>${thread(r.id)}</details>
          <form method="post" action="/admin/requests/${esc(r.id)}/resolve?token=${tok}" class="row" style="margin-top:12px">
            <select name="resolution" style="max-width:240px"><option value="release">Release to artist</option><option value="partial">Partial refund</option><option value="refund">Full refund</option></select>
            <input name="refund" type="number" min="0" max="${o?.amount_idr || 0}" placeholder="Refund amount for partial" style="max-width:220px"><input name="note" placeholder="Note shown to both" style="max-width:260px"><button class="btn sm">Decide</button></form></div>`;
      }).join("") || `<p class="mut">No open disputes.</p>`}
      <h2>Refunds to send (${refunds.length})</h2><p class="mut">Refund card, e-wallet and QRIS payments in the Midtrans dashboard. Virtual-account payments: ask the buyer for a bank account and transfer manually. Then mark it sent.</p>
      ${refunds.map((o) => `<div class="card row" style="justify-content:space-between"><span><a href="/order/${esc(o.id)}">${esc(o.id)}</a> · ${esc(o.buyer_name)} &lt;${esc(o.buyer_email)}&gt; · <b>${idr(o.refunded_idr)}</b> of ${idr(o.amount_idr)} · Midtrans ref ${esc(o.provider_ref || "-")}</span>
        <form method="post" action="/admin/requests/${esc(o.rid)}/refunded?token=${tok}"><button class="btn sm">Mark refund sent</button></form></div>`).join("") || `<p class="mut">Nothing to refund.</p>`}
      <h2>Reported messages</h2>${reported.map((m) => `<div class="card"><a href="/admin/requests/${esc(m.rid)}/thread?token=${tok}">${esc(m.rid)}</a> · ${esc(m.sender)}: ${esc(m.body)}</div>`).join("") || `<p class="mut">None.</p>`}`, { wide: true }));
  });
  app.get("/admin/requests/:id/thread", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const msgs = db.prepare("SELECT * FROM messages WHERE request_id = ? ORDER BY created_at, rowid").all(req.params.id);
    res.send(page("Thread", `<h1>${esc(req.params.id)}</h1>${msgs.map((m) => `<p><b>${esc(m.sender)}</b> <span class="mut">${when(m.created_at)}</span> ${esc(m.body || `[${m.kind}]`)}</p>`).join("")}`));
  });
  app.get("/admin/requests/:id/file", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const d = lastDelivery(db, req.params.id);
    const file = d && path.join(privDir, path.basename(d.final_file));
    if (!file || !existsSync(file)) return res.status(404).send(notFound("File"));
    res.type(file.endsWith(".wav") ? "audio/wav" : "audio/mpeg"); createReadStream(file).pipe(res);
  });
  app.post("/admin/requests/:id/resolve", async (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    const r = getReq(db, req.params.id), o = r && paidOrder(db, r.id), d = r && db.prepare("SELECT * FROM disputes WHERE request_id = ? AND status = 'open'").get(r.id);
    const back = () => res.redirect(303, `/admin/requests?token=${encodeURIComponent(req.query.token)}`);
    if (!r || !o || !d || r.status !== "disputed") return back();
    const how = clean(req.body.resolution, 20), note = clean(req.body.note, 300), amt = Math.round(Number(req.body.refund));
    if (how === "partial" && !(amt > 0 && amt < o.amount_idr)) return back();
    db.prepare("UPDATE disputes SET status = 'resolved', resolution = ?, refund_idr = ?, admin_note = ?, resolved_at = ? WHERE id = ?")
      .run(how, how === "refund" ? o.amount_idr : how === "partial" ? amt : 0, note || null, iso(), d.id);
    const why = `Kliva resolved the dispute${note ? `: ${note}` : "."}`;
    if (how === "refund") refund(r.id, why);
    else {
      if (how === "partial") db.prepare("UPDATE orders SET refunded_idr = ?, refund_status = 'due', artist_share_idr = ? WHERE id = ?").run(amt, Math.floor((o.amount_idr - amt) * CUSTOM.artistShare), o.id);
      setStatus(r.id, d.prev_status); // complete() needs the paid states only
      await complete(r.id, `${why}${how === "partial" ? ` ${idr(amt)} goes back to ${r.buyer_name}, the rest is released to ${r.artist_name}.` : ` The money is released to ${r.artist_name}.`}`);
    }
    back();
  });
  app.post("/admin/requests/:id/refunded", (req, res) => {
    if (!isAdmin(req.query.token)) return res.status(404).send(notFound());
    db.prepare("UPDATE orders SET refund_status = 'sent' WHERE request_id = ? AND refund_status = 'due'").run(req.params.id);
    res.redirect(303, `/admin/requests?token=${encodeURIComponent(req.query.token)}`);
  });

  return { onPaid, sweep, complete };
}

// Small pieces other pages use.
export const songRequestCard = (db, s) => {
  const a = db.prepare("SELECT * FROM artists WHERE id = ?").get(s.artistId);
  if (!acceptsRequests(a)) return "";
  const types = artistTypes(a).filter((t) => CUSTOM.types[t]).map((t) => CUSTOM.types[t].toLowerCase());
  const rs = ratingSummary(db, a.id);
  return `<div class="card hb"><b>Need a custom version?</b>${rs.n ? ` <a href="/artists/${esc(a.id)}#reviews" style="text-decoration:none">${ratingLine(rs)}</a>` : ""} <span class="mut">${esc(a.name)} takes requests${types.length ? `: ${esc(types.join(", "))}` : ""}. From ${idr(a.custom_min_idr)}, and you only pay after you agree on the price.</span>
    <div><a class="btn ghost" href="/songs/${esc(s.id)}/request">Request a custom version</a></div></div>`;
};

export function dashboardCustom(db, user, artist) {
  const asBuyer = db.prepare("SELECT status, COUNT(*) n FROM custom_requests WHERE buyer_user_id = ? GROUP BY status").all(user.id);
  const asArtist = artist ? db.prepare("SELECT status, COUNT(*) n FROM custom_requests WHERE artist_id = ? GROUP BY status").all(artist.id) : [];
  const n = (rows, ...st) => rows.filter((r) => st.includes(r.status)).reduce((t, r) => t + r.n, 0);
  if (!asBuyer.length && !asArtist.length) return artist ? `<p class="mut" style="font-size:14px">Custom requests are ${artist.custom_enabled && !artist.custom_away ? "on" : "off"} for your songs · <a href="/dashboard/custom">settings</a></p>` : "";
  return `<h2>Custom requests</h2><div class="stats">
    ${artist ? `<a class="stat" href="/requests"><b>${n(asArtist, "open")}</b><span>need your quote</span></a><a class="stat" href="/requests"><b>${n(asArtist, "in_progress")}</b><span>to deliver</span></a>` : ""}
    ${asBuyer.length ? `<a class="stat" href="/requests"><b>${n(asBuyer, "offered", "delivered")}</b><span>waiting for you (offers, deliveries)</span></a>` : ""}
    </div><p style="font-size:14px"><a href="/requests">Open messages</a>${artist ? ` · <a href="/dashboard/custom">Custom request settings</a>` : ""}</p>`;
}
