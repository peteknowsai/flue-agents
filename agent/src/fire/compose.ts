// Turns FireData into (a) a threat TIER that drives the whole page's temperature, and
// (b) a deterministic body HTML built from the prebuilt components. The agent normally
// free-forms the body each hour, but this composer is the source of truth for the tier
// thresholds, the unit/test target, the `npm run render` preview, AND the fallback body
// when the LLM render fails. Keep the safety thresholds here, in one place.
import type { FireData, FireRow } from './sources';
import { renderRadar } from './radar';

export type Tier = 'clear' | 'elevated' | 'alert';

// "34 mi NW, near Marble" — distance + direction + the landmark that actually orients a local.
function where(f: FireRow): string {
  return `${Math.round(f.miles)} mi ${f.bearing}${f.place ? `, near ${esc(f.place)}` : ''}`;
}

export interface Verdict {
  tier: Tier;
  headline: string;
  summary: string;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ponytail: red-flag heuristic = very low RH + strong/gusty wind. NWS uses RH<=15% & wind>=25mph
// sustained as a rough red-flag floor; we also trip on gusts>=35. Tune these two lines if the
// informer cries wolf or stays too quiet — they are the whole sensitivity knob.
export function isRedFlag(d: FireData): boolean {
  const w = d.weather;
  if (!w || w.humidity == null) return false;
  return w.humidity <= 15 && ((w.windMph ?? 0) >= 20 || (w.gustMph ?? 0) >= 35);
}

function activeFires(d: FireData): FireRow[] {
  return d.fires.filter((f) => (f.contained ?? 0) < 100);
}

export function computeVerdict(d: FireData): Verdict {
  const fires = activeFires(d);
  const nearest = fires[0];
  const aqi = d.air?.aqi ?? 0;
  const redFlag = isRedFlag(d);

  // ALERT: a fire is genuinely close, or the air is dangerous to breathe.
  if ((nearest && nearest.miles <= 25) || aqi >= 201) {
    if (nearest && nearest.miles <= 25) {
      return {
        tier: 'alert',
        headline: `${esc(nearest.name)} is burning ${where(nearest)}.`,
        summary: `${fires.length} active fire${fires.length === 1 ? '' : 's'} within 50 miles. Know your evacuation route and stay tuned to official orders.`,
      };
    }
    return {
      tier: 'alert',
      headline: `Air quality is ${d.air?.category?.toLowerCase() ?? 'dangerous'} — AQI ${aqi}.`,
      summary: 'Smoke is heavy enough to harm anyone. Stay indoors, keep windows shut, run a filter if you have one.',
    };
  }

  // ELEVATED: a fire in the wider area, moderate smoke, or red-flag fire weather.
  if ((nearest && nearest.miles <= 50) || aqi >= 101 || redFlag) {
    if (redFlag && !nearest) {
      return {
        tier: 'elevated',
        headline: 'No active fires nearby — but conditions are primed.',
        summary: 'Bone-dry air and strong wind. A spark today would move fast. Nothing burning within 50 miles right now.',
      };
    }
    if (nearest) {
      return {
        tier: 'elevated',
        headline: `${esc(nearest.name)} is ${where(nearest)}.`,
        summary: redFlag
          ? 'A fire is in the area and the weather is primed to spread it. Watch the wind.'
          : 'A fire is in the wider area but not an immediate threat. Worth keeping an eye on.',
      };
    }
    return {
      tier: 'elevated',
      headline: `Smoke in the air — AQI ${aqi}, ${d.air?.category?.toLowerCase() ?? 'moderate'}.`,
      summary: 'Sensitive groups should take it easy outdoors. No active fires within 50 miles.',
    };
  }

  // CLEAR
  return {
    tier: 'clear',
    headline: 'All clear around you right now.',
    summary: 'No active fires within 50 miles, clean air, and no red-flag weather. Nothing to do but enjoy the day.',
  };
}

function chip(kind: 'ok' | 'warn' | 'bad', text: string): string {
  return `<span class="chip ${kind}">${esc(text)}</span>`;
}

function aqiChip(d: FireData): string {
  const a = d.air;
  if (!a || a.aqi == null) return chip('warn', 'No reading');
  if (a.aqi <= 50) return chip('ok', a.category);
  if (a.aqi <= 100) return chip('warn', a.category);
  return chip('bad', a.category);
}

function metricTiles(d: FireData): string {
  const a = d.air;
  const w = d.weather;
  const aqVal = a?.aqi != null ? String(a.aqi) : '—';
  const aqSub = a?.pm25 != null ? `US AQI · PM2.5 ${a.pm25.toFixed(0)}` : 'US AQI';
  const windVal = w?.windMph != null ? Math.round(w.windMph) : '—';
  const windSub =
    w && w.windMph != null
      ? `From ${esc(w.windDir)}${w.gustMph != null ? ` · gusts ${Math.round(w.gustMph)}` : ''}`
      : 'No reading';
  const rhChip =
    w && w.humidity != null
      ? w.humidity <= 15
        ? chip('bad', `${w.humidity}% humidity`)
        : w.humidity <= 30
          ? chip('warn', `${w.humidity}% humidity`)
          : chip('ok', `${w.humidity}% humidity`)
      : '';
  return `<div class="pair">
    <div class="metric"><div class="lab"><span aria-hidden="true">🌫</span> Air quality</div>
      <div class="big">${esc(String(aqVal))}</div><div class="sub">${esc(aqSub)}</div>${aqiChip(d)}</div>
    <div class="metric"><div class="lab"><span aria-hidden="true">💨</span> Wind</div>
      <div class="big">${esc(String(windVal))}<span class="un">mph</span></div><div class="sub">${windSub}</div>${rhChip}</div>
  </div>`;
}

function fireCard(f: FireRow): string {
  const bits: string[] = [];
  if (f.place) bits.push(`<b>near ${esc(f.place)}</b>`);
  if (f.acres != null) bits.push(`${f.acres.toLocaleString()} acres`);
  if (f.contained != null) bits.push(`${f.contained}% contained`);
  if (f.discovered) bits.push(`since ${esc(f.discovered)}`);
  const bar =
    f.contained != null
      ? `<div class="contain"><div class="track"><div class="fill" style="width:${Math.max(2, f.contained)}%"></div></div><span class="pct">${f.contained}% contained</span></div>`
      : '';
  return `<div class="fire"><div class="r1"><span class="nm">${esc(f.name)}</span>
    <span class="far">${Math.round(f.miles)} mi <span class="cmp">${esc(f.bearing)}</span></span></div>
    <div class="r2">${bits.join(' · ')}</div>${bar}</div>`;
}

function firesSection(d: FireData, tier: Tier): string {
  const fires = activeFires(d).slice(0, 4);
  if (fires.length) {
    return `<div class="sec"><h3>Nearest fires</h3><span class="cnt">within 50 mi</span></div>${fires.map(fireCard).join('')}`;
  }
  // All-clear state. P1: do NOT use the calm green check when fire weather is elevated —
  // a green tick next to an amber danger headline is the mixed signal the review flagged.
  const calm = tier === 'clear';
  const ic = calm ? '✓' : '○';
  const label = calm ? 'icon-ok' : 'icon-neutral';
  const sub = calm
    ? 'No active wildfires within 50 miles. Nothing on the horizon.'
    : 'No fire burning within 50 miles — so the risk right now is ignition, not smoke. See the danger note above.';
  return `<div class="sec"><h3>Nearest fires</h3><span class="cnt">within 50 mi</span></div>
    <div class="clear"><div class="ic ${label}" aria-hidden="true">${ic}</div>
      <div><div class="t">No active fires within 50 miles</div><div class="d">${sub}</div></div></div>`;
}

function narrative(d: FireData, v: Verdict): string {
  const w = d.weather;
  const parts: string[] = [];
  if (isRedFlag(d) && w) {
    parts.push(
      `<p><b>Red-flag setup.</b> Humidity is down to ${w.humidity}% with wind to ${Math.round(w.gustMph ?? w.windMph ?? 0)} mph — the classic fast-spread combination. ${
        activeFires(d).length ? 'Watch the wind direction.' : 'No fire is burning near you, so the risk is ignition, not smoke.'
      }</p>`,
    );
    parts.push(`<p>Hold off on anything with a spark — no open burning, no equipment in dry grass. Winds usually ease after sunset.</p>`);
  } else if (v.tier === 'alert') {
    parts.push(`<p><b>Stay ready.</b> ${esc(v.summary)} Watch official channels for evacuation orders.</p>`);
  } else if (v.tier === 'elevated') {
    parts.push(`<p>${esc(v.summary)}</p>`);
  } else {
    parts.push(`<p>Quiet conditions across the board. Good day to clear defensible space while it's calm.</p>`);
  }
  if (d.errors.length) parts.push(`<p><b>Note:</b> some data couldn't be refreshed this hour, so a reading or two may be older than usual.</p>`);
  return `<div class="sec"><h3>What to know</h3></div><div class="note">${parts.join('')}</div>`;
}

// Pre-rendered building blocks the agent picks, orders, and wraps with its own voice. Returning
// finished blocks (not raw data) lets the agent compose freely without hand-writing fiddly SVG/markup
// it could break. The agent still writes the lede + notes and decides what to include.
export function buildBlocks(d: FireData, v: Verdict = computeVerdict(d)): {
  radar: string;
  metrics: string;
  fires: string;
  note: string;
} {
  return {
    radar: renderRadar(d),
    metrics: metricTiles(d),
    fires: firesSection(d, v.tier),
    note: narrative(d, v),
  };
}

// Deterministic body (fallback + `npm run render` preview): tiles, radar when there's something to
// map, fires pinned above the narrative note.
export function composeBody(d: FireData, v: Verdict = computeVerdict(d)): string {
  const hasFire = activeFires(d).length > 0;
  return metricTiles(d) + (hasFire ? renderRadar(d) : '') + firesSection(d, v.tier) + narrative(d, v);
}
