// Buyer trust: reviews, help + refunds, invoices + faktur requests, YouTube Content ID allowlisting.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "kliva-trust-"));
process.env.DATA_DIR = dir;
process.env.ADMIN_TOKEN = "test-admin-token-123456";
delete process.env.XAI_API_KEY; delete process.env.MIDTRANS_SERVER_KEY; delete process.env.RESEND_API_KEY; delete process.env.TAX_PKP;

const { openDb, seedDemoCatalog } = await import("../src/db.mjs");
const { createApp } = await import("../src/app.mjs");
const { normalizeChannel, normalizeNpwp } = await import("../src/trust.mjs");
const { taxSplit } = await import("../src/invoice.mjs");
const { artistMoney } = await import("../src/portal.mjs");
const { outbox } = await import("../src/mailer.mjs");

let server, base, db;
const T = process.env.ADMIN_TOKEN;
before(async () => {
  db = openDb(":memory:"); seedDemoCatalog(db);
  server = createApp(db).listen(0); await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const form = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) [].concat(v).forEach((x) => p.append(k, x)); return p; };
const post = (p, body, cookie) => fetch(base + p, { method: "POST", body: body instanceof FormData ? body : form(body), redirect: "manual", headers: cookie ? { cookie } : {} });
const get = (p, cookie) => fetch(base + p, { redirect: "manual", headers: cookie ? { cookie } : {} });
const text = async (p, cookie) => (await get(p, cookie)).text();
const signup = async (email, name) => (await post("/signup", { name, email, password: "password123" })).headers.get("set-cookie").split(";")[0];
const audio = (s) => new Blob([Buffer.from(s.repeat(400))], { type: "audio/mpeg" });
const loc = (r) => decodeURIComponent(r.headers.get("location") || "");

let artist, buyer, songId, artistId;
const buy = async (fields = {}, cookie = buyer) => {
  const r = await post(`/checkout/${songId}`, { tier: "business", name: "Raka", email: "raka@example.com", company: "Kopi Senja", agree: "1", ...fields }, cookie);
  assert.equal(r.status, 303, await r.text());
  const pay = r.headers.get("location");
  await post(pay, {});
  return db.prepare("SELECT * FROM orders WHERE id = ?").get(pay.split("/").pop());
};

test("setup: artist with a live song, buyer with an account", async () => {
  artist = await signup("nadira@example.com", "Nadira");
  buyer = await signup("raka@example.com", "Raka");
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "Nadira", title: "Senja di Braga", genre: "Indie pop", tags: "sunset", content_id: "0", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", audio("s"), "senja.mp3");
  songId = (await (await post("/artist", fd, artist)).text()).match(/song_[\w-]+/)[0];
  await post(`/admin/songs/${songId}?token=${T}`, { status: "live" });
  artistId = db.prepare("SELECT artist_id FROM songs WHERE id = ?").get(songId).artist_id;
});

test("channel, NPWP and tax helpers", () => {
  assert.equal(normalizeChannel("@kopisenja"), "https://www.youtube.com/@kopisenja");
  assert.equal(normalizeChannel("youtube.com/@kopi.senja?si=x"), "https://www.youtube.com/@kopi.senja");
  assert.equal(normalizeChannel("https://www.youtube.com/channel/UC1234567890123456789012"), "https://www.youtube.com/channel/UC1234567890123456789012");
  assert.equal(normalizeChannel("https://evil.com/@x"), null);
  assert.equal(normalizeChannel("https://www.youtube.com/watch?v=abc"), null);
  assert.equal(normalizeNpwp("01.234.567.8-901.000"), "012345678901000");
  assert.equal(normalizeNpwp("3171234567890001"), "3171234567890001");
  assert.equal(normalizeNpwp("123"), null);
  assert.deepEqual(taxSplit(1_490_000, false), { pkp: false, base: 1_490_000, dpp: null, ppn: 0 });
  const x = taxSplit(1_110_000, true);
  assert.equal(x.base, 1_000_000); assert.equal(x.ppn, 110_000); assert.equal(x.dpp, 916_667);
});

test("checkout channel is allowlisted on payment; not in Content ID means clear at once", async () => {
  assert.match(await text(`/checkout/${songId}`, buyer), /YouTube channel to allowlist/);
  const bad = await post(`/checkout/${songId}`, { tier: "business", name: "Raka", email: "raka@example.com", agree: "1", channel: "https://evil.com/x" }, buyer);
  assert.equal(bad.status, 400);
  const o = await buy({ channel: "@kopisenja" });
  const wl = db.prepare("SELECT * FROM whitelists WHERE order_id = ?").all(o.id);
  assert.equal(wl.length, 1);
  assert.equal(wl[0].status, "not_needed");
  const page = await text(`/order/${o.id}`);
  assert.match(page, /Invoice/); assert.match(page, /Allowlist your YouTube channel/); assert.match(page, /Got a claim or a problem/);
  const lic = db.prepare("SELECT id FROM licences WHERE order_id = ?").get(o.id).id;
  assert.match(await text(`/verify/${lic}`), /@kopisenja/);
});

