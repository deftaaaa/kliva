import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const dir = mkdtempSync(path.join(tmpdir(), "kliva-test-"));
process.env.DATA_DIR = dir;
process.env.ADMIN_TOKEN = "test-admin-token-123456";
delete process.env.XAI_API_KEY; delete process.env.MIDTRANS_SERVER_KEY;

const { config } = await import("../src/config.mjs");
const { openDb, seedDemoCatalog } = await import("../src/db.mjs");
const { createApp } = await import("../src/app.mjs");
const { checkLicence } = await import("../src/licence.mjs");

let server, base, db;
before(async () => {
  db = openDb(":memory:"); seedDemoCatalog(db);
  server = createApp(db).listen(0); await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const form = (o) => new URLSearchParams(o);
// Sign up and return a Cookie header for the new session.
const signup = async (email, name = "Tes") => {
  const r = await fetch(`${base}/signup`, { method: "POST", body: form({ name, email, password: "password123" }), redirect: "manual" });
  return r.headers.get("set-cookie").split(";")[0];
};

test("search falls back to keywords and ranks the coffee song first", async () => {
  const r = await (await fetch(`${base}/api/search`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brief: "upbeat morning coffee promo" }) })).json();
  assert.equal(r.engine, "keyword");
  assert.equal(r.results[0].id, "morning-groove");
});

test("artist upload goes to review, admin approves, song becomes searchable", async () => {
  const fd = new FormData();
  assert.equal((await fetch(`${base}/artist`, { redirect: "manual" })).headers.get("location"), "/signup?next=%2Fartist");
  const cookie = await signup("tes@example.com");
  for (const [k, v] of Object.entries({ artist: "Tes Band", title: "Rainy Jakarta", genre: "Lo-fi", mood: "Calm", bpm: "80", tags: "rain, study, cozy", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", new Blob([Buffer.alloc(2048)], { type: "audio/mpeg" }), "rainy.mp3");
  const up = await fetch(`${base}/artist`, { method: "POST", body: fd, headers: { cookie } });
  assert.equal(up.status, 201);
  const id = (await up.text()).match(/song_[\w-]+/)[0];
  let songs = (await (await fetch(`${base}/api/songs`)).json()).songs;
  assert.ok(!songs.some((s) => s.id === id), "pending song must not be public");
  assert.equal((await fetch(`${base}/admin?token=wrong`)).status, 404);
  const ap = await fetch(`${base}/admin/songs/${id}?token=${process.env.ADMIN_TOKEN}`, { method: "POST", body: form({ status: "live" }), redirect: "manual" });
  assert.equal(ap.status, 303);
  songs = (await (await fetch(`${base}/api/songs`)).json()).songs;
  const s = songs.find((x) => x.id === id);
  assert.ok(s?.preview);
  assert.equal((await fetch(base + s.preview)).status, 200);
});

test("upload without rights confirmation is refused", async () => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "X", title: "Y" })) fd.append(k, v);
  fd.append("audio", new Blob([Buffer.alloc(10)], { type: "audio/mpeg" }), "y.mp3");
  const cookie = await signup("x@example.com");
  assert.equal((await fetch(`${base}/artist`, { method: "POST", body: fd, headers: { cookie } })).status, 400);
});

test("checkout with mock payment issues a signed, verifiable licence PDF", async () => {
  const co = await fetch(`${base}/checkout/morning-groove`, { method: "POST", body: form({ tier: "business", name: "Dana", email: "dana@brand.co", company: "Kopi Pagi", agree: "1" }), redirect: "manual" });
  assert.equal(co.status, 303);
  const payUrl = co.headers.get("location");
  assert.match(payUrl, /^\/pay\/mock\/ord_/);
  const orderId = payUrl.split("/").pop();
  const pay = await fetch(base + payUrl, { method: "POST", redirect: "manual" });
  assert.equal(pay.headers.get("location"), `/order/${orderId}`);
  await fetch(base + payUrl, { method: "POST", redirect: "manual" }); // paying twice must not double-issue
  const order = await (await fetch(`${base}/order/${orderId}`)).text();
  const licId = order.match(/KLV-[\w-]+/)[0];
  assert.equal(db.prepare("SELECT count(*) n FROM licences WHERE order_id = ?").get(orderId).n, 1);
  const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
  assert.equal(o.amount_idr, 1_490_000); assert.equal(o.artist_share_idr, 1_043_000);

  const pdf = await fetch(`${base}/licences/${licId}.pdf`);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), "%PDF");

  const v = await (await fetch(`${base}/api/licences/${licId}`)).json();
  assert.equal(v.valid, true);
  assert.equal(v.licence.licensee.email, undefined, "email must not be public");
  assert.match(await (await fetch(`${base}/verify/${licId}`)).text(), /Valid licence/);

  // tampering with the stored payload breaks the signature
  const row = db.prepare("SELECT * FROM licences WHERE id = ?").get(licId);
  assert.equal(checkLicence({ ...row, payload: row.payload.replace("Kopi Pagi", "Other Co") }).valid, false);
});

