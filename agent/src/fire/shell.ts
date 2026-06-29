// The mobile-first page shell. Owns <head>, viewport, and ALL css + the tier-aware chrome, so
// the agent (or the composer) only supplies the body. The page's whole temperature is driven by
// `tier` — clear/elevated/alert shift the accent and the lede glow together, so a green all-clear
// can never sit under a red headline (the mixed-signal the design review flagged). A tiny inline
// freshness script flips a "data may be stale" banner if the page is served >90 min after its
// build time — critical for a safety page that silently caches.
import type { Tier } from './compose';

export interface PageInput {
  placeLabel: string; // e.g. "Delta County, CO"
  title: string; // e.g. "Paonia fire watch"
  builtAtISO: string; // generation timestamp (ISO)
  tier: Tier;
  headline: string;
  summary: string;
  body: string; // trusted HTML (composer or agent)
  waLink?: string; // wa.me deep link to chat the agent
  refreshPath?: string; // POST target for the in-app "refresh now" button (rate-limited server-side)
  tz?: string; // IANA tz to stamp "Updated" in the watcher's LOCAL time (worker runs in UTC)
}

const esc = (s: string) =>
  (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const TIER_GLYPH: Record<Tier, string> = { clear: '✓', elevated: '▲', alert: '■' };
const TIER_WORD: Record<Tier, string> = { clear: 'All clear', elevated: 'Elevated fire danger', alert: 'Active threat' };

function stamp(iso: string, tz?: string): string {
  const d = new Date(iso);
  const opts = tz ? { timeZone: tz } : {};
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...opts });
  const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...opts });
  return `${time}|${date}`;
}

