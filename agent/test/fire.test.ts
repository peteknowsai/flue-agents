import { describe, it, expect } from 'vitest';
import { compass, bearingTo, aqiCategory, fetchFiresNear, type FireData, type FireRow } from '../src/fire/sources';
import { computeVerdict, isRedFlag, composeBody } from '../src/fire/compose';
import { renderRadar } from '../src/fire/radar';
import { fetchNews, newsQuery, renderNewsBlock } from '../src/fire/news';
import { renderPage } from '../src/fire/shell';
import { isQuietHour, canTrigger, localHour } from '../src/fire/brain';

function fire(over: Partial<FireRow>): FireRow {
  return { name: 'Bucktail Fire', miles: 10, bearing: 'SW', bearingDeg: 225, place: 'Marble', lat: 0, lon: 0, acres: 900, contained: 20, discovered: '2026-06-24', ...over };
}

describe('geo helpers', () => {
  it('compass maps degrees to 16-point', () => {
    expect(compass(0)).toBe('N');
    expect(compass(90)).toBe('E');
    expect(compass(225)).toBe('SW');
    expect(compass(360)).toBe('N');
  });
  it('bearingTo points the right way', () => {
    expect(bearingTo(38.87, -107.59, 39.87, -107.59)).toBe('N'); // due north
    expect(bearingTo(38.87, -107.59, 38.87, -106.59)).toBe('E'); // due east
  });
  it('aqiCategory bands', () => {
    expect(aqiCategory(30)).toBe('Good');
    expect(aqiCategory(75)).toBe('Moderate');
    expect(aqiCategory(250)).toBe('Very unhealthy');
    expect(aqiCategory(null)).toBe('Unknown');
  });
});

describe('fetchFiresNear', () => {
  const fakeFetch = (async () => ({
    ok: true,
    json: async () => ({
      features: [
        { attributes: { IncidentName: 'Bucktail', IncidentSize: 1240, PercentContained: 35, FireDiscoveryDateTime: Date.parse('2026-06-24') }, geometry: { x: -107.8, y: 38.7 } },
        { attributes: { IncidentName: 'Faraway', IncidentSize: 5, PercentContained: 0, FireDiscoveryDateTime: null }, geometry: { x: -120, y: 30 } },
      ],
    }),
  })) as unknown as typeof fetch;

  it('filters beyond radius, sorts nearest first, normalizes names', async () => {
    const { fires, error } = await fetchFiresNear(38.87, -107.59, 50, fakeFetch);
    expect(error).toBeUndefined();
    expect(fires.length).toBe(1); // the Utah one is filtered out by distance
    expect(fires[0].name).toBe('Bucktail Fire');
    expect(fires[0].acres).toBe(1240);
    expect(fires[0].discovered).toBe('2026-06-24');
    expect(fires[0].miles).toBeGreaterThan(0);
  });

  it('fails soft on a bad upstream', async () => {
    const bad = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch;
    const { fires, error } = await fetchFiresNear(38.87, -107.59, 50, bad);
    expect(fires).toEqual([]);
    expect(error).toContain('500');
  });
});

function data(over: Partial<FireData>): FireData {
  return { lat: 38.87, lon: -107.59, fires: [], air: { aqi: 30, pm25: 2, category: 'Good' }, weather: { tempF: 70, humidity: 40, windMph: 5, gustMph: 8, windDir: 'W', windDegFrom: 270 }, errors: [], ...over };
}

