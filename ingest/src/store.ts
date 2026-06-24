// ingest/src/store.ts
import type { Client } from "@libsql/client";
import type { MuseumRecord } from "./normalize";

export interface DiffResult { added: number; changed: number; removed: number; total: number; }

const COLS = [
  "id","name","raw_address","street","city","county","state","zip","country",
  "lat","lon","website","phone",
] as const;

function values(m: MuseumRecord): (string|number|null)[] {
  return [m.id, m.name, m.rawAddress, m.street, m.city, m.county, m.state, m.zip,
    m.country, m.lat, m.lon, m.website, m.phone];
}

async function insert(c: Client, m: MuseumRecord, now: string): Promise<void> {
  const cols = [...COLS, "source_hash", "first_seen", "last_seen"];
  const ph = cols.map(() => "?").join(",");
  await c.execute({
    sql: `INSERT INTO museums(${cols.join(",")}) VALUES (${ph})`,
    args: [...values(m), m.sourceHash, now, now],
  });
}

async function update(c: Client, m: MuseumRecord, now: string): Promise<void> {
  await c.execute({
    sql: `UPDATE museums SET
      name=?, raw_address=?, street=?, city=?, county=?, state=?, zip=?, country=?,
      lat=?, lon=?, website=?, phone=?, source_hash=?, last_seen=?, removed_at=NULL
      WHERE id=?`,
    args: [m.name, m.rawAddress, m.street, m.city, m.county, m.state, m.zip, m.country,
      m.lat, m.lon, m.website, m.phone, m.sourceHash, now, m.id],
  });
}

async function touch(c: Client, id: number, now: string): Promise<void> {
  await c.execute({ sql: "UPDATE museums SET last_seen=?, removed_at=NULL WHERE id=?", args: [now, id] });
}

export async function upsertAll(c: Client, records: MuseumRecord[], now: string): Promise<DiffResult> {
  // Query every existing id regardless of removed_at: a soft-deleted row still
  // physically occupies its PK, so re-inserting it would hit a UNIQUE constraint.
  const existing = await c.execute("SELECT id, source_hash, removed_at FROM museums");
  const have = new Map<number, string>();
  const active = new Set<number>();
  for (const row of existing.rows) {
    const id = Number(row.id);
    have.set(id, String(row.source_hash));
    if (row.removed_at === null) active.add(id);
  }

  const seen = new Set<number>();
  let added = 0, changed = 0;
  for (const m of records) {
    seen.add(m.id);
    const prev = have.get(m.id);
    if (prev === undefined) { await insert(c, m, now); added++; }
    else if (prev !== m.sourceHash || !active.has(m.id)) {
      // Changed source, or a soft-deleted id reappearing: update resets removed_at=NULL.
      await update(c, m, now); changed++;
    }
    else { await touch(c, m.id, now); }
  }

  let removed = 0;
  for (const id of active) {
    if (!seen.has(id)) {
      await c.execute({ sql: "UPDATE museums SET removed_at=? WHERE id=?", args: [now, id] });
      removed++;
    }
  }
  return { added, changed, removed, total: records.length };
}

export async function countActive(c: Client): Promise<number> {
  const r = await c.execute("SELECT count(*) AS n FROM museums WHERE removed_at IS NULL");
  return Number(r.rows[0].n);
}

export async function getById(c: Client, id: number): Promise<MuseumRecord | null> {
  const r = await c.execute({ sql: "SELECT * FROM museums WHERE id=?", args: [id] });
  const row = r.rows[0];
  if (!row) return null;
  // Map snake_case DB columns to the camelCase MuseumRecord shape.
  return {
    id: Number(row.id),
    name: String(row.name),
    rawAddress: row.raw_address as string | null,
    street: row.street as string | null,
    city: row.city as string | null,
    county: row.county as string | null,
    state: row.state as string | null,
    zip: row.zip as string | null,
    country: row.country as string | null,
    lat: Number(row.lat),
    lon: Number(row.lon),
    website: row.website as string | null,
    phone: row.phone as string | null,
    sourceHash: String(row.source_hash),
  };
}
