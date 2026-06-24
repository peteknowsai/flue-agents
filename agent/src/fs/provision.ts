import type { Client } from '@libsql/client';
import { ensureRegistry } from './registry';
export { ensureRegistry };

export interface ProvisionDeps {
  registry: Client; org: string; group: string; base: string;
  platformToken: string; fetchImpl?: typeof fetch;
}
export interface AgentDbRef { hostname: string; token: string; }

const dbName = (phone: string) => 'agent-' + phone.replace(/[^a-z0-9]/gi, '').toLowerCase();

export async function getOrCreateAgentDb(phone: string, deps: ProvisionDeps): Promise<AgentDbRef> {
  const f = deps.fetchImpl ?? fetch;
  const hit = await deps.registry.execute({ sql: 'SELECT hostname, token FROM agent_dbs WHERE phone=?', args: [phone] });
  if (hit.rows[0]) return { hostname: String(hit.rows[0].hostname), token: String(hit.rows[0].token) };

  const name = dbName(phone);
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
