// Notifications (in-app, email, WhatsApp, push), saved songs + collections, similar songs, and the PWA.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "kliva-engage-"));
process.env.DATA_DIR = dir;
process.env.ADMIN_TOKEN = "test-admin-token-123456";
for (const k of ["XAI_API_KEY", "MIDTRANS_SERVER_KEY", "RESEND_API_KEY", "WHATSAPP_PROVIDER", "FONNTE_TOKEN", "WHATSAPP_TOKEN"]) delete process.env[k];

const { openDb, seedDemoCatalog, liveSongs } = await import("../src/db.mjs");
const { createApp } = await import("../src/app.mjs");
const { outbox } = await import("../src/mailer.mjs");
const { waOutbox, pushOutbox, normalisePhone, sendWhatsApp } = await import("../src/notify.mjs");
const { similarSongs } = await import("../src/favorites.mjs");

const pushed = [];
let server, base, db;
before(async () => {
  db = openDb(":memory:"); seedDemoCatalog(db);
  server = createApp(db, { sendPush: async (sub, body) => { pushed.push({ sub, body: JSON.parse(body) }); } }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const form = (o) => new URLSearchParams(o);
const post = (p, body, cookie) => fetch(base + p, { method: "POST", body: body instanceof FormData ? body : form(body), redirect: "manual", headers: cookie ? { cookie } : {} });
const json = (p, method, body, cookie) => fetch(base + p, { method, body: body && JSON.stringify(body), headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) } });
const get = (p, cookie) => fetch(base + p, { redirect: "manual", headers: cookie ? { cookie } : {} });
const cookieOf = (r) => r.headers.get("set-cookie")?.split(";")[0];
const signup = async (name, email) => cookieOf(await post("/signup", { name, email, password: "password123" }));
const verifyEmail = async (c) => { const t = outbox.map((m) => m.text.match(/verify-email\/([\w-]+)/)).filter(Boolean).pop()[1]; await get(`/verify-email/${t}`, c); };
const tick = () => new Promise((r) => setTimeout(r, 80));

test("phone numbers are normalised to 62…", () => {
  assert.equal(normalisePhone("0812-3456-7890"), "6281234567890");
  assert.equal(normalisePhone("+62 812 3456 7890"), "6281234567890");
  assert.equal(normalisePhone("812345678"), "62812345678");
  assert.equal(normalisePhone("12345"), "");
});

test("sale: buyer and artist get in-app + email; artist with verified WhatsApp gets WhatsApp; prefs switch channels off", async () => {
  // Artist with an account, a live song and a verified WhatsApp number.
  const ca = await signup("Nadia", "nadia@example.com");
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "Nadia", title: "Senja", genre: "Indie", mood: "Warm", tags: "sunset", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", new Blob([Buffer.alloc(1024)], { type: "audio/mpeg" }), "s.mp3");
  const songId = (await (await post("/artist", fd, ca)).text()).match(/song_[\w-]+/)[0];
  await post(`/admin/songs/${songId}?token=test-admin-token-123456`, { status: "live" }); await tick();
  assert.match(await (await get("/notifications", ca)).text(), /“?Senja”? is live on Kliva|&quot;Senja&quot; is live/, "review notification in inbox");

  assert.equal((await post("/dashboard/notifications/phone", { phone: "12" }, ca)).status, 400);
  await post("/dashboard/notifications/phone", { phone: "0812 3456 7890" }, ca);
  const code = waOutbox.at(-1).text.match(/\d{6}/)[0];
  assert.equal(waOutbox.at(-1).to, "6281234567890");
  assert.equal((await post("/dashboard/notifications/phone/verify", { code: "000000" === code ? "111111" : "000000" }, ca)).status, 400, "wrong code");
  assert.match(await (await post("/dashboard/notifications/phone/verify", { code }, ca)).text(), /verified/);

  // Buyer with a confirmed account buys it.
  const cb = await signup("Budi", "budi@example.com"); await verifyEmail(cb);
  const waBefore = waOutbox.length;
  const co = await post(`/checkout/${songId}`, { tier: "creator", name: "Budi", email: "budi@example.com", agree: "1" }, cb);
  await post(co.headers.get("location"), {}, cb); await tick();

  const buyerInbox = await (await get("/notifications", cb)).text();
  assert.match(buyerInbox, /licence for &quot;Senja&quot; is ready/);
  assert.match(await (await get("/catalog", cb)).text(), /class="dot">1</, "unread badge in the nav");
  const artistInbox = await (await get("/api/notifications", ca)).json();
  assert.ok(artistInbox.items.some((n) => n.kind === "sale" && /Rp/.test(n.body)), "sale notification for artist");
  const wa = waOutbox.slice(waBefore);
  assert.ok(wa.some((m) => m.to === "6281234567890" && /dilisensikan/.test(m.text)), "WhatsApp to artist in Indonesian");
  assert.ok(outbox.some((m) => m.to === "budi@example.com" && /Your licence/.test(m.subject)), "licence email still sent");

  // Opening a notification marks it read and follows its link.
  const id = (await (await get("/api/notifications", cb)).json()).items[0].id;
  const open = await get(`/notifications/${id}`, cb);
  assert.match(open.headers.get("location"), /^\/order\//);
  assert.equal((await (await get("/api/notifications", cb)).json()).unread, 0);

  // Artist turns WhatsApp + email off for sales: the next sale only lands in the inbox.
  const prefs = { "licence.email": "1", "licence.wa": "1", "review.email": "1", "payout.email": "1", "payout.wa": "1", "request.email": "1", "request.wa": "1" };
  await post("/dashboard/notifications/prefs", prefs, ca);
  const [w2, e2] = [waOutbox.length, outbox.length];
  const co2 = await post(`/checkout/${songId}`, { tier: "business", name: "Guest", email: "guest@example.com", agree: "1" });
  await post(co2.headers.get("location"), {}); await tick();
  assert.equal(waOutbox.slice(w2).filter((m) => m.to === "6281234567890").length, 0, "no WhatsApp");
  assert.ok(!outbox.slice(e2).some((m) => m.to === "nadia@example.com"), "no sale email");
  assert.ok(outbox.slice(e2).some((m) => m.to === "guest@example.com"), "guest buyer still gets the licence email");
  assert.equal((await (await get("/api/notifications", ca)).json()).items.filter((n) => n.kind === "sale").length, 2, "both sales in inbox");

  // Payout: WhatsApp is still on for payouts.
  const artistId = db.prepare("SELECT id FROM artists WHERE email = 'nadia@example.com'").get().id;
  await post("/admin/payouts?token=test-admin-token-123456", { artist_id: artistId, amount: "50000", reference: "TRF1" }); await tick();
  assert.ok(waOutbox.some((m) => m.to === "6281234567890" && /mentransfer Rp\s?50\.000/.test(m.text)));
});

test("push subscriptions: saved per user, notifications pushed, bad ones rejected", async () => {
  const c = await signup("Sari", "sari@example.com");
  assert.equal((await json("/api/push/subscribe", "POST", { endpoint: "https://push.example/abc" })).status, 401);
  assert.equal((await json("/api/push/subscribe", "POST", { endpoint: "http://insecure", keys: { p256dh: "x", auth: "y" } }, c)).status, 400);
  assert.equal((await json("/api/push/subscribe", "POST", { endpoint: "https://push.example/abc", keys: { p256dh: "BPk", auth: "au" } }, c)).status, 200);
  assert.match((await (await get("/api/push/key")).json()).key, /^[A-Za-z0-9_-]{80,}$/);
  const { notify } = await import("../src/notify.mjs");
  const uid = db.prepare("SELECT id FROM users WHERE email = 'sari@example.com'").get().id;
  await notify(db, { userId: uid, kind: "payout", title: "We sent you Rp 10.000", text: "Ref 1", url: "/dashboard" }, { sendPush: async (s, b) => pushed.push({ sub: s, body: JSON.parse(b) }) });
  assert.equal(pushed.at(-1).sub.endpoint, "https://push.example/abc");
  assert.equal(pushed.at(-1).body.url, "/dashboard");
  assert.ok(pushOutbox.length > 0);
});

test("WhatsApp providers: Fonnte form post and Meta template", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return new Response(JSON.stringify({ status: true }), { status: 200 }); };
  Object.assign(process.env, { WHATSAPP_PROVIDER: "fonnte", FONNTE_TOKEN: "tok" });
  assert.equal((await sendWhatsApp("628123", { title: "Hi", text: "Body", url: "https://x/y" }, { fetchImpl })).sent, true);
  assert.equal(calls[0].url, "https://api.fonnte.com/send");
  assert.equal(calls[0].opts.headers.Authorization, "tok");
  assert.match(calls[0].opts.body.get("message"), /\*Hi\*\n\nBody\n\nhttps:\/\/x\/y/);
  Object.assign(process.env, { WHATSAPP_PROVIDER: "meta", WHATSAPP_TOKEN: "mt", WHATSAPP_PHONE_ID: "999" });
  await sendWhatsApp("628123", { title: "Hi", text: "Line 1\nLine 2", url: "https://x/y" }, { fetchImpl });
  const body = JSON.parse(calls[1].opts.body);
  assert.match(calls[1].url, /graph\.facebook\.com\/v\d+\.\d+\/999\/messages/);
  assert.equal(body.template.name, "kliva_update");
  assert.deepEqual(body.template.components[0].parameters.map((p) => p.text), ["Hi", "Line 1 · Line 2", "https://x/y"]);
  for (const k of ["WHATSAPP_PROVIDER", "FONNTE_TOKEN", "WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID"]) delete process.env[k];
});

