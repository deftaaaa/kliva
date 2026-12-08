// Database backups, in two layers:
//  1. Local: a consistent copy of the SQLite database (VACUUM INTO) once a day in /data/backups,
//     keeping the last KEEP copies. Protects against bad migrations and accidental deletes.
//  2. Off-site: GET /admin/backup returns a .tar.gz of a fresh copy plus the licence signing key.
//     .github/workflows/backup.yml downloads it every night, encrypts it and keeps it 30 days
//     as a GitHub Actions artifact, so a lost Fly volume is not the end of the business.
// Fly also snapshots the volume daily (retention set by deploy.yml); that covers uploaded audio.
import { mkdirSync, readdirSync, statSync, rmSync, readFileSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { config } from "./config.mjs";

const KEEP = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const dir = () => path.join(config.dataDir, "backups");
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

export function listBackups() {
  if (!existsSync(dir())) return [];
  return readdirSync(dir()).filter((f) => /^kliva-.*\.db$/.test(f)).sort().reverse()
    .map((f) => ({ file: f, bytes: statSync(path.join(dir(), f)).size, at: statSync(path.join(dir(), f)).mtime.toISOString() }));
}

export function backupNow(db) {
  mkdirSync(dir(), { recursive: true });
  const file = path.join(dir(), `kliva-${stamp()}.db`);
  db.prepare("VACUUM INTO ?").run(file);
  for (const old of listBackups().slice(KEEP)) rmSync(path.join(dir(), old.file), { force: true });
  return file;
}

// Called on boot and every hour: the machine sleeps when idle, so a fixed daily timer would miss days.
export function backupIfDue(db) {
  const last = listBackups()[0];
  if (last && Date.now() - Date.parse(last.at) < DAY_MS) return null;
  try { const f = backupNow(db); console.log(`[backup] wrote ${path.basename(f)}`); return f; }
  catch (e) { console.error("[backup] failed:", e.message); throw e; }
}

export function scheduleBackups(db, onError = () => {}) {
  const run = () => { try { backupIfDue(db); } catch (e) { onError(e); } };
  setTimeout(run, 5_000).unref();
  setInterval(run, 60 * 60 * 1000).unref();
}

// Minimal ustar writer: enough for a handful of files, no dependency.
function tar(files) {
  const blocks = [];
  for (const { name, data } of files) {
    const h = Buffer.alloc(512);
    const put = (str, off, len) => h.write(String(str).slice(0, len), off, len, "utf8");
    const oct = (n, len) => (n.toString(8).padStart(len - 1, "0") + "\0");
    put(name, 0, 100); put(oct(0o600, 8), 100, 8); put(oct(0, 8), 108, 8); put(oct(0, 8), 116, 8);
    put(oct(data.length, 12), 124, 12); put(oct(Math.floor(Date.now() / 1000), 12), 136, 12);
    h.fill(" ", 148, 156); put("0", 156, 1); put("ustar\0", 257, 6); put("00", 263, 2);
    let sum = 0; for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

// A fresh snapshot of the database + signing key, gzipped. The key is what makes old licences verifiable.
export function backupArchive(db) {
  const file = backupNow(db);
  const files = [{ name: "kliva.db", data: readFileSync(file) }];
  const key = path.join(config.dataDir, "licence-signing-key.pem");
  if (existsSync(key)) files.push({ name: "licence-signing-key.pem", data: readFileSync(key) });
  files.push({ name: "README.txt", data: Buffer.from(`Kliva backup ${new Date().toISOString()}\nRestore: see DEPLOY.md, section "Restore from a backup".\n`) });
  return gzipSync(tar(files));
}
