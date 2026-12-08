// Notifications: one call, three channels. notify() writes an in-app notification (the bell in the
// nav), sends the email, a WhatsApp message and a push notification to the installed app, each only if
// the person has that channel switched on for this kind of event.
//
// WhatsApp needs a provider. Set WHATSAPP_PROVIDER to:
//   fonnte  + FONNTE_TOKEN                         (Indonesian gateway, free-text messages, quick to start)
//   meta    + WHATSAPP_TOKEN + WHATSAPP_PHONE_ID   (official WhatsApp Cloud API, needs an approved template,
//           WHATSAPP_TEMPLATE (default kliva_update) with body "{{1}}\n\n{{2}}\n\n{{3}}", language WHATSAPP_LANG (default id))
// Without a provider, WhatsApp messages are printed to the server log, so nothing breaks in development.
// Push uses VAPID keys from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, or keys generated into DATA_DIR on first run.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomInt, createHash } from "node:crypto";
import path from "node:path";
import * as webpush from "web-push";
import { config } from "./config.mjs";
import { newId } from "./db.mjs";
import { sendEmail } from "./mailer.mjs";

const env = process.env;

// Kinds of events, who gets them, and the label on the settings page.
export const KINDS = {
  licence: { label: "Licence ready after you pay", who: "buyer" },
  request: { label: "Custom request updates (offers, delivery, messages)", who: "both" },
  sale: { label: "Someone licensed your song", who: "artist" },
  review: { label: "Your upload was approved or needs changes", who: "artist" },
  payout: { label: "Money sent to your account", who: "artist" },
};
const CHANNELS = ["email", "wa", "push"];

