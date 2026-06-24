import type { Client } from "@libsql/client";

export async function ensureSchema(c: Client): Promise<void> {
  await c.execute(`CREATE TABLE IF NOT EXISTS museums (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    raw_address   TEXT,
    street        TEXT,
    city          TEXT,
    county        TEXT,
    state         TEXT,
    zip           TEXT,
    country       TEXT,
    lat           REAL NOT NULL,
    lon           REAL NOT NULL,
    website       TEXT,
    phone         TEXT,
    place_id      TEXT,
    category      TEXT,
    rating        REAL,
    ratings_count INTEGER,
    hours_json    TEXT,
    photo_ref     TEXT,
    price_level   INTEGER,
    enriched_at   TEXT,
    source_hash   TEXT NOT NULL,
    first_seen    TEXT NOT NULL,
    last_seen     TEXT NOT NULL,
    removed_at    TEXT
  )`);
  await c.execute("CREATE INDEX IF NOT EXISTS idx_museums_lat ON museums(lat)");
  await c.execute("CREATE INDEX IF NOT EXISTS idx_museums_lon ON museums(lon)");
  await c.execute(`CREATE TABLE IF NOT EXISTS ingest_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ran_at TEXT NOT NULL,
    added INTEGER, changed INTEGER, removed INTEGER, total INTEGER
  )`);
}
