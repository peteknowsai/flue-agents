// src/channels/telnyx.ts -> POST /channels/telnyx/webhook (auto-discovered by flue()).
//
// Telnyx-as-BSP WhatsApp channel. Replaces the Meta WhatsApp Cloud API path.
//   - Inbound: Telnyx POSTs message webhooks here. We verify the Ed25519 signature, parse the
//     inbound WhatsApp message to clean text, and dispatch() to the museum agent fire-and-forget.
//     Nothing reads the agent's output stream here, so the agent MUST call post_whatsapp_message.
//   - Outbound: POST https://api.telnyx.com/v2/messages/whatsapp with the Telnyx API key.
//
// Pure helpers live in ../telnyx-core (testable, no env). Env is read lazily via
// cloudflare:workers (Wrangler secrets, NOT process.env), and the museum agent is imported
// lazily inside the handler to avoid an eval-time circular import (museum.ts dynamically
// imports this module to bind the reply tool).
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
  if (!verified) return c.json({ error: 'bad signature' }, 401);

  let body: { data?: { event_type?: string; payload?: Record<string, unknown> } };
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: 'bad json' }, 400);
  }

  const data = body?.data ?? {};
  // Only act on inbound messages; ignore delivery/status webhooks (message.sent / message.finalized).
  if (data.event_type !== 'message.received') return c.json({ ok: true });

  const payload = (data.payload ?? {}) as Record<string, unknown>;
  const from = (payload.from ?? {}) as Record<string, unknown>;
  const userNumber = e164((from.phone_number as string) ?? '');
  const toArr = Array.isArray(payload.to) ? (payload.to as Array<Record<string, unknown>>) : [];
  const businessNumber = e164((toArr[0]?.phone_number as string) ?? env.TELNYX_WHATSAPP_FROM ?? '');
  const text = extractUserText(payload);

  if (!userNumber || !businessNumber || !text) {
    // Help finalize the inbound parser against real Telnyx traffic during rollout.
    console.log(
      `telnyx inbound not dispatched (event=${data.event_type} from=${userNumber} to=${businessNumber}): ` +
        raw.slice(0, 700),
    );
    return c.json({ ok: true });
  }

  const museumAgent = (await import('../agents/museum')).default;
  await dispatch(museumAgent, { id: conversationKey({ businessNumber, userNumber }), input: text });
  return c.json({ ok: true });
}

export const channel = {
  conversationKey,
  parseConversationKey,
  // flue() mounts this at POST /channels/telnyx/webhook (build-time auto-discovery).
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
