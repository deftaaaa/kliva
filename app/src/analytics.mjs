// First-party product analytics: where do visitors drop off before paying?
// No third-party script, no IP addresses stored. Each browser gets a random "kv_vid" cookie id so the
// funnel can count people, not page loads. Browser events come from /k.js; the steps that matter
// for money (search, checkout, order, paid) are recorded on the server so ad blockers can't hide them.
import { randomBytes } from "node:crypto";

const COOKIE = "kv_vid"; // same cookie as the creator stats (stats.mjs), so one visitor = one id
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|curl|wget|python|go-http|node-fetch|undici|uptime|monitor/i;
const CLIENT_EVENTS = new Set(["page_view", "preview_play", "cta_click", "waitlist_submit"]);

export function initAnalytics(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT (datetime('now')), name TEXT NOT NULL,
    visitor TEXT, session TEXT, path TEXT, ref_id TEXT, props TEXT NOT NULL DEFAULT '{}',
    referrer TEXT, utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, user_id TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_events_at ON events(at);
  CREATE INDEX IF NOT EXISTS idx_events_name_at ON events(name, at);
  CREATE INDEX IF NOT EXISTS idx_events_ref ON events(ref_id);`);
  // Keep a year of history; older rows only cost disk.
  db.prepare("DELETE FROM events WHERE at < datetime('now', '-365 days')").run();
}

const readCookie = (req, name) => {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
};
export const isBot = (req) => !req.headers["user-agent"] || BOT.test(req.headers["user-agent"]);

// Middleware: give every browser a visitor id (req.visitor). One year, first-party, not readable by JS.
export const visitorMiddleware = () => (req, res, next) => {
  if (req.visitor) return next(); // already set by another middleware reading the same cookie
  let v = readCookie(req, COOKIE);
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(v)) {
    v = randomBytes(12).toString("base64url");
    if (req.method === "GET" && !isBot(req)) {
      res.cookie(COOKIE, v, { httpOnly: true, sameSite: "lax", secure: req.secure || req.headers["x-forwarded-proto"] === "https", maxAge: 365 * 864e5, path: "/" });
    }
  }
  req.visitor = v;
  next();
};

const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return null; } };
const cut = (v, n = 120) => (v == null || v === "" ? null : String(v).slice(0, n));

export function track(db, req, name, { refId = null, props = {}, path = null } = {}) {
  if (!req || isBot(req)) return;
  try {
    db.prepare(`INSERT INTO events (name, visitor, path, ref_id, props, user_id) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(name, req.visitor || null, cut(path ?? req.path, 300), cut(refId, 64), JSON.stringify(props).slice(0, 2000), req.user?.id || null);
  } catch (e) { console.error("track failed:", e.message); }
}
// Server-to-server events (payment webhooks) have no browser; reuse the visitor who placed the order.
export function trackForOrder(db, name, orderId, props = {}) {
  try {
    const src = db.prepare("SELECT visitor, user_id FROM events WHERE name = 'order_created' AND ref_id = ? LIMIT 1").get(orderId);
    db.prepare("INSERT INTO events (name, visitor, ref_id, props, user_id) VALUES (?, ?, ?, ?, ?)")
      .run(name, src?.visitor || null, orderId, JSON.stringify(props), src?.user_id || null);
  } catch (e) { console.error("track failed:", e.message); }
}

