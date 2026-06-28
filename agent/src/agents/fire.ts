import { createAgent, bash, type AgentRouteHandler, type ToolDefinition } from '@flue/runtime';
import { Bash } from 'just-bash';
import { createClient } from '@libsql/client/web';
import { ensureFilesSchema } from '../fs/agentDb';
import { ensureRegistry, getOrCreateAgentDb } from '../fs/provision';
import { TursoFs } from '../fs/tursoFs';
import { makeFireTools } from '../tools/fire';
import { FIRE_INSTRUCTIONS } from '../prompts';
import { checkKey } from '../auth';
import { digits } from '../telnyx-core';

export const route: AgentRouteHandler = async (c, next) => {
  const { env } = await import('cloudflare:workers');
  if (!checkKey(c, (env as { AUTH_PASSWORD?: string }).AUTH_PASSWORD)) return c.json({ error: 'unauthorized' }, 401);
  return next();
};

export default createAgent(async (ctx) => {
  const conversationKey = ctx.id; // the :id from /agents/fire/:id (a telnyx wa conversation key)
  const { env } = (await import('cloudflare:workers')) as { env: Cloudflare.Env };

  // This conversation's own Turso DB -> its filesystem (memory + the published page live here).
  const registry = createClient({ url: env.MUSEUMS_DB_URL, authToken: env.MUSEUMS_DB_TOKEN });
  await ensureRegistry(registry);
  const ref = await getOrCreateAgentDb(conversationKey, {
    registry, org: env.TURSO_ORG, group: env.TURSO_GROUP, base: env.CELL_BASE_DB, platformToken: env.TURSO_PLATFORM_TOKEN,
  });
  const agentDb = createClient({ url: `libsql://${ref.hostname}`, authToken: ref.token });
  await ensureFilesSchema(agentDb);

  // Bind the WhatsApp reply tool when reached via the channel (same pattern as museum.ts).
  let waTools: ToolDefinition[] = [];
  try {
    const wa = await import('../channels/telnyx');
    waTools = [wa.postMessage(wa.channel.parseConversationKey(conversationKey))];
  } catch {
    /* not a WhatsApp-dispatched session */
  }

  const pageBaseUrl = env.FIRE_PAGE_BASE ?? 'https://fire.cells.md';
  const waFrom = digits(env.FIRE_WHATSAPP_FROM ?? '');
  const fireTools = makeFireTools({
    agentDb,
    registry,
    conversationKey,
    pageBaseUrl,
    waLink: waFrom ? `https://wa.me/${waFrom}` : undefined,
    pixUrl: env.PIX_URL ?? 'https://pix.cells.md',
    pixKey: env.PIX_API_KEY,
  });

  return {
    model: env.FIRE_MODEL ?? 'google/gemini-3.5-flash',
    thinkingLevel: 'low',
    instructions: FIRE_INSTRUCTIONS,
    cwd: '/workspace',
    sandbox: bash(async () => new Bash({ fs: await TursoFs.create(agentDb) })),
    tools: [...fireTools, ...waTools],
  };
});
