import type { Client } from '@libsql/client';
import { ensureRegistry } from './registry';
export { ensureRegistry };

export interface ProvisionDeps {
  registry: Client; org: string; group: string; base: string;
  platformToken: string; fetchImpl?: typeof fetch;
}
export interface AgentDbRef { hostname: string; token: string; }

// Derive a bounded, collision-resistant Turso db name by HASHING the exact key.
// `phone` on the WhatsApp path is the full @flue/whatsapp conversation key (~100+ chars),
// so lossy stripping would blow Turso's 64-char limit AND could collide two distinct
// tenants onto one db. SHA-256 the exact key instead. Web Crypto is present in workerd
// AND Node ≥18 / vitest. Result: 'agent-'(6) + 48 hex = 54 chars; ≤64; charset [a-z0-9-].
async function dbName(phone: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(phone));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return 'agent-' + hex.slice(0, 44);
}

export async function getOrCreateAgentDb(phone: string, deps: ProvisionDeps): Promise<AgentDbRef> {
  const f = deps.fetchImpl ?? fetch;
  const hit = await deps.registry.execute({ sql: 'SELECT hostname, token FROM agent_dbs WHERE phone=?', args: [phone] });
  if (hit.rows[0]) return { hostname: String(hit.rows[0].hostname), token: String(hit.rows[0].token) };

  const name = await dbName(phone);
  const base = `https://api.turso.tech/v1/organizations/${deps.org}`;
  const auth = { Authorization: `Bearer ${deps.platformToken}`, 'Content-Type': 'application/json' };

  const created = await f(`${base}/databases`, { method: 'POST', headers: auth,
    body: JSON.stringify({ name, group: deps.group, seed: { type: 'database', name: deps.base } }) });
  if (!created.ok) throw new Error(`turso create failed: ${created.status}`);
  const hostname = ((await created.json()) as { database: { Hostname: string } }).database.Hostname;

  const tok = await f(`${base}/databases/${name}/auth/tokens?authorization=full-access&expiration=never`,
    { method: 'POST', headers: auth });
  if (!tok.ok) throw new Error(`turso token failed: ${tok.status}`);
  const token = ((await tok.json()) as { jwt: string }).jwt;

  await deps.registry.execute({
    sql: `INSERT INTO agent_dbs(phone,hostname,token,created_at) VALUES (?,?,?,datetime('now'))`,
    args: [phone, hostname, token] });
  return { hostname, token };
}
