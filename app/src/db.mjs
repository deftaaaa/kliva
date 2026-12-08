// SQLite storage using Node's built-in node:sqlite (Node 22.13+). No native dependency.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { config } from "./config.mjs";

export const newId = (prefix) => `${prefix}_${randomBytes(9).toString("base64url")}`;

export function openDb(file = path.join(config.dataDir, "kliva.db")) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS artists (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      payout_info TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS songs (
      id TEXT PRIMARY KEY, artist_id TEXT NOT NULL REFERENCES artists(id),
      title TEXT NOT NULL, genre TEXT, mood TEXT, bpm INTEGER, tags TEXT NOT NULL DEFAULT '[]',
      audio_file TEXT, owns_composition INTEGER NOT NULL, owns_master INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending | live | rejected
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, song_id TEXT NOT NULL REFERENCES songs(id), tier TEXT NOT NULL,
      amount_idr INTEGER NOT NULL, artist_share_idr INTEGER NOT NULL,
      buyer_name TEXT NOT NULL, buyer_email TEXT NOT NULL, buyer_company TEXT, project TEXT,
      provider TEXT NOT NULL, provider_ref TEXT, status TEXT NOT NULL DEFAULT 'pending', -- pending | paid | failed | expired
      created_at TEXT NOT NULL DEFAULT (datetime('now')), paid_at TEXT
    );
    CREATE TABLE IF NOT EXISTS licences (
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
      payload TEXT NOT NULL, signature TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'valid', -- valid | revoked
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- Accounts: one login can be a buyer, an artist, or both.
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL,
      email_verified_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL
    );
    -- One-time links sent by email: verify | reset
    CREATE TABLE IF NOT EXISTS tokens (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
      expires_at TEXT NOT NULL, used_at TEXT
    );
    -- Money sent to artists (recorded by admin after a bank transfer).
    CREATE TABLE IF NOT EXISTS payouts (
      id TEXT PRIMARY KEY, artist_id TEXT NOT NULL REFERENCES artists(id), amount_idr INTEGER NOT NULL,
      reference TEXT, note TEXT, paid_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // Columns added after launch. ALTER TABLE has no IF NOT EXISTS, so check first.
  const addColumn = (table, col, type) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  };
  addColumn("artists", "user_id", "TEXT REFERENCES users(id)");
  addColumn("orders", "user_id", "TEXT REFERENCES users(id)");
  addColumn("songs", "review_note", "TEXT");
  // Profile + credits (streaming-app style pages)
  for (const [c, t] of [["photo_file", "TEXT"], ["bio", "TEXT"], ["location", "TEXT"], ["links", "TEXT NOT NULL DEFAULT '{}'"], ["verified", "INTEGER NOT NULL DEFAULT 0"]]) addColumn("artists", c, t);
  for (const [c, t] of [["cover_file", "TEXT"], ["composer", "TEXT"], ["producer", "TEXT"], ["performer", "TEXT"], ["release_year", "INTEGER"], ["description", "TEXT"]]) addColumn("songs", c, t);
  // Demo songs: the artist wrote, performed and produced them.
  db.exec(`UPDATE songs SET composer = (SELECT name FROM artists WHERE id = songs.artist_id), performer = (SELECT name FROM artists WHERE id = songs.artist_id)
    WHERE composer IS NULL AND artist_id IN (SELECT id FROM artists WHERE email LIKE '%@demo.kliva.invalid')`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_artists_user ON artists(user_id); CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);");
  return db;
}

// Load the demo catalogue (grok-search/catalog.json) once, as live songs, so search works on day one.
export function seedDemoCatalog(db) {
  const { n } = db.prepare("SELECT count(*) AS n FROM songs").get();
  if (n > 0 || !existsSync(config.seedCatalog)) return 0;
  const songs = JSON.parse(readFileSync(config.seedCatalog, "utf8"));
  const addArtist = db.prepare("INSERT OR IGNORE INTO artists (id, name, email) VALUES (?, ?, ?)");
  const addSong = db.prepare(`INSERT INTO songs (id, artist_id, title, genre, mood, bpm, tags, owns_composition, owns_master, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 'live')`);
  for (const s of songs) {
    const artistId = "art_" + s.artist.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    addArtist.run(artistId, s.artist, `${artistId}@demo.kliva.invalid`);
    addSong.run(s.id, artistId, s.title, s.genre, s.mood, s.bpm, JSON.stringify(s.tags));
  }
  return songs.length;
}

export const songView = (row) => row && ({
  id: row.id, title: row.title, artist: row.artist, genre: row.genre, mood: row.mood, bpm: row.bpm,
  tags: JSON.parse(row.tags || "[]"), preview: row.audio_file ? `/media/${row.audio_file}` : null, status: row.status,
  cover: row.cover_file ? `/media/${row.cover_file}` : null, artistId: row.artist_id, verified: Boolean(row.artist_verified),
  artistPhoto: row.artist_photo ? `/media/${row.artist_photo}` : null,
  composer: row.composer || null, producer: row.producer || null, performer: row.performer || null,
  year: row.release_year || null, description: row.description || null, createdAt: row.created_at || null,
});

const SONG_SELECT = "SELECT s.*, a.name AS artist, a.verified AS artist_verified, a.photo_file AS artist_photo FROM songs s JOIN artists a ON a.id = s.artist_id";
export const getSong = (db, id) => songView(db.prepare(`${SONG_SELECT} WHERE s.id = ?`).get(id));
export const liveSongs = (db) => db.prepare(`${SONG_SELECT} WHERE s.status = 'live' ORDER BY s.created_at`).all().map(songView);
export const artistSongs = (db, artistId) => db.prepare(`${SONG_SELECT} WHERE s.status = 'live' AND s.artist_id = ? ORDER BY s.created_at DESC`).all(artistId).map(songView);