// POST /api/e from /k.js (sendBeacon). Only a fixed set of names, so the endpoint can't be used to forge
// funnel steps like "paid".
export const clientEventHandler = (db) => (req, res) => {
  const b = req.body || {};
  if (isBot(req) || !CLIENT_EVENTS.has(b.n) || /^\/admin/.test(String(b.p || ""))) return res.status(204).end(); // admin visits are not customers
  const refHost = hostOf(b.r);
  try {
    db.prepare(`INSERT INTO events (name, visitor, session, path, ref_id, props, referrer, utm_source, utm_medium, utm_campaign, user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(b.n, req.visitor || null, cut(b.s, 32), cut(b.p, 300), cut(b.id, 64),
      JSON.stringify(typeof b.props === "object" && b.props ? b.props : {}).slice(0, 1000),
      refHost && refHost !== req.hostname ? refHost : null, cut(b.u?.source, 80), cut(b.u?.medium, 80), cut(b.u?.campaign, 120), req.user?.id || null);
  } catch (e) { console.error("event failed:", e.message); }
  res.status(204).end();
};

// The funnel, in order. Each step counts unique visitors in the window who did it.
export const FUNNEL = [
  ["Visited Kliva", "name = 'page_view'"],
  ["Browsed or searched songs", "(name = 'page_view' AND (path = '/catalog' OR path LIKE '/songs/%' OR path LIKE '/artists/%')) OR name = 'search'"],
  ["Opened a song page", "name = 'page_view' AND path LIKE '/songs/%'"],
  ["Opened checkout", "name = 'checkout_view'"],
  ["Started payment", "name = 'order_created'"],
  ["Paid", "name = 'paid'"],
];

export function report(db, days = 30) {
  const since = `-${Math.max(1, Math.min(365, Number(days) || 30))} days`;
  const one = (sql, ...a) => db.prepare(sql).get(since, ...a);
  const all = (sql, ...a) => db.prepare(sql).all(since, ...a);
  const funnel = FUNNEL.map(([label, where]) => ({ label,
    visitors: one(`SELECT COUNT(DISTINCT visitor) n FROM events WHERE at >= datetime('now', ?) AND visitor IS NOT NULL AND (${where})`).n }));
  // Not a funnel step (songs without audio can't be previewed), shown next to it instead.
  const previewers = one(`SELECT COUNT(DISTINCT visitor) n FROM events WHERE name = 'preview_play' AND at >= datetime('now', ?)`).n;
  const revenue = one(`SELECT COUNT(*) n, COALESCE(SUM(json_extract(props, '$.amount')), 0) idr FROM events WHERE name = 'paid' AND at >= datetime('now', ?)`);
  // Where people came from: the first page view of each visitor in the window.
  const sources = all(`WITH firsts AS (SELECT visitor, MIN(id) id FROM events WHERE name = 'page_view' AND at >= datetime('now', ?) GROUP BY visitor)
    SELECT COALESCE(e.utm_source, e.referrer, 'direct') src, COUNT(*) visitors,
      SUM(EXISTS (SELECT 1 FROM events p WHERE p.visitor = e.visitor AND p.name = 'paid')) buyers
    FROM firsts f JOIN events e ON e.id = f.id GROUP BY src ORDER BY visitors DESC LIMIT 12`);
  const searches = all(`SELECT lower(json_extract(props, '$.q')) q, COUNT(*) n, MIN(json_extract(props, '$.results')) min_results
    FROM events WHERE name = 'search' AND at >= datetime('now', ?) AND json_extract(props, '$.q') IS NOT NULL GROUP BY 1 ORDER BY n DESC LIMIT 15`);
  const empty = all(`SELECT lower(json_extract(props, '$.q')) q, COUNT(*) n FROM events
    WHERE name = 'search' AND at >= datetime('now', ?) AND json_extract(props, '$.results') = 0 GROUP BY 1 ORDER BY n DESC LIMIT 15`);
  const songs = all(`SELECT e.path, s.title, COUNT(DISTINCT e.visitor) viewers,
      (SELECT COUNT(DISTINCT c.visitor) FROM events c WHERE c.name = 'checkout_view' AND c.ref_id = substr(e.path, 8) AND c.at >= datetime('now', ?1)) checkouts
    FROM events e LEFT JOIN songs s ON s.id = substr(e.path, 8)
    WHERE e.name = 'page_view' AND e.path LIKE '/songs/%' AND e.at >= datetime('now', ?1) GROUP BY e.path ORDER BY viewers DESC LIMIT 10`);
  const daily = all(`SELECT date(at) d, COUNT(DISTINCT visitor) visitors, SUM(name = 'order_created') orders, SUM(name = 'paid') paid
    FROM events WHERE at >= datetime('now', ?) GROUP BY d ORDER BY d`);
  return { days: Number(since.match(/\d+/)[0]), funnel, previewers, revenue, sources, searches, empty, songs, daily };
}
