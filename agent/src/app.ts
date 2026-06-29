import { env } from 'cloudflare:workers';
import { registerProvider, dispatch } from '@flue/runtime';
import { flue } from '@flue/runtime/routing';
import { Hono } from 'hono';
import { getAgentByName } from 'agents';
import { mountAsk } from './ask';
import { fetchTimezone } from './fire/sources';
import { slugFor } from './fire/brain';
import { checkKey } from './auth';

// Default = Gemini 3.5 Flash. baseUrl is env-overridable so the SAME build can run direct OR via the
// Cloudflare AI Gateway (which holds the Google AI Studio key): set GOOGLE_BASE_URL to the gateway's
// google-ai-studio OpenAI-compatible endpoint, and AI_GATEWAY_TOKEN if the gateway is authenticated.
registerProvider('google', { apiKey: env.GEMINI_API_KEY });
registerProvider('zai', { api: 'openai-completions', baseUrl: 'https://api.z.ai/api/paas/v4', apiKey: env.ZAI_API_KEY });
registerProvider('openai', { api: 'openai-completions', baseUrl: 'https://api.openai.com/v1', apiKey: env.OPENAI_API_KEY });

// The fire agent's DO namespace + the RPC surface its routes call.
interface FireStub {
  pageHtml(): Promise<string | null>;
  recordTrigger(): Promise<{ ok: boolean }>;
  seedStore(o: { lat: number; lon: number; label: string; tz: string }): Promise<void>;
}
const fireStub = (slug: string) =>
  getAgentByName((env as unknown as { FLUE_FIRE_AGENT: Parameters<typeof getAgentByName>[0] }).FLUE_FIRE_AGENT, slug) as unknown as Promise<FireStub>;

const interstitial = (title: string, msg: string, back: string, refreshSecs: number) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  (refreshSecs > 0 ? `<meta http-equiv="refresh" content="${refreshSecs};url=${back}">` : '') +
  `<title>${title}</title><body style="margin:0;font-family:-apple-system,system-ui,sans-serif;background:#0c0f14;color:#f4f6fa;` +
  `min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:2rem;line-height:1.6">` +
  `<div style="font-size:20px;font-weight:800;margin-bottom:8px">${title}</div><div style="color:#c9d1dc;max-width:30ch">${msg}</div>` +
  `<a href="${back}" style="margin-top:22px;color:#ff7a45;font-weight:700;text-decoration:none">← Back to my fire watch</a></body>`;

const app = new Hono();
app.get('/health', (c) => c.json({ ok: true }));
mountAsk(app);

// Fire informer page — served from the watcher's own DO SQLite via RPC, by its slug (the DO name).
app.get('/p/:slug', async (c) => {
  const html = await (await fireStub(c.req.param('slug'))).pageHtml();
  return new Response(
    html ??
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;background:#0c0f14;color:#f4f6fa;padding:2rem;line-height:1.6">Your fire watch page is being built — check back shortly.</body>',
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } },
  );
});

// In-app "refresh now": the DO gates it to once per hour; if allowed, we dispatch a render. Bypasses
// quiet hours (it's a deliberate human pull).
app.post('/p/:slug/refresh', async (c) => {
  const slug = c.req.param('slug');
  const { ok } = await (await fireStub(slug)).recordTrigger();
  if (!ok) return c.html(interstitial('Just updated', 'You refreshed recently — this page rebuilds on its own every 2 hours. Try again in a bit.', `/p/${slug}`, 0));
  c.executionCtx.waitUntil(dispatch({ agent: 'fire', id: slug, input: '__render__' }).catch((e) => console.log('refresh dispatch failed', slug, String(e))));
  return c.html(interstitial('Rebuilding…', 'Pulling fresh fires, smoke and weather for your spot. This takes a few seconds.', `/p/${slug}`, 14));
});

// Admin: register a watched location without WhatsApp (Bearer AUTH_PASSWORD). Stores it in the
// watcher's DO and kicks the first render. Returns the page URL.
app.post('/fire/seed', async (c) => {
  if (!checkKey(c, env.AUTH_PASSWORD)) return c.json({ error: 'unauthorized' }, 401);
  const { lat, lon, label } = await c.req.json<{ lat: number; lon: number; label: string }>();
  if (typeof lat !== 'number' || typeof lon !== 'number' || !label) return c.json({ error: 'lat, lon, label required' }, 400);
  const slug = await slugFor(`seed:${label.toLowerCase()}`);
  const tz = (await fetchTimezone(lat, lon)) ?? 'America/Denver';
  await (await fireStub(slug)).seedStore({ lat, lon, label, tz });
  c.executionCtx.waitUntil(dispatch({ agent: 'fire', id: slug, input: '__render__' }).catch((e) => console.log('seed dispatch failed', slug, String(e))));
  return c.json({ ok: true, slug, url: `${env.FIRE_PAGE_BASE ?? 'https://fire.cells.md'}/p/${slug}`, tz });
});

app.route('/', flue()); // /agents/{museum,fire}/:id + /channels/* (Flue-generated)

export default { fetch: app.fetch };
