import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "kliva-acct-"));
process.env.DATA_DIR = dir;
process.env.ADMIN_TOKEN = "test-admin-token-123456";
delete process.env.XAI_API_KEY; delete process.env.MIDTRANS_SERVER_KEY; delete process.env.RESEND_API_KEY;

const { openDb, seedDemoCatalog } = await import("../src/db.mjs");
const { createApp } = await import("../src/app.mjs");
const { outbox } = await import("../src/mailer.mjs");

let server, base, db;
before(async () => {
  db = openDb(":memory:"); seedDemoCatalog(db);
  server = createApp(db).listen(0); await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const form = (o) => new URLSearchParams(o);
const post = (p, body, cookie) => fetch(base + p, { method: "POST", body: body instanceof FormData ? body : form(body), redirect: "manual", headers: cookie ? { cookie } : {} });
const get = (p, cookie) => fetch(base + p, { redirect: "manual", headers: cookie ? { cookie } : {} });
const cookieOf = (r) => r.headers.get("set-cookie")?.split(";")[0];
const lastLink = (re) => outbox.map((m) => m.text.match(re)).filter(Boolean).pop()?.[1];
const uploadSong = (cookie, title) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "Nadia", title, genre: "Indie", mood: "Warm", tags: "sunset", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", new Blob([Buffer.alloc(1024)], { type: "audio/mpeg" }), "s.mp3");
  return post("/artist", fd, cookie);
};
const buy = async (song, email, cookie) => {
  const co = await post(`/checkout/${song}`, { tier: "creator", name: "Budi", email, company: "Warung Budi", agree: "1" }, cookie);
  await post(co.headers.get("location"), {}, cookie);
  return co.headers.get("location").split("/").pop();
};

test("sign up, log out, log in with the right password only", async () => {
  const r = await post("/signup", { name: "Ayu", email: "Ayu@Example.com", password: "secret-pass", next: "/catalog" });
  assert.equal(r.status, 303); assert.equal(r.headers.get("location"), "/catalog");
  const c = cookieOf(r); assert.match(r.headers.get("set-cookie"), /HttpOnly/i);
  assert.match(await (await get("/dashboard", c)).text(), /Hi, Ayu/);
  assert.ok(outbox.some((m) => m.to === "ayu@example.com" && /verify-email/.test(m.text)), "verification email queued");
  assert.equal((await post("/signup", { name: "X", email: "ayu@example.com", password: "another-pass" })).status, 400, "duplicate email");
  assert.equal((await post("/signup", { name: "X", email: "short@example.com", password: "123" })).status, 400, "short password");
  await post("/logout", {}, c);
  assert.equal((await get("/dashboard", c)).headers.get("location"), "/login?next=%2Fdashboard", "session ended");
  assert.equal((await post("/login", { email: "ayu@example.com", password: "wrong-pass" })).status, 401);
  const ok = await post("/login", { email: "ayu@example.com", password: "secret-pass", next: "https://evil.example" });
  assert.equal(ok.headers.get("location"), "/dashboard", "external next is ignored");
});

test("artist flow: upload, review email, sale shows in dashboard with 70% share, payout recorded", async () => {
  const c = cookieOf(await post("/signup", { name: "Nadia", email: "nadia@example.com", password: "password123" }));
  const up = await uploadSong(c, "Senja");
  assert.equal(up.status, 201);
  const songId = (await up.text()).match(/song_[\w-]+/)[0];
  let dash = await (await get("/dashboard", c)).text();
  assert.match(dash, /Senja/); assert.match(dash, /in review/); assert.match(dash, /Add payout details/);
  assert.equal((await get(`/songs/${songId}`)).status, 404, "pending song is not public");

  await post(`/admin/songs/${songId}?token=test-admin-token-123456`, { status: "live" });
  assert.ok(outbox.some((m) => m.to === "nadia@example.com" && /is live/.test(m.subject)));
  assert.equal((await get(`/songs/${songId}`)).status, 200);
  assert.match(await (await get("/catalog?genre=Indie")).text(), /Senja/);

  await buy(songId, "budi@example.com");
  await new Promise((r) => setTimeout(r, 50)); // emails are sent after the response
  assert.ok(outbox.some((m) => m.to === "budi@example.com" && /Your licence/.test(m.subject)), "licence emailed to buyer");
  assert.ok(outbox.some((m) => m.to === "nadia@example.com" && /made a sale/.test(m.subject)), "artist told about the sale");
  dash = await (await get("/dashboard", c)).text();
  assert.match(dash, /Rp 104\.300/); assert.match(dash, /Warung Budi/);
  assert.ok(!dash.includes("budi@example.com"), "artist never sees buyer emails");

  await post("/dashboard/profile", { name: "Nadia", artist_name: "Nadia Band", bank: "BCA", account_number: "1234567890", account_name: "Nadia" }, c);
  const admin = await (await get("/admin/payouts?token=test-admin-token-123456")).text();
  assert.match(admin, /BCA 1234567890/);
  const artistId = db.prepare("SELECT id FROM artists WHERE email = 'nadia@example.com'").get().id;
  await post("/admin/payouts?token=test-admin-token-123456", { artist_id: artistId, amount: "999999999" }); // more than owed: ignored
  await post("/admin/payouts?token=test-admin-token-123456", { artist_id: artistId, amount: "104300", reference: "TRF-1" });
  assert.equal(db.prepare("SELECT count(*) n FROM payouts WHERE artist_id = ?").get(artistId).n, 1);
  dash = await (await get("/dashboard", c)).text();
  assert.match(dash, /TRF-1/); assert.match(dash, /Nadia Band/); assert.match(dash, /•••• 7890/);
  assert.equal((await get("/admin/payouts?token=nope")).status, 404);
});

test("buyer: logged-in purchase lands in dashboard; guest purchases are claimed after email is verified", async () => {
  const guestOrder = await buy("city-lights", "rina@example.com");
  const c = cookieOf(await post("/signup", { name: "Rina", email: "rina@example.com", password: "password123" }));
  assert.match((await (await get("/checkout/morning-groove", c)).text()), /value="rina@example.com"/, "checkout prefilled");
  await buy("morning-groove", "rina@example.com", c);
  let dash = await (await get("/dashboard", c)).text();
  assert.match(dash, /Morning Groove/);
  assert.ok(!dash.includes("City Lights"), "unverified account can't see guest orders yet");

  const token = lastLink(/verify-email\/([\w-]+)/);
  assert.equal((await get(`/verify-email/${token}`, c)).headers.get("location"), "/dashboard?verified=1");
  dash = await (await get("/dashboard", c)).text();
  assert.match(dash, /City Lights/); assert.match(dash, /\.pdf/);
  assert.equal(db.prepare("SELECT user_id FROM orders WHERE id = ?").get(guestOrder).user_id !== null, true);
  assert.equal((await get(`/verify-email/${token}`, c)).status, 400, "link works once");
});

test("password reset sets a new password and ends old sessions", async () => {
  const c = cookieOf(await post("/signup", { name: "Dewi", email: "dewi@example.com", password: "old-password" }));
  const r = await post("/forgot", { email: "dewi@example.com" });
  assert.match(await r.text(), /Check your email/);
  assert.match(await (await post("/forgot", { email: "nobody@example.com" })).text(), /Check your email/, "same answer for unknown email");
  const token = lastLink(/reset\/([\w-]+)/);
  assert.equal((await post(`/reset/${token}`, { password: "new-password" })).status, 303);
  assert.equal((await get("/dashboard", c)).status, 303, "old session ended");
  assert.equal((await post("/login", { email: "dewi@example.com", password: "old-password" })).status, 401);
  assert.equal((await post("/login", { email: "dewi@example.com", password: "new-password" })).status, 303);
  assert.equal((await post(`/reset/${token}`, { password: "again-password" })).status, 400, "reset link works once");
});

test("catalog: AI brief search, filters and song page", async () => {
  const brief = await (await get("/catalog?brief=" + encodeURIComponent("upbeat morning coffee promo"))).text();
  assert.ok(brief.indexOf("Morning Groove") > -1 && brief.indexOf("Morning Groove") < brief.indexOf("checkout/", brief.indexOf("Morning Groove")) + 1);
  const f = await (await get("/catalog?mood=Calm")).text();
  assert.match(f, /Small Steps/); assert.ok(!f.includes("Block Party"));
  const s = await (await get("/songs/morning-groove")).text();
  assert.match(s, /Rp 149\.000/); assert.match(s, /\/checkout\/morning-groove/);
  assert.match(await (await get("/catalog?q=%3Cscript%3E")).text(), /&lt;script&gt;|Nothing matches/);
});

test("search still works when an uploaded song has no genre or mood", async () => {
  const c = cookieOf(await post("/signup", { name: "Eka", email: "eka@example.com", password: "password123" }));
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "Eka", title: "Tanpa Mood", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", new Blob([Buffer.alloc(1024)], { type: "audio/mpeg" }), "t.mp3");
  const id = (await (await post("/artist", fd, c)).text()).match(/song_[\w-]+/)[0];
  await post(`/admin/songs/${id}?token=test-admin-token-123456`, { status: "live" });
  assert.equal((await get("/catalog?brief=tanpa+mood+coffee")).status, 200);
  const r = await fetch(`${base}/api/search`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brief: "tanpa mood" }) });
  assert.equal(r.status, 200);
});

