import { defineAgent, dispatch, type AgentRouteHandler } from '@flue/runtime';
import { extend, getDurableObjectIdentity, type CloudflareAgentLike } from '@flue/runtime/cloudflare';
import { fireFs, ensureFiles, readFile, writeFile, isQuietHour, canTrigger, type Sql } from '../fire/brain';
import { makeFireTools } from '../tools/fire';
import { FIRE_INSTRUCTIONS } from '../prompts';
import { checkKey } from '../auth';

export const route: AgentRouteHandler = async (c, next) => {
  const { env } = await import('cloudflare:workers');
  if (!checkKey(c, (env as { AUTH_PASSWORD?: string }).AUTH_PASSWORD)) return c.json({ error: 'unauthorized' }, 401);
  return next();
};

// One fire watcher = one Durable Object. Its state + memory + published page live in the DO's own
// SQLite (src/fire/brain.ts) — no Turso. ctx.id is the DO instance name AND the public page slug.
export default defineAgent((ctx) => ({
  model: 'google/gemini-3.5-flash',
  thinkingLevel: 'low',
  instructions: FIRE_INSTRUCTIONS,
  tools: makeFireTools(ctx.id),
  sandbox: fireFs(),
}));

// The DO base class: arms a 2-hourly render beat, and exposes the RPC methods the public routes
// call (serve the page, rate-limit a manual refresh, seed a location, remember a reply target).
// Routes do the actual dispatch (they hold the slug); only the alarm beat dispatches into itself.
type FireState = { rhythmOn?: boolean; lastTrigger?: string };

export const cloudflare = extend<CloudflareAgentLike<FireState>>({
  base: (Base) =>
    class extends Base {
      private get db(): Sql {
        return (this as unknown as { ctx: { storage: { sql: Sql } } }).ctx.storage.sql;
      }
      async onStart(): Promise<void> {
        ensureFiles(this.db);
        if (this.state?.rhythmOn) return; // arm-once (the alarm itself persists across restarts)
        await this.scheduleEvery(7200, 'renderBeat'); // every 2 hours
        this.setState({ ...this.state, rhythmOn: true });
      }
      // Alarm beat: rebuild the page, unless it's this watcher's local quiet hours (10pm-8am).
      async renderBeat(): Promise<void> {
        const loc = readFile(this.db, '/LOCATION.json');
        if (!loc) return; // nothing to watch yet
        let tz = 'America/Denver';
        try { tz = JSON.parse(loc).tz || tz; } catch { /* default */ }
        if (isQuietHour(tz, new Date())) return;
        await dispatch({ agent: 'fire', id: getDurableObjectIdentity().name, input: '__render__' });
      }
      // RPC: serve the published page (null if not built yet).
      async pageHtml(): Promise<string | null> {
        return readFile(this.db, '/public/index.html');
      }
      // RPC: in-app refresh gate — record + report whether a manual render is allowed (1/hour).
      // The route does the dispatch when this returns ok.
      async recordTrigger(): Promise<{ ok: boolean }> {
        const now = new Date();
        if (!canTrigger(this.state?.lastTrigger ?? null, now)) return { ok: false };
        this.setState({ ...this.state, lastTrigger: now.toISOString() });
        return { ok: true };
      }
      // RPC: seed/replace the watched location (e.g. the admin seed route, no WhatsApp needed).
      async seedStore(opts: { lat: number; lon: number; label: string; tz: string }): Promise<void> {
        ensureFiles(this.db);
        writeFile(this.db, '/LOCATION.json', JSON.stringify(opts));
      }
      // RPC: remember where to send WhatsApp replies for this watcher.
      async setReply(opts: { biz: string; user: string }): Promise<void> {
        ensureFiles(this.db);
        writeFile(this.db, '/REPLY.json', JSON.stringify(opts));
      }
    },
});
