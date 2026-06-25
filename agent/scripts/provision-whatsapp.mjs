#!/usr/bin/env node
// provision-whatsapp.mjs — add a new WhatsApp number to the museum bot, end-to-end, via the
// Telnyx API. After the one-time WABA embedded-signup (already done), every additional sender is
// fully API-provisionable; the only human step is reading the voice OTP Meta places to the number
// (forwarded to OTP_FORWARD via the TeXML voice app) and pasting it back.
//
// Usage:
//   node scripts/provision-whatsapp.mjs --area 970 --display "Museums for All" [--agent museum]
//   node scripts/provision-whatsapp.mjs --from +19705255012 --display "Museums for All"   # use an owned number
//   node scripts/provision-whatsapp.mjs --area 970 --dry-run                              # validate, no purchase
//
// Reads TELNYX_API_KEY from env or agent/.dev.vars. All infra IDs below are this project's;
// override via env to point at a different WABA / profile / worker.
import { createInterface } from 'node:readline/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const CFG = {
  WABA_RECORD_ID: process.env.TELNYX_WABA_RECORD_ID || 'e98b13e2-1a7a-4321-b947-351094a71215', // "Permanent Homes"
  WABA_ID: process.env.TELNYX_WABA_ID || '990443163615033',
  MSG_PROFILE_ID: process.env.TELNYX_MSG_PROFILE_ID || '40019efa-b457-4512-87d0-ebb612e20054',  // webhook -> worker
  VOICE_APP_ID: process.env.TELNYX_VOICE_APP_ID || '2989521299346293847',                       // TeXML -> forward OTP call
  WEBHOOK_URL: process.env.TELNYX_WEBHOOK_URL || 'https://museum.cells.md/channels/telnyx/webhook',
  OTP_FORWARD: process.env.TELNYX_OTP_FORWARD || '+14156239773', // where the OTP voice call rings (TeXML app target)
};

function loadKey() {
  if (process.env.TELNYX_API_KEY) return process.env.TELNYX_API_KEY.trim();
  try {
    const dv = readFileSync(join(HERE, '..', '.dev.vars'), 'utf8');
    const m = dv.match(/^TELNYX_API_KEY=(.+)$/m);
    if (m) return m[1].trim();
  } catch {}
  console.error('No TELNYX_API_KEY (env or agent/.dev.vars).');
  process.exit(1);
}
const KEY = loadKey();

