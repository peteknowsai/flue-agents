import type { Client } from '@libsql/client';
import { haversineMiles } from './geo';

export interface Museum {
  id: number; name: string; city: string | null; state: string | null;
  lat: number; lon: number; website: string | null; phone: string | null;
}
export interface NearMuseum extends Museum { miles: number; }

// Read-only client to the SHARED museums DB (env), built lazily inside the handler.
export async function getMuseumsClient(): Promise<Client> {
  const { env } = (await import('cloudflare:workers')) as {
    env: { MUSEUMS_DB_URL?: string; MUSEUMS_DB_TOKEN?: string };
  };
  if (!env.MUSEUMS_DB_URL || !env.MUSEUMS_DB_TOKEN) throw new Error('MUSEUMS_DB_URL/TOKEN not set');
  const { createClient } = await import('@libsql/client/web');
  return createClient({ url: env.MUSEUMS_DB_URL, authToken: env.MUSEUMS_DB_TOKEN });
}

const SELECT = 'SELECT id,name,city,state,lat,lon,website,phone FROM museums';

// Bounding-box prefilter (cheap, uses lat/lon indexes), then exact haversine sort in JS.
export async function findNearby(c: Client, lat: number, lon: number, radiusMi = 25, limit = 5): Promise<NearMuseum[]> {
  const dLat = radiusMi / 69;
  const dLon = radiusMi / (69 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  const res = await c.execute({
    sql: `${SELECT} WHERE removed_at IS NULL AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`,
    args: [lat - dLat, lat + dLat, lon - dLon, lon + dLon],
  });
  return (res.rows as unknown as Museum[])
    .map(m => ({ ...m, miles: haversineMiles(lat, lon, m.lat, m.lon) }))
    .filter(m => m.miles <= radiusMi)
    .sort((a, b) => a.miles - b.miles)
    .slice(0, limit);
}

export async function search(c: Client, q: string, limit = 5): Promise<Museum[]> {
  const like = `%${q.toLowerCase()}%`;
  const res = await c.execute({
    sql: `${SELECT} WHERE removed_at IS NULL AND (lower(name) LIKE ? OR lower(city) LIKE ? OR lower(state) LIKE ?) LIMIT ?`,
    args: [like, like, like, limit],
  });
  return res.rows as unknown as Museum[];
}

export async function getMuseum(c: Client, id: number): Promise<Museum | null> {
  const res = await c.execute({ sql: `${SELECT} WHERE id = ? AND removed_at IS NULL`, args: [id] });
  return (res.rows[0] as unknown as Museum) ?? null;
}
