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
  const existing = await c.execute("SELECT id, source_hash FROM museums WHERE removed_at IS NULL");
  const have = new Map<number, string>();
  for (const row of existing.rows) have.set(Number(row.id), String(row.source_hash));

  const seen = new Set<number>();
  let added = 0, changed = 0;
  for (const m of records) {
    seen.add(m.id);
    const prev = have.get(m.id);
    if (prev === undefined) { await insert(c, m, now); added++; }
    else if (prev !== m.sourceHash) { await update(c, m, now); changed++; }
    else { await touch(c, m.id, now); }
  }

  let removed = 0;
  for (const id of have.keys()) {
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
  return (r.rows[0] as unknown as MuseumRecord) ?? null;
}
