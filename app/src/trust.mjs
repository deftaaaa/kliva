// Buyer trust: the things that make a brand or agency comfortable paying a small marketplace.
//  1. Reviews: after a custom request is completed the buyer rates the creator (1-5 stars + text);
//     the creator can reply once. Ratings show on the artist page and the "custom version" card.
//  2. Help, disputes and refunds for every order: report a copyright claim, a missing licence, a double
//     charge, or cancel within TRUST.refundDays if the song wasn't used. Admin decides; a refund revokes
//     the licence. (Custom requests in progress keep their own dispute flow in src/custom.mjs.)
//  3. Invoices: an Invoice / Kwitansi PDF with the buyer's company, NPWP and address, numbered per month.
//     Faktur pajak requests are recorded; Kliva can only issue them once it is a PKP (TRUST.pkp).
//  4. Content ID allowlisting: artists say whether a song is registered with YouTube Content ID (through
//     their distributor). Buyers add their channel at checkout or later; if the song is not registered the
//     channel is cleared at once, otherwise the artist allowlists it in their distributor dashboard and
//     marks it done. Claims on a licensed video go to the artist to release, with Kliva stepping in after
//     TRUST.whitelistHours.
import { config, TIERS, TRUST } from "./config.mjs";
import { newId } from "./db.mjs";
import { page, notFound, esc, idr } from "./views.mjs";
import { requireUser, isAdmin } from "./auth.mjs";
import { sendEmail, mails } from "./mailer.mjs";
import { invoicePdf, invoiceNumber, taxSplit, payLabel } from "./invoice.mjs";