export function ensureNotifyTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT, url TEXT, read_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), keys TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- Every WhatsApp/push attempt, so admins can see what failed.
    CREATE TABLE IF NOT EXISTS notify_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, channel TEXT NOT NULL, kind TEXT, ok INTEGER NOT NULL, error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const cols = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  for (const [c, t] of [["phone", "TEXT"], ["phone_verified_at", "TEXT"], ["phone_code", "TEXT"], ["phone_code_expires", "TEXT"], ["notify_prefs", "TEXT NOT NULL DEFAULT '{}'"]])
    if (!cols.includes(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${t}`);
}

// ---------- preferences ----------
// Default: email + push on, WhatsApp on once the number is verified. Stored as { "sale.wa": false, ... }.
export const prefsOf = (u) => { try { return JSON.parse(u?.notify_prefs || "{}"); } catch { return {}; } };
export const wants = (u, kind, channel) => prefsOf(u)[`${kind}.${channel}`] !== false;

// Indonesian numbers: 08xx / +628xx / 628xx -> 628xx. Returns "" when it doesn't look like a mobile number.
export const normalisePhone = (p) => {
  let d = String(p || "").replace(/[^\d+]/g, "").replace(/^\+/, "");
  if (d.startsWith("0")) d = "62" + d.slice(1);
  else if (d.startsWith("8")) d = "62" + d;
  return /^62[1-9]\d{7,12}$/.test(d) ? d : "";
};

// ---------- WhatsApp ----------
export const waProvider = () => env.WHATSAPP_PROVIDER === "fonnte" && env.FONNTE_TOKEN ? "fonnte"
  : env.WHATSAPP_PROVIDER === "meta" && env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID ? "meta" : "";
export const waOutbox = []; // last messages, for tests and the dev log

export async function sendWhatsApp(to, { title, text, url }, { fetchImpl = fetch } = {}) {
  const msg = { to, title, text, url };
  waOutbox.push(msg); if (waOutbox.length > 50) waOutbox.shift();
  const provider = waProvider();
  if (!provider) { console.log(`[whatsapp not sent: no provider] to=${to} ${title}\n${text}${url ? "\n" + url : ""}`); return { sent: false }; }
  try {
    let res;
    if (provider === "fonnte") {
      // https://docs.fonnte.com : POST form data, token in the Authorization header.
      res = await fetchImpl("https://api.fonnte.com/send", {
        method: "POST", headers: { Authorization: env.FONNTE_TOKEN },
        body: new URLSearchParams({ target: to, message: `*${title}*\n\n${text}${url ? `\n\n${url}` : ""}`, countryCode: "62" }),
        signal: AbortSignal.timeout(15_000),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.status === false) throw new Error(`Fonnte: ${j.reason || res.status}`);
    } else {
      // WhatsApp Cloud API template message. Business-initiated messages must use an approved template.
      const oneLine = (s) => String(s || "").replace(/\s*\n+\s*/g, " · ").slice(0, 900);
      res = await fetchImpl(`https://graph.facebook.com/v23.0/${env.WHATSAPP_PHONE_ID}/messages`, {
        method: "POST", headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
          template: { name: env.WHATSAPP_TEMPLATE || "kliva_update", language: { code: env.WHATSAPP_LANG || "id" },
            components: [{ type: "body", parameters: [oneLine(title), oneLine(text), url || config.baseUrl].map((t) => ({ type: "text", text: t })) }] } }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`WhatsApp Cloud API ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    return { sent: true };
  } catch (e) { console.error("sendWhatsApp failed:", e.message); return { sent: false, error: e.message }; }
}

// ---------- web push ----------
let vapid;
export function vapidKeys() {
  if (vapid) return vapid;
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  else {
    const file = path.join(config.dataDir, "vapid-keys.json");
    if (!existsSync(file)) { mkdirSync(config.dataDir, { recursive: true }); writeFileSync(file, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 }); }
    vapid = JSON.parse(readFileSync(file, "utf8"));
  }
  webpush.setVapidDetails(`mailto:${config.business.email}`, vapid.publicKey, vapid.privateKey);
  return vapid;
}
export const pushOutbox = [];

async function sendPush(db, userId, payload, deps) {
  const subs = db.prepare("SELECT * FROM push_subscriptions WHERE user_id = ?").all(userId);
  for (const s of subs) {
    pushOutbox.push({ userId, ...payload }); if (pushOutbox.length > 50) pushOutbox.shift();
    try {
      vapidKeys();
      await (deps.sendPush || webpush.sendNotification)({ endpoint: s.endpoint, keys: JSON.parse(s.keys) }, JSON.stringify(payload), { TTL: 86400 });
      log(db, userId, "push", payload.kind, true);
    } catch (e) {
      // 404/410: the browser dropped the subscription (app uninstalled, permission revoked).
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(s.endpoint);
      log(db, userId, "push", payload.kind, false, e.message);
    }
  }
}

const log = (db, userId, channel, kind, ok, error = null) => {
  try { db.prepare("INSERT INTO notify_log (user_id, channel, kind, ok, error) VALUES (?, ?, ?, ?, ?)").run(userId || null, channel, kind || null, ok ? 1 : 0, error ? String(error).slice(0, 300) : null); } catch {}
};

// ---------- the one entry point ----------
// n = { userId? | email?, kind, title, text, url?, mail? (a mails.* object), wa? (shorter Indonesian text) }
// If nobody has a confirmed account for the email (e.g. a guest buyer), only the email goes out.
export async function notify(db, n, deps = {}) {
  const user = n.userId ? db.prepare("SELECT * FROM users WHERE id = ?").get(n.userId)
    : n.email ? db.prepare("SELECT * FROM users WHERE email = ? AND email_verified_at IS NOT NULL").get(String(n.email).toLowerCase()) : null;
  const url = n.url ? (n.url.startsWith("http") ? n.url : config.baseUrl + n.url) : "";
  const out = { inApp: false, email: false, wa: false, push: false };
  if (user) {
    db.prepare("INSERT INTO notifications (id, user_id, kind, title, body, url) VALUES (?, ?, ?, ?, ?, ?)")
      .run(newId("ntf"), user.id, n.kind, String(n.title).slice(0, 200), String(n.text || "").slice(0, 600), n.url || null);
    out.inApp = true;
  }
  const jobs = [];
  if (n.mail && n.mail.to && !String(n.mail.to).endsWith(".invalid") && (!user || wants(user, n.kind, "email")))
    jobs.push(sendEmail(n.mail, deps).then((r) => { out.email = r.sent !== false; }));
  if (user?.phone && user.phone_verified_at && wants(user, n.kind, "wa"))
    jobs.push(sendWhatsApp(user.phone, { title: n.title, text: n.wa || n.text, url }, deps).then((r) => { out.wa = r.sent; log(db, user.id, "wa", n.kind, r.sent, r.error); }));
  if (user && wants(user, n.kind, "push"))
    jobs.push(sendPush(db, user.id, { kind: n.kind, title: n.title, body: n.text, url: n.url || "/notifications", tag: n.tag || n.kind }, deps).then(() => { out.push = true; }));
  await Promise.allSettled(jobs);
  return out;
}

export const unreadCount = (db, userId) => db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(userId).n;

// ---------- phone verification (one-time code over WhatsApp) ----------
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
export async function startPhoneVerify(db, user, phone, deps = {}) {
  const code = String(randomInt(100000, 1000000));
  db.prepare("UPDATE users SET phone = ?, phone_verified_at = NULL, phone_code = ?, phone_code_expires = ? WHERE id = ?")
    .run(phone, sha(code + user.id), new Date(Date.now() + 10 * 60e3).toISOString(), user.id);
  return sendWhatsApp(phone, { title: "Kode verifikasi Kliva", text: `Kode kamu: ${code}\nBerlaku 10 menit. Jangan bagikan kode ini ke siapa pun.` }, deps);
}
export function checkPhoneCode(db, userId, code) {
  const u = db.prepare("SELECT phone_code, phone_code_expires FROM users WHERE id = ?").get(userId);
  if (!u?.phone_code || u.phone_code_expires < new Date().toISOString() || u.phone_code !== sha(String(code).trim() + userId)) return false;
  db.prepare("UPDATE users SET phone_verified_at = datetime('now'), phone_code = NULL, phone_code_expires = NULL WHERE id = ?").run(userId);
  return true;
}
export { CHANNELS };
