// src/telnyx-core.ts
// Pure, framework-free helpers for the Telnyx WhatsApp channel. NO @flue/runtime, NO
// cloudflare:workers, NO agent imports — so these are trivially unit-testable and this file
// is NOT in src/channels/ (flue treats every src/channels/*.ts as a channel that must export
// `channel`). The wired channel lives in src/channels/telnyx.ts and imports from here.

export interface TelnyxWaRef {
  businessNumber: string; // E.164, our WhatsApp sender ("from" on outbound)
  userNumber: string; // E.164, the end user ("to" on outbound)
}

const KEY_PREFIX = 'telnyx:wa:v1';

export function digits(n: string): string {
  return (n || '').replace(/[^0-9]/g, '');
}
export function e164(n: string): string {
  const d = digits(n);
  return d ? '+' + d : '';
}

// The conversation key becomes the agent instance id (ctx.id) / Durable Object room name, so
// keep it to a stable charset (prefix + the two numbers' digits).
export function conversationKey(ref: TelnyxWaRef): string {
  return `${KEY_PREFIX}:${digits(ref.businessNumber)}:${digits(ref.userNumber)}`;
}
export function parseConversationKey(key: string): TelnyxWaRef {
  const parts = key.split(':');
  if (parts.length !== 5 || `${parts[0]}:${parts[1]}:${parts[2]}` !== KEY_PREFIX) {
    throw new Error('not a telnyx whatsapp conversation key: ' + key);
  }
  const businessNumber = e164(parts[3]);
  const userNumber = e164(parts[4]);
  if (!businessNumber || !userNumber) throw new Error('telnyx conversation key missing numbers: ' + key);
  return { businessNumber, userNumber };
}

// Turn a Telnyx inbound message payload (data.payload) into a clean user-text string.
// Confirmed against a live Telnyx WhatsApp inbound: the message object is nested under
// payload.body, with the typed text at payload.body.text.body. (SMS instead puts a string at
// payload.text.) Returns '' for unsupported/empty types (caller skips dispatch).
//   - text        -> body.text.body  (WhatsApp)  | payload.text (SMS fallback)
//   - location    -> body.location {latitude, longitude, name, address}
//   - interactive -> body.interactive.button_reply/list_reply.title
// A shared WhatsApp location becomes a text line for the agent. Different agents want a different
// ask appended, so callers may pass a builder; the default keeps the museum phrasing (and its test).
export type LocationPrompt = (lat: number | string, lon: number | string, where: string) => string;
const MUSEUM_LOCATION_PROMPT: LocationPrompt = (lat, lon, where) =>
  `I'm at ${lat},${lon}${where ? ` (${where})` : ''}. What Museums for All spots are near me?`;

export function extractUserText(payload: unknown, locationPrompt: LocationPrompt = MUSEUM_LOCATION_PROMPT): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  const body = (p.body && typeof p.body === 'object' ? p.body : {}) as Record<string, unknown>;
  const msgText = (body.text ?? {}) as Record<string, unknown>;
  if (typeof msgText.body === 'string' && (msgText.body as string).trim()) return (msgText.body as string).trim();
  if (typeof p.text === 'string' && (p.text as string).trim()) return (p.text as string).trim();
  const loc = (body.location ?? p.location) as Record<string, unknown> | undefined;
  if (loc && loc.latitude != null && loc.longitude != null) {
    const where = [loc.name, loc.address].filter(Boolean).join(', ');
    return locationPrompt(loc.latitude as number | string, loc.longitude as number | string, where);
  }
  const interactive = (body.interactive ?? {}) as Record<string, unknown>;
  const btn = (interactive.button_reply ?? interactive.list_reply ?? {}) as Record<string, unknown>;
  if (typeof btn.title === 'string' && (btn.title as string).trim()) return (btn.title as string).trim();
  return '';
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Verify a Telnyx webhook Ed25519 signature. Telnyx signs `${timestamp}|${rawBody}` and sends the
// Base64 signature in header `telnyx-signature-ed25519` + the unix time in `telnyx-timestamp`.
// publicKeyB64 is the Base64 Ed25519 public key (GET /v2/public_key). Fails closed.
export async function verifyTelnyxSignature(
  rawBody: string,
  sigB64: string,
  timestamp: string,
  publicKeyB64: string,
): Promise<boolean> {
  if (!publicKeyB64 || !sigB64 || !timestamp) return false;
  try {
    const key = await crypto.subtle.importKey('raw', b64ToBytes(publicKeyB64), { name: 'Ed25519' }, false, ['verify']);
    const signed = new TextEncoder().encode(`${timestamp}|${rawBody}`);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, b64ToBytes(sigB64), signed);
  } catch {
    return false;
  }
}
