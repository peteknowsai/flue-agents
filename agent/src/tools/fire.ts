// Fire-agent tools. Storage is the DO's OWN native SQLite (fireSql) — /LOCATION.json, /MEMORY.md,
// /LAST.json, /REPLY.json, /public/index.html all live there. No Turso, no registry. The agent
// instance id (ctx.id) IS the page slug. fire_status returns DATA + ready building blocks; the agent
// composes the page; publish_page wraps it in the shell; generate_image makes expressive art via pix.
import { defineTool, type ToolDefinition } from '@flue/runtime';
import { getCloudflareContext } from '@flue/runtime/cloudflare';
import * as v from 'valibot';
import { fireSql, readFile, writeFile } from '../fire/brain';
import { fetchFireData, fetchTimezone, type FireData } from '../fire/sources';
import { fetchNews, newsQuery, renderNewsBlock } from '../fire/news';
import { buildBlocks, computeVerdict, type Tier } from '../fire/compose';
import { renderPage } from '../fire/shell';

const env = () => getCloudflareContext().env as unknown as Cloudflare.Env;

interface StoredLocation { lat: number; lon: number; label: string; tz?: string }
function storedLocation(): StoredLocation | null {
  const raw = readFile(fireSql(), '/LOCATION.json');
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (typeof o.lat === 'number' && typeof o.lon === 'number') return o;
  } catch { /* corrupt */ }
  return null;
}

// last-hour snapshot, so the agent can say what CHANGED (the interesting part)
interface Snapshot { aqi: number | null; nearestMi: number | null; count: number; fires: Record<string, number> }
function snapshotOf(d: FireData): Snapshot {
  const active = d.fires.filter((f) => (f.contained ?? 0) < 100);
  const fires: Record<string, number> = {};
  for (const f of active) if (f.acres != null) fires[f.name] = f.acres;
  return { aqi: d.air?.aqi ?? null, nearestMi: active[0] ? Math.round(active[0].miles) : null, count: active.length, fires };
}
function deltaLines(prev: Snapshot | null, now: Snapshot): string {
  if (!prev) return 'first reading for this spot — no comparison yet';
  const out: string[] = [];
  if (prev.aqi != null && now.aqi != null && Math.abs(now.aqi - prev.aqi) >= 5)
    out.push(`AQI ${now.aqi > prev.aqi ? 'up' : 'down'} ${Math.abs(now.aqi - prev.aqi)} (was ${prev.aqi})`);
  if (now.count > prev.count) out.push(`${now.count - prev.count} new fire(s) on the scope`);
  if (now.count < prev.count) out.push(`${prev.count - now.count} fewer fire(s)`);
  if (prev.nearestMi != null && now.nearestMi != null && Math.abs(now.nearestMi - prev.nearestMi) >= 2)
    out.push(`nearest fire ${now.nearestMi < prev.nearestMi ? `${prev.nearestMi - now.nearestMi} mi closer` : `${now.nearestMi - prev.nearestMi} mi farther`}`);
  for (const [name, ac] of Object.entries(now.fires)) {
    const was = prev.fires[name];
    if (was != null && ac - was >= 100) out.push(`${name} grew ${(ac - was).toLocaleString()} acres`);
  }
  return out.length ? out.join('; ') : 'little changed since last hour';
}

async function sendWhatsApp(biz: string, user: string, body: string): Promise<string | null> {
  const res = await fetch('https://api.telnyx.com/v2/messages/whatsapp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env().TELNYX_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: biz, to: user, whatsapp_message: { type: 'text', text: { body, preview_url: false } } }),
  });
  return ((await res.json()) as { data?: { id?: string } }).data?.id ?? null;
}

