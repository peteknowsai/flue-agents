import { createAgent, bash, type AgentRouteHandler, type ToolDefinition } from '@flue/runtime';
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

  // If reached via the WhatsApp channel, ctx.id is a WhatsApp conversation key. Bind the
  // post_whatsapp_message tool so the agent can actually deliver its reply (the inbound
  // webhook dispatches fire-and-forget; nothing reads the agent's output stream there).
  // Dynamic import avoids an eval-time circular import: channels/whatsapp.ts imports this
  // agent at module top, so this agent must NOT import the channel at module top.
  // parseConversationKey() throws on a non-WhatsApp id (e.g. the /ask path passes a raw
  // phone) — in that case we simply don't bind the WhatsApp reply tool.
  let waTools: ToolDefinition[] = [];
  try {
    const wa = await import('../channels/whatsapp');
    const conversationRef = wa.channel.parseConversationKey(phone);
    waTools = [wa.postMessage(conversationRef)];
  } catch {
    /* not a WhatsApp-dispatched session (e.g. /ask path); no WhatsApp reply tool */
  }

  return {
    model: env.MUSEUM_MODEL ?? 'google/gemini-3.5-flash',
    thinkingLevel: 'low',
    instructions: MUSEUM_INSTRUCTIONS,
    cwd: '/workspace',
    sandbox: bash(async () => new Bash({ fs: await TursoFs.create(agentDb) })),
    tools: [...makeMuseumTools(getMuseumsClient), ...waTools],
  };
});