describe('computeVerdict tiers', () => {
  it('clear when nothing is wrong', () => {
    expect(computeVerdict(data({})).tier).toBe('clear');
  });
  it('elevated on red-flag weather with no nearby fire', () => {
    const v = computeVerdict(data({ air: { aqi: 56, pm25: 3, category: 'Moderate' }, weather: { tempF: 85, humidity: 9, windMph: 31, gustMph: 43, windDir: 'WSW', windDegFrom: 244 } }));
    expect(v.tier).toBe('elevated');
    expect(v.headline.toLowerCase()).toContain('primed');
  });
  it('alert when a fire is within 25 mi, and headline says where', () => {
    const v = computeVerdict(data({ fires: [fire({ miles: 10, place: 'Marble' })] }));
    expect(v.tier).toBe('alert');
    expect(v.headline).toContain('Bucktail');
    expect(v.headline).toContain('Marble'); // says WHERE, not just how far
  });
  it('alert when air is hazardous', () => {
    expect(computeVerdict(data({ air: { aqi: 250, pm25: 200, category: 'Very unhealthy' } })).tier).toBe('alert');
  });
  it('isRedFlag needs low RH and wind', () => {
    expect(isRedFlag(data({ weather: { tempF: 85, humidity: 9, windMph: 31, gustMph: 43, windDir: 'WSW', windDegFrom: 244 } }))).toBe(true);
    expect(isRedFlag(data({ weather: { tempF: 70, humidity: 40, windMph: 31, gustMph: 43, windDir: 'WSW', windDegFrom: 244 } }))).toBe(false);
  });
});

describe('composeBody', () => {
  it('uses the calm green check only when tier is clear', () => {
    const clear = composeBody(data({}));
    expect(clear).toContain('class="pair"');
    expect(clear).toContain('icon-ok');
    const elevated = composeBody(data({ weather: { tempF: 85, humidity: 9, windMph: 31, gustMph: 43, windDir: 'WSW', windDegFrom: 244 } }));
    expect(elevated).toContain('icon-neutral');
    expect(elevated).not.toContain('icon-ok');
  });
  it('escapes fire names', () => {
    const body = composeBody(data({ fires: [fire({ name: '<script>x</script> Fire', miles: 5, bearing: 'N', contained: 0, discovered: null })] }));
    expect(body).not.toContain('<script>x');
    expect(body).toContain('&lt;script&gt;');
  });
  it('shows the radar when there is a fire, omits it on a clear day', () => {
    expect(composeBody(data({ fires: [fire({ miles: 12 })] }))).toContain('class="radar"');
    expect(composeBody(data({}))).not.toContain('class="radar"');
  });
});

describe('renderRadar', () => {
  const d = (over: Partial<FireData>): FireData => ({ lat: 38.87, lon: -107.59, fires: [], air: null, weather: { tempF: 80, humidity: 20, windMph: 20, gustMph: 30, windDir: 'WSW', windDegFrom: 244 }, errors: [], ...over });
  it('plots a fire dot with its place label and draws a wind arrow', () => {
    const svg = renderRadar(d({ fires: [fire({ miles: 30, bearingDeg: 315, place: 'Marble' })] }));
    expect(svg).toContain('<svg');
    expect(svg).toContain('Marble'); // the place is on the radar, not just a dot
    expect(svg).toContain('polygon'); // wind arrowhead
    expect(svg).toContain('near Marble'); // caption names where
    expect(svg).toContain('#34d399'); // "you" is green, distinct from the ember/red fires
  });
  it('escapes place/name in labels', () => {
    const svg = renderRadar(d({ fires: [fire({ name: '<x> Fire', place: '<y>', miles: 20 })] }));
    expect(svg).not.toContain('<x>');
    expect(svg).toContain('&lt;x&gt;');
  });
});

