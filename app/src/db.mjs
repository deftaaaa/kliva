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
  // Custom requests: a buyer asks an artist for a custom version over chat, the artist quotes, the buyer
  // pays, Kliva holds the artist's share until the buyer accepts the delivery. See app/src/custom.mjs.
  db.exec(`
    CREATE TABLE IF NOT EXISTS custom_requests (
      id TEXT PRIMARY KEY, buyer_user_id TEXT NOT NULL REFERENCES users(id), artist_id TEXT NOT NULL REFERENCES artists(id),
      song_id TEXT NOT NULL REFERENCES songs(id), types TEXT NOT NULL DEFAULT '[]', brief TEXT NOT NULL, usage_tier TEXT NOT NULL,
      wanted_by TEXT, budget TEXT, company TEXT,
      status TEXT NOT NULL DEFAULT 'open', -- open | offered | in_progress | delivered | completed | disputed | declined | expired | cancelled | refunded
      revisions_used INTEGER NOT NULL DEFAULT 0, due_at TEXT, delivered_at TEXT, completed_at TEXT,
      buyer_seen_at TEXT, artist_seen_at TEXT, buyer_mailed_at TEXT, artist_mailed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES custom_requests(id), sender TEXT NOT NULL, -- buyer | artist | system
      kind TEXT NOT NULL DEFAULT 'text', -- text | offer | delivery | system
      body TEXT NOT NULL DEFAULT '', ref_id TEXT, masked INTEGER NOT NULL DEFAULT 0, reported INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS offers (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES custom_requests(id), price_idr INTEGER NOT NULL, delivery_days INTEGER NOT NULL,
      revisions INTEGER NOT NULL, usage_tier TEXT NOT NULL, deliverables TEXT NOT NULL, note TEXT, valid_until TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', -- open | accepted | superseded | expired | withdrawn
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES custom_requests(id), version INTEGER NOT NULL,
      preview_file TEXT NOT NULL, final_file TEXT NOT NULL, final_sha256 TEXT NOT NULL, note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS disputes (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES custom_requests(id), opened_by TEXT NOT NULL, reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', resolution TEXT, refund_idr INTEGER, admin_note TEXT, prev_status TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_req_buyer ON custom_requests(buyer_user_id);
    CREATE INDEX IF NOT EXISTS idx_req_artist ON custom_requests(artist_id);
    CREATE INDEX IF NOT EXISTS idx_msg_req ON messages(request_id, created_at);
  `);
  // Orders: fixed = licence bought at a set price (issued on payment); custom = paid offer (issued on acceptance).
  for (const [c, t] of [["kind", "TEXT NOT NULL DEFAULT 'fixed'"], ["request_id", "TEXT"], ["offer_id", "TEXT"], ["released_at", "TEXT"], ["refunded_idr", "INTEGER NOT NULL DEFAULT 0"], ["refund_status", "TEXT"]]) addColumn("orders", c, t);
  // Artist settings for custom requests.
  for (const [c, t] of [["custom_enabled", "INTEGER NOT NULL DEFAULT 1"], ["custom_min_idr", "INTEGER NOT NULL DEFAULT 500000"], ["custom_types", "TEXT NOT NULL DEFAULT '[\"edit\",\"instrumental\",\"lyrics\",\"jingle\"]'"], ["custom_max_active", "INTEGER NOT NULL DEFAULT 3"], ["custom_away", "INTEGER NOT NULL DEFAULT 0"]]) addColumn("artists", c, t);
  // Buyer trust (src/trust.mjs): reviews after custom work, problem reports and refunds on any order,
  // invoices with billing details, and YouTube Content ID allowlisting per licence.
  db.exec(`
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE REFERENCES custom_requests(id), artist_id TEXT NOT NULL REFERENCES artists(id),
      buyer_user_id TEXT NOT NULL REFERENCES users(id), rating INTEGER NOT NULL, body TEXT, reply TEXT, replied_at TEXT,
      hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_issues (
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), kind TEXT NOT NULL, -- claim | not_issued | double_charge | cancel | other
      details TEXT NOT NULL, link TEXT, platform TEXT,
      status TEXT NOT NULL DEFAULT 'open', -- open | resolved | refunded | rejected
      note TEXT, created_at TEXT NOT NULL, resolved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id), period TEXT NOT NULL, seq INTEGER NOT NULL,
      bill_name TEXT NOT NULL, bill_company TEXT, bill_npwp TEXT, bill_address TEXT, bill_email TEXT NOT NULL,
      amount_idr INTEGER NOT NULL, dpp_idr INTEGER, ppn_idr INTEGER NOT NULL DEFAULT 0, pkp INTEGER NOT NULL DEFAULT 0,
      faktur_status TEXT NOT NULL DEFAULT 'none', -- none | requested | issued
      faktur_number TEXT, faktur_requested_at TEXT, faktur_issued_at TEXT, issued_at TEXT NOT NULL,
      UNIQUE (period, seq)
    );
    CREATE TABLE IF NOT EXISTS whitelists (
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), song_id TEXT NOT NULL REFERENCES songs(id),
      channel_url TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'requested', -- requested | done | not_needed | rejected | removed
      note TEXT, created_at TEXT NOT NULL, done_at TEXT, UNIQUE (order_id, channel_url)
    );
    CREATE INDEX IF NOT EXISTS idx_issues_order ON order_issues(order_id);
    CREATE INDEX IF NOT EXISTS idx_wl_song ON whitelists(song_id, status);
    CREATE INDEX IF NOT EXISTS idx_reviews_artist ON reviews(artist_id);
  `);
  addColumn("songs", "content_id", "INTEGER NOT NULL DEFAULT 0"); // registered with YouTube Content ID (usually through a distributor)
  addColumn("songs", "cid_provider", "TEXT");
  addColumn("orders", "payment_type", "TEXT"); // from Midtrans: qris, gopay, bank_transfer, credit_card, ...
  addColumn("orders", "yt_channel", "TEXT"); // channel to allowlist, given at checkout
  addColumn("users", "billing", "TEXT NOT NULL DEFAULT '{}'"); // invoice details: company, npwp, address, email, channel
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
