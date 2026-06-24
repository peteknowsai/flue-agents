import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { ensureRegistry, getOrCreateAgentDb } from '../src/fs/provision';

describe('getOrCreateAgentDb', () => {
  let reg: Client;
  beforeEach(async () => { reg = createClient({ url: ':memory:' }); await ensureRegistry(reg); });

  const deps = (fetchImpl: any) => ({
    registry: reg, org: 'peteknowsai', group: 'agents', base: 'cell-base',
    platformToken: 'PT', fetchImpl,
  });

  it('cache hit: returns stored hostname/token without calling the platform API', async () => {
    await reg.execute({ sql: `INSERT INTO agent_dbs(phone,hostname,token,created_at) VALUES (?,?,?,datetime('now'))`,
      args: ['+1555', 'agent-1555-peteknowsai.turso.io', 'TOK'] });
    const fetchImpl = vi.fn();
    const r = await getOrCreateAgentDb('+1555', deps(fetchImpl));
    expect(r).toEqual({ hostname: 'agent-1555-peteknowsai.turso.io', token: 'TOK' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('cache miss: creates DB (seeded) + mints token + records it', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ database: { Hostname: 'agent-1999-peteknowsai.turso.io' } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jwt: 'NEWTOK' }) });
    const r = await getOrCreateAgentDb('+1999', deps(fetchImpl));
    expect(r.hostname).toContain('agent-1999');
    expect(r.token).toBe('NEWTOK');
    // create call seeds from base
    const createBody = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(createBody.seed).toEqual({ type: 'database', name: 'cell-base' });
    // recorded for next time
    const row = await reg.execute({ sql: `SELECT token FROM agent_dbs WHERE phone='+1999'`, args: [] });
    expect(row.rows[0].token).toBe('NEWTOK');
  });

  it('cache miss: a long WhatsApp conversation key hashes to a Turso-legal db name', async () => {
    const waKey =
      'whatsapp:v1:business-account:102290129340398:phone-number:106540352242922:individual:user-id:16505551234';
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ database: { Hostname: 'agent-x-peteknowsai.turso.io' } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jwt: 'NEWTOK' }) });
    await getOrCreateAgentDb(waKey, deps(fetchImpl));
    const name = JSON.parse(fetchImpl.mock.calls[0][1].body).name;
    expect(name.length).toBeLessThanOrEqual(51);
    expect(name).toMatch(/^agent-[a-f0-9]{1,58}$/);
    // registry stays keyed on the EXACT full key, not the hashed db name (no cross-tenant collision)
    const row = await reg.execute({ sql: 'SELECT phone FROM agent_dbs WHERE phone=?', args: [waKey] });
    expect(row.rows[0].phone).toBe(waKey);
  });
});