describe('fetchNews (Google News RSS)', () => {
  const rss =
    `<rss><channel>` +
    `<item><title>Bucktail Fire grows overnight - The Coloradoan</title><link>https://news.google.com/a</link><pubDate>Sun, 28 Jun 2026 18:00:00 GMT</pubDate><source url="x">The Coloradoan</source></item>` +
    `<item><title>Old smoke story - KKTV</title><link>https://news.google.com/b</link><pubDate>Mon, 01 Jun 2026 00:00:00 GMT</pubDate><source url="x">KKTV</source></item>` +
    `</channel></rss>`;
  const fakeFetch = (async () => ({ ok: true, text: async () => rss })) as unknown as typeof fetch;
  it('parses recent items, strips the " - Source" suffix, drops >3-day-old', async () => {
    const { items } = await fetchNews('paonia fire', fakeFetch, Date.parse('2026-06-28T20:00:00Z'));
    expect(items.length).toBe(1); // the June 1 item is filtered out
    expect(items[0].title).toBe('Bucktail Fire grows overnight');
    expect(items[0].source).toBe('The Coloradoan');
    expect(items[0].ageHours).toBe(2);
  });
  it('builds a region-level Bing query, expanding the state code', () => {
    expect(newsQuery('Paonia, CO')).toBe('Colorado wildfire evacuation'); // "CO" -> "Colorado", region-level
    expect(newsQuery('Bend, OR')).toBe('Oregon wildfire evacuation');
  });
  it('renderNewsBlock builds an escaped, linked block (empty string when no items)', () => {
    expect(renderNewsBlock([])).toBe('');
    const html = renderNewsBlock([{ title: 'Fire & smoke', source: 'KKTV', ageHours: 4, link: 'https://x/a' }]);
    expect(html).toContain('class="news"');
    expect(html).toContain('href="https://x/a"');
    expect(html).toContain('Fire &amp; smoke'); // escaped
    expect(html).toContain('KKTV · 4h ago');
  });
});

describe('scheduling rules', () => {
  // America/Denver in late June is MDT (UTC-6).
  it('localHour converts to the watcher local time', () => {
    expect(localHour('America/Denver', new Date('2026-06-28T20:00:00Z'))).toBe(14); // 2pm
    expect(localHour('America/Denver', new Date('2026-06-28T04:00:00Z'))).toBe(22); // 10pm
  });
  it('isQuietHour blocks 10pm-8am local, allows the day', () => {
    expect(isQuietHour('America/Denver', new Date('2026-06-28T04:00:00Z'))).toBe(true); // 10pm
    expect(isQuietHour('America/Denver', new Date('2026-06-28T13:00:00Z'))).toBe(true); // 7am
    expect(isQuietHour('America/Denver', new Date('2026-06-28T14:00:00Z'))).toBe(false); // 8am — awake
    expect(isQuietHour('America/Denver', new Date('2026-06-28T20:00:00Z'))).toBe(false); // 2pm
  });
  it('canTrigger enforces at most one manual refresh per hour', () => {
    const now = new Date('2026-06-28T20:00:00Z');
    expect(canTrigger(null, now)).toBe(true);
    expect(canTrigger('2026-06-28T19:50:00Z', now)).toBe(false); // 10 min ago
    expect(canTrigger('2026-06-28T18:30:00Z', now)).toBe(true); // 90 min ago
  });
});

describe('renderPage shell', () => {
  const base = { placeLabel: 'Paonia, CO', title: 'Paonia fire watch', builtAtISO: '2026-06-28T20:00:00Z', summary: 's', body: '<div class="pair"></div>', waLink: 'https://wa.me/15555550123' } as const;
  it('carries the tier onto the body and links WhatsApp', () => {
    const html = renderPage({ ...base, tier: 'alert', headline: 'A fire is close' });
    expect(html).toContain('data-tier="alert"');
    expect(html).toContain('https://wa.me/15555550123');
    expect(html).toContain('Date.now()'); // freshness guard present
  });
  it('escapes the headline (no markup injection)', () => {
    const html = renderPage({ ...base, tier: 'clear', headline: '<img src=x onerror=alert(1)>' });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });
  it('stamps "Updated" in the watcher local time, not UTC', () => {
    // 2026-06-29T00:16Z is 6:16 PM Jun 28 in Denver (MDT = UTC-6).
    const html = renderPage({ ...base, tier: 'clear', headline: 'x', builtAtISO: '2026-06-29T00:16:00Z', tz: 'America/Denver' });
    expect(html).toContain('6:16');
    expect(html).toContain('Jun 28');
  });
});
