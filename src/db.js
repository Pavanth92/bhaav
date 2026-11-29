// SQLite persistence using Node's built-in node:sqlite (Node >= 22.13).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEALERS, PARTS } from './seed-data.js';

export const DEFAULT_DB_PATH = './data/bhaav.db';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dealers (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL UNIQUE,
  area        TEXT,
  language    TEXT,
  specialties TEXT NOT NULL DEFAULT '[]'   -- JSON array of category strings
);

CREATE TABLE IF NOT EXISTS parts (
  id            INTEGER PRIMARY KEY,
  part_no       TEXT NOT NULL UNIQUE,
  category      TEXT NOT NULL CHECK (category IN ('bearings','belts','seals','contactors')),
  description   TEXT NOT NULL,
  common_brands TEXT NOT NULL DEFAULT '[]' -- JSON array
);

CREATE TABLE IF NOT EXISTS requests (
  id         INTEGER PRIMARY KEY,
  raw_text   TEXT NOT NULL,
  part_no    TEXT,
  brand      TEXT,
  qty        INTEGER CHECK (qty IS NULL OR qty > 0),
  needed_by  TEXT,                          -- ISO 8601
  area       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS calls (
  id         INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  dealer_id  INTEGER NOT NULL REFERENCES dealers(id),
  status     TEXT NOT NULL DEFAULT 'queued'
             CHECK (status IN ('queued','ringing','in_progress','completed','no_answer','failed')),
  transcript TEXT,
  started_at TEXT,
  ended_at   TEXT,
  mode       TEXT NOT NULL CHECK (mode IN ('simulated','live')),
  provider_call_id TEXT                      -- id from the CallProvider (e.g. Bolna execution_id)
);

CREATE TABLE IF NOT EXISTS quotes (
  id           INTEGER PRIMARY KEY,
  call_id      INTEGER NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  in_stock     INTEGER CHECK (in_stock IN (0,1)),
  qty          INTEGER CHECK (qty IS NULL OR qty >= 0),
  unit_price   REAL    CHECK (unit_price IS NULL OR unit_price >= 0),  -- INR
  gst_included INTEGER CHECK (gst_included IN (0,1)),
  eta_hours    REAL    CHECK (eta_hours IS NULL OR eta_hours >= 0),
  brand        TEXT,
  spec_match   INTEGER CHECK (spec_match IN (0,1)),
  conditions   TEXT,
  confidence   REAL    CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  needs_verify INTEGER NOT NULL DEFAULT 0 CHECK (needs_verify IN (0,1))
);

CREATE TABLE IF NOT EXISTS orders (
  id         INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  dealer_id  INTEGER NOT NULL REFERENCES dealers(id),
  status     TEXT NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending','confirmed','sent','cancelled')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_calls_request ON calls(request_id);
CREATE INDEX IF NOT EXISTS idx_quotes_call   ON quotes(call_id);
CREATE INDEX IF NOT EXISTS idx_orders_request ON orders(request_id);
`;

// Columns added after the first schema. Applied to existing databases by migrate().
const ADDED_COLUMNS = [
  ['calls', 'provider_call_id', 'TEXT'],
  ['quotes', 'evidence', 'TEXT'], // JSON: per-field {value, confidence, snippet} + verify list
  ['calls', 'purpose', "TEXT NOT NULL DEFAULT 'quote'"], // quote | followup | confirm
  ['calls', 'attempt', 'INTEGER NOT NULL DEFAULT 1'],
];

/** Create tables if missing. Safe to run repeatedly. */
export function migrate(db) {
  db.exec(SCHEMA);
  for (const [table, column, type] of ADDED_COLUMNS) {
    const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_calls_provider_id ON calls(provider_call_id)');
}

function inTransaction(db, fn) {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Insert demo dealers and parts. Idempotent: existing rows (by phone / part_no) are left alone. */
export function seed(db) {
  const addDealer = db.prepare(
    `INSERT OR IGNORE INTO dealers (name, phone, area, language, specialties)
     VALUES (?, ?, ?, ?, ?)`
  );
  const addPart = db.prepare(
    `INSERT OR IGNORE INTO parts (part_no, category, description, common_brands)
     VALUES (?, ?, ?, ?)`
  );
  inTransaction(db, () => {
    for (const d of DEALERS) {
      addDealer.run(d.name, d.phone, d.area, d.language, JSON.stringify(d.specialties));
    }
    for (const p of PARTS) {
      addPart.run(p.part_no, p.category, p.description, JSON.stringify(p.common_brands));
    }
  });
}

/**
 * Open (or create) the database, apply the schema and seed demo data.
 * @param {string} [path] file path or ':memory:'. Defaults to DB_PATH env or ./data/bhaav.db
 */
export function openDb(path = process.env.DB_PATH || DEFAULT_DB_PATH) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  migrate(db);
  seed(db);
  return db;
}

/** Parse JSON array columns on a dealer row. */
export function dealerFromRow(row) {
  return row && { ...row, specialties: JSON.parse(row.specialties) };
}

/** Parse JSON array columns on a part row. */
export function partFromRow(row) {
  return row && { ...row, common_brands: JSON.parse(row.common_brands) };
}
