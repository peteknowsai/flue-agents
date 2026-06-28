// Fire-agent tools, bound to ONE conversation: they read/write that watcher's own agent DB
// (/LOCATION.json, /LAST.json, /public/index.html) and the shared watcher registry. Built per
// session in src/agents/fire.ts. fire_status hands the agent DATA + ready-to-drop building blocks
// (not a finished page) so it composes the informer itself each hour; generate_image lets it make
// expressive art via pix; publish_page wraps its arrangement in the mobile shell.
import { defineTool, type ToolDefinition } from '@flue/runtime';
import type { Client } from '@libsql/client';
import * as v from 'valibot';
import { fetchFireData, fetchTimezone, type FireData } from '../fire/sources';
import { buildBlocks, computeVerdict, type Tier } from '../fire/compose';
import { renderPage } from '../fire/shell';
import { ensureWatchers, upsertWatcher } from '../fire/watchers';

export interface FireToolDeps {
  agentDb: Client; // this conversation's own filesystem DB
  registry: Client; // shared MUSEUMS_DB (holds fire_watchers)
  conversationKey: string;
  pageBaseUrl: string; // e.g. https://fire.cells.md
  waLink?: string; // wa.me deep link to chat the agent
  pixUrl?: string; // pix image service base, e.g. https://pix.cells.md
  pixKey?: string; // pix bearer key
}

async function readFile(db: Client, path: string): Promise<string | null> {
  const r = await db.execute({ sql: 'SELECT content FROM files WHERE path=?', args: [path] });
  return r.rows[0] ? String(r.rows[0].content) : null;
}
async function writeFile(db: Client, path: string, content: string): Promise<void> {
  await db.execute({
    sql: `INSERT INTO files(path,content,updated_at) VALUES (?,?,datetime('now'))
          ON CONFLICT(path) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at`,
    args: [path, content],
  });
}

interface StoredLocation { lat: number; lon: number; label: string }
async function storedLocation(db: Client): Promise<StoredLocation | null> {
  const raw = await readFile(db, '/LOCATION.json');
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (typeof o.lat === 'number' && typeof o.lon === 'number') return { lat: o.lat, lon: o.lon, label: String(o.label ?? '') };
  } catch {
    /* corrupt -> treat as unset */
  }
  return null;
}

// A tiny snapshot of last hour's reading, so the agent can say what CHANGED (the interesting part).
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