async function telnyx(method, path, body) {
  const res = await fetch('https://api.telnyx.com/v2' + path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (json.errors) throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(json.errors)}`);
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

function arg(name, def = undefined) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const e164 = (n) => '+' + String(n).replace(/[^0-9]/g, '');

async function searchNumber(area) {
  const q = new URLSearchParams({
    'filter[country_code]': 'US',
    'filter[features][]': 'sms',
    'filter[limit]': '5',
  });
  if (area) q.append('filter[national_destination_code]', area);
  // features[] needs to appear twice (sms + voice)
  const url = `/available_phone_numbers?${q.toString()}&filter%5Bfeatures%5D%5B%5D=voice`;
  const r = await telnyx('GET', url);
  const n = r.data?.[0]?.phone_number;
  if (!n) throw new Error(`No available numbers for area ${area || '(any)'}`);
  return n;
}

async function main() {
  const dryRun = !!arg('dry-run', false);
  const area = arg('area');
  const fromExisting = arg('from');
  const display = arg('display', 'Museums for All');
  const agent = arg('agent', 'museum');
  const method = arg('method', 'voice'); // sms unreliable on these DIDs (intl inbound) -> voice

  console.log(`\nprovision-whatsapp  agent=${agent}  display="${display}"  method=${method}  dryRun=${dryRun}`);
  console.log(`WABA=${CFG.WABA_ID} (${CFG.WABA_RECORD_ID})  webhook=${CFG.WEBHOOK_URL}\n`);

  // 0. sanity: key + WABA reachable
  const bal = await telnyx('GET', '/balance');
  console.log(`✓ Telnyx key OK — balance $${bal.data.available_credit}`);
  const waba = await telnyx('GET', `/whatsapp/business_accounts/${CFG.WABA_RECORD_ID}`);
  console.log(`✓ WABA "${waba.data.name}" status=${waba.data.status} tier=${waba.data.messaging_limit_tier}`);

  // 1. number
  let number = fromExisting ? e164(fromExisting) : null;
  if (!number) {
    number = await searchNumber(area);
    console.log(`• picked ${number}` + (dryRun ? ' (dry-run: not buying)' : ''));
    if (dryRun) { console.log('\nDry run OK — API + WABA reachable, number available. Re-run without --dry-run to provision.\n'); return; }
    const order = await telnyx('POST', '/number_orders', { phone_numbers: [{ phone_number: number }] });
    let oid = order.data.id;
    for (let i = 0; i < 10; i++) {
      const o = await telnyx('GET', `/number_orders/${oid}`);
      if (o.data.status === 'success') break;
      await sleep(1500);
    }
    console.log(`✓ bought ${number}`);
  } else if (dryRun) {
    console.log(`• would use existing ${number} (dry-run)\n`); return;
  }

  // 2. find Telnyx number id, attach messaging profile + voice-forward app
  const pn = await telnyx('GET', `/phone_numbers?filter[phone_number]=${encodeURIComponent(number)}`);
  const pid = pn.data?.[0]?.id;
  if (!pid) throw new Error(`number ${number} not found on account yet`);
  await telnyx('PATCH', `/phone_numbers/${pid}/messaging`, { messaging_profile_id: CFG.MSG_PROFILE_ID });
  await telnyx('PATCH', `/phone_numbers/${pid}/voice`, { connection_id: CFG.VOICE_APP_ID });
  console.log(`✓ attached messaging profile + voice-forward (OTP call will ring ${CFG.OTP_FORWARD})`);

  // 3. register as a WhatsApp sender on the WABA (sends the OTP)
  await telnyx('POST', `/whatsapp/business_accounts/${CFG.WABA_RECORD_ID}/phone_numbers`, {
    display_name: display,
    phone_number: number,
    verification_method: method,
  });
  console.log(`✓ verification initiated via ${method} — Meta is ${method === 'voice' ? 'CALLING' : 'texting'} ${number}`);

  // 4. capture OTP (human reads the forwarded voice call)
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const code = (await rl.question(`\n>>> Answer the call to ${CFG.OTP_FORWARD} and enter the 6-digit code: `)).trim();
  rl.close();

  // 5. verify
  await telnyx('POST', `/whatsapp/phone_numbers/${encodeURIComponent(number)}/verify`, { code });
  console.log('✓ code accepted');

  // 6. poll until CONNECTED
  let status = '';
  for (let i = 0; i < 20; i++) {
    const list = await telnyx('GET', '/whatsapp/phone_numbers');
    const rec = list.data?.find((d) => e164(d.phone_number) === number);
    status = rec?.status || '';
    if (status === 'CONNECTED') break;
    await sleep(3000);
  }

  console.log(`\n================ provisioned ================`);
  console.log(`number:        ${number}`);
  console.log(`status:        ${status || 'pending'} (display name reviewed by Meta async)`);
  console.log(`routes to:     ${agent} agent  (via ${CFG.WEBHOOK_URL})`);
  console.log(`=============================================`);
  console.log(`Note: all numbers currently route to the museum agent. To point this number at a`);
  console.log(`different agent, extend the channel's agent selection (see src/channels/telnyx.ts).`);
  if (status !== 'CONNECTED') console.log(`(status not yet CONNECTED — poll: GET /v2/whatsapp/phone_numbers)`);
}

main().catch((e) => { console.error('\n✗ ' + e.message); process.exit(1); });
