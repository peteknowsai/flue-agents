import type { Client } from '@libsql/client';
export async function ensureRegistry(c: Client): Promise<void> {
  await c.execute(`CREATE TABLE IF NOT EXISTS agent_dbs (
    phone TEXT PRIMARY KEY, hostname TEXT NOT NULL, token TEXT NOT NULL, created_at TEXT NOT NULL )`);
}
