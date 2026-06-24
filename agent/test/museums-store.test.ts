import { describe, it, expect, beforeEach } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { findNearby, search, getMuseum } from '../src/museums/store';

async function seed(c: Client) {
  await c.execute(`CREATE TABLE museums (id INTEGER PRIMARY KEY, name TEXT, city TEXT, state TEXT,
    lat REAL, lon REAL, website TEXT, phone TEXT, removed_at TEXT)`);
  const rows = [
    [1, 'Arizona Science Center', 'Phoenix', 'Arizona', 33.4487, -112.0666, 'https://azscience.org', '602-716-2000'],
    [2, 'Heard Museum', 'Phoenix', 'Arizona', 33.4711, -112.0729, 'https://heard.org', null],
    [3, 'Exploratorium', 'San Francisco', 'California', 37.8017, -122.3973, 'https://exploratorium.edu', null],
  ];
  for (const r of rows) await c.execute({ sql:
    `INSERT INTO museums(id,name,city,state,lat,lon,website,phone) VALUES (?,?,?,?,?,?,?,?)`, args: r as any });
}

describe('museums store', () => {
  let c: Client;
  beforeEach(async () => { c = createClient({ url: ':memory:' }); await seed(c); });

  it('findNearby returns Phoenix museums sorted by distance, not the SF one', async () => {
    const near = await findNearby(c, 33.45, -112.07, 25, 10);
    expect(near.map(m => m.id)).toEqual([1, 2]);
    expect(near[0].miles).toBeLessThan(near[1].miles);
  });
  it('search matches by name or city', async () => {
    expect((await search(c, 'heard', 5)).map(m => m.id)).toContain(2);
    expect((await search(c, 'san francisco', 5)).map(m => m.id)).toContain(3);
  });
  it('getMuseum returns one row or null', async () => {
    expect((await getMuseum(c, 1))!.name).toBe('Arizona Science Center');
    expect(await getMuseum(c, 999)).toBeNull();
  });
});