test("Content ID song: artist allowlists the buyer's channel", async () => {
  await post(`/dashboard/content-id/songs/${songId}`, { content_id: "1", provider: "DistroKid" }, artist);
  assert.equal(db.prepare("SELECT content_id, cid_provider FROM songs WHERE id = ?").get(songId).cid_provider, "DistroKid");
  // channels already on earlier licences now need allowlisting
  assert.equal(db.prepare("SELECT COUNT(*) n FROM whitelists WHERE song_id = ? AND status = 'requested'").get(songId).n, 1);
  const o = await buy();
  const add = await post(`/order/${o.id}/youtube`, { channel: "https://www.youtube.com/@agencyku" });
  assert.match(loc(add), /asked Nadira/);
  assert.ok(outbox.some((m) => m.to === "nadira@example.com" && /Allowlist a channel/.test(m.subject)));
  assert.match(loc(await post(`/order/${o.id}/youtube`, { channel: "not a channel" })), /err=/);
  const dash = await text("/dashboard", artist);
  assert.match(dash, /need you in Content ID/);
  const w = db.prepare("SELECT * FROM whitelists WHERE order_id = ?").get(o.id);
  // another artist can't touch it
  const other = await signup("other@example.com", "Other");
  await post(`/dashboard/content-id/whitelists/${w.id}`, { status: "done" }, other);
  assert.equal(db.prepare("SELECT status FROM whitelists WHERE id = ?").get(w.id).status, "requested");
  await post(`/dashboard/content-id/whitelists/${w.id}`, { status: "done" }, artist);
  assert.equal(db.prepare("SELECT status FROM whitelists WHERE id = ?").get(w.id).status, "done");
  assert.ok(outbox.some((m) => m.to === "raka@example.com" && /allowlisted/.test(m.subject)));
});

