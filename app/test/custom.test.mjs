// Custom requests: chat, offer, held payment, delivery, revision, acceptance, licence, timers, disputes.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "kliva-custom-"));
process.env.DATA_DIR = dir;
process.env.ADMIN_TOKEN = "test-admin-token-123456";
delete process.env.XAI_API_KEY; delete process.env.MIDTRANS_SERVER_KEY; delete process.env.RESEND_API_KEY;

const { openDb, seedDemoCatalog } = await import("../src/db.mjs");
const { createApp } = await import("../src/app.mjs");
const { maskContacts } = await import("../src/custom.mjs");
const { artistMoney } = await import("../src/portal.mjs");
const { checkLicence } = await import("../src/licence.mjs");
const { outbox } = await import("../src/mailer.mjs");

let server, base, db, app;
const T = process.env.ADMIN_TOKEN;
before(async () => {
  db = openDb(":memory:"); seedDemoCatalog(db);
  app = createApp(db);
  server = app.listen(0); await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const form = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) [].concat(v).forEach((x) => p.append(k, x)); return p; };
const post = (p, body, cookie) => fetch(base + p, { method: "POST", body: body instanceof FormData ? body : form(body), redirect: "manual", headers: cookie ? { cookie } : {} });
const get = (p, cookie) => fetch(base + p, { redirect: "manual", headers: cookie ? { cookie } : {} });
const signup = async (email, name) => (await post("/signup", { name, email, password: "password123" })).headers.get("set-cookie").split(";")[0];
const audio = (name) => new Blob([Buffer.from(name.repeat(400))], { type: "audio/mpeg" });

let artist, buyer, songId, artistId;
const newRequest = async (brief = "Thirty second cut for an Instagram coffee ad, start at the chorus, no vocals.") => {
  const r = await post(`/songs/${songId}/request`, { types: ["edit", "instrumental"], brief, usage_tier: "business", budget: "Rp 500rb – 1,5jt" }, buyer);
  assert.equal(r.status, 303, await r.text());
  return r.headers.get("location").split("/").pop();
};
const reqRow = (id) => db.prepare("SELECT * FROM custom_requests WHERE id = ?").get(id);
const offerAndPay = async (rid, price = 1_200_000) => {
  assert.equal((await post(`/requests/${rid}/offer`, { deliverables: "30s and 15s cuts, no vocals, WAV", price, days: 3, revisions: 1, usage_tier: "business" }, artist)).status, 303);
  const offer = db.prepare("SELECT * FROM offers WHERE request_id = ? AND status = 'open'").get(rid);
  const pay = await post(`/requests/${rid}/offers/${offer.id}/accept`, {}, buyer);
  const payUrl = pay.headers.get("location");
  assert.match(payUrl, /^\/pay\/mock\/ord_/);
  const done = await post(payUrl, {});
  assert.equal(done.headers.get("location"), `/order/${payUrl.split("/").pop()}`);
  assert.equal((await get(done.headers.get("location"))).headers.get("location"), `/requests/${rid}`);
};
const deliver = async (rid, note = "Chorus starts at bar 9") => {
  const fd = new FormData(); fd.append("note", note); fd.append("preview", audio("p"), "preview.mp3"); fd.append("final", audio("f"), "final.wav");
  const r = await post(`/requests/${rid}/deliver`, fd, artist);
  assert.equal(r.headers.get("location"), `/requests/${rid}`);
};

test("setup: an artist with an account has a live song", async () => {
  artist = await signup("nadira@example.com", "Nadira");
  buyer = await signup("raka@example.com", "Raka");
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "Nadira", title: "Senja di Braga", genre: "Indie pop", mood: "Warm", bpm: "96", tags: "sunset", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", audio("s"), "senja.mp3");
  songId = (await (await post("/artist", fd, artist)).text()).match(/song_[\w-]+/)[0];
  await post(`/admin/songs/${songId}?token=${T}`, { status: "live" });
  artistId = db.prepare("SELECT artist_id FROM songs WHERE id = ?").get(songId).artist_id;
  const page = await (await get(`/songs/${songId}`)).text();
  assert.match(page, /Request a custom version/);
  // demo songs have no artist account, so no request button
  assert.doesNotMatch(await (await get("/songs/morning-groove")).text(), /Request a custom version/);
});

