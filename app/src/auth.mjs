// Email + password accounts with server-side sessions. Passwords are hashed with scrypt; the session
// cookie holds a random token and only its SHA-256 hash is stored, so a leaked database can't be
// used to log in. Cookies are HttpOnly + SameSite=Lax, which also blocks cross-site form posts.
import { scryptSync, randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { newId } from "./db.mjs";

const SESSION_DAYS = 30;
const COOKIE = "kliva_session";
const sha = (t) => createHash("sha256").update(t).digest("hex");
const inDays = (d) => new Date(Date.now() + d * 864e5).toISOString();
const inHours = (h) => new Date(Date.now() + h * 36e5).toISOString();

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64url")}$${scryptSync(pw, salt, 32).toString("base64url")}`;
}
export function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored || "").split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = scryptSync(pw, Buffer.from(salt, "base64url"), want.length);
  return timingSafeEqual(want, got);
}
// Same work as a real check, so a missing account takes as long as a wrong password.
const DUMMY = hashPassword(randomBytes(8).toString("hex"));

export const passwordProblem = (pw) => pw.length < 8 ? "Use at least 8 characters for your password." : pw.length > 200 ? "That password is too long." : "";

export function createUser(db, { email, name, password }) {
  const id = newId("usr");
  db.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)").run(id, email, name, hashPassword(password));
  return getUser(db, id);
}
export const getUser = (db, id) => db.prepare("SELECT id, email, name, email_verified_at, created_at FROM users WHERE id = ?").get(id);
export const userByEmail = (db, email) => db.prepare("SELECT * FROM users WHERE email = ?").get(email);

export function login(db, email, password) {
  const u = userByEmail(db, email);
  const ok = checkPassword(password, u?.password_hash || DUMMY);
  return ok && u ? getUser(db, u.id) : null;
}

export function startSession(db, res, userId, secure) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString());
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha(token), userId, inDays(SESSION_DAYS));
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure, maxAge: SESSION_DAYS * 864e5, path: "/" });
}
export function endSession(db, req, res) {
  const t = readCookie(req, COOKIE);
  if (t) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(t));
  res.clearCookie(COOKIE, { path: "/" });
}
export function endAllSessions(db, userId) { db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId); }

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

// Express middleware: sets req.user (or null).
export const loadUser = (db) => (req, _res, next) => {
  req.user = null;
  const t = readCookie(req, COOKIE);
  if (t) {
    const s = db.prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?").get(sha(t), new Date().toISOString());
    if (s) req.user = getUser(db, s.user_id) || null;
  }
  next();
};

// Only same-site paths, so ?next= can't send people to another website.
export const safeNext = (n, fallback = "/dashboard") => (typeof n === "string" && /^\/(?![/\\])[\w\-/.?=&%]*$/.test(n) ? n : fallback);

export const requireUser = (req, res, next) => req.user ? next() : res.redirect(303, `/login?next=${encodeURIComponent(req.originalUrl)}`);

// One-time email tokens (verify email, reset password).
export function makeToken(db, userId, kind) {
  const token = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO tokens (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)").run(sha(token), userId, kind, kind === "reset" ? inHours(2) : inDays(7));
  return token;
}
export function useToken(db, token, kind) {
  const row = db.prepare("SELECT * FROM tokens WHERE token_hash = ? AND kind = ?").get(sha(String(token || "")), kind);
  if (!row || row.used_at || row.expires_at < new Date().toISOString()) return null;
  db.prepare("UPDATE tokens SET used_at = datetime('now') WHERE token_hash = ?").run(row.token_hash);
  return row.user_id;
}

// After an email is proven, attach anything bought or uploaded with it before the account existed.
export function claimByEmail(db, user) {
  db.prepare("UPDATE orders SET user_id = ? WHERE buyer_email = ? AND user_id IS NULL").run(user.id, user.email);
  db.prepare("UPDATE artists SET user_id = ? WHERE email = ? AND user_id IS NULL").run(user.id, user.email);
}

// Small in-memory brake on password guessing: 10 tries per IP+email per 15 minutes.
const tries = new Map();
export function tooManyTries(key) {
  const now = Date.now(), t = tries.get(key);
  if (!t || now - t.start > 15 * 60e3) { tries.set(key, { start: now, n: 1 }); return false; }
  t.n++;
  if (tries.size > 5000) tries.clear();
  return t.n > 10;
}
export const resetTries = (key) => tries.delete(key);

// Admin token check (shared by /admin pages).
import { config } from "./config.mjs";
export const isAdmin = (t) => { const a = Buffer.from(String(t || "")), b = Buffer.from(config.adminToken); return config.adminToken.length >= 16 && a.length === b.length && timingSafeEqual(a, b); };
