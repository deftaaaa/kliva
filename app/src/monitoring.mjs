// Error monitoring without a third-party service: every server crash and browser error is stored in
// SQLite (grouped by fingerprint), shown on /admin/health, and emailed to ALERT_EMAIL at most once an
// hour per kind of error. Nothing to sign up for; emails go out through Resend like the rest.
import { createHash } from "node:crypto";
import { config } from "./config.mjs";
import { sendEmail } from "./mailer.mjs";

const ALERT_EVERY_MS = 60 * 60 * 1000;
let db = null;
let deps = {};

export function initMonitoring(database, dependencies = {}) {
  db = database; deps = dependencies;
  db.exec(`CREATE TABLE IF NOT EXISTS errors (
    fingerprint TEXT PRIMARY KEY, source TEXT NOT NULL, message TEXT NOT NULL, stack TEXT, path TEXT,
    count INTEGER NOT NULL DEFAULT 1, first_seen TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen TEXT NOT NULL DEFAULT (datetime('now')), alerted_at TEXT, resolved INTEGER NOT NULL DEFAULT 0
  )`);
}

// Same error from the same function = same fingerprint. Numbers, ids and line numbers are blanked so
// "order ord_x1" and "order ord_x2" group together.
const fingerprint = (source, message, stack) => createHash("sha1")
  .update(`${source}|${String(message).replace(/\b[\w-]*\d[\w-]*\b/g, "#")}|${String(stack || "").split("\n").filter((l) => /^\s*at /.test(l)).slice(0, 2).map((l) => l.replace(/:\d+:\d+\)?$/, "")).join("|")}`)
  .digest("hex").slice(0, 16);

export function reportError(err, { source = "server", path = "" } = {}) {
  const message = String(err?.message || err || "Unknown error").slice(0, 500);
  const stack = String(err?.stack || "").slice(0, 4000);
  if (source === "server") console.error(`[error] ${path} ${stack || message}`);
  if (!db) return null;
  try {
    const fp = fingerprint(source, message, stack);
    db.prepare(`INSERT INTO errors (fingerprint, source, message, stack, path) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(fingerprint) DO UPDATE SET count = count + 1, last_seen = datetime('now'), path = excluded.path, resolved = 0`)
      .run(fp, source, message, stack, String(path).slice(0, 300));
    const row = db.prepare("SELECT * FROM errors WHERE fingerprint = ?").get(fp);
    const last = row.alerted_at ? Date.parse(row.alerted_at + "Z") : 0;
    if (Date.now() - last > ALERT_EVERY_MS) {
      db.prepare("UPDATE errors SET alerted_at = datetime('now') WHERE fingerprint = ?").run(fp);
      alert(row).catch(() => {});
    }
    return fp;
  } catch (e) { console.error("reportError failed:", e.message); return null; }
}

const alertEmail = () => process.env.ALERT_EMAIL || config.business.email;

async function alert(row) {
  await sendEmail({
    to: alertEmail(),
    subject: `[Kliva error] ${row.message.slice(0, 80)}`,
    text: `A ${row.source} error happened on Kliva${row.count > 1 ? ` (${row.count} times so far)` : ""}.\n\nPage: ${row.path || "-"}\nError: ${row.message}\n\n${(row.stack || "").split("\n").slice(0, 8).join("\n")}\n\nAll errors: ${config.baseUrl}/admin/health?token=…\nYou get at most one email an hour for the same error.`,
  }, deps);
}

export const recentErrors = (limit = 50) => db
  ? db.prepare("SELECT * FROM errors WHERE resolved = 0 ORDER BY last_seen DESC LIMIT ?").all(limit) : [];
export const resolveError = (fp) => db?.prepare("UPDATE errors SET resolved = 1 WHERE fingerprint = ?").run(fp);

// Crashes outside a request (timers, background emails). Keep the process alive for rejections,
// but let a real uncaught exception restart the machine after it has been recorded.
export function watchProcess() {
  process.on("unhandledRejection", (e) => reportError(e, { source: "server", path: "unhandledRejection" }));
  process.on("uncaughtException", (e) => { reportError(e, { source: "server", path: "uncaughtException" }); setTimeout(() => process.exit(1), 1500); });
}

// Browser errors posted by /k.js. Small per-IP budget so a broken page can't flood the table.
const budget = new Map();
export function clientErrorHandler(req, res) {
  const ip = req.ip || "?";
  const now = Date.now(), b = budget.get(ip) || { n: 0, reset: now + 60_000 };
  if (now > b.reset) { b.n = 0; b.reset = now + 60_000; }
  b.n++; budget.set(ip, b);
  if (budget.size > 5000) budget.clear();
  if (b.n > 10) return res.status(204).end();
  const m = req.body || {};
  if (typeof m.message === "string" && m.message && !/^Script error\.?$/.test(m.message)) {
    reportError({ message: m.message, stack: [String(m.stack || ""), m.source ? `at ${m.source}:${m.line || 0}` : ""].filter(Boolean).join("\n") },
      { source: "browser", path: String(m.path || "") });
  }
  res.status(204).end();
}