test("music pages: cover art, credits, artist profile with photo, bio, links and verified badge", async () => {
  const c = cookieOf(await post("/signup", { name: "Raka", email: "raka@example.com", password: "password123" }));
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(200)]);
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "Raka", title: "Kopi Sore", genre: "Indie", mood: "Warm", composer: "Raka & Dita", producer: "Bima", release_year: "2026", description: "Lagu santai sore.", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", new Blob([Buffer.alloc(1024)], { type: "audio/mpeg" }), "k.mp3");
  fd.append("cover", new Blob([png], { type: "image/png" }), "cover.png");
  const id = (await (await post("/artist", fd, c)).text()).match(/song_[\w-]+/)[0];
  await post(`/admin/songs/${id}?token=test-admin-token-123456`, { status: "live" });
  const song = await (await get(`/songs/${id}`)).text();
  assert.match(song, /Written by<\/span>Raka &amp; Dita/); assert.match(song, /Produced by<\/span>Bima/); assert.match(song, /<img class="cover big" src="\/media\/[a-f0-9]+\.png"/);
  const cov = await get(song.match(/\/media\/[a-f0-9]+\.png/)[0]);
  assert.equal(cov.headers.get("x-content-type-options"), "nosniff");

  const artistId = db.prepare("SELECT id FROM artists WHERE email = 'raka@example.com'").get().id;
  const pf = new FormData();
  for (const [k, v] of Object.entries({ name: "Raka", artist_name: "Raka", location: "Bandung", bio: "Indie dari Bandung.", link_instagram: "https://instagram.com/raka", link_website: "javascript:alert(1)" })) pf.append(k, v);
  pf.append("photo", new Blob([png], { type: "image/png" }), "me.png");
  assert.equal((await post("/dashboard/profile", pf, c)).status, 200);
  let page = await (await get(`/artists/${artistId}`)).text();
  assert.match(page, /Indie dari Bandung/); assert.match(page, /Bandung · 1 song on Kliva/); assert.match(page, /instagram\.com\/raka/);
  assert.ok(!page.includes("javascript:"), "non-https links are dropped"); assert.ok(!page.includes("Verified artist"));
  assert.match(page, /<img class="avatar" src="\/media\//);

  await post(`/admin/artists/${artistId}?token=test-admin-token-123456`, { verified: "1" });
  page = await (await get(`/artists/${artistId}`)).text();
  assert.match(page, /Verified artist/);
  assert.match(await (await get("/catalog")).text(), /class="vbadge"/);
  assert.equal((await get("/artists/nope")).status, 404);

  const bad = new FormData();
  for (const [k, v] of Object.entries({ name: "Raka", artist_name: "Raka" })) bad.append(k, v);
  bad.append("photo", new Blob(["<html>not an image</html>"], { type: "image/png" }), "x.png");
  assert.equal((await post("/dashboard/profile", bad, c)).status, 400, "fake image refused");
});