test("saved songs: heart needs login, saves to Favorites, collections, un-heart removes everywhere", async () => {
  const song = liveSongs(db)[0];
  assert.equal((await post(`/api/saved/${song.id}`, {})).status, 401);
  const c = await signup("Dewi", "dewi@example.com");
  assert.deepEqual((await (await get("/api/saved", c)).json()).ids, []);
  assert.equal((await json(`/api/saved/${song.id}`, "POST", null, c)).status, 200);
  assert.equal((await json("/api/saved/song_nope", "POST", null, c)).status, 404);
  assert.deepEqual((await (await get("/api/saved", c)).json()).ids, [song.id]);
  const list = await (await get("/collections", c)).text();
  assert.match(list, /Favorites/); assert.match(list, /1 song</);

  // New collection straight from the song page, then add another song.
  const mk = await post("/collections", { name: "Ramadan campaign", song: song.id }, c);
  const colId = mk.headers.get("location").match(/saved=(col_[\w-]+)/)[1];
  assert.match(await (await get(mk.headers.get("location"), c)).text(), /Added to <a href="\/collections\/col_/);
  const other = liveSongs(db)[1];
  await post(`/collections/${colId}/add`, { song: other.id }, c);
  const view = await (await get(`/collections/${colId}`, c)).text();
  assert.ok(view.includes(song.title) && view.includes(other.title));
  assert.equal(db.prepare("SELECT COUNT(DISTINCT user_id) n FROM collection_songs WHERE song_id = ?").get(song.id).n, 1, "saves per song for stats");

  // Someone else can't see or change it.
  const x = await signup("Eve", "eve@example.com");
  assert.equal((await get(`/collections/${colId}`, x)).status, 404);
  await post(`/collections/${colId}/rename`, { name: "pwned" }, x);
  assert.equal(db.prepare("SELECT name FROM collections WHERE id = ?").get(colId).name, "Ramadan campaign");

  await json(`/api/saved/${song.id}`, "DELETE", null, c);
  assert.deepEqual((await (await get("/api/saved", c)).json()).ids, [other.id], "removed from every collection");
  await post(`/collections/${colId}/delete`, {}, c);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM collections WHERE id = ?").get(colId).n, 0);
  const fav = db.prepare("SELECT id FROM collections WHERE user_id = (SELECT id FROM users WHERE email='dewi@example.com') AND is_default = 1").get();
  await post(`/collections/${fav.id}/delete`, {}, c);
  assert.ok(db.prepare("SELECT 1 FROM collections WHERE id = ?").get(fav.id), "Favorites can't be deleted");
});

test("similar songs: ranks by genre, mood, tags, tempo and co-saves; shown on the song page", async () => {
  const songs = liveSongs(db);
  const s = songs.find((x) => x.genre) || songs[0];
  const sim = similarSongs(db, s, 6);
  assert.ok(sim.every((x) => x.id !== s.id));
  for (let i = 1; i < sim.length; i++) assert.ok(sim[i - 1].score >= sim[i].score);
  // Two people saving the same pair makes them related even with nothing else in common.
  const a = songs[0], b = songs.at(-1);
  for (const who of ["co1@example.com", "co2@example.com"]) {
    const c = await signup("Co", who);
    await json(`/api/saved/${a.id}`, "POST", null, c); await json(`/api/saved/${b.id}`, "POST", null, c);
  }
  const r = similarSongs(db, a, 10).find((x) => x.id === b.id);
  assert.ok(r && /saved together/.test(r.reason));
  const html = await (await get(`/songs/${a.id}`)).text();
  assert.match(html, /Similar songs/); assert.match(html, /class="heart/);
  assert.equal((await (await get(`/api/songs/${a.id}/similar`)).json()).songs.length > 0, true);
});

test("PWA: manifest, service worker, icons, offline and install pages", async () => {
  const m = await get("/manifest.webmanifest");
  assert.match(m.headers.get("content-type"), /manifest\+json/);
  const man = await m.json();
  assert.equal(man.display, "standalone");
  assert.ok(man.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable"));
  for (const i of man.icons) assert.equal((await get(i.src)).status, 200, i.src);
  const sw = await get("/sw.js");
  assert.match(sw.headers.get("content-type"), /javascript/);
  const swText = await sw.text();
  assert.match(swText, /addEventListener\("push"/);
  new Function(swText); // parses
  assert.equal((await get("/offline")).status, 200);
  assert.match(await (await get("/app")).text(), /Add to Home Screen/);
  const page = await (await get("/catalog")).text();
  assert.match(page, /rel="manifest"/); assert.match(page, /serviceWorker\.register/);
});
