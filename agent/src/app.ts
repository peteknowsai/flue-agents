import { env } from 'cloudflare:workers';
import { registerProvider, dispatch } from '@flue/runtime';
import { flue } from '@flue/runtime/routing';
import { Hono } from 'hono';
import { createClient } from '@libsql/client/web';
import { mountAsk } from './ask';
import {
  getWatcherBySlug, ensureWatchers, upsertWatcher, slugFor, markTriggered, canTrigger,
} from './fire/watchers';
import { fetchTimezone } from './fire/sources';
import { getOrCreateAgentDb, ensureRegistry } from './fs/provision';
import { ensureFilesSchema } from './fs/agentDb';
import { checkKey } from './auth';

// A tiny dark interstitial for the refresh flow (the page itself is built by the agent).
const interstitial = (title: string, msg: string, back: string, refreshSecs: number) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  (refreshSecs > 0 ? `<meta http-equiv="refresh" content="${refreshSecs};url=${back}">` : '') +
  `<title>${title}</title><body style="margin:0;font-family:-apple-system,system-ui,sans-serif;background:#0c0f14;color:#f4f6fa;` +
  `min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:2rem;line-height:1.6">` +
  `<div style="font-size:20px;font-weight:800;margin-bottom:8px">${title}</div>` +
  `<div style="color:#c9d1dc;max-width:30ch">${msg}</div>` +
  `<a href="${back}" style="margin-top:22px;color:#ff7a45;font-weight:700;text-decoration:none">← Back to my fire watch</a></body>`;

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

// In-app "refresh now": dispatch a render for this watcher, bypassing quiet hours, but at most once
// per hour (server-enforced off triggered_at). Returns a small interstitial that auto-reloads the page.
app.post('/p/:slug/refresh', async (c) => {
  const registry = createClient({ url: env.MUSEUMS_DB_URL, authToken: env.MUSEUMS_DB_TOKEN });
  const w = await getWatcherBySlug(registry, c.req.param('slug'));
  if (!w) return c.text('No such fire watch page.', 404);
  const now = new Date();
  if (!canTrigger(w.triggeredAt, now)) {
    return c.html(interstitial('Just updated', 'You refreshed recently — this page rebuilds on its own every 2 hours. Try again in a bit.', `/p/${w.slug}`, 0));
  }
  await markTriggered(registry, w.slug, now.toISOString());
  const fireAgent = (await import('./agents/fire')).default;
  c.executionCtx.waitUntil(
    dispatch(fireAgent, { id: w.conversationKey, input: '__render__' }).catch((e) =>
      console.log('manual refresh dispatch failed', w.slug, e instanceof Error ? e.message : String(e)),
    ),
  );
  return c.html(interstitial('Rebuilding…', 'Pulling fresh fires, smoke and weather for your spot. This takes a few seconds.', `/p/${w.slug}`, 14));
});

// Admin: register/seed a watched location without WhatsApp (Bearer AUTH_PASSWORD). Provisions the
// watcher's DB, stores its location + timezone, and kicks an immediate render. Returns the page URL.
app.post('/fire/seed', async (c) => {
  if (!checkKey(c, env.AUTH_PASSWORD)) return c.json({ error: 'unauthorized' }, 401);
  const { lat, lon, label, key } = await c.req.json<{ lat: number; lon: number; label: string; key?: string }>();
  if (typeof lat !== 'number' || typeof lon !== 'number' || !label) return c.json({ error: 'lat, lon, label required' }, 400);
  const conversationKey = key || `seed:fire:${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const registry = createClient({ url: env.MUSEUMS_DB_URL, authToken: env.MUSEUMS_DB_TOKEN });
  await ensureRegistry(registry);
  await ensureWatchers(registry);
  // provision this watcher's own DB and write its location file
  const ref = await getOrCreateAgentDb(conversationKey, {
    registry, org: env.TURSO_ORG, group: env.TURSO_GROUP, base: env.CELL_BASE_DB, platformToken: env.TURSO_PLATFORM_TOKEN,
  });
  const agentDb = createClient({ url: `libsql://${ref.hostname}`, authToken: ref.token });
  await ensureFilesSchema(agentDb);
  await agentDb.execute({
    sql: `INSERT INTO files(path,content,updated_at) VALUES ('/LOCATION.json',?,datetime('now'))
          ON CONFLICT(path) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at`,
    args: [JSON.stringify({ lat, lon, label })],
  });
  const tz = (await fetchTimezone(lat, lon)) ?? 'America/Denver';
  const slug = await upsertWatcher(registry, { conversationKey, lat, lon, label, tz });
  const fireAgent = (await import('./agents/fire')).default;
  c.executionCtx.waitUntil(dispatch(fireAgent, { id: conversationKey, input: '__render__' }).catch(() => {}));
  return c.json({ ok: true, slug, url: `${env.FIRE_PAGE_BASE ?? 'https://fire.cells.md'}/p/${slug}`, tz });
});

// NOTE: proactive business-initiated sends (templates) move to the Telnyx template API
// (POST /v2/messages/whatsapp type:'template'); the Meta /intro route was removed in the BSP migration.

app.route('/', flue());   // mounts /agents/{museum,fire}/:id + /channels/* (Flue-generated)

export default { fetch: app.fetch };
