// ingest/src/normalize.ts
export interface MuseumRecord {
  id: number; name: string; rawAddress: string | null;
  street: string | null; city: string | null; county: string | null;
  state: string | null; zip: string | null; country: string | null;
  lat: number; lon: number;
  website: string | null; phone: string | null;
  sourceHash: string;
}

export interface RawFeature {
  geometry: { type: string; coordinates: [number, number] };
  properties: { id: string; name: string; address?: string; popup?: string };
}

const HREF_RE = /href=["'](https?:\/\/[^"']+)["']/i;
const URL_RE  = /https?:\/\/[^\s"'<>)]+/i;
const PHONE_RE = /(\(?\+?\d[\d().\-\t ]{6,}\d)/;

const trimUrl = (u: string) => u.replace(/[).,]+$/, "");

export function extractWebsite(popup: string): string | null {
  const href = popup.match(HREF_RE);
  if (href) return trimUrl(href[1]);
  const url = popup.match(URL_RE);
  return url ? trimUrl(url[0]) : null;
}

export function extractPhone(popup: string): string | null {
  const text = popup.replace(/<[^>]+>/g, " ");
  const m = text.match(PHONE_RE);
  return m ? m[1].trim() : null;
}

interface AddrParts {
  street: string|null; city: string|null; county: string|null;
  state: string|null; zip: string|null; country: string|null;
}

export function parseAddress(addr: string | undefined, name?: string): AddrParts {
  const empty: AddrParts = { street:null, city:null, county:null, state:null, zip:null, country:null };
  if (!addr) return empty;
  const parts = addr.split(",").map((s) => s.trim()).filter(Boolean);
  // Geocoded form: >= 6 parts, second-to-last is a postal code.
  if (parts.length >= 6 && /^\d{4,}$/.test(parts[parts.length - 2])) {
    const n = parts.length;
    // parts[0] is only a venue-name prefix when it matches the museum name;
    // otherwise the address leads with the street itself.
    const lead = name ? parts[0].toLowerCase().trim() : "";
    const nm = name?.toLowerCase().trim() ?? "";
    const dropName = !!name && (lead === nm || lead.startsWith(nm));
    return {
      country: parts[n - 1] || null,
      zip:     parts[n - 2] || null,
      state:   parts[n - 3] || null,
      county:  parts[n - 4] || null,
      city:    parts[n - 5] || null,
      street:  (dropName ? parts.slice(1, n - 5) : parts.slice(0, n - 5)).join(", ") || null,
    };
  }
  return { ...empty, street: addr };
}

export function normalizeFeature(f: RawFeature, hash: (s: string) => string): MuseumRecord {
  const p = f.properties;
  const [lon, lat] = f.geometry.coordinates;
  const popup = p.popup ?? "";
  const a = parseAddress(p.address, p.name);
  const base = {
    id: Number(p.id),
    name: p.name,
    rawAddress: p.address ?? null,
    ...a,
    lat, lon,
    website: extractWebsite(popup),
    phone: extractPhone(popup),
  };
  const sourceHash = hash(JSON.stringify(
    [base.name, base.rawAddress, lat, lon, base.website, base.phone]));
  return { ...base, sourceHash };
}