test("contact details are masked before payment, links allowed after", () => {
  assert.equal(maskContacts("wa aja ke 0812-3456-7890 ya").text, "wa aja ke ••• ya");
  assert.equal(maskContacts("email me: a.b@gmail.com or @nadira.music").text, "email me: ••• or •••");
  assert.match(maskContacts("ref https://drive.google.com/x", true).text, /drive\.google/);
  assert.doesNotMatch(maskContacts("ref https://drive.google.com/x", false).text, /drive/);
  assert.equal(maskContacts("chat https://wa.me/62812345678", true).text, "chat •••");
  assert.equal(maskContacts("budget 1500000 for 30 seconds").masked, false);
});

test("full flow: request, chat, offer, held payment, revision, accept, licence and release", async () => {
  const rid = await newRequest();
  assert.equal(reqRow(rid).status, "open");
  assert.ok(outbox.some((m) => m.to === "nadira@example.com" && /New custom request/.test(m.subject)));
  // strangers can't see it; the artist sees it and an unread badge
  assert.equal((await get(`/requests/${rid}`, await signup("x@example.com", "X"))).status, 404);
  assert.match(await (await get("/dashboard", artist)).text(), /class="badge"/);

  await post(`/requests/${rid}/messages`, { body: "Kak, wa aja ke 081234567890" }, buyer);
  const msg = db.prepare("SELECT * FROM messages WHERE request_id = ? AND sender = 'buyer'").get(rid);
  assert.equal(msg.masked, 1);
  assert.doesNotMatch(msg.body, /0812/);

  // buyer can't send an offer; artist below the floor is refused
  assert.match((await post(`/requests/${rid}/offer`, { deliverables: "x", price: 1_000_000, days: 3, revisions: 1, usage_tier: "business" }, buyer)).headers.get("location"), /err=/);
  assert.match((await post(`/requests/${rid}/offer`, { deliverables: "x", price: 5_000, days: 3, revisions: 1, usage_tier: "business" }, artist)).headers.get("location"), /err=/);

  await offerAndPay(rid);
  let r = reqRow(rid);
  assert.equal(r.status, "in_progress");
  assert.ok(r.due_at);
  const order = db.prepare("SELECT * FROM orders WHERE request_id = ?").get(rid);
  assert.equal(order.kind, "custom");
  assert.equal(order.artist_share_idr, 960_000); // 80%
  assert.equal(db.prepare("SELECT COUNT(*) n FROM licences WHERE order_id = ?").get(order.id).n, 0, "no licence before acceptance");
  let money = artistMoney(db, artistId);
  assert.equal(money.held, 960_000);
  assert.equal(money.balance, 0);
  // the custom order is not listed as a licence yet
  assert.doesNotMatch(await (await get("/dashboard", buyer)).text(), /waiting for payment/);

  await deliver(rid);
  r = reqRow(rid);
  assert.equal(r.status, "delivered");
  const d1 = db.prepare("SELECT * FROM deliveries WHERE request_id = ?").get(rid);
  assert.equal((await get(`/requests/${rid}/files/${d1.id}/preview`, buyer)).status, 200);
  assert.equal((await get(`/requests/${rid}/files/${d1.id}/final`, buyer)).status, 404, "final locked until accepted");
  assert.equal((await get(`/requests/${rid}/files/${d1.id}/final`, artist)).status, 200);

  await post(`/requests/${rid}/revision`, { note: "Two more seconds before the beat" }, buyer);
  r = reqRow(rid);
  assert.equal(r.status, "in_progress");
  assert.equal(r.revisions_used, 1);
  await deliver(rid, "v2");
  // the only revision is used: no more revisions
  assert.match((await post(`/requests/${rid}/revision`, { note: "again" }, buyer)).headers.get("location"), /err=/);

  await post(`/requests/${rid}/accept`, {}, buyer);
  r = reqRow(rid);
  assert.equal(r.status, "completed");
  const lic = db.prepare("SELECT * FROM licences WHERE order_id = ?").get(order.id);
  const check = checkLicence(lic);
  assert.equal(check.valid, true);
  assert.match(check.licence.custom.description, /Custom version of "Senja di Braga"/);
  assert.match(check.licence.custom.deliverable_sha256, /^[0-9a-f]{64}$/);
  const d2 = db.prepare("SELECT * FROM deliveries WHERE request_id = ? AND version = 2").get(rid);
  assert.equal((await get(`/requests/${rid}/files/${d2.id}/final`, buyer)).status, 200);
  money = artistMoney(db, artistId);
  assert.equal(money.held, 0);
  assert.equal(money.balance, 960_000);
  assert.match(await (await get(`/verify/${lic.id}`)).text(), /Custom work/);
  assert.match(await (await get("/dashboard", buyer)).text(), new RegExp(lic.id));
});