test("invoice with NPWP, monthly numbering, PDF, and a recorded faktur request", async () => {
  const o1 = await buy(), o2 = await buy();
  assert.match(await text(`/order/${o1.id}/invoice`), /Create invoice/);
  assert.match(loc(await post(`/order/${o1.id}/invoice`, { name: "Raka", email: "raka@example.com", npwp: "12" })), /err=NPWP/);
  await post(`/order/${o1.id}/invoice`, { name: "Raka", company: "PT Kopi Senja", email: "finance@kopisenja.id", npwp: "01.234.567.8-901.000", address: "Jl. Braga 1, Bandung", save: "1" });
  await post(`/order/${o2.id}/invoice`, { name: "Raka", email: "raka@example.com" });
  const [i1, i2] = [o1, o2].map((o) => db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(o.id));
  assert.equal(i1.bill_npwp, "012345678901000");
  assert.equal(i2.seq, i1.seq + 1);
  assert.equal(i1.ppn_idr, 0); // not PKP
  const page = await text(`/order/${o1.id}/invoice`);
  assert.match(page, /INV\/KLV\/\d{6}\/\d{4}/);
  assert.match(page, /PT Kopi Senja/);
  const pdf = await get(`/order/${o1.id}/invoice.pdf`);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
  // details can't be changed after creation
  await post(`/order/${o1.id}/invoice`, { name: "Someone else", email: "x@example.com" });
  assert.equal(db.prepare("SELECT bill_name FROM invoices WHERE order_id = ?").get(o1.id).bill_name, "Raka");
  // saved billing details prefill the next checkout and invoice
  assert.match(await text(`/checkout/${songId}`, buyer), /value="PT Kopi Senja"/);
  // faktur: without NPWP refused; with NPWP recorded
  assert.match(loc(await post(`/order/${o2.id}/faktur`, {})), /err=/);
  await post(`/order/${o1.id}/faktur`, {});
  assert.equal(db.prepare("SELECT faktur_status FROM invoices WHERE order_id = ?").get(o1.id).faktur_status, "requested");
  assert.match(await text(`/order/${o1.id}/invoice`), /not a PKP yet/);
  assert.match(await text(`/admin/trust?token=${T}`), /012345678901000/);
  // dashboard links
  assert.match(await text("/dashboard", buyer), /\/invoice">Invoice/);
});

test("cancel within 7 days: admin refunds, the licence is revoked and the artist's earnings drop", async () => {
  const o = await buy();
  const before = artistMoney(db, artistId).earned;
  assert.match(loc(await post(`/order/${o.id}/help`, { kind: "cancel", details: "Wrong song for our campaign" })), /err=.*haven't published/);
  assert.match(loc(await post(`/order/${o.id}/help`, { kind: "cancel", details: "Wrong song for our campaign", unused: "1" })), /msg=/);
  assert.match(loc(await post(`/order/${o.id}/help`, { kind: "cancel", details: "Again please refund", unused: "1" })), /already reported/);
  const i = db.prepare("SELECT * FROM order_issues WHERE order_id = ?").get(o.id);
  assert.equal((await post(`/admin/issues/${i.id}`, { action: "refund" })).status, 404, "admin only");
  await post(`/admin/issues/${i.id}?token=${T}`, { action: "refund", note: "Approved" });
  const after = db.prepare("SELECT * FROM orders WHERE id = ?").get(o.id);
  assert.equal(after.status, "refunded"); assert.equal(after.refund_status, "due"); assert.equal(after.refunded_idr, o.amount_idr);
  const lic = db.prepare("SELECT * FROM licences WHERE order_id = ?").get(o.id);
  assert.equal(lic.status, "revoked");
  assert.match(await text(`/verify/${lic.id}`), /revoked/);
  assert.equal(artistMoney(db, artistId).earned, before - o.artist_share_idr);
  assert.match(await text(`/order/${o.id}`), /Refunded/);
  assert.match(await text(`/order/${o.id}/help`), /Refund of <b>Rp/);
  assert.match(await text(`/admin/trust?token=${T}`), new RegExp(o.id));
  await post(`/admin/orders/${o.id}/refunded?token=${T}`, {});
  assert.equal(db.prepare("SELECT refund_status FROM orders WHERE id = ?").get(o.id).refund_status, "sent");
  assert.ok(outbox.some((m) => m.to === "raka@example.com" && /Refund sent/.test(m.subject)));
});

test("claim report goes to the artist, who releases it", async () => {
  const o = await buy();
  assert.match(loc(await post(`/order/${o.id}/help`, { kind: "claim", details: "Claimed by someone today" })), /err=.*link/);
  await post(`/order/${o.id}/help`, { kind: "claim", details: "Claimed by someone today", link: "https://www.youtube.com/watch?v=abc123" });
  assert.ok(outbox.some((m) => m.to === "nadira@example.com" && /Claim on a licensed video/.test(m.subject)));
  const page = await text("/dashboard/content-id", artist);
  assert.match(page, /Claims to release \(1\)/);
  const i = db.prepare("SELECT * FROM order_issues WHERE order_id = ? AND kind = 'claim'").get(o.id);
  await post(`/dashboard/content-id/claims/${i.id}`, {}, artist);
  assert.equal(db.prepare("SELECT status FROM order_issues WHERE id = ?").get(i.id).status, "resolved");
  assert.match(await text(`/order/${o.id}/help`), /released the claim/);
});

test("reviews: only the buyer of completed custom work, artist replies, admin can hide", async () => {
  const r = await post(`/songs/${songId}/request`, { types: ["edit"], brief: "Thirty second cut for an Instagram coffee ad, from the chorus.", usage_tier: "business" }, buyer);
  const rid = r.headers.get("location").split("/").pop();
  await post(`/requests/${rid}/offer`, { deliverables: "30s cut", price: 800_000, days: 3, revisions: 1, usage_tier: "business" }, artist);
  const offer = db.prepare("SELECT * FROM offers WHERE request_id = ?").get(rid);
  await post((await post(`/requests/${rid}/offers/${offer.id}/accept`, {}, buyer)).headers.get("location"), {});
  assert.match(loc(await post(`/requests/${rid}/review`, { rating: 5 }, buyer)), /err=/, "not before completion");
  const fd = new FormData(); fd.append("preview", audio("p"), "p.mp3");
  await post(`/requests/${rid}/deliver`, fd, artist);
  await post(`/requests/${rid}/accept`, {}, buyer);
  assert.match(await text(`/requests/${rid}`, buyer), /How was working with Nadira/);
  assert.equal((await post(`/requests/${rid}/review`, { rating: 5 }, artist)).status, 404, "artist can't review themselves");
  assert.match(loc(await post(`/requests/${rid}/review`, { rating: 9 }, buyer)), /err=/);
  await post(`/requests/${rid}/review`, { rating: 4, body: "Fast and kind. WA me 081234567890" }, buyer);
  await post(`/requests/${rid}/review`, { rating: 5, body: "Fast and kind, nailed the brief." }, buyer); // edit
  const v = db.prepare("SELECT * FROM reviews WHERE request_id = ?").get(rid);
  assert.equal(v.rating, 5);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM reviews").get().n, 1);
  await post(`/reviews/${v.id}/reply`, { reply: "Thank you, Raka!" }, artist);
  const ap = await text(`/artists/${artistId}`);
  assert.match(ap, /nailed the brief/); assert.match(ap, /Thank you, Raka/); assert.match(ap, /5\.0/);
  assert.match(await text(`/songs/${songId}`), /1 review/);
  // the custom order has invoice and help links
  assert.match(await text(`/requests/${rid}`, buyer), /Invoice and tax details/);
  await post(`/admin/reviews/${v.id}?token=${T}`, { hidden: "1" });
  assert.doesNotMatch(await text(`/artists/${artistId}`), /nailed the brief/);
});
