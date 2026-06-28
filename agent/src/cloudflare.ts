// Cloudflare-only Worker additions. Flue folds this module's default-export handlers into the
// generated Worker. We use it for the hourly Cron Trigger: dispatch a "__render__" tick to every
// fire watcher's agent instance so it rebuilds /public/index.html from fresh data. dispatch()
// (not invoke()) because each watcher is a continuing Agent that owns persistent per-user state.
import { dispatch } from '@flue/runtime';
import { createClient } from '@libsql/client/web';
import { ensureWatchers, listWatchers, isQuietHour } from './fire/watchers';

export default {
  // Cron fires every 2 hours (wrangler "0 */2 * * *"). We render each watcher only outside its own
  // local quiet hours (10pm-8am); a watcher can still pull a fresh page any time via the in-app
  // refresh button, which bypasses this and is rate-limited separately.
  async scheduled(_controller: ScheduledController, _env: unknown, ctx: ExecutionContext): Promise<void> {
    const { env } = (await import('cloudflare:workers')) as { env: Cloudflare.Env };
    const registry = createClient({ url: env.MUSEUMS_DB_URL, authToken: env.MUSEUMS_DB_TOKEN });
    await ensureWatchers(registry);
    const watchers = await listWatchers(registry);
    const fireAgent = (await import('./agents/fire')).default;
    const now = new Date();
    let rendered = 0;
    // ponytail: serial fan-out, fine for a handful of watchers. If the fleet grows past a few
    // hundred, batch or stagger so one cron tick doesn't open hundreds of DOs at once.
    for (const w of watchers) {
      if (isQuietHour(w.tz, now)) continue; // overnight: let them sleep
      rendered++;
      ctx.waitUntil(
        dispatch(fireAgent, { id: w.conversationKey, input: '__render__' }).catch((e) =>
          console.log('fire render dispatch failed', w.slug, e instanceof Error ? e.message : String(e)),
        ),
      );
    }
    console.log(`fire cron: ${rendered}/${watchers.length} watcher(s) rendered (rest in quiet hours)`);
  },
};