export function renderPage(p: PageInput): string {
  const [time, date] = stamp(p.builtAtISO, p.tz).split('|');
  const builtMs = Date.parse(p.builtAtISO);
  const wa = p.waLink
    ? `<a href="${esc(p.waLink)}">text it on WhatsApp</a>`
    : 'text it anytime on WhatsApp';
  return `<!DOCTYPE html><html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark"><title>${esc(p.title)}</title>
<style>
:root{
  --bg:#0c0f14;--bg2:#11151c;--surface:#161b23;--surface2:#1b212b;--line:#252c38;
  --ink:#f4f6fa;--ink2:#c9d1dc;--mut:#9aa3b2;
  --ember:#ff7a45;--ember-dim:#c9532a;
  --ok:#34d399;--ok-bg:#0e2a20;--ok-ink:#8ef0ca;
  --warn:#fbbf24;--warn-bg:#2c2410;--warn-ink:#ffd97a;
  --bad:#fb6a5d;--bad-bg:#2c1414;--bad-ink:#ff9d92;
  --accent:var(--ember);--lede-bg:radial-gradient(120% 100% at 50% -10%,#3a2410 0%,#1a1207 55%,var(--surface) 100%);
  --lede-bd:#3a2c18;--tier-ink:var(--warn-ink);
}
body[data-tier="clear"]{--accent:var(--ok);--lede-bg:radial-gradient(120% 100% at 50% -10%,#0f2a20 0%,#0c1a14 55%,var(--surface) 100%);--lede-bd:#1d3a2c;--tier-ink:var(--ok-ink)}
body[data-tier="alert"]{--accent:var(--bad);--lede-bg:radial-gradient(120% 100% at 50% -10%,#3a1212 0%,#1c0c0c 55%,var(--surface) 100%);--lede-bd:#4a1f1f;--tier-ink:var(--bad-ink)}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
  line-height:1.5;font-size:16px;padding:max(14px,env(safe-area-inset-top)) 0 calc(40px + env(safe-area-inset-bottom));
  -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.page{max-width:480px;margin:0 auto;padding:0 16px}@media(min-width:520px){body{padding-top:30px}}
.stale{display:none;background:var(--bad-bg);border:1px solid #4a1f1f;color:var(--bad-ink);border-radius:14px;
  padding:12px 14px;margin-bottom:14px;font-size:14px;font-weight:600}
.stale.show{display:block}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:18px}
.place{font-size:14px;font-weight:600;color:var(--ink2);display:flex;align-items:center;gap:7px}
.place .dot{width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 18%,transparent)}
h1{font-size:21px;line-height:1.1;letter-spacing:-.01em;margin:3px 0 0;font-weight:700;color:var(--ink2)}
.stamp{font-size:13px;color:var(--mut);text-align:right;line-height:1.4;flex:none}
.stamp b{display:block;color:var(--ink2);font-weight:700;font-variant-numeric:tabular-nums}
.lede{margin:14px 0 6px;border-radius:20px;padding:22px 20px;background:var(--lede-bg);border:1px solid var(--lede-bd)}
.tier{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:800;letter-spacing:.03em;
  text-transform:uppercase;color:#0c0f14;background:var(--accent);padding:4px 11px 4px 9px;border-radius:999px}
.tier .g{font-size:12px}
.lede h2{font-size:29px;line-height:1.1;letter-spacing:-.02em;margin:12px 0 0;font-weight:800;text-wrap:balance}
.lede p{margin:9px 0 0;font-size:15px;color:var(--ink2);max-width:36ch}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:11px;margin-top:11px}
.metric{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:15px}
.metric .lab{font-size:13px;color:var(--mut);font-weight:600;display:flex;align-items:center;gap:6px}
.metric .big{font-size:30px;font-weight:800;letter-spacing:-.02em;margin-top:6px;line-height:1;font-variant-numeric:tabular-nums;display:flex;align-items:baseline;gap:5px}
.metric .big .un{font-size:13px;font-weight:600;color:var(--mut)}
.metric .sub{font-size:13px;color:var(--ink2);margin-top:7px}
.chip{display:inline-block;font-size:12px;font-weight:700;padding:3px 9px;border-radius:999px;margin-top:9px}
.chip.ok{background:var(--ok-bg);color:var(--ok-ink)}.chip.warn{background:var(--warn-bg);color:var(--warn-ink)}.chip.bad{background:var(--bad-bg);color:var(--bad-ink)}
.sec{display:flex;align-items:baseline;justify-content:space-between;margin:26px 2px 11px}
.sec h3{font-size:13px;font-weight:700;letter-spacing:.03em;color:var(--mut);text-transform:uppercase;margin:0}
.sec .cnt{font-size:13px;color:var(--mut);font-variant-numeric:tabular-nums}
.fire{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:15px 16px;margin-bottom:10px}
.fire .r1{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
.fire .nm{font-size:16.5px;font-weight:700;letter-spacing:-.01em}
.fire .far{font-size:15px;font-weight:700;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:nowrap}
.fire .far .cmp{color:var(--mut);font-weight:600;font-size:13px}
.fire .r2{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:9px;font-size:13.5px;color:var(--ink2)}
.fire .r2 b{color:var(--ink);font-weight:700}
.contain{margin-top:12px;display:flex;align-items:center;gap:10px}
.track{flex:1;height:6px;border-radius:6px;background:#2a323d;overflow:hidden}
.fill{height:100%;border-radius:6px;background:linear-gradient(90deg,var(--ember-dim),var(--ember))}
.contain .pct{font-size:12.5px;color:var(--mut);font-variant-numeric:tabular-nums;white-space:nowrap}
.clear{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px 16px;display:flex;gap:13px;align-items:flex-start}
.clear .ic{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:17px;flex:none}
.clear .ic.icon-ok{background:var(--ok-bg);color:var(--ok)}
.clear .ic.icon-neutral{background:var(--surface2);color:var(--ink2)}
.clear .t{font-size:15.5px;font-weight:700}.clear .d{font-size:14px;color:var(--ink2);margin-top:3px}
.note{background:var(--bg2);border:1px solid var(--line);border-radius:16px;padding:16px}
.note p{margin:0;font-size:15px;color:var(--ink2);line-height:1.62}.note p+p{margin-top:10px}.note b{color:var(--ink);font-weight:700}
.note a{color:var(--accent);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--accent) 35%,transparent)}
.news{background:var(--surface);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.news a{display:block;padding:13px 14px 4px;font-size:14.5px;font-weight:600;color:var(--ink);text-decoration:none}
.news a:active{color:var(--accent)}
.news .src{display:block;padding:0 14px 13px;font-size:12px;color:var(--mut);border-bottom:1px solid var(--line)}
.news .src:last-child{border-bottom:none}
.radar{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:10px 6px 4px;margin-top:11px}
.radar svg{display:block;max-width:340px;margin:0 auto}
.radar-cap{text-align:center;font-size:12.5px;color:var(--ink2);padding:4px 12px 6px;text-wrap:balance}
/* room for the agent to be expressive: embedded art (pix), canvas, its own free-form blocks */
img{max-width:100%;height:auto;display:block}
.hero{margin-top:11px;border-radius:18px;overflow:hidden;border:1px solid var(--line)}
.hero img,.radar img{border-radius:0}
.hero .cap{font-size:12.5px;color:var(--ink2);padding:8px 12px;background:var(--bg2)}
canvas{max-width:100%;display:block;border-radius:16px;margin-top:11px}
.refresh{margin-top:22px;text-align:center}
.refresh button{font:inherit;font-size:14px;font-weight:700;color:var(--ink);background:var(--surface);
  border:1px solid var(--line);border-radius:999px;padding:11px 22px;cursor:pointer;
  -webkit-tap-highlight-color:transparent;transition:background .15s ease-out}
.refresh button:active{background:var(--surface2)}
footer{margin-top:24px;text-align:center;font-size:12.5px;color:var(--mut);line-height:1.7}
footer a{color:var(--accent);text-decoration:none;font-weight:600;border-bottom:1px solid color-mix(in srgb,var(--accent) 40%,transparent)}
footer .src{display:block;margin-top:4px;color:var(--mut)}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style></head>
<body data-tier="${p.tier}">
<main class="page">
  <div class="stale" id="stale" role="alert"></div>
  <header class="top">
    <div><div class="place"><span class="dot"></span>${esc(p.placeLabel)}</div><h1>${esc(p.title)}</h1></div>
    <div class="stamp">Updated<b>${esc(time)}</b>${esc(date)}</div>
  </header>
  <section class="lede" aria-live="polite">
    <span class="tier"><span class="g" aria-hidden="true">${TIER_GLYPH[p.tier]}</span>${TIER_WORD[p.tier]}</span>
    <h2>${esc(p.headline)}</h2>
    <p>${esc(p.summary)}</p>
  </section>
  ${p.body}
  ${p.refreshPath ? `<form class="refresh" method="post" action="${esc(p.refreshPath)}"><button type="submit">↻ Refresh now</button></form>` : ''}
  <footer>
    Updates every 2 hours (quiet 10pm–8am) · ${wa}<br>
    <span class="src">Data: NIFC incidents · Open-Meteo air &amp; weather · not an official emergency source</span>
  </footer>
</main>
<script>
(function(){var b=${Number.isFinite(builtMs) ? builtMs : 0},m=90*60*1000;
if(!b)return;var age=Date.now()-b;if(age>m){var el=document.getElementById('stale');
var h=Math.round(age/3600000);el.textContent='⚠ This page may be stale — last updated about '+(h<1?'an hour':h+' hours')+' ago. Pull to refresh.';el.classList.add('show');}})();
</script>
</body></html>`;
}