test("licence agreement: public Indonesian page, checkout needs consent, PDF and payload cite v1.0", async () => {
  const ag = await (await get("/lisensi")).text();
  assert.match(ag, /Perjanjian Lisensi Sinkronisasi Kliva/); assert.match(ag, /lang="id"/); assert.match(ag, /Rp 1\.490\.000/);
  assert.ok(!/\[[^\]]*(____|kota|PPN)/.test(ag), "no unfilled placeholders");
  const no = await post("/checkout/morning-groove", { tier: "creator", name: "A", email: "a@example.com" });
  assert.equal(no.status, 400); assert.match(await no.text(), /agree to the licence agreement/);
  const orderId = await buy("going-home", "sari@example.com");
  const lic = db.prepare("SELECT l.* FROM licences l WHERE order_id = ?").get(orderId);
  const L = JSON.parse(lic.payload);
  assert.equal(L.agreement.version, "1.0"); assert.match(L.agreement.url, /\/lisensi$/); assert.match(L.usage_id, /Konten organik/);
  const pdf = Buffer.from(await (await get(`/licences/${lic.id}.pdf`)).arrayBuffer());
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  assert.ok(!pdf.toString("latin1").includes("has not been reviewed by a lawyer"));
  assert.match(await (await get("/")).text(), /./);
});
