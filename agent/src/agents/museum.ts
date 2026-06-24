import { createAgent, bash, type AgentRouteHandler } from '@flue/runtime';
import { Bash } from 'just-bash';
import { createClient } from '@libsql/client/web';
import { ensureFilesSchema } from '../fs/agentDb';
import { ensureRegistry, getOrCreateAgentDb } from '../fs/provision';
import { TursoFs } from '../fs/tursoFs';
import { getMuseumsClient } from '../museums/store';
import { makeMuseumTools } from '../tools/museums';
import { MUSEUM_INSTRUCTIONS } from '../prompts';
import { checkKey } from '../auth';

export const route: AgentRouteHandler = async (c, next) => {
  const { env } = await import('cloudflare:workers');
  if (!checkKey(c, (env as { AUTH_PASSWORD?: string }).AUTH_PASSWORD)) return c.json({ error: 'unauthorized' }, 401);
  return next();
};

export default createAgent(async (ctx) => {
  const phone = ctx.id; // the :phone from /agents/museum/:phone
  // env (secrets/bindings) is NOT on ctx.env on Cloudflare — pull it from cloudflare:workers.
  const { env } = (await import('cloudflare:workers')) as { env: Cloudflare.Env };

  // Resolve (or birth) this phone's own Turso DB -> its filesystem.
  const registry = createClient({ url: env.MUSEUMS_DB_URL, authToken: env.MUSEUMS_DB_TOKEN });
  await ensureRegistry(registry);
  const ref = await getOrCreateAgentDb(phone, {
    registry, org: env.TURSO_ORG, group: env.TURSO_GROUP, base: env.CELL_BASE_DB, platformToken: env.TURSO_PLATFORM_TOKEN,
  });
  const agentDb = createClient({ url: `libsql://${ref.hostname}`, authToken: ref.token });
  await ensureFilesSchema(agentDb);

  return {
    model: env.MUSEUM_MODEL ?? 'google/gemini-3.5-flash',
    thinkingLevel: 'low',
    instructions: MUSEUM_INSTRUCTIONS,
    cwd: '/workspace',
    sandbox: bash(async () => new Bash({ fs: await TursoFs.create(agentDb) })),
    tools: makeMuseumTools(getMuseumsClient),
  };
});
