import { defineTool, type ToolDefinition } from '@flue/runtime';
import type { Client } from '@libsql/client';
import * as v from 'valibot';
import { findNearby, search as searchStore, getMuseum, type Museum } from '../museums/store';
import { corridorWaypoints, minMilesToPath } from '../museums/geo';

const EBT = 'Practically free for you: Museums for All gives free or reduced admission (generally $0–$3, often up to 4 people) when you show your SNAP/EBT card.';
const mapsDir = (lat: number, lon: number, name: string) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&destination_place_id=${encodeURIComponent(name)}`;

function line(m: Museum & { miles?: number }): string {
  const dist = m.miles !== undefined ? `${m.miles.toFixed(1)} mi · ` : '';
  const where = [m.city, m.state].filter(Boolean).join(', ');
  const contact = [m.phone, m.website].filter(Boolean).join(' · ');
  return `• ${m.name} — ${dist}${where}${contact ? ' · ' + contact : ''}\n  ${mapsDir(m.lat, m.lon, m.name)}`;
}

// The real @flue/runtime@1.0.0-beta.3 tool object exposes `run({ input })`, not `execute(args)`.
// `MuseumTool` is that canonical ToolDefinition plus a thin `execute(args)` convenience adapter
// (forwards to run({ input: args })) so callers/tests can invoke a tool with a plain args object.
export type MuseumTool = ToolDefinition & {
  execute(input: Record<string, unknown>): Promise<string>;
};

// Wrap defineTool's result so the input schema + handler use the real `input`/`run` surface,
// then attach the `execute` adapter. `run` returns a string, which is a valid (no-output-schema) result.
function tool<S extends v.GenericSchema<Record<string, unknown>, unknown>>(opts: {
  name: string;
  description: string;
  input: S;
  run(args: v.InferOutput<S>): Promise<string>;
}): MuseumTool {
  // defineTool returns a frozen ToolDefinition, so spread it into a fresh object and add `execute`.
  const def = defineTool({
    name: opts.name,
    description: opts.description,
    input: opts.input,
    run: (ctx) => opts.run(ctx.input as v.InferOutput<S>),
  });
  return {
    ...def,
    execute: (input: Record<string, unknown>) => opts.run(input as v.InferOutput<S>),
  } as unknown as MuseumTool;
}

export function makeMuseumTools(getClient: () => Promise<Client>): MuseumTool[] {
  const find_nearby = tool({
    name: 'find_nearby',
    description: 'Find Museums-for-All participating museums near a coordinate. Use when the user shares a location or asks what is near them.',
    input: v.object({ lat: v.number(), lon: v.number(), radius_mi: v.optional(v.number()), limit: v.optional(v.number()) }),
    async run({ lat, lon, radius_mi, limit }) {
      const rows = await findNearby(await getClient(), lat, lon, radius_mi ?? 25, limit ?? 5);
      if (!rows.length) return `No participating museums within ${radius_mi ?? 25} miles.`;
      return `${rows.length} participating museum(s) nearby.\n${EBT}\n\n${rows.map(line).join('\n')}`;
    },
  });

  const find_along_route = tool({
    name: 'find_along_route',
    description: 'Find museums along a driving route between two coordinates (a corridor). Use for "anything on the way from A to B".',
    input: v.object({ from_lat: v.number(), from_lon: v.number(), to_lat: v.number(), to_lon: v.number(), corridor_mi: v.optional(v.number()), limit: v.optional(v.number()) }),
    async run({ from_lat, from_lon, to_lat, to_lon, corridor_mi, limit }) {
      const corridor = corridor_mi ?? 25;
      const wp = corridorWaypoints({ lat: from_lat, lon: from_lon }, { lat: to_lat, lon: to_lon }, 30);
      // Bounding box of the whole route + corridor, then filter by distance-to-path.
      const c = await getClient();
      const lats = wp.map(p => p.lat), lons = wp.map(p => p.lon);
      const pad = corridor / 69;
      const res = await c.execute({
        sql: `SELECT id,name,city,state,lat,lon,website,phone FROM museums WHERE removed_at IS NULL
              AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`,
        args: [Math.min(...lats) - pad, Math.max(...lats) + pad, Math.min(...lons) - pad, Math.max(...lons) + pad],
      });
      const hits = (res.rows as unknown as Museum[])
        .map(m => ({ ...m, miles: minMilesToPath(m.lat, m.lon, wp) }))
        .filter(m => m.miles <= corridor)
        .sort((a, b) => a.miles - b.miles)
        .slice(0, limit ?? 6);
      if (!hits.length) return 'No participating museums within the corridor of that route.';
      return `${hits.length} worth a stop along the way.\n${EBT}\n\n${hits.map(line).join('\n')}`;
    },
  });

  const search = tool({
    name: 'search',
    description: 'Search participating museums by name, city, or state.',
    input: v.object({ query: v.string(), limit: v.optional(v.number()) }),
    async run({ query, limit }) {
      const rows = await searchStore(await getClient(), query, limit ?? 5);
      if (!rows.length) return `No participating museums matching "${query}".`;
      return `${rows.length} match(es).\n${EBT}\n\n${rows.map(m => line(m)).join('\n')}`;
    },
  });

  const museum_details = tool({
    name: 'museum_details',
    description: 'Full details for one museum by its id.',
    input: v.object({ id: v.number() }),
    async run({ id }) {
      const m = await getMuseum(await getClient(), id);
      if (!m) return `No museum with id ${id}.`;
      return `${m.name}\n${[m.city, m.state].filter(Boolean).join(', ')}\n${EBT}\n${[m.phone, m.website].filter(Boolean).join(' · ')}\n${mapsDir(m.lat, m.lon, m.name)}`;
    },
  });

  return [find_nearby, find_along_route, search, museum_details];
}
