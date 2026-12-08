import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "kliva-stats-"));
process.env.DATA_DIR = dir;
process.env.ADMIN_TOKEN = "test-admin-token-123456";
delete process.env.XAI_API_KEY; delete process.env.MIDTRANS_SERVER_KEY; delete process.env.RESEND_API_KEY;

const { openDb, seedDemoCatalog } = await import("../src/db.mjs");
const { createApp } = await import("../src/app.mjs");
const { terms } = await import("../src/stats.mjs");

let server, base, db;
before(async () => {
  db = openDb(":memory:"); seedDemoCatalog(db);
  server = createApp(db).listen(0); await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const UA = "Mozilla/5.0 (test browser)";
const req = (p, { method = "GET", body, cookie, ua = UA, json } = {}) => fetch(base + p, {
  method, redirect: "manual",
  body: json ? JSON.stringify(json) : body instanceof FormData ? body : body && new URLSearchParams(body),
  headers: { "user-agent": ua, ...(cookie ? { cookie } : {}), ...(json ? { "content-type": "application/json" } : {}) },
});
const cookies = (r) => r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const visitor = (n) => `kv_vid=visitor-number-${n}`;

let artistCookie, songId;
test("setup: artist uploads a song and it goes live", async () => {
  artistCookie = cookies(await req("/signup", { method: "POST", body: { name: "Sari", email: "sari@example.com", password: "password123" } }));
  const fd = new FormData();
  for (const [k, v] of Object.entries({ artist: "Sari", title: "Hujan Kota", genre: "Lo-fi", mood: "Calm", tags: "rain, study", owns_composition: "1", owns_master: "1", agree: "1" })) fd.append(k, v);
  fd.append("audio", new Blob([Buffer.alloc(1024)], { type: "audio/mpeg" }), "s.mp3");
  const up = await req("/artist", { method: "POST", body: fd, cookie: artistCookie });
  songId = (await up.text()).match(/song_[\w-]+/)[0];
  await req(`/admin/songs/${songId}?token=test-admin-token-123456`, { method: "POST", body: { status: "live" } });
});

test("views and plays count once per visitor per day; bots and the artist don't count", async () => {
  const first = await req(`/songs/${songId}`);
  assert.match(first.headers.get("set-cookie") || "", /kv_vid=/, "song pages hand out the anonymous visitor cookie");
  assert.doesNotMatch((await req("/legal-does-not-exist")).headers.get("set-cookie") || "", /kv_vid=/, "other pages don't");
  for (let i = 0; i < 3; i++) await req(`/songs/${songId}`, { cookie: visitor(1) });
  await req(`/songs/${songId}`, { cookie: visitor(2) });
  await req(`/songs/${songId}`, { ua: "Googlebot/2.1" });
  await req(`/songs/${songId}`, { cookie: `${artistCookie}; ${visitor(3)}` });
  const views = db.prepare("SELECT COUNT(*) n FROM song_events WHERE song_id = ? AND kind = 'view'").get(songId).n;
  assert.equal(views, 3, "first visitor (fresh cookie) + visitor 1 once + visitor 2; not the bot, not the artist");

  assert.equal((await (await req("/api/events", { method: "POST", json: { song: songId, kind: "play" }, cookie: visitor(1) })).json()).counted, true);
  assert.equal((await (await req("/api/events", { method: "POST", json: { song: songId, kind: "play" }, cookie: visitor(1) })).json()).counted, false, "same day again");
  assert.equal((await req("/api/events", { method: "POST", json: { song: songId, kind: "view" }, cookie: visitor(1) })).status, 400, "client can only send plays");
  assert.equal((await (await req("/api/events", { method: "POST", json: { song: "nope", kind: "play" }, cookie: visitor(1) })).json()).counted, false);
});

test("stats page shows views, plays, saves, licences and revenue per song", async () => {
  // A licence, paid through the mock gateway.
  const co = await req(`/checkout/${songId}`, { method: "POST", body: { tier: "creator", name: "Budi", email: "budi@example.com", agree: "1" } });
  await req(co.headers.get("location"), { method: "POST" });
  // Saves come from the favourites feature's table when it exists.
  // Two real users with a Favorites collection each (the table has foreign keys).
  db.exec(`INSERT INTO users (id, email, name, password_hash) VALUES ('u1', 'u1@example.com', 'U1', 'x'), ('u2', 'u2@example.com', 'U2', 'x');
    INSERT INTO collections (id, user_id, name, is_default) VALUES ('c1', 'u1', 'Favorites', 1), ('c2', 'u2', 'Favorites', 1);`);
  db.prepare("INSERT INTO collection_songs (collection_id, song_id, user_id) VALUES ('c1', ?, 'u1'), ('c2', ?, 'u2')").run(songId, songId);

  const html = await (await req("/dashboard/stats", { cookie: artistCookie })).text();
  assert.match(html, /How your songs are doing/);
  const row = html.slice(html.indexOf("Hujan Kota</a>"));
  const cells = [...row.matchAll(/<td class="n"[^>]*>([^<]+)<\/td>/g)].slice(0, 6).map((m) => m[1]);
  assert.deepEqual(cells, ["3", "1", "2", "1", "Rp 104.300", "100%"], "views, plays, saves, licences, 70% of Rp 149.000, play→licence");
  assert.match(row, /saved by 2/);
  assert.match(await (await req("/dashboard/stats?range=7&m=views&sort=views", { cookie: artistCookie })).text(), /Page views per day/);
  assert.match(await (await req("/dashboard", { cookie: artistCookie })).text(), /href="\/dashboard\/stats"/, "linked from the dashboard");
  assert.equal((await req("/dashboard/stats")).status, 303, "needs login");
  const buyer = cookies(await req("/signup", { method: "POST", body: { name: "Ani", email: "ani@example.com", password: "password123" } }));
  assert.match(await (await req("/dashboard/stats", { cookie: buyer })).text(), /Upload your first song/, "buyers without songs get a nudge");
});

test("trends: search words need 2+ searchers, weak results are flagged as gaps", async () => {
  assert.deepEqual(terms("Video 30 detik untuk brand KOPI, suasana pagi yang hangat"), ["brand", "kopi", "suasana", "pagi", "hangat"]);
  for (const v of [11, 12, 13]) await req("/api/search", { method: "POST", json: { brief: "dangdut koplo wedding" }, cookie: visitor(v) });
  await req("/api/search", { method: "POST", json: { brief: "secret brand launch zebra" }, cookie: visitor(14) });
  for (const v of [15, 16]) await req("/catalog?genre=Lo-fi", { cookie: visitor(v) });
  await req("/api/search", { method: "POST", json: { brief: "dangdut koplo wedding" }, ua: "python-requests/2" });

  const html = await (await req("/dashboard/trends", { cookie: artistCookie })).text();
  assert.match(html, /What buyers are looking for/);
  assert.match(html, /dangdut<span class="flag">few songs/, "no dangdut songs: flagged");
  assert.match(html, /3 searchers/, "bot search not counted");
  assert.doesNotMatch(html, /zebra/, "a word only one person searched stays hidden");
  assert.match(html, /Genres that sell[\s\S]*Lo-fi/, "lo-fi licence + searches ranks the genre");
});
