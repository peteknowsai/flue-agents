import type { Hono } from 'hono';
import { checkKey } from './auth';

// Pure: collapse an SSE body into the final reply text.
// One SSE frame's `data:` payload is a JSON ARRAY of event objects; `event: control` frames
// (data = a JSON object) signal stream lifecycle — streamClosed:true is terminal.
export function accumulateSse(body: string): string {
  let out = '';
  for (const block of body.split(/\n\n+/)) {
    const line = block.split('\n').map(s => s.trim()).find(s => s.startsWith('data:'));
    if (!line) continue;
    let payload: any;
    try { payload = JSON.parse(line.slice(5).trim()); } catch { continue; }
    // control frame: { streamNextOffset, streamClosed?, upToDate? } — object, not array
    if (!Array.isArray(payload)) {
      if (payload?.streamClosed) return out;
      continue;
    }
    for (const e of payload) {
      // @flue/runtime's real terminal error: a run_end event with { isError, error }.
      if (e?.type === 'run_end') {
        if (e.isError) return `(agent error: ${e.error?.message ?? 'run failed'})`;
        return out; // normal terminal
      }
      if (e?.message?.errorMessage) return `(agent error: ${e.message.errorMessage})`;
      if (e?.type === 'text_delta') out += e.text ?? e.delta ?? '';
      if (e?.type === 'agent_end' || e?.type === 'idle') return out;
    }
  }
  return out;
}

export function mountAsk(app: Hono): void {
  app.post('/ask', async (c) => {
    const { env } = await import('cloudflare:workers');
    const pw = (env as { AUTH_PASSWORD?: string }).AUTH_PASSWORD;
    if (!checkKey(c, pw)) return c.json({ error: 'unauthorized' }, 401);

    const { phone, message, lat, lon } = await c.req.json<{ phone: string; message?: string; lat?: number; lon?: number }>();
    if (!phone) return c.json({ error: 'phone required' }, 400);
    const userMsg = lat != null && lon != null
      ? `I'm at ${lat},${lon}. ${message ?? 'What Museums for All spots are near me?'}`
      : (message ?? '');

    const origin = new URL(c.req.url).origin;
    const agentUrl = `${origin}/agents/museum/${encodeURIComponent(phone)}`;
    const post = await fetch(agentUrl, { method: 'POST',
      headers: { Authorization: `Bearer ${pw}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: userMsg }) });
    if (!post.ok) return c.json({ error: `agent ${post.status}` }, 502);
    const { offset } = await post.json<{ offset: string; streamUrl?: string; submissionId?: string }>();

    const sse = await fetch(`${agentUrl}?offset=${encodeURIComponent(offset)}&live=sse&key=${encodeURIComponent(pw!)}`);
    const reply = accumulateSse(await sse.text());
    return c.json({ reply });
  });
}
