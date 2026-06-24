import { describe, it, expect, beforeEach } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { makeMuseumTools } from '../src/tools/museums';

async function seed(c: Client) {
  await c.execute(`CREATE TABLE museums (id INTEGER PRIMARY KEY, name TEXT, city TEXT, state TEXT,
    lat REAL, lon REAL, website TEXT, phone TEXT, removed_at TEXT)`);
  await c.execute({ sql: `INSERT INTO museums(id,name,city,state,lat,lon,website,phone)
    VALUES (1,'Arizona Science Center','Phoenix','Arizona',33.4487,-112.0666,'https://azscience.org','602-716-2000')`, args: [] });
}

describe('museum tools', () => {
  let tools: ReturnType<typeof makeMuseumTools>;
  beforeEach(async () => {
    const c = createClient({ url: ':memory:' }); await seed(c);
    tools = makeMuseumTools(async () => c);
  });
  const byName = (n: string) => tools.find((t) => t.name === n)!;
  // The real Flue tool exposes run({ input }); tests invoke it that way (no legacy execute()).
  const run = async (n: string, input: Record<string, unknown>): Promise<string> =>
    String(await (byName(n) as { run: (c: { input: unknown }) => unknown }).run({ input }));

  it('find_nearby returns the museum, the EBT line, and a maps link', async () => {
    const out = await run('find_nearby', { lat: 33.45, lon: -112.07 });
    expect(out).toContain('Arizona Science Center');
    expect(out.toLowerCase()).toContain('ebt');
    expect(out).toContain('https://www.google.com/maps/dir/?api=1');
  });
  it('search finds by text', async () => {
    expect(await run('search', { query: 'science' })).toContain('Arizona Science Center');
  });
  it('find_nearby with no hits says so', async () => {
    expect((await run('find_nearby', { lat: 0, lon: 0 })).toLowerCase()).toContain('no ');
  });
});