const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const iso = (t = Date.now()) => new Date(t).toISOString();
const ms = (s) => s ? Date.parse(s.includes("T") ? s : s.replace(" ", "T") + "Z") : NaN;
const DAY = 864e5, HOUR = 36e5;
const day = (s) => s ? new Date(ms(s)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" }) : "";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const mailTo = (deps, to, subject, text) => to && !to.endsWith(".invalid") ? sendEmail(mails.custom(to, subject, text), deps) : null;
const parse = (s) => { try { return JSON.parse(s || "{}"); } catch { return {}; } };

// YouTube channel links we accept: /@handle, /channel/UC…, /c/name, /user/name.
const CHANNEL = /^https:\/\/(?:www\.|m\.)?youtube\.com\/(@[\w.\-]{3,30}|channel\/UC[\w-]{22}|c\/[\w.\-]{1,100}|user\/[\w.\-]{1,100})\/?$/;
export const normalizeChannel = (v) => {
  let s = clean(v, 200).replace(/^http:\/\//, "https://").replace(/[?#].*$/, "");
  if (/^@[\w.\-]{3,30}$/.test(s)) s = `https://www.youtube.com/${s}`;
  if (/^(www\.|m\.)?youtube\.com\//.test(s)) s = `https://${s}`;
  const m = s.match(CHANNEL);
  return m ? `https://www.youtube.com/${m[1]}` : null;
};
export const normalizeNpwp = (v) => { const d = String(v ?? "").replace(/\D/g, ""); return d.length === 15 || d.length === 16 ? d : null; };

export const ISSUE_KINDS = {
  claim: "My video got a copyright claim",
  not_issued: "I paid but didn't get a licence",
  double_charge: "I was charged twice",
  cancel: `Cancel and refund (within ${TRUST.refundDays} days, song not used yet)`,
  other: "Something else",
};
const ISSUE_STATUS = { open: ["Being reviewed", "pending"], resolved: ["Resolved", "live"], refunded: ["Refund approved", "live"], rejected: ["Closed, no refund", "failed"] };
const WL_STATUS = { requested: ["Waiting for the artist", "pending"], done: ["Allowlisted", "live"], not_needed: ["Clear, not in Content ID", "live"], rejected: ["Not possible", "failed"], removed: ["Removed", "expired"] };
const pill = (map, s) => `<span class="pill ${map[s]?.[1] || ""}">${esc(map[s]?.[0] || s)}</span>`;

// ---------- reviews ----------
export const ratingSummary = (db, artistId) => {
  const r = db.prepare("SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE artist_id = ? AND hidden = 0").get(artistId);
  return { avg: r.n ? Math.round(r.avg * 10) / 10 : 0, n: r.n };
};
export const stars = (v, size = 15) => `<span class="stars" style="--s:${Math.max(0, Math.min(5, v)) / 5 * 100}%;font-size:${size}px" role="img" aria-label="${esc(v)} out of 5 stars">★★★★★</span>`;
export const ratingLine = (s) => s.n ? `${stars(s.avg)} <b>${s.avg.toFixed(1)}</b> <span class="mut">(${s.n} review${s.n === 1 ? "" : "s"})</span>` : "";

export function reviewsSection(db, artistId) {
  const s = ratingSummary(db, artistId);
  if (!s.n) return "";
  const rows = db.prepare(`SELECT v.*, u.name, r.company, so.title FROM reviews v JOIN users u ON u.id = v.buyer_user_id JOIN custom_requests r ON r.id = v.request_id
    JOIN songs so ON so.id = r.song_id WHERE v.artist_id = ? AND v.hidden = 0 ORDER BY v.created_at DESC LIMIT 20`).all(artistId);
  const who = (v) => `${esc(v.name.split(/\s+/)[0])}${v.company ? `, ${esc(v.company)}` : ""}`;
  return `<h2 id="reviews">Reviews <span class="mut" style="font:500 15px Geist,sans-serif;letter-spacing:0">${ratingLine(s)}</span></h2>
    <p class="mut" style="font-size:14px;margin-top:-6px">Only buyers who paid for and received custom work can leave a review.</p>
    ${rows.map((v) => `<div class="card review">${stars(v.rating)} <span class="mut" style="font-size:13px">· ${who(v)} · custom “${esc(v.title)}” · ${day(v.created_at)}</span>
      ${v.body ? `<p style="margin:8px 0 0;white-space:pre-line">${esc(v.body)}</p>` : ""}
      ${v.reply ? `<div class="reply"><b>Reply from the artist</b><p style="margin:4px 0 0;white-space:pre-line">${esc(v.reply)}</p></div>` : ""}</div>`).join("")}`;
}

// Shown on a custom request page: review form or review, invoice link, refund status.
export function requestTrust(db, r, role, order) {
  let out = "";
  if (r.status === "completed") {
    const v = db.prepare("SELECT * FROM reviews WHERE request_id = ?").get(r.id);
    const canEdit = role === "buyer" && (!v || Date.now() - ms(v.created_at) < TRUST.reviewEditDays * DAY);
    if (role === "buyer" && canEdit) out += `<form class="card hb" method="post" action="/requests/${esc(r.id)}/review"><b>${v ? "Your review" : `How was working with ${esc(r.artist_name)}?`}</b>
      <p class="mut" style="font-size:14px;margin:4px 0 0">Your review helps other brands pick a creator. It shows your first name${r.company ? " and company" : ""}.</p>
      <fieldset class="rate" aria-label="Rating">${[5, 4, 3, 2, 1].map((n) => `<input type="radio" id="st${n}" name="rating" value="${n}" ${v?.rating === n ? "checked" : ""} required><label for="st${n}" title="${n} star${n > 1 ? "s" : ""}">★</label>`).join("")}</fieldset>
      <label>What went well, what could be better? (optional)<textarea name="body" maxlength="800" rows="3">${esc(v?.body)}</textarea></label>
      <button class="btn sm">${v ? "Update review" : "Post review"}</button></form>`;
    else if (v) out += `<div class="card review"><b>${role === "buyer" ? "Your review" : `Review from ${esc(r.buyer_name)}`}</b><br>${stars(v.rating)}${v.hidden ? ` <span class="pill failed">hidden by Kliva</span>` : ""}
      ${v.body ? `<p style="margin:8px 0 0;white-space:pre-line">${esc(v.body)}</p>` : ""}
      ${v.reply ? `<div class="reply"><b>Your reply</b><p style="margin:4px 0 0">${esc(v.reply)}</p></div>` : ""}
      ${role === "artist" ? `<form method="post" action="/reviews/${esc(v.id)}/reply"><label>${v.reply ? "Edit your public reply" : "Reply publicly (optional)"}<textarea name="reply" maxlength="600" rows="2" required>${esc(v.reply)}</textarea></label><button class="btn ghost sm">Save reply</button></form>` : ""}</div>`;
  }
  if (order && role === "buyer") {
    const refundLine = order.refund_status === "due" ? `<p class="shield" style="border-color:rgba(255,241,154,.5);background:rgba(255,241,154,.07)">Refund of ${idr(order.refunded_idr)} approved. We are sending it, usually within 7 working days.</p>`
      : order.refund_status === "sent" ? `<p class="shield">Refund of ${idr(order.refunded_idr)} sent.</p>` : "";
    out += `${refundLine}<p class="mut" style="font-size:14px"><a href="/order/${esc(order.id)}/invoice">Invoice and tax details</a>${r.status === "completed" ? ` · <a href="/order/${esc(order.id)}/youtube">Allowlist your YouTube channel</a> · <a href="/order/${esc(order.id)}/help">Get help</a>` : ""}</p>`;
  }
  return out;
}

// After any licence is issued: allowlist the channel the buyer gave at checkout.
export function onLicenceIssued(db, orderId, deps = {}) {
  const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  if (!o) return;
  let ch = o.yt_channel;
  if (!ch && o.user_id) ch = normalizeChannel(parse(db.prepare("SELECT billing FROM users WHERE id = ?").get(o.user_id)?.billing).channel);
  if (ch) addChannel(db, o, ch, deps);
}

function addChannel(db, o, channel, deps) {
  const s = db.prepare("SELECT s.*, a.name AS artist, a.email AS artist_email FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.id = ?").get(o.song_id);
  const status = s.content_id ? "requested" : "not_needed";
  const r = db.prepare("INSERT OR IGNORE INTO whitelists (id, order_id, song_id, channel_url, status, created_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(newId("wl"), o.id, s.id, channel, status, iso(), status === "not_needed" ? iso() : null);
  if (r.changes && status === "requested") mailTo(deps, s.artist_email, `Allowlist a channel for "${s.title}"`,
    `Hi ${s.artist},\n\n${o.buyer_company || o.buyer_name} licensed "${s.title}" on Kliva. Please allowlist (whitelist) this YouTube channel in your distributor's Content ID settings${s.cid_provider ? ` (${s.cid_provider})` : ""}, so their video is not claimed:\n\n${channel}\n\nThen mark it done within ${TRUST.whitelistHours} hours: ${config.baseUrl}/dashboard/content-id`);
  return { added: Boolean(r.changes), status };
}

// ---------- the module ----------
export function mountTrust(app, db, deps = {}) {
  const order = (id) => db.prepare(`SELECT o.*, s.title, s.content_id, s.cid_provider, a.id AS artist_id, a.name AS artist, a.email AS artist_email, l.id AS licence_id, l.status AS licence_status
    FROM orders o JOIN songs s ON s.id = o.song_id JOIN artists a ON a.id = s.artist_id LEFT JOIN licences l ON l.order_id = o.id WHERE o.id = ?`).get(id);
  // The order id works like the receipt link: whoever has it can get help, an invoice or an allowlist.
  const paidOrder = (req, res) => {
    const o = order(req.params.id);
    if (!o || !["paid", "refunded"].includes(o.status)) { res.status(404).send(notFound("Order")); return null; }
    return o;
  };
  const head = (o, title, eyebrow) => `<p><a href="${o.kind === "custom" ? `/requests/${esc(o.request_id)}` : `/order/${esc(o.id)}`}">← ${o.kind === "custom" ? "Custom request" : "Your order"}</a></p>
    <span class="eyebrow">${esc(eyebrow)}</span><h1>${title}</h1>
    <p class="mut">“${esc(o.title)}” by ${esc(o.artist)} · ${o.kind === "custom" ? "Custom · " : ""}${esc(TIERS[o.tier]?.name || o.tier)} · ${idr(o.amount_idr)} · paid ${day(o.paid_at)}${o.licence_id ? ` · licence <code>${esc(o.licence_id)}</code>` : ""}</p>`;
  const back = (res, url, msg) => res.redirect(303, `${url}${msg ? `?msg=${encodeURIComponent(msg)}` : ""}`);
  const flash = (req) => req.query.msg ? `<p class="notice">${esc(clean(req.query.msg, 300))}</p>` : "";
  const flashErr = (req) => req.query.err ? `<p class="err">${esc(clean(req.query.err, 300))}</p>` : "";

  // ---------- reviews ----------
  app.post("/requests/:id/review", requireUser, (req, res) => {
    const r = db.prepare("SELECT * FROM custom_requests WHERE id = ?").get(req.params.id);
    if (!r || r.buyer_user_id !== req.user.id) return res.status(404).send(notFound("Request"));
    const rating = Math.round(Number(req.body.rating)), body = clean(req.body.body, 800).replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?:\+?62|\b0)[\s.\-]?8[\d\s.\-]{6,14}\d/g, "•••");
    if (r.status !== "completed") return res.redirect(303, `/requests/${r.id}?err=${encodeURIComponent("You can review once the work is completed.")}`);
    if (!(rating >= 1 && rating <= 5)) return res.redirect(303, `/requests/${r.id}?err=${encodeURIComponent("Pick 1 to 5 stars.")}`);
    const v = db.prepare("SELECT * FROM reviews WHERE request_id = ?").get(r.id);
    if (v && Date.now() - ms(v.created_at) > TRUST.reviewEditDays * DAY) return res.redirect(303, `/requests/${r.id}?err=${encodeURIComponent("Reviews can be changed for 30 days.")}`);
    if (v) db.prepare("UPDATE reviews SET rating = ?, body = ?, updated_at = ? WHERE id = ?").run(rating, body || null, iso(), v.id);
    else {
      db.prepare("INSERT INTO reviews (id, request_id, artist_id, buyer_user_id, rating, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(newId("rev"), r.id, r.artist_id, req.user.id, rating, body || null, iso(), iso());
      const a = db.prepare("SELECT * FROM artists WHERE id = ?").get(r.artist_id);
      mailTo(deps, a?.email, `New ${rating}-star review`, `Hi ${a?.name},\n\n${req.user.name} rated your custom work ${rating}/5${body ? `:\n\n"${body}"` : "."}\n\nYou can reply publicly: ${config.baseUrl}/requests/${r.id}`);
    }
    res.redirect(303, `/requests/${r.id}#reviews`);
  });
  app.post("/reviews/:id/reply", requireUser, (req, res) => {
    const v = db.prepare("SELECT v.*, a.user_id FROM reviews v JOIN artists a ON a.id = v.artist_id WHERE v.id = ?").get(req.params.id);
    if (!v || v.user_id !== req.user.id) return res.status(404).send(notFound("Review"));
    const reply = clean(req.body.reply, 600);
    db.prepare("UPDATE reviews SET reply = ?, replied_at = ? WHERE id = ?").run(reply || null, reply ? iso() : null, v.id);
    res.redirect(303, `/requests/${v.request_id}`);
  });

  // ---------- help: claims, problems, refunds ----------
  app.get("/order/:id/help", (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const issues = db.prepare("SELECT * FROM order_issues WHERE order_id = ? ORDER BY created_at DESC").all(o.id);
    const withinRefund = o.kind === "fixed" && o.status === "paid" && Date.now() - ms(o.paid_at) < TRUST.refundDays * DAY;
    const kinds = Object.entries(ISSUE_KINDS).filter(([k]) => o.kind === "fixed" ? (k !== "cancel" || withinRefund) : ["claim", "other"].includes(k));
    const refund = o.refund_status === "due" ? `<p class="notice">Refund of <b>${idr(o.refunded_idr)}</b> approved. ${o.payment_type && /bank_transfer|echannel|cstore/.test(o.payment_type) ? "You paid by bank transfer or at a store, so we'll email you to ask for a bank account." : "It goes back to the way you paid."} Usually within 7 working days.</p>`
      : o.refund_status === "sent" ? `<p class="notice">Refund of <b>${idr(o.refunded_idr)}</b> sent.</p>` : "";
    res.send(page("Get help", `${head(o, "Get help with this licence", "Help and refunds")}${flash(req)}${flashErr(req)}${refund}
      <div class="card"><b>Got a copyright claim on YouTube?</b>
        <ol class="mut" style="font-size:14.5px;margin:8px 0 0;padding-left:20px">
          <li>In YouTube Studio open <i>Copyright</i> on the video, choose <i>Dispute</i>, and pick <i>I have a licence</i>.</li>
          <li>Paste your licence ID ${o.licence_id ? `<code>${esc(o.licence_id)}</code>` : ""} and this link: <code>${esc(config.baseUrl)}/verify/${esc(o.licence_id || "")}</code></li>
          <li>Tell us below too. We ask ${esc(o.artist)} to release it${o.content_id ? "" : " (this song is not registered with Content ID, so the claim is probably a mistake by another party; we will chase it)"} and step in if nothing happens within ${TRUST.whitelistHours} hours.</li></ol>
        <p style="margin:10px 0 0;font-size:14px"><a href="/order/${esc(o.id)}/youtube">Allowlist your channel</a> so new videos aren't claimed.</p></div>
      ${issues.length ? `<h2>Your reports</h2>${issues.map((i) => `<div class="card" style="padding:16px 20px">${pill(ISSUE_STATUS, i.status)} <b style="margin-left:6px">${esc(ISSUE_KINDS[i.kind] || i.kind)}</b> <span class="mut" style="font-size:13px">· ${day(i.created_at)}</span>
        <p style="margin:6px 0 0;font-size:14.5px;white-space:pre-line">${esc(i.details)}</p>${i.link ? `<p class="mut" style="font-size:13px;margin:4px 0 0">${esc(i.link)}</p>` : ""}${i.note ? `<p style="margin:8px 0 0;font-size:14px"><b>Kliva:</b> ${esc(i.note)}</p>` : ""}</div>`).join("")}` : ""}
      ${o.status === "refunded" ? "" : `<h2>Report a problem</h2><form class="card" method="post" action="/order/${esc(o.id)}/help">
        <label>What happened?<select name="kind" required>${kinds.map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join("")}</select></label>
        <label>Link to the video or post (for claims)<input name="link" type="url" maxlength="300" placeholder="https://youtube.com/watch?v=…"></label>
        <label>Details<textarea name="details" required minlength="10" maxlength="1500" rows="4" placeholder="What happened, and when?"></textarea></label>
        ${withinRefund ? `<label class="chk"><input type="checkbox" name="unused" value="1"> For a cancellation: I haven't published anything with this song.</label>` : ""}
        <p class="mut" style="font-size:14px">We reply within 2 working days by email to ${esc(o.buyer_email)}. Refund rules: <a href="/refund">Kebijakan Refund</a>.${o.kind === "custom" ? " For custom work that isn't finished yet, open a dispute in the request chat instead." : ""}</p>
        <button class="btn">Send report</button></form>`}`));
  });
  app.post("/order/:id/help", (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const url = `/order/${o.id}/help`;
    const kind = clean(req.body.kind, 20), details = clean(req.body.details, 1500), link = clean(req.body.link, 300);
    const withinRefund = o.kind === "fixed" && Date.now() - ms(o.paid_at) < TRUST.refundDays * DAY;
    const err = o.status === "refunded" ? "This order was already refunded."
      : !ISSUE_KINDS[kind] || (o.kind === "custom" && !["claim", "other"].includes(kind)) ? "Pick what happened."
      : details.length < 10 ? "Tell us what happened in a sentence or two."
      : link && !/^https:\/\/\S+$/.test(link) ? "The link should start with https://"
      : kind === "claim" && !link ? "Add the link to the claimed video."
      : kind === "cancel" && !withinRefund ? `Cancellations are possible within ${TRUST.refundDays} days of buying.`
      : kind === "cancel" && req.body.unused !== "1" ? "Cancellations are only possible if you haven't published anything with the song. Tick the box to confirm."
      : db.prepare("SELECT 1 FROM order_issues WHERE order_id = ? AND status = 'open' AND kind = ?").get(o.id, kind) ? "You already reported this. We'll get back to you soon." : "";
    if (err) return res.redirect(303, `${url}?err=${encodeURIComponent(err)}`);
    db.prepare("INSERT INTO order_issues (id, order_id, kind, details, link, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(newId("iss"), o.id, kind, details, link || null, iso());
    mailTo(deps, o.buyer_email, `We got your report: "${o.title}"`, `Hi ${o.buyer_name},\n\nWe received your report (${ISSUE_KINDS[kind]}) and will reply within 2 working days.\n\nFollow it here: ${config.baseUrl}${url}`);
    mailTo(deps, config.business.email, `[Kliva] New ${kind} report on ${o.id}`, `${o.buyer_name} <${o.buyer_email}> on "${o.title}":\n\n${details}\n${link}\n\nAdmin: ${config.baseUrl}/admin/trust`);
    if (kind === "claim") mailTo(deps, o.artist_email, `Claim on a licensed video: "${o.title}"`,
      `Hi ${o.artist},\n\n${o.buyer_company || o.buyer_name} has a valid Kliva licence (${o.licence_id}) for "${o.title}", but their video got a copyright claim:\n\n${link}\n\n${o.content_id ? "Please release the claim in your distributor's Content ID dashboard and allowlist their channel." : "Kliva has this song as not registered with Content ID. If your distributor did register it, please release the claim and update the song in your dashboard."}\nThen mark it released: ${config.baseUrl}/dashboard/content-id`);
    back(res, url, "Thanks. We got your report and emailed you a copy.");
  });

  // ---------- YouTube allowlisting per licence ----------
  app.get("/order/:id/youtube", (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const rows = db.prepare("SELECT * FROM whitelists WHERE order_id = ? ORDER BY created_at").all(o.id);
    const can = o.status === "paid" && o.licence_id && rows.filter((w) => w.status !== "removed").length < TRUST.maxChannels;
    res.send(page("YouTube allowlist", `${head(o, "Keep your videos claim-free", "YouTube Content ID")}${flash(req)}${flashErr(req)}
      <div class="card">${o.content_id
        ? `<p style="margin:0">“${esc(o.title)}” is registered with YouTube Content ID${o.cid_provider ? ` through ${esc(o.cid_provider)}` : ""}. Add the channels where you'll publish, and ${esc(o.artist)} allowlists them so your videos are not claimed. You'll get an email when it's done.</p>`
        : `<p style="margin:0"><span class="ok">✓</span> “${esc(o.title)}” is not registered with Content ID, so YouTube should not claim it. Add your channel anyway: we keep it on your licence and it shows on the verify page, so you can prove your rights quickly if anyone claims it.</p>`}</div>
      ${rows.length ? `<div class="card"><table><tr><th>Channel</th><th>Status</th><th>Since</th></tr>${rows.map((w) => `<tr><td><a href="${esc(w.channel_url)}" rel="noopener nofollow" target="_blank">${esc(w.channel_url.replace("https://www.youtube.com/", ""))}</a>${w.note ? `<br><span class="mut" style="font-size:13px">${esc(w.note)}</span>` : ""}</td><td>${pill(WL_STATUS, w.status)}</td><td>${day(w.done_at || w.created_at)}</td></tr>`).join("")}</table></div>` : ""}
      ${can ? `<form class="card" method="post" action="/order/${esc(o.id)}/youtube"><label>YouTube channel link or @handle<input name="channel" required maxlength="200" placeholder="https://www.youtube.com/@yourbrand"></label>
        <p class="mut" style="font-size:14px">Up to ${TRUST.maxChannels} channels per licence. They must be channels you own or publish this production on.</p><button class="btn">Add channel</button></form>`
        : o.status !== "paid" ? `<p class="mut">This licence was refunded, so channels can't be added.</p>` : rows.length >= TRUST.maxChannels ? `<p class="mut">You've added the maximum of ${TRUST.maxChannels} channels.</p>` : ""}`));
  });
  app.post("/order/:id/youtube", (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const url = `/order/${o.id}/youtube`, ch = normalizeChannel(req.body.channel);
    const n = db.prepare("SELECT COUNT(*) n FROM whitelists WHERE order_id = ? AND status != 'removed'").get(o.id).n;
    const err = o.status !== "paid" || !o.licence_id ? "This order has no valid licence." : !ch ? "Paste a YouTube channel link like https://www.youtube.com/@name or a handle like @name."
      : n >= TRUST.maxChannels ? `Up to ${TRUST.maxChannels} channels per licence.` : "";
    if (err) return res.redirect(303, `${url}?err=${encodeURIComponent(err)}`);
    const r = addChannel(db, o, ch, deps);
    back(res, url, !r.added ? "That channel is already on this licence." : r.status === "not_needed" ? "Added. This song isn't in Content ID, so you're clear." : `Added. We asked ${o.artist} to allowlist it.`);
  });

  // ---------- invoices + faktur pajak ----------
  const billingOf = (userId) => userId ? parse(db.prepare("SELECT billing FROM users WHERE id = ?").get(userId)?.billing) : {};
  const getInvoice = (orderId) => db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(orderId);
  app.get("/order/:id/invoice", (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const inv = getInvoice(o.id);
    if (!inv) {
      const b = { name: o.buyer_name, company: o.buyer_company, email: o.buyer_email, ...Object.fromEntries(Object.entries(billingOf(o.user_id)).filter(([, v]) => v)) };
      return res.send(page("Invoice", `${head(o, "Get your invoice", "Invoice")}${flashErr(req)}
        <form class="card" method="post" action="/order/${esc(o.id)}/invoice"><p class="mut" style="margin:0 0 4px;font-size:14px">Check the details. They are printed on the invoice and can't be changed afterwards.</p>
          <label>Name<input name="name" required maxlength="100" value="${esc(b.name)}"></label>
          <label>Company or brand (optional)<input name="company" maxlength="120" value="${esc(b.company)}"></label>
          <div class="two"><label>NPWP (optional, 15 or 16 digits)<input name="npwp" maxlength="25" inputmode="numeric" value="${esc(b.npwp)}"></label>
          <label>Invoice email<input name="email" type="email" required maxlength="200" value="${esc(b.email)}"></label></div>
          <label>Billing address (optional)<textarea name="address" maxlength="300" rows="2">${esc(b.address)}</textarea></label>
          ${o.user_id ? `<label class="chk"><input type="checkbox" name="save" value="1" checked> Use these details for my next invoices</label>` : ""}
          <button class="btn">Create invoice</button></form>`));
    }
    const x = taxSplit(inv.amount_idr, Boolean(inv.pkp));
    const faktur = !inv.bill_npwp ? `<p class="mut" style="font-size:14px">Need a faktur pajak? It needs your NPWP on the invoice. <a href="/kontak">Contact us</a> to correct the invoice.</p>`
      : inv.faktur_status === "issued" ? `<p><span class="pill live">Faktur pajak issued</span> No. <code>${esc(inv.faktur_number)}</code></p>`
      : inv.faktur_status === "requested" ? `<p><span class="pill pending">Faktur pajak requested</span> ${TRUST.pkp ? "We'll email it within 5 working days." : "Kliva is not a PKP yet, so we can't issue faktur pajak today. We've recorded your request and will email you when we can."}</p>`
      : `<form method="post" action="/order/${esc(o.id)}/faktur"><p class="mut" style="font-size:14px;margin:0">${TRUST.pkp ? "Your company can credit the PPN with a faktur pajak." : "Kliva is not a PKP yet, so prices carry no PPN and we can't issue faktur pajak yet. Tell us you need one and we'll email you when we can."}</p><button class="btn ghost sm">Request faktur pajak</button></form>`;
    res.send(page("Invoice", `${head(o, `Invoice <span class="mono" style="font-size:.5em;vertical-align:middle">${esc(invoiceNumber(inv.period, inv.seq))}</span>`, "Invoice")}${flash(req)}${flashErr(req)}
      <div class="card"><div class="kv"><span>Billed to</span><b>${esc([inv.bill_company, inv.bill_name].filter(Boolean).join(" · "))}</b></div>
        ${inv.bill_npwp ? `<div class="kv"><span>NPWP</span><b class="mono">${esc(inv.bill_npwp)}</b></div>` : ""}
        ${x.pkp ? `<div class="kv"><span>Price</span><b>${idr(x.base)}</b></div><div class="kv"><span>PPN</span><b>${idr(x.ppn)}</b></div>` : ""}
        <div class="kv"><span>Total paid</span><b>${idr(inv.amount_idr)}</b></div><div class="kv"><span>Payment</span><b>${esc(payLabel(o))}</b></div>
        <div class="row"><a class="btn" href="/order/${esc(o.id)}/invoice.pdf">Download invoice (PDF)</a></div></div>
      <div class="card"><b>Faktur pajak</b>${faktur}</div>`));
  });
  app.post("/order/:id/invoice", (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const url = `/order/${o.id}/invoice`;
    if (getInvoice(o.id)) return back(res, url);
    const b = { name: clean(req.body.name, 100), company: clean(req.body.company, 120), email: clean(req.body.email, 200).toLowerCase(), address: clean(req.body.address, 300), npwpRaw: clean(req.body.npwp, 25) };
    const npwp = b.npwpRaw ? normalizeNpwp(b.npwpRaw) : "";
    const err = !b.name ? "Name is required." : !EMAIL.test(b.email) ? "Enter a valid email." : npwp === null ? "NPWP must be 15 or 16 digits." : "";
    if (err) return res.redirect(303, `${url}?err=${encodeURIComponent(err)}`);
    const paid = new Date(ms(o.paid_at) || Date.now());
    const period = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Asia/Jakarta" }).format(paid).replace("-", "");
    const x = taxSplit(o.amount_idr);
    db.exec("BEGIN IMMEDIATE");
    try {
      const seq = db.prepare("SELECT COALESCE(MAX(seq),0)+1 n FROM invoices WHERE period = ?").get(period).n;
      db.prepare(`INSERT INTO invoices (id, order_id, period, seq, bill_name, bill_company, bill_npwp, bill_address, bill_email, amount_idr, dpp_idr, ppn_idr, pkp, issued_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(newId("inv"), o.id, period, seq, b.name, b.company || null, npwp || null, b.address || null, b.email, o.amount_idr, x.dpp, x.ppn, x.pkp ? 1 : 0, iso());
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    if (o.user_id && req.body.save === "1") {
      const cur = billingOf(o.user_id);
      db.prepare("UPDATE users SET billing = ? WHERE id = ?").run(JSON.stringify({ ...cur, company: b.company, npwp: npwp || "", address: b.address, email: b.email }), o.user_id);
    }
    back(res, url, "Invoice created.");
  });
  app.get("/order/:id/invoice.pdf", async (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const inv = getInvoice(o.id);
    if (!inv) return res.redirect(303, `/order/${o.id}/invoice`);
    res.type("application/pdf").set("Content-Disposition", `inline; filename="kliva-invoice-${inv.period}-${inv.seq}.pdf"`).send(await invoicePdf(inv, o));
  });
  app.post("/order/:id/faktur", (req, res) => {
    const o = paidOrder(req, res); if (!o) return;
    const inv = getInvoice(o.id), url = `/order/${o.id}/invoice`;
    if (!inv?.bill_npwp) return res.redirect(303, `${url}?err=${encodeURIComponent("A faktur pajak needs your NPWP on the invoice.")}`);
    if (inv.faktur_status === "none") {
      db.prepare("UPDATE invoices SET faktur_status = 'requested', faktur_requested_at = ? WHERE id = ?").run(iso(), inv.id);
      mailTo(deps, config.business.email, `[Kliva] Faktur pajak request ${invoiceNumber(inv.period, inv.seq)}`, `${inv.bill_company || inv.bill_name} (NPWP ${inv.bill_npwp}) asked for a faktur pajak.${TRUST.pkp ? "" : " Kliva is not PKP yet: request only recorded."}\n\n${config.baseUrl}/admin/trust`);
    }
    back(res, url, TRUST.pkp ? "Requested. We'll email your faktur pajak." : "Recorded. We'll email you when Kliva can issue faktur pajak.");
  });

  // ---------- buyer billing profile ----------
  const billingForm = (req, msg = "", err = "") => {
    const b = billingOf(req.user.id);
    return page("Billing details", `<p><a href="/dashboard">← Dashboard</a></p><span class="eyebrow">Dashboard</span><h1>Billing and YouTube</h1>${msg ? `<p class="notice">${esc(msg)}</p>` : ""}${err ? `<p class="err">${esc(err)}</p>` : ""}
      <form class="card" method="post" action="/dashboard/billing"><p class="mut" style="margin:0;font-size:14px">Used for new invoices and to allowlist your channel on every licence you buy.</p>
        <label>Company or brand<input name="company" maxlength="120" value="${esc(b.company)}"></label>
        <div class="two"><label>NPWP (15 or 16 digits)<input name="npwp" maxlength="25" inputmode="numeric" value="${esc(b.npwp)}"></label>
        <label>Invoice email<input name="email" type="email" maxlength="200" value="${esc(b.email || req.user.email)}"></label></div>
        <label>Billing address<textarea name="address" maxlength="300" rows="2">${esc(b.address)}</textarea></label>
        <label>Your YouTube channel (allowlisted automatically on each new licence)<input name="channel" maxlength="200" placeholder="https://www.youtube.com/@yourbrand" value="${esc(b.channel)}"></label>
        <button class="btn">Save</button></form>`, { on: "dashboard" });
  };
  app.get("/dashboard/billing", requireUser, (req, res) => res.send(billingForm(req)));
  app.post("/dashboard/billing", requireUser, (req, res) => {
    const npwpRaw = clean(req.body.npwp, 25), npwp = npwpRaw ? normalizeNpwp(npwpRaw) : "";
    const chRaw = clean(req.body.channel, 200), channel = chRaw ? normalizeChannel(chRaw) : "";
    const email = clean(req.body.email, 200).toLowerCase();
    const err = npwp === null ? "NPWP must be 15 or 16 digits." : channel === null ? "Paste a YouTube channel link like https://www.youtube.com/@name." : email && !EMAIL.test(email) ? "Enter a valid email." : "";
    if (err) return res.status(400).send(billingForm(req, "", err));
    db.prepare("UPDATE users SET billing = ? WHERE id = ?").run(JSON.stringify({ company: clean(req.body.company, 120), npwp, email, address: clean(req.body.address, 300), channel }), req.user.id);
    res.send(billingForm(req, "Saved."));
  });

  // ---------- artist: Content ID settings, allowlist requests, claims ----------
  const myArtist = (req) => db.prepare("SELECT * FROM artists WHERE user_id = ? ORDER BY created_at LIMIT 1").get(req.user.id);
  const artistTasks = (artistId) => ({
    wl: db.prepare(`SELECT w.*, s.title, o.buyer_name, o.buyer_company, o.id AS oid FROM whitelists w JOIN songs s ON s.id = w.song_id JOIN orders o ON o.id = w.order_id
      WHERE s.artist_id = ? AND w.status = 'requested' ORDER BY w.created_at`).all(artistId),
    claims: db.prepare(`SELECT i.*, s.title, o.buyer_name, o.buyer_company, l.id AS lic FROM order_issues i JOIN orders o ON o.id = i.order_id JOIN songs s ON s.id = o.song_id
      LEFT JOIN licences l ON l.order_id = o.id WHERE s.artist_id = ? AND i.kind = 'claim' AND i.status = 'open' ORDER BY i.created_at`).all(artistId),
  });
  app.get("/dashboard/content-id", requireUser, (req, res) => {
    const a = myArtist(req); if (!a) return res.redirect(303, "/artist");
    const songs = db.prepare("SELECT * FROM songs WHERE artist_id = ? AND status != 'rejected' ORDER BY created_at DESC").all(a.id);
    const t = artistTasks(a.id);
    const overdue = (c) => Date.now() - ms(c) > TRUST.whitelistHours * HOUR ? ` <span class="pill failed">overdue</span>` : "";
    res.send(page("Content ID", `<p><a href="/dashboard">← Dashboard</a></p><span class="eyebrow">Dashboard</span><h1>Content ID and claims</h1>${flash(req)}
      <p class="mut">Buyers pay to use your song without claims. If your distributor registered a song with YouTube Content ID, allowlist buyers' channels there and release claims on licensed videos within ${TRUST.whitelistHours} hours.</p>
      <h2>Claims to release (${t.claims.length})</h2>${t.claims.map((c) => `<div class="card"><b>“${esc(c.title)}”</b> · ${esc(c.buyer_company || c.buyer_name)} · licence <a href="/verify/${esc(c.lic)}">${esc(c.lic)}</a>${overdue(c.created_at)}
        <p style="margin:6px 0 0"><a href="${esc(c.link)}" rel="noopener nofollow" target="_blank">${esc(c.link)}</a></p><p class="mut" style="font-size:14px;margin:4px 0 0">${esc(c.details)}</p>
        <form method="post" action="/dashboard/content-id/claims/${esc(c.id)}" class="row"><button class="btn sm">I released the claim</button></form></div>`).join("") || `<p class="mut">No claims. 🎉</p>`}
      <h2>Channels to allowlist (${t.wl.length})</h2>${t.wl.map((w) => `<div class="card row" style="justify-content:space-between"><div><b>“${esc(w.title)}”</b> · ${esc(w.buyer_company || w.buyer_name)}${overdue(w.created_at)}<br><a href="${esc(w.channel_url)}" rel="noopener nofollow" target="_blank">${esc(w.channel_url)}</a></div>
        <form method="post" action="/dashboard/content-id/whitelists/${esc(w.id)}" class="row"><button class="btn sm" name="status" value="done">Done, allowlisted</button><button class="btn ghost sm" name="status" value="rejected">Can't</button></form></div>`).join("") || `<p class="mut">Nothing to allowlist.</p>`}
      <h2>Your songs</h2><div class="card"><table><tr><th>Song</th><th>Registered with Content ID?</th></tr>${songs.map((s) => `<tr><td>${esc(s.title)}</td><td>
        <form method="post" action="/dashboard/content-id/songs/${esc(s.id)}" class="row" style="gap:8px"><select name="content_id" style="max-width:150px;min-height:40px;padding:6px 12px"><option value="0">No</option><option value="1" ${s.content_id ? "selected" : ""}>Yes</option></select>
        <input name="provider" maxlength="60" placeholder="Distributor (e.g. DistroKid)" value="${esc(s.cid_provider)}" style="max-width:220px;min-height:40px;padding:6px 12px"><button class="btn ghost sm" style="margin:0">Save</button></form></td></tr>`).join("")}</table></div>`, { on: "dashboard", wide: true }));
  });
  app.post("/dashboard/content-id/songs/:id", requireUser, (req, res) => {
    const a = myArtist(req); if (!a) return res.redirect(303, "/artist");
    const on = req.body.content_id === "1" ? 1 : 0;
    db.prepare("UPDATE songs SET content_id = ?, cid_provider = ? WHERE id = ? AND artist_id = ?").run(on, on ? clean(req.body.provider, 60) || null : null, req.params.id, a.id);
    // Turning Content ID on: channels already on licences need allowlisting now.
    if (on) db.prepare("UPDATE whitelists SET status = 'requested', done_at = NULL WHERE song_id = ? AND status = 'not_needed'").run(req.params.id);
    back(res, "/dashboard/content-id", "Saved.");
  });
  app.post("/dashboard/content-id/whitelists/:id", requireUser, (req, res) => {
    const a = myArtist(req); if (!a) return res.redirect(303, "/artist");
    const w = db.prepare("SELECT w.*, s.title, o.buyer_email, o.buyer_name FROM whitelists w JOIN songs s ON s.id = w.song_id JOIN orders o ON o.id = w.order_id WHERE w.id = ? AND s.artist_id = ?").get(req.params.id, a.id);
    if (!w || w.status !== "requested") return back(res, "/dashboard/content-id");
    const status = req.body.status === "done" ? "done" : "rejected";
    db.prepare("UPDATE whitelists SET status = ?, done_at = ?, note = ? WHERE id = ?").run(status, iso(), status === "rejected" ? "The artist couldn't allowlist this channel. Kliva will follow up." : null, w.id);
    if (status === "done") mailTo(deps, w.buyer_email, `Your channel is allowlisted for "${w.title}"`, `Hi ${w.buyer_name},\n\n${w.channel_url} is now allowlisted for "${w.title}". Videos using it should not be claimed.\n\n${config.baseUrl}/order/${w.order_id}/youtube`);
    else mailTo(deps, config.business.email, `[Kliva] Allowlist refused on ${w.order_id}`, `${a.name} could not allowlist ${w.channel_url} for "${w.title}". Follow up: ${config.baseUrl}/admin/trust`);
    back(res, "/dashboard/content-id", status === "done" ? "Thanks, the buyer was told." : "Noted. Kliva will follow up with the buyer.");
  });
  app.post("/dashboard/content-id/claims/:id", requireUser, (req, res) => {
    const a = myArtist(req); if (!a) return res.redirect(303, "/artist");
    const i = db.prepare("SELECT i.*, s.title, o.buyer_email, o.buyer_name FROM order_issues i JOIN orders o ON o.id = i.order_id JOIN songs s ON s.id = o.song_id WHERE i.id = ? AND s.artist_id = ? AND i.kind = 'claim'").get(req.params.id, a.id);
    if (!i || i.status !== "open") return back(res, "/dashboard/content-id");
    db.prepare("UPDATE order_issues SET status = 'resolved', note = ?, resolved_at = ? WHERE id = ?").run(`${a.name} released the claim.`, iso(), i.id);
    mailTo(deps, i.buyer_email, `Claim released: "${i.title}"`, `Hi ${i.buyer_name},\n\n${a.name} released the claim on ${i.link}. It can take YouTube a day to update. If it's still there after that, reply to this email.\n\n${config.baseUrl}/order/${i.order_id}/help`);
    back(res, "/dashboard/content-id", "Thanks, the buyer was told.");
  });

  // ---------- admin ----------
  const adminOnly = (req, res) => { if (isAdmin(req.query.token)) return true; res.status(404).send(notFound()); return false; };
  const toAdmin = (req, res) => res.redirect(303, `/admin/trust?token=${encodeURIComponent(req.query.token)}`);
  app.get("/admin/trust", (req, res) => {
    if (!adminOnly(req, res)) return;
    const tok = esc(req.query.token);
    const issues = db.prepare(`SELECT i.*, o.buyer_name, o.buyer_email, o.amount_idr, o.kind AS okind, o.paid_at, s.title, a.name AS artist FROM order_issues i JOIN orders o ON o.id = i.order_id
      JOIN songs s ON s.id = o.song_id JOIN artists a ON a.id = s.artist_id WHERE i.status = 'open' ORDER BY i.created_at`).all();
    const refunds = db.prepare("SELECT o.*, s.title FROM orders o JOIN songs s ON s.id = o.song_id WHERE o.refund_status = 'due' ORDER BY o.created_at").all();
    const wl = db.prepare(`SELECT w.*, s.title, a.name AS artist, a.email AS artist_email FROM whitelists w JOIN songs s ON s.id = w.song_id JOIN artists a ON a.id = s.artist_id
      WHERE w.status IN ('requested','rejected') ORDER BY w.created_at`).all();
    const fakturs = db.prepare("SELECT * FROM invoices WHERE faktur_status = 'requested' ORDER BY faktur_requested_at").all();
    const reviews = db.prepare("SELECT v.*, a.name AS artist, u.name AS buyer FROM reviews v JOIN artists a ON a.id = v.artist_id JOIN users u ON u.id = v.buyer_user_id ORDER BY v.created_at DESC LIMIT 30").all();
    const late = (c) => Date.now() - ms(c) > TRUST.whitelistHours * HOUR;
    res.send(page("Trust admin", `<p><a href="/admin?token=${tok}">← Review queue</a> · <a href="/admin/requests?token=${tok}">Custom requests</a></p><h1>Help, refunds and claims</h1>
      <p class="mut">Tax: ${TRUST.pkp ? "PKP on, invoices include PPN" : "not PKP (set TAX_PKP=true once Kliva is a PKP)"} · Seller NPWP on invoices: ${config.business.npwp ? "set" : "not set (BUSINESS_NPWP)"}</p>
      <h2>Open reports (${issues.length})</h2>${issues.map((i) => `<div class="card"><b>${esc(ISSUE_KINDS[i.kind] || i.kind)}</b> · “${esc(i.title)}” by ${esc(i.artist)} · ${esc(i.buyer_name)} &lt;${esc(i.buyer_email)}&gt; · ${idr(i.amount_idr)} · paid ${day(i.paid_at)} · reported ${day(i.created_at)}${i.kind === "claim" && late(i.created_at) ? ` <span class="pill failed">artist overdue</span>` : ""}
        <p style="margin:6px 0 0;white-space:pre-line">${esc(i.details)}</p>${i.link ? `<p><a href="${esc(i.link)}" rel="noopener nofollow" target="_blank">${esc(i.link)}</a></p>` : ""}
        <p style="font-size:14px"><a href="/order/${esc(i.order_id)}/help">Buyer's view</a> · <a href="/order/${esc(i.order_id)}/youtube">Channels</a></p>
        <form method="post" action="/admin/issues/${esc(i.id)}?token=${tok}" class="row"><input name="note" maxlength="300" placeholder="Note to the buyer" style="max-width:360px">
          <button class="btn sm" name="action" value="resolve">Resolved</button>${i.okind === "fixed" ? `<button class="btn ghost sm" name="action" value="refund">Full refund + revoke licence</button>` : ""}<button class="btn ghost sm" name="action" value="reject">Close, no refund</button></form></div>`).join("") || `<p class="mut">No open reports.</p>`}
      <h2>Refunds to send (${refunds.length})</h2><p class="mut">Card, e-wallet and QRIS: refund in the Midtrans dashboard. Virtual account and stores: ask the buyer for a bank account and transfer. Then mark it sent.</p>
      ${refunds.map((o) => `<div class="card row" style="justify-content:space-between"><span>${esc(o.id)} · “${esc(o.title)}” · ${esc(o.buyer_name)} &lt;${esc(o.buyer_email)}&gt; · <b>${idr(o.refunded_idr)}</b> · ${esc(payLabel(o))} · ref ${esc(o.provider_ref || "-")}</span>
        <form method="post" action="/admin/orders/${esc(o.id)}/refunded?token=${tok}"><button class="btn sm">Mark refund sent</button></form></div>`).join("") || `<p class="mut">Nothing to refund.</p>`}
      <h2>YouTube allowlist (${wl.length})</h2>${wl.map((w) => `<div class="card row" style="justify-content:space-between"><span>${pill(WL_STATUS, w.status)} “${esc(w.title)}” · ${esc(w.artist)} &lt;${esc(w.artist_email)}&gt; · <a href="${esc(w.channel_url)}" rel="noopener nofollow" target="_blank">${esc(w.channel_url)}</a> · ${day(w.created_at)}${w.status === "requested" && late(w.created_at) ? ` <span class="pill failed">overdue</span>` : ""}</span>
        <form method="post" action="/admin/whitelists/${esc(w.id)}?token=${tok}" class="row"><button class="btn sm" name="status" value="done">Mark allowlisted</button><button class="btn ghost sm" name="status" value="not_needed">Not in Content ID</button></form></div>`).join("") || `<p class="mut">Nothing waiting.</p>`}
      <h2>Faktur pajak requests (${fakturs.length})</h2>${fakturs.map((f) => `<div class="card row" style="justify-content:space-between"><span>${esc(invoiceNumber(f.period, f.seq))} · ${esc(f.bill_company || f.bill_name)} · NPWP <code>${esc(f.bill_npwp)}</code> · ${idr(f.amount_idr)} · asked ${day(f.faktur_requested_at)}</span>
        ${TRUST.pkp ? `<form method="post" action="/admin/invoices/${esc(f.id)}/faktur?token=${tok}" class="row"><input name="number" required maxlength="40" placeholder="Nomor faktur from Coretax" style="max-width:240px"><button class="btn sm">Issued</button></form>` : `<span class="mut">Recorded only: not PKP yet</span>`}</div>`).join("") || `<p class="mut">None.</p>`}
      <h2>Latest reviews</h2>${reviews.map((v) => `<div class="card row" style="justify-content:space-between"><span>${stars(v.rating)} ${esc(v.buyer)} → ${esc(v.artist)}: ${esc(v.body || "")}${v.hidden ? ` <span class="pill failed">hidden</span>` : ""}</span>
        <form method="post" action="/admin/reviews/${esc(v.id)}?token=${tok}"><button class="btn ghost sm" name="hidden" value="${v.hidden ? 0 : 1}">${v.hidden ? "Show" : "Hide"}</button></form></div>`).join("") || `<p class="mut">No reviews yet.</p>`}`, { wide: true }));
  });
  app.post("/admin/issues/:id", (req, res) => {
    if (!adminOnly(req, res)) return;
    const i = db.prepare("SELECT * FROM order_issues WHERE id = ? AND status = 'open'").get(req.params.id);
    const o = i && order(i.order_id);
    if (!i || !o) return toAdmin(req, res);
    const action = clean(req.body.action, 10), note = clean(req.body.note, 300);
    if (action === "refund" && o.kind === "fixed" && o.status === "paid") {
      db.prepare("UPDATE orders SET status = 'refunded', refunded_idr = amount_idr, refund_status = 'due' WHERE id = ?").run(o.id);
      db.prepare("UPDATE licences SET status = 'revoked' WHERE order_id = ?").run(o.id);
      db.prepare("UPDATE whitelists SET status = 'removed' WHERE order_id = ?").run(o.id);
      db.prepare("UPDATE order_issues SET status = 'refunded', note = ?, resolved_at = ? WHERE id = ?").run(note || "Refund approved. The licence is cancelled.", iso(), i.id);
      mailTo(deps, o.buyer_email, `Refund approved: "${o.title}"`, `Hi ${o.buyer_name},\n\nWe approved a refund of ${idr(o.amount_idr)}. ${note ? `${note}\n\n` : ""}It usually arrives within 7 working days. Licence ${o.licence_id} is now cancelled, so please don't publish new content with this song.\n\n${config.baseUrl}/order/${o.id}/help`);
      mailTo(deps, o.artist_email, `A licence for "${o.title}" was refunded`, `Hi ${o.artist},\n\nThe buyer's licence ${o.licence_id} was refunded under Kliva's refund policy, so this sale no longer counts towards your earnings. If you were already paid for it, it is deducted from your next payout.\n\n${config.baseUrl}/dashboard`);
    } else if (action === "resolve" || action === "reject" || action === "refund") {
      const status = action === "reject" ? "rejected" : "resolved";
      db.prepare("UPDATE order_issues SET status = ?, note = ?, resolved_at = ? WHERE id = ?").run(status, note || null, iso(), i.id);
      mailTo(deps, o.buyer_email, `Update on your report: "${o.title}"`, `Hi ${o.buyer_name},\n\n${status === "resolved" ? "We resolved your report." : "We closed your report without a refund."}${note ? `\n\n${note}` : ""}\n\n${config.baseUrl}/order/${o.id}/help`);
    }
    toAdmin(req, res);
  });
  app.post("/admin/orders/:id/refunded", (req, res) => {
    if (!adminOnly(req, res)) return;
    const o = order(req.params.id);
    if (o?.refund_status === "due") {
      db.prepare("UPDATE orders SET refund_status = 'sent' WHERE id = ?").run(o.id);
      mailTo(deps, o.buyer_email, `Refund sent: ${idr(o.refunded_idr)}`, `Hi ${o.buyer_name},\n\nWe sent your refund of ${idr(o.refunded_idr)} for "${o.title}". Depending on your bank or wallet it can take a few days to show.`);
    }
    toAdmin(req, res);
  });
  app.post("/admin/whitelists/:id", (req, res) => {
    if (!adminOnly(req, res)) return;
    const status = req.body.status === "not_needed" ? "not_needed" : "done";
    db.prepare("UPDATE whitelists SET status = ?, done_at = ?, note = NULL WHERE id = ? AND status IN ('requested','rejected')").run(status, iso(), req.params.id);
    toAdmin(req, res);
  });
  app.post("/admin/invoices/:id/faktur", (req, res) => {
    if (!adminOnly(req, res)) return;
    const inv = db.prepare("SELECT * FROM invoices WHERE id = ?").get(req.params.id), num = clean(req.body.number, 40);
    if (inv && num && inv.faktur_status === "requested") {
      db.prepare("UPDATE invoices SET faktur_status = 'issued', faktur_number = ?, faktur_issued_at = ? WHERE id = ?").run(num, iso(), inv.id);
      mailTo(deps, inv.bill_email, `Faktur pajak ${num}`, `Hi ${inv.bill_name},\n\nYour faktur pajak for invoice ${invoiceNumber(inv.period, inv.seq)} is issued: ${num}. It is also in the Coretax system under your NPWP.\n\n${config.baseUrl}/order/${inv.order_id}/invoice`);
    }
    toAdmin(req, res);
  });
  app.post("/admin/reviews/:id", (req, res) => {
    if (!adminOnly(req, res)) return;
    db.prepare("UPDATE reviews SET hidden = ? WHERE id = ?").run(req.body.hidden === "1" ? 1 : 0, req.params.id);
    toAdmin(req, res);
  });

  return { artistTasks };
}

// Links under a paid order.
export const orderTrustLinks = (o) => `<div class="card trustbar"><a href="/order/${esc(o.id)}/invoice">Invoice${TRUST.pkp ? " and faktur pajak" : ""}</a><a href="/order/${esc(o.id)}/youtube">Allowlist your YouTube channel</a><a href="/order/${esc(o.id)}/help">Got a claim or a problem?</a></div>`;
export const artistTaskCount = (db, artistId) => db.prepare(`SELECT
  (SELECT COUNT(*) FROM whitelists w JOIN songs s ON s.id = w.song_id WHERE s.artist_id = ? AND w.status = 'requested') +
  (SELECT COUNT(*) FROM order_issues i JOIN orders o ON o.id = i.order_id JOIN songs s ON s.id = o.song_id WHERE s.artist_id = ? AND i.kind = 'claim' AND i.status = 'open') AS n`).get(artistId, artistId).n;
