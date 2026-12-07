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
  `);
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
});

export const getSong = (db, id) => songView(db.prepare(
  "SELECT s.*, a.name AS artist FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.id = ?").get(id));

export const liveSongs = (db) => db.prepare(
  "SELECT s.*, a.name AS artist FROM songs s JOIN artists a ON a.id = s.artist_id WHERE s.status = 'live' ORDER BY s.created_at").all().map(songView);