export function makeFireTools(slug: string): ToolDefinition[] {
  const pageUrl = () => `${env().FIRE_PAGE_BASE ?? 'https://fire.cells.md'}/p/${slug}`;

  const set_location = defineTool({
    name: 'set_location',
    description:
      'Set or update the location this person wants watched for fires. Call this whenever they share a location or name where they are. lat/lon are decimal degrees; label is a short human name like "Paonia, CO".',
    input: v.object({ lat: v.number(), lon: v.number(), label: v.string() }),
    async run({ input }) {
      const { lat, lon, label } = input as StoredLocation;
      const tz = (await fetchTimezone(lat, lon)) ?? 'America/Denver';
      writeFile(fireSql(), '/LOCATION.json', JSON.stringify({ lat, lon, label, tz }));
      return `Now watching ${label} (${lat.toFixed(3)}, ${lon.toFixed(3)}). Their live page: ${pageUrl()}`;
    },
  });

  const fire_status = defineTool({
    name: 'fire_status',
    description:
      'Pull the current fire/smoke/weather picture for a point (omit lat/lon to use the watched location). Returns the data, what changed since last hour, a computed threat tier, and ready-to-drop page building blocks (radar, metrics, fires) you arrange and wrap with your own words in publish_page.',
    input: v.object({ lat: v.optional(v.number()), lon: v.optional(v.number()) }),
    async run({ input }) {
      const arg = input as { lat?: number; lon?: number };
      let { lat, lon } = arg;
      if (lat == null || lon == null) {
        const loc = storedLocation();
        if (!loc) return 'No location is set yet. Ask the user to share their location, then call set_location.';
        lat = loc.lat; lon = loc.lon;
      }
      const data = await fetchFireData(lat, lon);
      const verdict = computeVerdict(data);
      const blocks = buildBlocks(data, verdict);

      // Fold local news in here (rather than a separate optional tool call the model may skip) so a
      // ready "In the news" block is always in front of the agent when there's recent coverage.
      const loc = storedLocation();
      const activeNames = data.fires.filter((f) => (f.contained ?? 0) < 100).map((f) => f.name);
      const news = loc ? await fetchNews(newsQuery(loc.label, activeNames)) : { items: [] };
      const newsBlock = renderNewsBlock(news.items);

      const sql = fireSql();
      let prev: Snapshot | null = null;
      try { const r = readFile(sql, '/LAST.json'); prev = r ? JSON.parse(r) : null; } catch { prev = null; }
      const now = snapshotOf(data);
      writeFile(sql, '/LAST.json', JSON.stringify(now));

      const fireLines = data.fires.length
        ? data.fires.slice(0, 6).map((f) => `  • ${f.name} — ${Math.round(f.miles)} mi ${f.bearing}${f.place ? `, near ${f.place}` : ''} — ${f.acres ?? '?'} ac, ${f.contained ?? '?'}% contained, since ${f.discovered ?? '?'}`).join('\n')
        : '  (none within 50 miles)';

      return [
        `TIER: ${verdict.tier.toUpperCase()} — suggested headline: "${verdict.headline}"`,
        `WHERE THE FIRES ARE:\n${fireLines}`,
        `AIR: AQI ${data.air?.aqi ?? '?'} (${data.air?.category ?? '?'}), PM2.5 ${data.air?.pm25 ?? '?'}`,
        `WEATHER: ${data.weather?.tempF ?? '?'}°F, RH ${data.weather?.humidity ?? '?'}%, wind ${data.weather?.windMph ?? '?'} mph from ${data.weather?.windDir ?? '?'}, gusts ${data.weather?.gustMph ?? '?'}`,
        `SINCE LAST HOUR: ${deltaLines(prev, now)}`,
        `DATA HEALTH: ${data.errors.length ? 'some upstream stale (' + data.errors.join(', ') + ')' : 'all fresh'}`,
        '',
        'READY BLOCKS — drop these into the publish_page body verbatim; pick what matters this hour, order them yourself, wrap with your own lede/headline/summary and any note. You do NOT have to use all of them.',
        `[RADAR — show when a fire is worth placing in space]\n${blocks.radar}`,
        `[METRICS — air + wind tiles]\n${blocks.metrics}`,
        `[FIRES — cards or the all-clear state]\n${blocks.fires}`,
        newsBlock ? `[NEWS — recent local headlines; include this "In the news" block]\n${newsBlock}` : '[NEWS — none in the last 3 days; skip the news block]',
        `[DEFAULT NOTE — a fine fallback; rewrite it to be specific and human]\n${blocks.note}`,
      ].join('\n');
    },
  });

  const local_news = defineTool({
    name: 'local_news',
    description:
      'Search recent local news (last ~3 days) for the color the sensors miss — evacuation notices, road closures, firefighter reports, regional smoke, what outlets are saying. Omit query to auto-search the watched place + nearby fires. Returns headlines with source, age, and a link. Cite the outlet; never present a headline as an official evacuation order.',
    input: v.object({ query: v.optional(v.string()) }),
    async run({ input }) {
      let query = (input as { query?: string }).query;
      if (!query) {
        const loc = storedLocation();
        if (!loc) return 'No location set; pass a query or call set_location first.';
        let fireNames: string[] = [];
        try { const last = readFile(fireSql(), '/LAST.json'); if (last) fireNames = Object.keys((JSON.parse(last).fires ?? {}) as object); } catch { /* none */ }
        query = newsQuery(loc.label, fireNames);
      }
      const { items, error } = await fetchNews(query);
      if (error) return `News lookup failed (${error}). Skip news this time.`;
      if (!items.length) return 'No relevant local news in the last 3 days.';
      return items.map((i) => `• ${i.title} — ${i.source}, ${i.ageHours}h ago\n  ${i.link}`).join('\n');
    },
  });

  const generate_image = defineTool({
    name: 'generate_image',
    description:
      'Generate a photographic image to make the page expressive — e.g. the sky/landscape under the CURRENT conditions (a hazy orange smoke-choked valley, a crisp clear-blue morning over the mesas). Returns a public image URL; embed it as <div class="hero"><img src="URL" alt="..."><div class="cap">caption</div></div>. Use sparingly — one evocative hero when it genuinely sets the scene, not every hour. Describe a concrete scene; never ask for text in the image.',
    input: v.object({ prompt: v.pipe(v.string(), v.minLength(8), v.maxLength(600)), aspect: v.optional(v.picklist(['landscape', 'portrait', 'square'])) }),
    async run({ input }) {
      const i = input as { prompt: string; aspect?: 'landscape' | 'portrait' | 'square' };
      const e = env();
      const pixUrl = e.PIX_URL ?? 'https://pix.cells.md';
      if (!e.PIX_API_KEY) return 'Image generation is not configured (set PIX_API_KEY).';
      const size = i.aspect === 'portrait' ? '1024x1536' : i.aspect === 'square' ? '1024x1024' : '1536x1024';
      try {
        const res = await fetch(`${pixUrl}/generate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${e.PIX_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: i.prompt, size, caller: 'fire-agent' }),
        });
        if (!res.ok) return `Image generation failed (${res.status}). Skip the image this time.`;
        const out = (await res.json()) as { url?: string };
        return out.url
          ? `Image ready: ${out.url}\nEmbed: <div class="hero"><img src="${out.url}" alt="${i.prompt.slice(0, 80)}"><div class="cap">your caption</div></div>`
          : 'Image generation returned no URL. Skip the image this time.';
      } catch (er) {
        return `Image generation error: ${er instanceof Error ? er.message : String(er)}. Skip the image this time.`;
      }
    },
  });

  const publish_page = defineTool({
    name: 'publish_page',
    description:
      'Publish the hourly informer. Provide the threat tier (clear/elevated/alert — match the danger so the page colour fits), a short headline (say WHERE a fire is, not just how far), a one-line summary, and the body HTML you composed from the building blocks (+ any free-form HTML / embedded image). Returns the public URL.',
    input: v.object({
      tier: v.picklist(['clear', 'elevated', 'alert']),
      headline: v.pipe(v.string(), v.minLength(1), v.maxLength(160)),
      summary: v.pipe(v.string(), v.maxLength(240)),
      body: v.pipe(v.string(), v.minLength(1), v.maxLength(40000)),
      label: v.optional(v.string()),
    }),
    async run({ input }) {
      const i = input as { tier: Tier; headline: string; summary: string; body: string; label?: string };
      const loc = storedLocation();
      const placeLabel = i.label || loc?.label || 'Your area';
      const waFrom = (env().FIRE_WHATSAPP_FROM ?? '').replace(/[^0-9]/g, '');
      const html = renderPage({
        placeLabel,
        title: `${placeLabel.split(',')[0]} fire watch`,
        builtAtISO: new Date().toISOString(),
        tier: i.tier,
        headline: i.headline,
        summary: i.summary,
        body: i.body,
        waLink: waFrom ? `https://wa.me/${waFrom}` : undefined,
        refreshPath: `/p/${slug}/refresh`,
        tz: loc?.tz,
      });
      writeFile(fireSql(), '/public/index.html', html);
      return `Published. Live at ${pageUrl()}`;
    },
  });

  const post_whatsapp_message = defineTool({
    name: 'post_whatsapp_message',
    description:
      'Send your reply to the WhatsApp conversation bound to this watcher. You MUST call this to deliver any chat reply — text you do not send via this tool is never delivered. (No-op when this watcher has no WhatsApp channel, e.g. a web-only seed.)',
    input: v.object({ text: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)) }),
    async run({ input }) {
      const raw = readFile(fireSql(), '/REPLY.json');
      if (!raw) return 'No WhatsApp channel for this watcher (web-only); nothing sent.';
      const { biz, user } = JSON.parse(raw) as { biz: string; user: string };
      const id = await sendWhatsApp(biz, user, (input as { text: string }).text);
      return id ? `sent (${id})` : 'send returned no id';
    },
  });

  return [set_location, fire_status, local_news, generate_image, publish_page, post_whatsapp_message];
}
