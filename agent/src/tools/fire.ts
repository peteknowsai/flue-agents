// Fire-agent tools. Unlike the museum tools (stateless catalog search), these are bound to ONE
// conversation: they read/write that watcher's own agent DB (/LOCATION.json, /public/index.html)
// and the shared watcher registry. Built per-session in src/agents/fire.ts where the clients +
// conversation key are already resolved.
import { defineTool, type ToolDefinition } from '@flue/runtime';
import type { Client } from '@libsql/client';
import * as v from 'valibot';
import { fetchFireData } from '../fire/sources';
import { composeBody, computeVerdict, type Tier } from '../fire/compose';
import { renderPage } from '../fire/shell';
import { ensureWatchers, upsertWatcher } from '../fire/watchers';

export interface FireToolDeps {
  agentDb: Client; // this conversation's own filesystem DB
  registry: Client; // shared MUSEUMS_DB (holds fire_watchers)
  conversationKey: string;
  pageBaseUrl: string; // e.g. https://fire.cells.md
  waLink?: string; // wa.me deep link to chat the agent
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
      await upsertWatcher(deps.registry, { conversationKey: deps.conversationKey, lat, lon, label });
      return `Now watching ${label} (${lat.toFixed(3)}, ${lon.toFixed(3)}). Their live page: ${await pageUrlFor()}`;
    },
  });

  const fire_status = defineTool({
    name: 'fire_status',
    description:
      'Pull the current fire/smoke/weather picture for a point. Omit lat/lon to use the watched location. Returns nearby active fires, air quality, fire weather, a computed threat tier (clear/elevated/alert), and a ready-to-publish suggested page body you may use as-is or rewrite.',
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
      const v2 = computeVerdict(data);
      const fireLines = data.fires.length
        ? data.fires
            .slice(0, 5)
            .map((f) => `  • ${f.name}: ${Math.round(f.miles)} mi ${f.bearing}, ${f.acres ?? '?'} ac, ${f.contained ?? '?'}% contained`)
            .join('\n')
        : '  (none within 50 miles)';
      const summary = [
        `TIER: ${v2.tier.toUpperCase()} — ${v2.headline}`,
        `Fires within 50 mi:\n${fireLines}`,
        `Air: AQI ${data.air?.aqi ?? '?'} (${data.air?.category ?? '?'}), PM2.5 ${data.air?.pm25 ?? '?'}`,
        `Weather: ${data.weather?.tempF ?? '?'}°F, RH ${data.weather?.humidity ?? '?'}%, wind ${data.weather?.windMph ?? '?'} mph from ${data.weather?.windDir ?? '?'}, gusts ${data.weather?.gustMph ?? '?'}`,
        data.errors.length ? `Upstream issues: ${data.errors.join(', ')}` : 'All data fresh.',
        `\nSuggested tier=${v2.tier}, headline="${v2.headline}", summary="${v2.summary}".`,
        `Suggested body HTML (publish_page body):\n${composeBody(data, v2)}`,
      ].join('\n');
      return summary;
    },
  });

  const publish_page = defineTool({
    name: 'publish_page',
    description:
      'Publish the hourly informer page. Provide the threat tier (clear/elevated/alert — use the tier from fire_status so the page colour matches the danger), a short headline (the single most important sentence), a one-line summary, and the body HTML built from the documented components. The body should put fire cards above any free-form note. Returns the public URL.',
    input: v.object({
      tier: v.picklist(['clear', 'elevated', 'alert']),
      headline: v.pipe(v.string(), v.minLength(1), v.maxLength(160)),
      summary: v.pipe(v.string(), v.maxLength(240)),
      body: v.pipe(v.string(), v.minLength(1), v.maxLength(20000)),
      label: v.optional(v.string()),
    }),
    async run({ input }) {
      const i = input as { tier: Tier; headline: string; summary: string; body: string; label?: string };
      const loc = await storedLocation(deps.agentDb);
      const placeLabel = i.label || loc?.label || 'Your area';
      const html = renderPage({
        placeLabel,
        title: `${placeLabel.split(',')[0]} fire watch`,
        builtAtISO: new Date().toISOString(),
        tier: i.tier,
        headline: i.headline,
        summary: i.summary,
        body: i.body,
        waLink: deps.waLink,
      });
      await writeFile(deps.agentDb, '/public/index.html', html);
      return `Published. Live at ${await pageUrlFor()}`;
    },
  });

  return [set_location, fire_status, publish_page];
}