test("checkout validates input and unknown songs", async () => {
  assert.equal((await fetch(`${base}/checkout/morning-groove`, { method: "POST", body: form({ tier: "gold", name: "A", email: "a@b.co" }) })).status, 400);
  assert.equal((await fetch(`${base}/checkout/nope`)).status, 404);
});

test("Midtrans notification: rejects bad signature, accepts good one and issues licence", async () => {
  config.midtrans.serverKey = "SB-Mid-server-TEST";
  try {
    const id = "ord_midtrans_test";
    db.prepare(`INSERT INTO orders (id, song_id, tier, amount_idr, artist_share_idr, buyer_name, buyer_email, provider) VALUES (?, 'city-lights', 'creator', 149000, 104300, 'B', 'b@x.co', 'midtrans')`).run(id);
    const n = { order_id: id, status_code: "200", gross_amount: "149000.00", transaction_status: "settlement" };
    const post = (body) => fetch(`${base}/api/payments/midtrans/notify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post({ ...n, signature_key: "deadbeef" })).status, 401);
    const sig = createHash("sha512").update(`${n.order_id}${n.status_code}${n.gross_amount}${config.midtrans.serverKey}`).digest("hex");
    assert.equal((await post({ ...n, signature_key: sig })).status, 200);
    assert.equal(db.prepare("SELECT status FROM orders WHERE id = ?").get(id).status, "paid");
    assert.ok(db.prepare("SELECT id FROM licences WHERE order_id = ?").get(id));
  } finally { config.midtrans.serverKey = ""; }
});

test("Grok search parses the model reply and drops unknown ids", async () => {
  const { grokSearch } = await import("../src/search.mjs");
  const catalog = (await (await fetch(`${base}/api/songs`)).json()).songs;
  const fetchImpl = async (url, init) => {
    assert.equal(url, "https://api.x.ai/v1/chat/completions");
    assert.match(JSON.parse(init.body).messages[1].content, /coffee/);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ intent: { mood: "upbeat", genre: "funk", tempo: "fast", use: "ad" }, results: [{ id: "fake", match: 99, reason: "x" }, { id: "morning-groove", match: 93, reason: "Bright and fast." }] }) } }] }));
  };
  const r = await grokSearch("coffee ad", catalog, { fetchImpl });
  assert.equal(r.engine, "grok");
  assert.deepEqual(r.results.map((x) => x.id), ["morning-groove"]);
  assert.equal(r.results[0].reason, "Bright and fast.");
});

test("business pages Midtrans checks are public, in IDR, and linked from every page", async () => {
  for (const [p, needle] of [["/harga", "Rp 149.000"], ["/syarat", "Syarat"], ["/privasi", "Pelindungan Data Pribadi"], ["/refund", "Refund"], ["/kontak", "musickliva@gmail.com"]]) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, p);
    const html = await r.text();
    assert.ok(html.includes(needle), `${p} should mention ${needle}`);
    assert.ok(html.includes('href="/refund"') && html.includes('href="/kontak"'), `${p} footer links`);
  }
  const alias = await fetch(base + "/terms", { redirect: "manual" });
  assert.equal(alias.status, 301);
  assert.equal(alias.headers.get("location"), "/syarat");
  const home = await (await fetch(base + "/")).text();
  assert.ok(home.includes('href="/syarat"') && home.includes("Rp 149.000") && !/\$\d/.test(home));
});
