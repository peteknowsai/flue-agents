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
import { buildIntroTemplatePayload } from '../intro-template';

// Fail CLOSED, not crash. @flue/whatsapp throws InvalidWhatsAppInputError on an empty/undefined
// secret at construction; since app.ts imports this module, a missing WhatsApp secret would take
// down /health and /ask too. Coalesce each secret to a non-empty placeholder so the module always
// loads — with a bogus secret, signature verification simply rejects inbound until the real one is set.
export const client = new WhatsAppClient({
  accessToken: env.WHATSAPP_ACCESS_TOKEN || 'unset',
  graphVersion: 'v25.0',
});

export const channel = createWhatsAppChannel({
  appSecret: env.WHATSAPP_APP_SECRET || 'unset',
  verifyToken: env.WHATSAPP_VERIFY_TOKEN || 'unset',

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
          // Pre-extract CLEAN user text per type. @flue/runtime renders a dispatched `input`
          // into the model turn via stableStringify(input) inside a <dispatch> signal tag — a
          // plain string arrives as readable text; the raw webhook object would arrive as a JSON
          // blob the model has to dig through. So we dispatch the extracted string, not the object.
          const text = extractUserText(message);
          if (!text) continue; // unsupported type or empty payload — nothing actionable to send
          await dispatch(museumAgent, {
            id: channel.conversationKey(conversationRef(entry.id, value, message)),
            input: text,
          });
        }
      }
    }
  },
});

// Turn an inbound WhatsApp message into a clean user-text string the model can act on.
// Returns '' for types we don't handle (so the caller skips dispatch).
//   - text        → the typed body
//   - location    → an actionable "I'm at <lat>,<lon>..." prompt (the "what's near me?" gesture)
//   - interactive → the title of the tapped button / selected list row
function extractUserText(message: WebhookMessage): string {
  switch (message.type) {
    case 'text':
      return message.text.body.trim();
    case 'location': {
      const { latitude, longitude, name, address } = message.location;
      const where = [name, address].filter(Boolean).join(', ');
      const place = where ? ` (${where})` : '';
      return `I'm at ${latitude},${longitude}${place}. What Museums for All spots are near me?`;
    }
    case 'interactive':
      return (
        message.interactive.button_reply?.title ??
        message.interactive.list_reply?.title ??
        ''
      ).trim();
    default:
      return '';
  }
}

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
    // Reply target must be the sender's wa_id/phone (the Cloud API `to:` field). Addressing the
    // business-scoped user id as `recipient` does not deliver. message.from is the wa_id.
    destination: { type: 'phone-number', phoneNumber: message.from ?? '' },
  };
}

function sendTextMessage(ref: WhatsAppConversationRef, body: string): Promise<SendMessageResponse> {
  const to =
    ref.type === 'group'
      ? ref.groupId
      : ref.destination.type === 'phone-number'
        ? ref.destination.phoneNumber
        : ref.destination.userId;
  // Use the global fetch directly. The @kapso client's high-level sendText() throws
  // "Illegal invocation" on workerd (its internal fetch is called with a detached `this`).
  return fetch(`https://graph.facebook.com/v25.0/${ref.phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: ref.type === 'group' ? 'group' : 'individual',
      to,
      type: 'text',
      text: { body },
    }),
  }).then((r) => r.json()) as unknown as Promise<SendMessageResponse>;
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
      try {
        const result = await sendTextMessage(ref, text);
        return { messageId: result.messages?.[0]?.id ?? null };
      } catch (e) {
        console.log('post_whatsapp_message send failed: ' + (e instanceof Error ? e.message : String(e)));
        throw e;
      }
    },
  });
}
