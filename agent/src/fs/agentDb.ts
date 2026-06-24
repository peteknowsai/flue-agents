import type { Client } from '@libsql/client';

// Each per-agent DB holds this one table: a filesystem over SQLite.
export async function ensureFilesSchema(c: Client): Promise<void> {
  await c.execute(`CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
}
