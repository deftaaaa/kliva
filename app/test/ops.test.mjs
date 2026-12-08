// Monitoring, backups, analytics funnel and SEO.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "kliva-ops-"));
process.env.DATA_DIR = dir;
process.env.ADMIN_TOKEN = "test-admin-token-123456";
delete process.env.XAI_API_KEY; delete process.env.MIDTRANS_SERVER_KEY;

const { openDb, seedDemoCatalog } = await import("../src/db.mjs");
const { createApp } = await import("../src/app.mjs");
const { reportError, recentErrors } = await import("../src/monitoring.mjs");
const { report } = await import("../src/analytics.mjs");
const { outbox } = await import("../src/mailer.mjs");

const TOKEN = process.env.ADMIN_TOKEN;
const UA = { "User-Agent": "Mozilla/5.0 (test browser)" };
let server, base, db;
before(async () => {
  db = openDb(path.join(dir, "kliva.db")); seedDemoCatalog(db);
  server = createApp(db).listen(0); await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const songId = () => db.prepare("SELECT id FROM songs WHERE status = 'live' LIMIT 1").get().id;

test("robots.txt and sitemap.xml list public pages only", async () => {
  const robots = await (await fetch(`${base}/robots.txt`)).text();
  assert.match(robots, /Disallow: \/admin/);
  assert.match(robots, /Sitemap: .*\/sitemap\.xml/);
  const r = await fetch(`${base}/sitemap.xml`);
  assert.match(r.headers.get("content-type"), /xml/);
  const xml = await r.text();
  assert.match(xml, new RegExp(`/songs/${songId()}</loc>`));
  assert.match(xml, /\/artists\/art_/);
  assert.doesNotMatch(xml, /admin|dashboard|checkout/);
});

test("song and artist pages have description, canonical, Open Graph and JSON-LD", async () => {
  const id = songId();
  const html = await (await fetch(`${base}/songs/${id}`, { headers: UA })).text();
  assert.match(html, /<meta name="description" content="License “/);
  assert.match(html, new RegExp(`<link rel="canonical" href="[^"]*/songs/${id}">`));
  assert.match(html, /property="og:type" content="music.song"/);
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  assert.equal(ld["@type"], "MusicRecording");
  assert.equal(ld.offers.priceCurrency, "IDR");
  const artistId = db.prepare("SELECT artist_id FROM songs WHERE id = ?").get(id).artist_id;
  const a = await (await fetch(`${base}/artists/${artistId}`, { headers: UA })).text();
  assert.match(a, /"@type":"MusicGroup"/);
  assert.match(a, /<script src="\/k.js" defer><\/script>/);
});

test("landing page gets SEO tags and the tracking script; private pages are noindex", async () => {
  const home = await (await fetch(`${base}/`, { headers: UA })).text();
  assert.match(home, /<meta name="description"/);
  assert.match(home, /"@type":"WebSite"/);
  assert.match(home, /<script src="\/k.js" defer><\/script>\n<\/head>/);
  const js = await fetch(`${base}/k.js`);
  assert.match(js.headers.get("content-type"), /javascript/);
  assert.match(await js.text(), /\/api\/e/);
  const chk = await fetch(`${base}/checkout/${songId()}`, { headers: { "User-Agent": "Googlebot/2.1" } });
  assert.equal(chk.headers.get("x-robots-tag"), "noindex");
});

test("funnel counts one visitor from page view to paid", async () => {
  const id = songId();
  // First visit sets the visitor cookie.
  const first = await fetch(`${base}/catalog`, { headers: UA });
  const cookie = first.headers.get("set-cookie").match(/kv_vid=[^;]+/)[0];
  const h = { ...UA, Cookie: cookie, "Content-Type": "application/json" };
  const beacon = (n, p, extra = {}) => fetch(`${base}/api/e`, { method: "POST", headers: h, body: JSON.stringify({ n, p, s: "sess1", r: "https://www.instagram.com/", u: { source: "instagram" }, ...extra }) });
  assert.equal((await beacon("page_view", "/catalog")).status, 204);
  await beacon("page_view", `/songs/${id}`);
  await beacon("preview_play", `/songs/${id}`, { id });
  await beacon("paid", "/fake"); // not a client event: ignored
  await fetch(`${base}/catalog?q=zzzqqq`, { headers: h });
  await fetch(`${base}/checkout/${id}`, { headers: h });
  const r = await fetch(`${base}/checkout/${id}`, { method: "POST", headers: { ...UA, Cookie: cookie }, body: new URLSearchParams({ tier: "creator", name: "A", email: "a@x.co", agree: "1" }), redirect: "manual" });
  const payUrl = r.headers.get("location");
  await fetch(base + payUrl, { method: "POST", headers: UA, redirect: "manual" }); // webhook-like: no visitor cookie

  const rep = report(db, 30);
  const step = (label) => rep.funnel.find((s) => s.label === label).visitors;
  assert.equal(step("Visited Kliva"), 1);
  assert.equal(step("Opened a song page"), 1);
  assert.equal(rep.previewers, 1);
  assert.equal(step("Opened checkout"), 1);
  assert.equal(step("Started payment"), 1);
  assert.equal(step("Paid"), 1, "paid is attributed to the visitor who placed the order");
  assert.equal(rep.revenue.idr, 149000);
  assert.equal(rep.sources[0].src, "instagram");
  assert.equal(rep.sources[0].buyers, 1);
  assert.ok(rep.empty.some((x) => x.q === "zzzqqq"), "empty searches come from the shared searches table");

  const page = await (await fetch(`${base}/admin/analytics?token=${TOKEN}`)).text();
  assert.match(page, /Where people stop before paying/);
  assert.match(page, /instagram/);
  assert.equal((await fetch(`${base}/admin/analytics`)).status, 404);
});

test("bots are not counted", async () => {
  const before = db.prepare("SELECT COUNT(*) n FROM events").get().n;
  await fetch(`${base}/api/e`, { method: "POST", headers: { "User-Agent": "Googlebot/2.1", "Content-Type": "application/json" }, body: JSON.stringify({ n: "page_view", p: "/" }) });
  await fetch(`${base}/catalog?brief=coffee`, { headers: { "User-Agent": "Googlebot/2.1" } });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM events").get().n, before);
});

test("errors are grouped, emailed once, and shown on /admin/health", async () => {
  await new Promise((r) => setTimeout(r, 50)); // let earlier licence emails finish
  const alerts = () => outbox.filter((m) => m.subject.startsWith("[Kliva error] boom")).length;
  reportError(new Error("boom on order ord_abc123"), { path: "/x" });
  reportError(new Error("boom on order ord_def456"), { path: "/y" });
  const rows = recentErrors().filter((e) => e.message.startsWith("boom"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 2);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(alerts(), 1, "one alert email per error per hour");
  assert.match(outbox.at(-1).subject, /\[Kliva error\] boom/);

  const b = await fetch(`${base}/api/client-errors`, { method: "POST", headers: { ...UA, "Content-Type": "application/json" }, body: JSON.stringify({ message: "TypeError: x is undefined", path: "/catalog", source: "/k.js", line: 3 }) });
  assert.equal(b.status, 204);
  const html = await (await fetch(`${base}/admin/health?token=${TOKEN}`)).text();
  assert.match(html, /boom on order/);
  assert.match(html, /TypeError: x is undefined/);
  assert.equal((await fetch(`${base}/admin/health?token=wrong-token-0000000`)).status, 404);
});

test("backup download is a gzip tar with the database and signing key", async () => {
  assert.equal((await fetch(`${base}/admin/backup`)).status, 404);
  const r = await fetch(`${base}/admin/backup`, { headers: { "x-admin-token": TOKEN } });
  assert.equal(r.status, 200);
  const file = path.join(dir, "b.tar.gz");
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const list = execFileSync("tar", ["-tzf", file]).toString();
  assert.match(list, /kliva\.db/);
  assert.match(list, /licence-signing-key\.pem/);
  const out = mkdtempSync(path.join(dir, "restore-"));
  execFileSync("tar", ["-xzf", file, "-C", out, "kliva.db"]);
  const { DatabaseSync } = await import("node:sqlite");
  const copy = new DatabaseSync(path.join(out, "kliva.db"), { readOnly: true });
  assert.ok(copy.prepare("SELECT COUNT(*) n FROM songs").get().n > 0);
  copy.close();
  const html = await (await fetch(`${base}/admin/health?token=${TOKEN}`)).text();
  assert.match(html, /kliva-\d{4}-.*\.db/);
});

test("health check reports ok", async () => {
  const j = await (await fetch(`${base}/api/health`)).json();
  assert.equal(j.ok, true);
});