test("timers: unanswered requests expire, silent buyers accept automatically", async () => {
  const quiet = await newRequest("Please make a fifteen second version for a TikTok intro.");
  const delivered = await newRequest("A version without vocals for a wedding film, about two minutes.");
  await offerAndPay(delivered, 800_000);
  await deliver(delivered);
  await app.locals.custom.sweep(Date.now() + 4 * 864e5);
  assert.equal(reqRow(quiet).status, "expired");
  assert.equal(reqRow(delivered).status, "completed");
  assert.ok(db.prepare("SELECT 1 FROM licences l JOIN orders o ON o.id = l.order_id WHERE o.request_id = ?").get(delivered));
});

test("artist cancels after payment: buyer refund is recorded for admin", async () => {
  const rid = await newRequest("Cut it to 30 seconds for a product launch reel please.");
  await offerAndPay(rid, 500_000);
  await post(`/requests/${rid}/withdraw`, {}, artist);
  assert.equal(reqRow(rid).status, "refunded");
  const o = db.prepare("SELECT * FROM orders WHERE request_id = ?").get(rid);
  assert.equal(o.status, "refunded");
  assert.equal(o.refund_status, "due");
  assert.equal(artistMoney(db, artistId).held, 0);
  assert.match(await (await get(`/admin/requests?token=${T}`)).text(), new RegExp(o.id));
  await post(`/admin/requests/${rid}/refunded?token=${T}`, {});
  assert.equal(db.prepare("SELECT refund_status FROM orders WHERE id = ?").get(o.id).refund_status, "sent");
});

test("dispute pauses timers and admin can split the money", async () => {
  const rid = await newRequest("New lyrics in Bahasa for our ramadan campaign jingle please.");
  await offerAndPay(rid, 1_000_000);
  await deliver(rid);
  await post(`/requests/${rid}/dispute`, { reason: "The lyrics are not the ones in the brief." }, buyer);
  assert.equal(reqRow(rid).status, "disputed");
  await app.locals.custom.sweep(Date.now() + 10 * 864e5);
  assert.equal(reqRow(rid).status, "disputed", "no auto-accept during a dispute");
  assert.equal((await get(`/admin/requests?token=wrong`)).status, 404);
  await post(`/admin/requests/${rid}/resolve?token=${T}`, { resolution: "partial", refund: "400000", note: "Half the lyrics were wrong" });
  const o = db.prepare("SELECT * FROM orders WHERE request_id = ?").get(rid);
  assert.equal(reqRow(rid).status, "completed");
  assert.equal(o.refunded_idr, 400_000);
  assert.equal(o.refund_status, "due");
  assert.equal(o.artist_share_idr, 480_000); // 80% of the 600k kept
  assert.ok(o.released_at);
});

test("artist settings: away mode hides the button and blocks new requests", async () => {
  await post("/dashboard/custom", { enabled: "1", away: "1", types: ["edit"], min: "750000", max_active: "2" }, artist);
  assert.doesNotMatch(await (await get(`/songs/${songId}`)).text(), /Request a custom version/);
  assert.equal((await post(`/songs/${songId}/request`, { brief: "x".repeat(30), usage_tier: "creator" }, buyer)).status, 409);
  await post("/dashboard/custom", { enabled: "1", types: ["edit"], min: "750000", max_active: "2" }, artist);
  assert.match(await (await get(`/songs/${songId}`)).text(), /From Rp 750\.000/);
});
