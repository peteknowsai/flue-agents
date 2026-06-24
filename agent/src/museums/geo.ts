const R_MILES = 3959;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineMiles(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon);
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return R_MILES * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

export interface Point { lat: number; lon: number; }

// Linear interpolation between two points -> n waypoints (approximate corridor centerline).
export function corridorWaypoints(from: Point, to: Point, n = 24): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push({ lat: from.lat + (to.lat - from.lat) * t, lon: from.lon + (to.lon - from.lon) * t });
  }
  return pts;
}

export function minMilesToPath(lat: number, lon: number, waypoints: Point[]): number {
  let min = Infinity;
  for (const w of waypoints) {
    const d = haversineMiles(lat, lon, w.lat, w.lon);
    if (d < min) min = d;
  }
  return min;
}