export function makeFireTools(deps: FireToolDeps): ToolDefinition[] {
  const pageUrlFor = async (): Promise<string> => {
    const { slugFor } = await import('../fire/watchers');
    return `${deps.pageBaseUrl}/p/${await slugFor(deps.conversationKey)}`;
  };

  const set_location = defineTool({
    name: 'set_location',
    description:
      'Set or update the location this person wants watched for fires. Call this whenever they share a location or name where they are. lat/lon are decimal degrees; label is a short human name like "Paonia, CO".',
    input: v.object({ lat: v.number(), lon: v.number(), label: v.string() }),
    async run({ input }) {
      const { lat, lon, label } = input as StoredLocation;
      await writeFile(deps.agentDb, '/LOCATION.json', JSON.stringify({ lat, lon, label }));
      await ensureWatchers(deps.registry);
      const tz = (await fetchTimezone(lat, lon)) ?? 'America/Denver';
      await upsertWatcher(deps.registry, { conversationKey: deps.conversationKey, lat, lon, label, tz });
      return `Now watching ${label} (${lat.toFixed(3)}, ${lon.toFixed(3)}). Their live page: ${await pageUrlFor()}`;
    },
  });

  const fire_status = defineTool({
    name: 'fire_status',
    description:
      'Pull the current fire/smoke/weather picture for a point (omit lat/lon to use the watched location). Returns the data, what changed since last hour, a computed threat tier, and ready-to-drop page building blocks (radar, metrics, fires) you arrange and wrap with your own words in publish_page.',
    input: v.object({ lat: v.optional(v.number()), lon: v.optional(v.number()) }),
    async run({ input }) {
      const arg = input as { lat?: number; lon?: number };
      let lat = arg.lat;
      let lon = arg.lon;
      if (lat == null || lon == null) {
        const loc = await storedLocation(deps.agentDb);
        if (!loc) return 'No location is set yet. Ask the user to share their location, then call set_location.';
        lat = loc.lat;
        lon = loc.lon;
      }
      const data = await fetchFireData(lat, lon);
      const verdict = computeVerdict(data);
      const blocks = buildBlocks(data, verdict);

      // deltas vs last hour
      const prevRaw = await readFile(deps.agentDb, '/LAST.json');
      let prev: Snapshot | null = null;
      try { prev = prevRaw ? (JSON.parse(prevRaw) as Snapshot) : null; } catch { prev = null; }
      const now = snapshotOf(data);
      await writeFile(deps.agentDb, '/LAST.json', JSON.stringify(now));

      const fireLines = data.fires.length
        ? data.fires
            .slice(0, 6)
            .map((f) => `  • ${f.name} — ${Math.round(f.miles)} mi ${f.bearing}${f.place ? `, near ${f.place}` : ''} — ${f.acres ?? '?'} ac, ${f.contained ?? '?'}% contained, since ${f.discovered ?? '?'}`)
            .join('\n')
        : '  (none within 50 miles)';

      return [
        `TIER: ${verdict.tier.toUpperCase()} — suggested headline: "${verdict.headline}"`,
        `WHERE THE FIRES ARE:\n${fireLines}`,
        `AIR: AQI ${data.air?.aqi ?? '?'} (${data.air?.category ?? '?'}), PM2.5 ${data.air?.pm25 ?? '?'}`,
        `WEATHER: ${data.weather?.tempF ?? '?'}°F, RH ${data.weather?.humidity ?? '?'}%, wind ${data.weather?.windMph ?? '?'} mph from ${data.weather?.windDir ?? '?'}, gusts ${data.weather?.gustMph ?? '?'}`,
        `SINCE LAST HOUR: ${deltaLines(prev, now)}`,
        `DATA HEALTH: ${data.errors.length ? 'some upstream stale (' + data.errors.join(', ') + ')' : 'all fresh'}`,
        '',
        'READY BLOCKS — drop these into the publish_page body verbatim; pick what matters this hour, order them yourself, and wrap with your own lede/headline/summary and any note. You do NOT have to use all of them.',
        `[RADAR — show when a fire is worth placing in space]\n${blocks.radar}`,
        `[METRICS — air + wind tiles]\n${blocks.metrics}`,
        `[FIRES — cards or the all-clear state]\n${blocks.fires}`,
        `[DEFAULT NOTE — a fine fallback; rewrite it to be specific and human]\n${blocks.note}`,
      ].join('\n');
    },
  });

  const generate_image = defineTool({
    name: 'generate_image',
    description:
      'Generate a photographic image to make the page expressive — e.g. the sky/landscape under the CURRENT conditions (a hazy orange smoke-choked valley, a crisp clear-blue morning over the mesas). Returns a public image URL; embed it as <div class="hero"><img src="URL" alt="..."><div class="cap">caption</div></div>. Use sparingly — one evocative hero when it genuinely sets the scene, not every hour. Describe a concrete scene; never ask for text in the image.',
    input: v.object({
      prompt: v.pipe(v.string(), v.minLength(8), v.maxLength(600)),
      aspect: v.optional(v.picklist(['landscape', 'portrait', 'square'])),
    }),
    async run({ input }) {
      const i = input as { prompt: string; aspect?: 'landscape' | 'portrait' | 'square' };
      if (!deps.pixUrl || !deps.pixKey) return 'Image generation is not configured (set PIX_API_KEY).';
      const size = i.aspect === 'portrait' ? '1024x1536' : i.aspect === 'square' ? '1024x1024' : '1536x1024';
      try {
        const res = await fetch(`${deps.pixUrl}/generate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${deps.pixKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: i.prompt, size, caller: 'fire-agent' }),
        });
        if (!res.ok) return `Image generation failed (${res.status}). Skip the image this time.`;
        const out = (await res.json()) as { url?: string };
        return out.url
          ? `Image ready: ${out.url}\nEmbed: <div class="hero"><img src="${out.url}" alt="${i.prompt.slice(0, 80)}"><div class="cap">your caption</div></div>`
          : 'Image generation returned no URL. Skip the image this time.';
      } catch (e) {
        return `Image generation error: ${e instanceof Error ? e.message : String(e)}. Skip the image this time.`;
      }
    },
  });

  const publish_page = defineTool({
    name: 'publish_page',
    description:
      'Publish the hourly informer. Provide the threat tier (clear/elevated/alert — match the danger so the page colour fits), a short headline (the single most important sentence — say WHERE a fire is, not just how far), a one-line summary, and the body HTML you composed from the building blocks (+ any free-form HTML / embedded image). Returns the public URL.',
    input: v.object({
      tier: v.picklist(['clear', 'elevated', 'alert']),
      headline: v.pipe(v.string(), v.minLength(1), v.maxLength(160)),
      summary: v.pipe(v.string(), v.maxLength(240)),
      body: v.pipe(v.string(), v.minLength(1), v.maxLength(40000)),
      label: v.optional(v.string()),
    }),
    async run({ input }) {
      const i = input as { tier: Tier; headline: string; summary: string; body: string; label?: string };
      const loc = await storedLocation(deps.agentDb);
      const placeLabel = i.label || loc?.label || 'Your area';
      const { slugFor } = await import('../fire/watchers');
      const slug = await slugFor(deps.conversationKey);
      const html = renderPage({
        placeLabel,
        title: `${placeLabel.split(',')[0]} fire watch`,
        builtAtISO: new Date().toISOString(),
        tier: i.tier,
        headline: i.headline,
        summary: i.summary,
        body: i.body,
        waLink: deps.waLink,
        refreshPath: `/p/${slug}/refresh`,
      });
      await writeFile(deps.agentDb, '/public/index.html', html);
      return `Published. Live at ${await pageUrlFor()}`;
    },
  });

  return [set_location, fire_status, generate_image, publish_page];
}
