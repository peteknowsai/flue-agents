// src/channels/telnyx.ts -> POST /channels/telnyx/webhook (auto-discovered by flue()).
//
// Telnyx-as-BSP WhatsApp channel. Replaces the Meta WhatsApp Cloud API path.
//   - Inbound: Telnyx POSTs message webhooks here (SMS + WhatsApp share the webhook; we act on
//     type=WHATSAPP, direction=inbound only). We verify the Ed25519 signature, parse to clean
//     text, and dispatch() to the museum agent fire-and-forget. The agent MUST call
//     post_whatsapp_message to reply.
//   - Outbound: POST https://api.telnyx.com/v2/messages/whatsapp with the Telnyx API key.
import type { Context } from 'hono';
import { defineTool, dispatch } from '@flue/runtime';
import * as v from 'valibot';
import {
  type TelnyxWaRef,
  conversationKey,
  parseConversationKey,
  extractUserText,
  e164,
  verifyTelnyxSignature,
} from '../telnyx-core';

async function webhookHandler(c: Context): Promise<Response> {
  const raw = await c.req.text();
  const { env } = (await import('cloudflare:workers')) as { env: Cloudflare.Env };

  const verified = await verifyTelnyxSignature(
    raw,
    c.req.header('telnyx-signature-ed25519') ?? '',
    c.req.header('telnyx-timestamp') ?? '',
    env.TELNYX_PUBLIC_KEY,
  );
  if (!verified) {
    console.log(
      `telnyx webhook sig FAIL hasSig=${!!c.req.header('telnyx-signature-ed25519')} ` +
        `hasTs=${!!c.req.header('telnyx-timestamp')} hasPub=${!!env.TELNYX_PUBLIC_KEY} len=${raw.length}`,
    );
    return c.json({ error: 'bad signature' }, 401);
  }

  let body: { data?: { event_type?: string; payload?: Record<string, unknown> } };
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: 'bad json' }, 400);
  }

  const data = body?.data ?? {};
  if (data.event_type !== 'message.received') return c.json({ ok: true });

  const payload = (data.payload ?? {}) as Record<string, unknown>;
  // SMS + WhatsApp arrive on the same webhook; the museum bot is WhatsApp-only.
  if (payload.type && payload.type !== 'WHATSAPP') return c.json({ ok: true });
  if (payload.direction && payload.direction !== 'inbound') return c.json({ ok: true });

  const innerBody = (payload.body ?? {}) as Record<string, unknown>;
  const fromVal = payload.from;
  const fromNum =
    typeof fromVal === 'object' && fromVal
      ? ((fromVal as Record<string, unknown>).phone_number as string)
      : (fromVal as string);
  const userNumber = e164(fromNum ?? (innerBody.from as string) ?? '');
  // `to` is a STRING for WhatsApp, an array of objects for SMS.
  const toVal = payload.to;
  const toNum =
    typeof toVal === 'string'
      ? toVal
      : Array.isArray(toVal)
        ? ((toVal[0] as Record<string, unknown>)?.phone_number as string)
        : ((toVal as Record<string, unknown>)?.phone_number as string);
  const businessNumber = e164(toNum ?? '') || e164(env.TELNYX_WHATSAPP_FROM ?? '');
  // Route by which of our WhatsApp numbers the user texted. Fire has its own number; everything
  // else falls through to the museum agent (the original, default tenant on this worker).
  const isFire = !!env.FIRE_WHATSAPP_FROM && businessNumber === e164(env.FIRE_WHATSAPP_FROM);
  const text = isFire
    ? extractUserText(payload, (lat, lon, where) => `I'm at ${lat},${lon}${where ? ` (${where})` : ''}. Watch this spot for fires and smoke.`)
    : extractUserText(payload);

  console.log(
    `telnyx wa inbound: agent=${isFire ? 'fire' : 'museum'} from=${userNumber} to=${businessNumber} text=${JSON.stringify(text)}`,
  );

  if (!userNumber || !businessNumber || !text) {
    console.log('telnyx inbound not dispatched; raw=' + raw.slice(0, 700));
    return c.json({ ok: true });
  }

  const ck = conversationKey({ businessNumber, userNumber });
  if (isFire) {
    // Fire watcher = one DO, addressed by an opaque slug = hash(conversationKey). Remember where to
    // reply, then admit the message into that DO's session. (No Turso, no registry.)
    const { getAgentByName } = await import('agents');
    const { slugFor } = await import('../fire/brain');
    const slug = await slugFor(ck);
    const ns = (env as unknown as { FLUE_FIRE_AGENT: Parameters<typeof getAgentByName>[0] }).FLUE_FIRE_AGENT;
    const stub = (await getAgentByName(ns, slug)) as unknown as { setReply(o: { biz: string; user: string }): Promise<void> };
    await stub.setReply({ biz: businessNumber, user: userNumber });
    await dispatch({ agent: 'fire', id: slug, input: text });
  } else {
    const museumAgent = (await import('../agents/museum')).default;
    await dispatch(museumAgent, { id: ck, input: text });
  }
  return c.json({ ok: true });
}

export const channel = {
  conversationKey,
  parseConversationKey,
  routes: [{ method: 'POST', path: '/webhook', handler: webhookHandler }],
};

interface TelnyxSendResponse {
  data?: { id?: string };
}

async function sendTextMessage(ref: TelnyxWaRef, body: string): Promise<TelnyxSendResponse> {
  const { env } = (await import('cloudflare:workers')) as { env: Cloudflare.Env };
  const res = await fetch('https://api.telnyx.com/v2/messages/whatsapp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.TELNYX_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: ref.businessNumber,
      to: ref.userNumber,
      whatsapp_message: { type: 'text', text: { body, preview_url: false } },
    }),
  });
  return (await res.json()) as TelnyxSendResponse;
}

export function postMessage(ref: TelnyxWaRef) {
  return defineTool({
    name: 'post_whatsapp_message',
    description:
      'Send your reply to the WhatsApp conversation bound to this agent. You MUST call this to deliver any reply on WhatsApp — text you do not send via this tool is never delivered.',
    input: v.object({ text: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)) }),
    async run({ input: { text } }) {
      try {
        const result = await sendTextMessage(ref, text);
        return { messageId: result.data?.id ?? null };
      } catch (e) {
        console.log('post_whatsapp_message (telnyx) send failed: ' + (e instanceof Error ? e.message : String(e)));
        throw e;
      }
    },
  });
}
