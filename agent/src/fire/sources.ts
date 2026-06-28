// Fire / smoke / weather data — all keyless, free, public HTTP JSON.
//   - Fires:   NIFC WFIGS "Incident Locations - Current" ArcGIS FeatureServer (named incidents).
//   - Air:     Open-Meteo Air-Quality API (US AQI + PM2.5).
//   - Weather: Open-Meteo Forecast API (wind/gusts/temp/RH -> fire-weather context).
// Pure fetch + math; no Cloudflare/Flue imports, so it runs in vitest and the `npm run render`
// node script unchanged. Every fetch fails SOFT (returns {error}) so a dead upstream degrades the
// informer to a "data may be stale" state instead of throwing the whole hourly render away.
import { haversineMiles } from '../museums/geo';

const NIFC =
  'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations_Current/FeatureServer/0/query';

export interface FireRow {
  name: string;
  miles: number;
  bearing: string; // 16-point compass, e.g. "SW"
  bearingDeg: number; // 0..360 from north, for the radar plot
  place: string | null; // nearest town/landmark, e.g. "Marble" — the thing that actually orients you
  lat: number;
  lon: number;
  acres: number | null;
  contained: number | null; // percent 0..100
  discovered: string | null; // ISO date (YYYY-MM-DD)
}
export interface AirQuality {
  aqi: number | null;
  pm25: number | null;
  category: string; // Good / Moderate / Unhealthy for Sensitive Groups / ...
}
export interface FireWeather {
  tempF: number | null;
  humidity: number | null; // %
  windMph: number | null;
  gustMph: number | null;
  windDir: string; // compass the wind blows FROM
  windDegFrom: number | null; // degrees the wind blows FROM, for the radar arrow
}
export interface FireData {
  lat: number;
  lon: number;
  fires: FireRow[];
  air: AirQuality | null;
  weather: FireWeather | null;
  errors: string[]; // non-empty => some upstream failed; informer should flag staleness
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export function compass(deg: number): string {
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

// Bearing FROM point A TO point B, in degrees from north (0..360).
export function bearingDegTo(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLon = toRad(bLon - aLon);
  const y = Math.sin(dLon) * Math.cos(toRad(bLat));
  const x = Math.cos(toRad(aLat)) * Math.sin(toRad(bLat)) - Math.sin(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.cos(dLon);
  return (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}
// ...as a 16-point compass label.
export function bearingTo(aLat: number, aLon: number, bLat: number, bLon: number): string {
  return compass(bearingDegTo(aLat, aLon, bLat, bLon));
}

export function aqiCategory(aqi: number | null): string {
  if (aqi == null) return 'Unknown';
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Moderate';
  if (aqi <= 150) return 'Unhealthy for sensitive groups';
  if (aqi <= 200) return 'Unhealthy';
  if (aqi <= 300) return 'Very unhealthy';
  return 'Hazardous';
}

interface NifcFeature {
  attributes: { IncidentName?: string; IncidentSize?: number; PercentContained?: number; FireDiscoveryDateTime?: number };
  geometry?: { x: number; y: number };
}

// Fetch active WILDFIRE incidents within `radiusMi` of (lat,lon), nearest first.
export async function fetchFiresNear(
  lat: number,
  lon: number,
  radiusMi = 50,
  f: typeof fetch = fetch,
): Promise<{ fires: FireRow[]; error?: string }> {
  const padLat = radiusMi / 69;
  const padLon = radiusMi / (69 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const envelope = [lon - padLon, lat - padLat, lon + padLon, lat + padLat].join(',');
  const qs = new URLSearchParams({
    where: "IncidentTypeCategory='WF'",
    geometry: envelope,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: 'IncidentName,IncidentSize,PercentContained,FireDiscoveryDateTime',
    returnGeometry: 'true',
    outSR: '4326',
    f: 'json',
  });
  try {
    const res = await f(`${NIFC}?${qs}`);
    if (!res.ok) return { fires: [], error: `nifc ${res.status}` };
    const body = (await res.json()) as { features?: NifcFeature[]; error?: unknown };
    if (!body.features) return { fires: [], error: 'nifc no features' };
    const fires = body.features
      .filter((ft) => ft.geometry)
      .map((ft) => {
        const a = ft.attributes;
        const g = ft.geometry!;
        const miles = haversineMiles(lat, lon, g.y, g.x);
        const bearingDeg = bearingDegTo(lat, lon, g.y, g.x);
        return {
          name: (a.IncidentName || 'Unnamed fire').replace(/\s+Fire$/i, '') + ' Fire',
          miles,
          bearing: compass(bearingDeg),
          bearingDeg,
          place: null as string | null, // filled by fetchFireData for the nearest few
          lat: g.y,
          lon: g.x,
          acres: a.IncidentSize ?? null,
          contained: a.PercentContained ?? null,
          discovered: a.FireDiscoveryDateTime ? new Date(a.FireDiscoveryDateTime).toISOString().slice(0, 10) : null,
        };
      })
      .filter((fr) => fr.miles <= radiusMi)
      .sort((x, y) => x.miles - y.miles);
    return { fires };
  } catch (e) {
    return { fires: [], error: 'nifc ' + (e instanceof Error ? e.message : String(e)) };
  }
}

export async function fetchAirQuality(
  lat: number,
  lon: number,
  f: typeof fetch = fetch,
): Promise<{ air: AirQuality | null; error?: string }> {
  const qs = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'us_aqi,pm2_5',
  });
  try {
    const res = await f(`https://air-quality-api.open-meteo.com/v1/air-quality?${qs}`);
    if (!res.ok) return { air: null, error: `air ${res.status}` };
    const b = (await res.json()) as { current?: { us_aqi?: number; pm2_5?: number } };
    const aqi = b.current?.us_aqi ?? null;
    return { air: { aqi, pm25: b.current?.pm2_5 ?? null, category: aqiCategory(aqi) } };
  } catch (e) {
    return { air: null, error: 'air ' + (e instanceof Error ? e.message : String(e)) };
  }
}

export async function fetchFireWeather(
  lat: number,
  lon: number,
  f: typeof fetch = fetch,
): Promise<{ weather: FireWeather | null; error?: string }> {
  const qs = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
  });
  try {
    const res = await f(`https://api.open-meteo.com/v1/forecast?${qs}`);
    if (!res.ok) return { weather: null, error: `wx ${res.status}` };
    const c = ((await res.json()) as { current?: Record<string, number> }).current;
    if (!c) return { weather: null, error: 'wx no current' };
    return {
      weather: {
        tempF: c.temperature_2m ?? null,
        humidity: c.relative_humidity_2m ?? null,
        windMph: c.wind_speed_10m ?? null,
        gustMph: c.wind_gusts_10m ?? null,
        windDir: c.wind_direction_10m != null ? compass(c.wind_direction_10m) : '',
        windDegFrom: c.wind_direction_10m ?? null,
      },
    };
  } catch (e) {
    return { weather: null, error: 'wx ' + (e instanceof Error ? e.message : String(e)) };
  }
}

// Nearest town/landmark to a point, via OSM Nominatim reverse geocoding (keyless). This is the
// detail that turns "30 mi NE" into "30 mi NE, up toward Marble" — the thing that orients a local.
// ponytail: Nominatim asks for <=1 req/s and a real UA. We geocode only the nearest few fires once
// an hour, so volume is trivial; if this ever fans out, add a KV cache keyed on rounded lat/lon.
export async function reverseGeocode(lat: number, lon: number, f: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await f(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&zoom=12`, {
      headers: { 'User-Agent': 'm4all-fire-agent/1.0 (wildfire watch)', Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const a = ((await res.json()) as { address?: Record<string, string> }).address ?? {};
    return a.town || a.village || a.hamlet || a.city || a.suburb || a.municipality || a.county || null;
  } catch {
    return null;
  }
}

// IANA timezone for a point (Open-Meteo, keyless) — used to set a watcher's quiet hours in its own
// local time. Soft-fails to null so the caller can default to America/Denver.
export async function fetchTimezone(lat: number, lon: number, f: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await f(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m&timezone=auto`);
    if (!res.ok) return null;
    const tz = ((await res.json()) as { timezone?: string }).timezone;
    return typeof tz === 'string' ? tz : null;
  } catch {
    return null;
  }
}

// One call: everything the informer needs for a point. Three upstreams concurrently, then label the
// nearest few fires with their nearest town so the page can say *where*, not just how far.
export async function fetchFireData(lat: number, lon: number, f: typeof fetch = fetch): Promise<FireData> {
  const [fr, aq, wx] = await Promise.all([
    fetchFiresNear(lat, lon, 50, f),
    fetchAirQuality(lat, lon, f),
    fetchFireWeather(lat, lon, f),
  ]);
  const active = fr.fires.filter((x) => (x.contained ?? 0) < 100).slice(0, 4);
  await Promise.all(active.map(async (x) => { x.place = await reverseGeocode(x.lat, x.lon, f); }));
  const errors = [fr.error, aq.error, wx.error].filter(Boolean) as string[];
  return { lat, lon, fires: fr.fires, air: aq.air, weather: wx.weather, errors };
}
