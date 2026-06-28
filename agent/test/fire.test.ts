import { describe, it, expect } from 'vitest';
import { compass, bearingTo, aqiCategory, fetchFiresNear, type FireData } from '../src/fire/sources';
import { computeVerdict, isRedFlag, composeBody } from '../src/fire/compose';
import { renderPage } from '../src/fire/shell';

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
  return { lat: 38.87, lon: -107.59, fires: [], air: { aqi: 30, pm25: 2, category: 'Good' }, weather: { tempF: 70, humidity: 40, windMph: 5, gustMph: 8, windDir: 'W' }, errors: [], ...over };
}

describe('computeVerdict tiers', () => {
  it('clear when nothing is wrong', () => {
    expect(computeVerdict(data({})).tier).toBe('clear');
  });
  it('elevated on red-flag weather with no nearby fire', () => {
    const v = computeVerdict(data({ air: { aqi: 56, pm25: 3, category: 'Moderate' }, weather: { tempF: 85, humidity: 9, windMph: 31, gustMph: 43, windDir: 'WSW' } }));
    expect(v.tier).toBe('elevated');
    expect(v.headline.toLowerCase()).toContain('primed');
  });
  it('alert when a fire is within 25 mi', () => {
    const v = computeVerdict(data({ fires: [{ name: 'Bucktail Fire', miles: 10, bearing: 'SW', acres: 900, contained: 20, discovered: '2026-06-24' }] }));
    expect(v.tier).toBe('alert');
    expect(v.headline).toContain('Bucktail');
  });
  it('alert when air is hazardous', () => {
    expect(computeVerdict(data({ air: { aqi: 250, pm25: 200, category: 'Very unhealthy' } })).tier).toBe('alert');
  });
  it('isRedFlag needs low RH and wind', () => {
    expect(isRedFlag(data({ weather: { tempF: 85, humidity: 9, windMph: 31, gustMph: 43, windDir: 'WSW' } }))).toBe(true);
    expect(isRedFlag(data({ weather: { tempF: 70, humidity: 40, windMph: 31, gustMph: 43, windDir: 'WSW' } }))).toBe(false);
  });
});

describe('composeBody', () => {
  it('uses the calm green check only when tier is clear', () => {
    const clear = composeBody(data({}));
    expect(clear).toContain('class="pair"');
    expect(clear).toContain('icon-ok');
    const elevated = composeBody(data({ weather: { tempF: 85, humidity: 9, windMph: 31, gustMph: 43, windDir: 'WSW' } }));
    expect(elevated).toContain('icon-neutral');
    expect(elevated).not.toContain('icon-ok');
  });
  it('escapes fire names', () => {
    const body = composeBody(data({ fires: [{ name: '<script>x</script> Fire', miles: 5, bearing: 'N', acres: 1, contained: 0, discovered: null }] }));
    expect(body).not.toContain('<script>x');
    expect(body).toContain('&lt;script&gt;');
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
});
