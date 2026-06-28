// Fast local preview of the informer — no worker, no WhatsApp, no Turso. Hits the real (keyless)
// data APIs for a point, runs the deterministic composer, writes fire-render.html, opens nothing.
// Usage: npm run render            (defaults to Paonia, CO)
//        npm run render -- 34.05 -118.24 "Los Angeles, CA"
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fetchFireData } from '../src/fire/sources.ts';
import { computeVerdict, composeBody } from '../src/fire/compose.ts';
import { renderPage } from '../src/fire/shell.ts';

const [latArg, lonArg, ...rest] = process.argv.slice(2);
const lat = Number(latArg ?? 38.87);
const lon = Number(lonArg ?? -107.59);
const label = rest.join(' ') || 'Paonia, CO';

const data = await fetchFireData(lat, lon);
const v = computeVerdict(data);
const html = renderPage({
  placeLabel: label,
  title: `${label.split(',')[0]} fire watch`,
  builtAtISO: new Date().toISOString(),
  tier: v.tier,
  headline: v.headline,
  summary: v.summary,
  body: composeBody(data, v),
  waLink: 'https://wa.me/15555550123',
  refreshPath: '/p/preview/refresh',
});
const out = resolve(process.cwd(), 'fire-render.html');
writeFileSync(out, html);
console.log(`wrote ${out}`);
console.log(`tier=${v.tier}  headline="${v.headline}"`);
console.log(`fires=${data.fires.length}  aqi=${data.air?.aqi ?? '?'}  rh=${data.weather?.humidity ?? '?'}%  wind=${data.weather?.windMph ?? '?'}mph`);
if (data.errors.length) console.log('upstream errors:', data.errors.join(', '));
