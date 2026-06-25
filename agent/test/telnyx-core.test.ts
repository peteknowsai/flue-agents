import { describe, it, expect } from 'vitest';
import {
  conversationKey,
  parseConversationKey,
  extractUserText,
  verifyTelnyxSignature,
} from '../src/telnyx-core';

describe('telnyx conversation key', () => {
  it('roundtrips business + user numbers', () => {
    const ref = { businessNumber: '+19704085738', userNumber: '+14156239773' };
    const key = conversationKey(ref);
    expect(key).toBe('telnyx:wa:v1:19704085738:14156239773');
    expect(parseConversationKey(key)).toEqual(ref);
  });
  it('throws on a non-telnyx key', () => {
    expect(() => parseConversationKey('whatsapp:v1:business-account:x:y')).toThrow();
  });
});

describe('extractUserText (real Telnyx WhatsApp shape)', () => {
  it('reads a WhatsApp text body nested under payload.body.text.body', () => {
    expect(extractUserText({ body: { type: 'text', text: { body: '  hi ' } }, type: 'WHATSAPP' })).toBe('hi');
  });
  it('falls back to a plain SMS-style text string', () => {
    expect(extractUserText({ text: 'plain sms' })).toBe('plain sms');
  });
  it('turns a WhatsApp location share into an actionable prompt', () => {
    const t = extractUserText({ body: { type: 'location', location: { latitude: 38.9, longitude: -107.6, name: 'Paonia' } } });
    expect(t).toContain('38.9');
    expect(t).toContain('-107.6');
    expect(t).toContain('Museums for All');
  });
  it('reads an interactive button reply title', () => {
    expect(extractUserText({ body: { type: 'interactive', interactive: { button_reply: { title: 'Yes' } } } })).toBe('Yes');
  });
  it('returns empty for unsupported / empty payloads', () => {
    expect(extractUserText({ body: { type: 'image', image: { id: 'x' } } })).toBe('');
    expect(extractUserText(null)).toBe('');
  });
});

describe('verifyTelnyxSignature (Ed25519)', () => {
  it('accepts a valid signature and rejects tampering / missing inputs', async () => {
    const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const pubB64 = Buffer.from(pubRaw).toString('base64');
    const ts = '1700000000';
    const rawBody = JSON.stringify({ data: { event_type: 'message.received' } });
    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: 'Ed25519' }, kp.privateKey, new TextEncoder().encode(`${ts}|${rawBody}`)),
    );
    const sigB64 = Buffer.from(sig).toString('base64');

    expect(await verifyTelnyxSignature(rawBody, sigB64, ts, pubB64)).toBe(true);
    expect(await verifyTelnyxSignature(rawBody + 'x', sigB64, ts, pubB64)).toBe(false);
    expect(await verifyTelnyxSignature(rawBody, sigB64, ts, '')).toBe(false);
    expect(await verifyTelnyxSignature(rawBody, sigB64, '', pubB64)).toBe(false);
  });
});
