import { env } from 'cloudflare:workers';
import { registerProvider } from '@flue/runtime';
import { flue } from '@flue/runtime/routing';
import { Hono } from 'hono';
import { mountAsk } from './ask';
import { sendIntroTemplate } from './channels/whatsapp';
import { checkKey } from './auth';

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

// Auth-gated proactive outbound: send the museum_bot_intro template to someone who hasn't texted
// first (WhatsApp requires an approved template for business-initiated messages).
app.post('/intro', async (c) => {
  const { env } = await import('cloudflare:workers');
  if (!checkKey(c, (env as { AUTH_PASSWORD?: string }).AUTH_PASSWORD)) return c.json({ error: 'unauthorized' }, 401);
  const { to, name } = await c.req.json<{ to: string; name?: string }>();
  if (!to) return c.json({ error: 'to required' }, 400);
  try {
    const r = await sendIntroTemplate(to, name ?? 'there');
    return c.json({ ok: true, messageId: r.messageId });
  } catch (e) {
    return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 502);
  }
});

app.route('/', flue());   // mounts /agents/museum/:phone (FlueMuseumAgent from E7)

export default { fetch: app.fetch };
