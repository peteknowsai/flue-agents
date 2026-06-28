import { env } from 'cloudflare:workers';
import { registerProvider } from '@flue/runtime';
import { flue } from '@flue/runtime/routing';
import { Hono } from 'hono';
import { createClient } from '@libsql/client/web';
import { mountAsk } from './ask';
import { getWatcherBySlug } from './fire/watchers';
import { getOrCreateAgentDb } from './fs/provision';

// Default = Gemini 3.5 Flash. baseUrl is env-overridable so the SAME build can run direct OR via the
// Cloudflare AI Gateway (which holds the Google AI Studio key): set GOOGLE_BASE_URL to the gateway's
// google-ai-studio OpenAI-compatible endpoint, and AI_GATEWAY_TOKEN if the gateway is authenticated.
// zai (GLM 5.2) + openai (GPT-5.5) are registered too, so a bake-off is just a MUSEUM_MODEL env flip.
// 'google' is a CATALOG provider -> resolves to Gemini's native google-generative-ai wire protocol,
// which round-trips Gemini's required thought_signature on tool calls. (The openai-compat path does
// NOT, and Google 400s the moment the agent uses a tool.) We just layer the API key on the catalog
// endpoint. MUSEUM_MODEL = 'google/gemini-flash-latest'.
registerProvider('google', { apiKey: env.GEMINI_API_KEY });
registerProvider('zai', {
  api: 'openai-completions',
  baseUrl: 'https://api.z.ai/api/paas/v4',
  apiKey: env.ZAI_API_KEY,
});
registerProvider('openai', {
  api: 'openai-completions',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: env.OPENAI_API_KEY,
});

const app = new Hono();
app.get('/health', (c) => c.json({ ok: true }));
mountAsk(app);            // POST /ask facade (E6)

// Fire Agent's public informer page. The agent writes /public/index.html into its own per-user
// Turso DB; this serves it by the unguessable slug. Served on fire.cells.md (the route is host-
// agnostic, so museum.cells.md/p/:slug works too, just unused). No auth: it's a shareable status page.
app.get('/p/:slug', async (c) => {
  const registry = createClient({ url: env.MUSEUMS_DB_URL, authToken: env.MUSEUMS_DB_TOKEN });
  const w = await getWatcherBySlug(registry, c.req.param('slug'));
  if (!w) return c.text('No such fire watch page.', 404);
  const ref = await getOrCreateAgentDb(w.conversationKey, {
    registry, org: env.TURSO_ORG, group: env.TURSO_GROUP, base: env.CELL_BASE_DB, platformToken: env.TURSO_PLATFORM_TOKEN,
  });
  const agentDb = createClient({ url: `libsql://${ref.hostname}`, authToken: ref.token });
  const r = await agentDb.execute({ sql: "SELECT content FROM files WHERE path='/public/index.html'" });
  const html = r.rows[0] ? String(r.rows[0].content) : null;
  return new Response(
    html ??
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;background:#0c0f14;color:#f4f6fa;padding:2rem;line-height:1.6">Your fire watch page is being built — check back within the hour.</body>',
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } },
  );
});

// NOTE: proactive business-initiated sends (templates) move to the Telnyx template API
// (POST /v2/messages/whatsapp type:'template'); the Meta /intro route was removed in the BSP migration.

app.route('/', flue());   // mounts /agents/{museum,fire}/:id + /channels/* (Flue-generated)

export default { fetch: app.fetch };
