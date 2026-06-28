// "Who is watching where." Lives in the shared registry DB (MUSEUMS_DB) alongside agent_dbs.
// The hourly cron reads this to know which conversations to re-render; the public page route maps
// an unguessable slug -> conversation key -> that watcher's own agent DB (where /public/index.html
// lives). Keyed by conversation_key so re-sharing a location just moves the existing watcher.
import type { Client } from '@libsql/client';

export interface Watcher {
  slug: string;
  conversationKey: string;
  lat: number;
  lon: number;
  label: string;
}

export async function ensureWatchers(c: Client): Promise<void> {
  await c.execute(`CREATE TABLE IF NOT EXISTS fire_watchers (
    slug TEXT PRIMARY KEY,
    conversation_key TEXT NOT NULL UNIQUE,
    lat REAL NOT NULL, lon REAL NOT NULL, label TEXT NOT NULL,
    updated_at TEXT NOT NULL )`);
}

// Short, URL-safe, hard-to-enumerate page id derived from the conversation key.
export async function slugFor(conversationKey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(conversationKey));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

export async function upsertWatcher(
  c: Client,
  w: { conversationKey: string; lat: number; lon: number; label: string },
): Promise<string> {
  const slug = await slugFor(w.conversationKey);
  await c.execute({
    sql: `INSERT INTO fire_watchers(slug,conversation_key,lat,lon,label,updated_at)
          VALUES (?,?,?,?,?,datetime('now'))
          ON CONFLICT(conversation_key) DO UPDATE SET
            lat=excluded.lat, lon=excluded.lon, label=excluded.label, updated_at=excluded.updated_at`,
    args: [slug, w.conversationKey, w.lat, w.lon, w.label],
  });
  return slug;
}

function row(r: Record<string, unknown>): Watcher {
  return {
    slug: String(r.slug),
    conversationKey: String(r.conversation_key),
    lat: Number(r.lat),
    lon: Number(r.lon),
    label: String(r.label),
  };
}

export async function getWatcherBySlug(c: Client, slug: string): Promise<Watcher | null> {
  const res = await c.execute({ sql: 'SELECT * FROM fire_watchers WHERE slug=?', args: [slug] });
  return res.rows[0] ? row(res.rows[0] as unknown as Record<string, unknown>) : null;
}

export async function getWatcherByConversation(c: Client, conversationKey: string): Promise<Watcher | null> {
  const res = await c.execute({ sql: 'SELECT * FROM fire_watchers WHERE conversation_key=?', args: [conversationKey] });
  return res.rows[0] ? row(res.rows[0] as unknown as Record<string, unknown>) : null;
}

export async function listWatchers(c: Client): Promise<Watcher[]> {
  const res = await c.execute('SELECT * FROM fire_watchers');
  return res.rows.map((r) => row(r as unknown as Record<string, unknown>));
}
