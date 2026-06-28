// "Who is watching where." Lives in the shared registry DB (MUSEUMS_DB) alongside agent_dbs.
// The 2-hourly cron reads this to know which conversations to re-render (skipping each watcher's
// local quiet hours); the public page route maps an unguessable slug -> conversation key -> that
// watcher's own agent DB (where /public/index.html lives); the in-app refresh button is rate-limited
// off `triggered_at`. Keyed by conversation_key so re-sharing a location moves the existing watcher.
import type { Client } from '@libsql/client';

export interface Watcher {
  slug: string;
  conversationKey: string;
  lat: number;
  lon: number;
  label: string;
  tz: string; // IANA, e.g. "America/Denver" — for quiet-hours in the watcher's own local time
  triggeredAt: string | null; // ISO of last manual refresh, for the 1/hour cap
}

export async function ensureWatchers(c: Client): Promise<void> {
  await c.execute(`CREATE TABLE IF NOT EXISTS fire_watchers (
    slug TEXT PRIMARY KEY,
    conversation_key TEXT NOT NULL UNIQUE,
    lat REAL NOT NULL, lon REAL NOT NULL, label TEXT NOT NULL,
    tz TEXT NOT NULL DEFAULT 'America/Denver',
    triggered_at TEXT,
    updated_at TEXT NOT NULL )`);
}

// Short, URL-safe, hard-to-enumerate page id derived from the conversation key.
export async function slugFor(conversationKey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(conversationKey));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

export async function upsertWatcher(
  c: Client,
  w: { conversationKey: string; lat: number; lon: number; label: string; tz?: string },
): Promise<string> {
  const slug = await slugFor(w.conversationKey);
  await c.execute({
    sql: `INSERT INTO fire_watchers(slug,conversation_key,lat,lon,label,tz,updated_at)
          VALUES (?,?,?,?,?,?,datetime('now'))
          ON CONFLICT(conversation_key) DO UPDATE SET
            lat=excluded.lat, lon=excluded.lon, label=excluded.label, tz=excluded.tz, updated_at=excluded.updated_at`,
    args: [slug, w.conversationKey, w.lat, w.lon, w.label, w.tz ?? 'America/Denver'],
  });
  return slug;
}

export async function markTriggered(c: Client, slug: string, whenISO: string): Promise<void> {
  await c.execute({ sql: 'UPDATE fire_watchers SET triggered_at=? WHERE slug=?', args: [whenISO, slug] });
}

function row(r: Record<string, unknown>): Watcher {
  return {
    slug: String(r.slug),
    conversationKey: String(r.conversation_key),
    lat: Number(r.lat),
    lon: Number(r.lon),
    label: String(r.label),
    tz: r.tz ? String(r.tz) : 'America/Denver',
    triggeredAt: r.triggered_at ? String(r.triggered_at) : null,
  };
}

export async function getWatcherBySlug(c: Client, slug: string): Promise<Watcher | null> {
  const res = await c.execute({ sql: 'SELECT * FROM fire_watchers WHERE slug=?', args: [slug] });
  return res.rows[0] ? row(res.rows[0] as unknown as Record<string, unknown>) : null;
}

export async function listWatchers(c: Client): Promise<Watcher[]> {
  const res = await c.execute('SELECT * FROM fire_watchers');
  return res.rows.map((r) => row(r as unknown as Record<string, unknown>));
}

// --- pure scheduling rules (unit-tested) ---

// Local hour 0..23 for an IANA timezone at a given instant.
export function localHour(tz: string, now: Date): number {
  try {
    return Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: tz }).format(now));
  } catch {
    return now.getUTCHours(); // unknown tz -> fall back to UTC rather than throw
  }
}

// Quiet hours: no automatic updates from 10pm through 8am, in the watcher's local time.
export function isQuietHour(tz: string, now: Date): boolean {
  const h = localHour(tz, now);
  return h >= 22 || h < 8;
}

// Manual in-app refresh: at most one per hour. Returns true if a new trigger is allowed.
export function canTrigger(lastISO: string | null, now: Date): boolean {
  if (!lastISO) return true;
  const last = Date.parse(lastISO);
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= 60 * 60 * 1000;
}
