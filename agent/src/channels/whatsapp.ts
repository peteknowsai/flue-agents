// src/channels/whatsapp.ts  -> GET/POST /channels/whatsapp/webhook (auto-discovered by flue()).
//
// Native Flue WhatsApp channel over the WhatsApp Business Cloud API.
//   - GET  = Meta's hub.challenge verification handshake.
//   - POST = signature-verified (X-Hub-Signature-256) delivery of inbound messages.
//
// On inbound, we dispatch() to the museum agent fire-and-forget — NOTHING reads the
// agent's output stream on this path, so the agent must call the bound
// `post_whatsapp_message` tool (see postMessage below + agents/museum.ts) to actually reply.
//
// Secrets come from cloudflare:workers env (Wrangler secrets), NOT process.env — process.env
// is not reliably populated from Wrangler secrets on Workers.
import { env } from 'cloudflare:workers';
import {
  createWhatsAppChannel,
  type WebhookMessage,
  type WebhookValue,
  type WhatsAppConversationRef,
} from '@flue/whatsapp';
import { defineTool, dispatch } from '@flue/runtime';
import { WhatsAppClient, type SendMessageResponse } from '@kapso/whatsapp-cloud-api';
import * as v from 'valibot';
import museumAgent from '../agents/museum';
import { buildIntroTemplatePayload } from './intro';

export const client = new WhatsAppClient({
  accessToken: env.WHATSAPP_ACCESS_TOKEN,
  graphVersion: 'v25.0',
});

export const channel = createWhatsAppChannel({
  appSecret: env.WHATSAPP_APP_SECRET,
  verifyToken: env.WHATSAPP_VERIFY_TOKEN,

  // Paths: GET (Meta challenge) + POST (signed delivery) /channels/whatsapp/webhook
  async webhook({ payload }) {
    const expectedPhoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.field !== 'messages') continue;
        const value = change.value;
        // Filtering authenticated deliveries by phone number is application policy.
        if (value.metadata.phone_number_id !== expectedPhoneNumberId) continue;
        for (const message of value.messages ?? []) {
          if (message.type !== 'text' && message.type !== 'interactive') continue;
          await dispatch(museumAgent, {
            id: channel.conversationKey(conversationRef(entry.id, value, message)),
            input: { type: `whatsapp.${message.type}`, messageId: message.id, message },
          });
        }
      }
    }
  },
});

// Derive stable identity from the business-scoped user id (from_user_id), which Meta
// always supplies and is stable even when the sender phone number (`from`) is absent.
function conversationRef(
  businessAccountId: string,
  value: WebhookValue,
  message: WebhookMessage,
): WhatsAppConversationRef {
  const phoneNumberId = value.metadata.phone_number_id;
  if (message.group_id) {
    return { type: 'group', businessAccountId, phoneNumberId, groupId: message.group_id };
  }
  return {
    type: 'individual',
    businessAccountId,
    phoneNumberId,
    destination: { type: 'user-id', userId: message.from_user_id },
  };
}

function sendTextMessage(ref: WhatsAppConversationRef, body: string): Promise<SendMessageResponse> {
  if (ref.type === 'group') {
    return client.messages.sendText({
      phoneNumberId: ref.phoneNumberId,
      recipientType: 'group',
      to: ref.groupId,
      body,
    });
  }
  if (ref.destination.type === 'phone-number') {
    return client.messages.sendText({
      phoneNumberId: ref.phoneNumberId,
      recipientType: 'individual',
      to: ref.destination.phoneNumber,
      body,
    });
  }
  // The high-level text helper models only `to`; use the authenticated low-level request()
  // for the documented business-scoped user id (BSUID) `recipient` shape.
  return client.request<SendMessageResponse>('POST', `${ref.phoneNumberId}/messages`, {
    body: {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      recipient: ref.destination.userId,
      type: 'text',
      text: { body },
    },
    responseType: 'json',
  });
}

// Proactively send the approved `museum_bot_intro` template — the only way WhatsApp permits a
// business-initiated message outside the 24h customer-service window. Uses the confirmed low-level
// client.request (the kapso high-level helpers don't model template sends in 0.2.1).
export async function sendIntroTemplate(to: string, name: string): Promise<{ messageId: string | null }> {
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
  const res = await client.request<{ messages?: { id: string }[] }>(
    'POST',
    `${phoneNumberId}/messages`,
    // Cast: the builder returns a precise literal-typed struct; the SDK's `body` wants the looser
    // Record<string, unknown> index signature. Same runtime JSON, just a structural-typing bridge.
    { body: buildIntroTemplatePayload(to, name) as unknown as Record<string, unknown>, responseType: 'json' },
  );
  return { messageId: res.messages?.[0]?.id ?? null };
}

export function postMessage(ref: WhatsAppConversationRef) {
  return defineTool({
    name: 'post_whatsapp_message',
    description:
      'Send your reply to the WhatsApp conversation bound to this agent. You MUST call this to deliver any reply on WhatsApp — text you do not send via this tool is never delivered.',
    input: v.object({ text: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)) }),
    async run({ input: { text } }) {
      const result = await sendTextMessage(ref, text);
      return { messageId: result.messages[0]?.id ?? null };
    },
  });
}
