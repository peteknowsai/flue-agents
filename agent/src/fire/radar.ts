// A schematic "radar" of the threat around you: you at center, distance rings at 10/25/50 mi, each
// active fire plotted by its real bearing + distance AND labelled with the town it's near, plus an
// arrow showing where the wind is pushing. Pure server-rendered inline SVG — keyless, no JS, no
// tiles. The point isn't a pretty map; it's answering "which way, how far, and near where."
import type { FireData } from './sources';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const CX = 160;
const CY = 150;
const MAX_R = 120; // pixels at 50 mi
const MAX_MI = 50;
const RINGS = [10, 25, 50];

// degrees from north -> unit vector on screen (north = up, east = right)
function unit(deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [Math.sin(a), -Math.cos(a)];
}
const px = (mi: number) => (Math.min(mi, MAX_MI) / MAX_MI) * MAX_R;

export function renderRadar(d: FireData): string {
  const fires = d.fires.filter((f) => (f.contained ?? 0) < 100 && f.miles <= MAX_MI).slice(0, 8);

  const rings = RINGS.map((mi) => {
    const r = px(mi);
    return (
      `<circle cx="${CX}" cy="${CY}" r="${r}" fill="none" stroke="#2a323d" stroke-width="1"/>` +
      `<text x="${CX + 3}" y="${(CY - r + 12).toFixed(0)}" fill="#6b7480" font-size="10">${mi}</text>`
    );
  }).join('');

  const axes =
    `<line x1="${CX}" y1="${CY - MAX_R}" x2="${CX}" y2="${CY + MAX_R}" stroke="#1e2530"/>` +
    `<line x1="${CX - MAX_R}" y1="${CY}" x2="${CX + MAX_R}" y2="${CY}" stroke="#1e2530"/>` +
    `<text x="${CX}" y="${CY - MAX_R - 6}" fill="#c9d1dc" font-size="11" font-weight="700" text-anchor="middle">N</text>`;

  // wind arrow: wind blows FROM windDegFrom, so it pushes toward +180°
  let wind = '';
  const w = d.weather;
  if (w && w.windDegFrom != null && (w.windMph ?? 0) > 1) {
    const [dx, dy] = unit((w.windDegFrom + 180) % 360);
    const len = Math.min(MAX_R, 34 + (w.windMph ?? 0) * 2);
    const tipx = CX + dx * len, tipy = CY + dy * len;
    const bx = CX + dx * (len - 12), by = CY + dy * (len - 12);
    const px2 = -dy, py2 = dx; // perpendicular
    const hw = 6;
    wind =
      `<line x1="${CX}" y1="${CY}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="#6ea8fe" stroke-width="2.5" stroke-linecap="round"/>` +
      `<polygon points="${tipx.toFixed(1)},${tipy.toFixed(1)} ${(bx + px2 * hw).toFixed(1)},${(by + py2 * hw).toFixed(1)} ${(bx - px2 * hw).toFixed(1)},${(by - py2 * hw).toFixed(1)}" fill="#6ea8fe"/>`;
  }

  const dots = fires
    .map((f, i) => {
      const [dx, dy] = unit(f.bearingDeg);
      const r = px(f.miles);
      const x = CX + dx * r, y = CY + dy * r;
      const near = f.miles <= 25;
      const color = near ? '#fb6a5d' : '#ff7a45';
      // label the nearest two; anchor the label inward so it doesn't run off the edge
      const labelTxt = f.place ? `${f.name.replace(/\s+Fire$/, '')} · ${f.place}` : f.name.replace(/\s+Fire$/, '');
      const anchor = x > CX + 30 ? 'end' : 'start';
      const lx = anchor === 'end' ? x - 9 : x + 9;
      const label =
        i < 2
          ? `<text x="${lx.toFixed(1)}" y="${(y + 3.5).toFixed(1)}" fill="#dbe2ec" font-size="10.5" font-weight="600" text-anchor="${anchor}">${esc(labelTxt)}</text>`
          : '';
      return (
        `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${near ? 6 : 5}" fill="${color}">` +
        (near ? '<animate attributeName="opacity" values="1;0.45;1" dur="1.6s" repeatCount="indefinite"/>' : '') +
        `</circle>${label}`
      );
    })
    .join('');

  // "you" is GREEN — never the ember/red the fires use — so you read as distinct from a threat.
  const you =
    `<circle cx="${CX}" cy="${CY}" r="11" fill="none" stroke="#34d399" stroke-width="1" opacity="0.45"/>` +
    `<circle cx="${CX}" cy="${CY}" r="4.5" fill="#34d399"/>` +
    `<text x="${CX}" y="${CY + 24}" fill="#8b94a3" font-size="10" text-anchor="middle">you</text>`;

  const nearest = fires[0];
  const cap = nearest
    ? `Nearest: ${esc(nearest.name)} — ${Math.round(nearest.miles)} mi ${nearest.bearing}${nearest.place ? `, near ${esc(nearest.place)}` : ''}`
    : 'Nothing active within 50 miles';

  return (
    `<div class="radar"><svg viewBox="0 0 320 300" role="img" aria-label="${esc(cap)}" width="100%" preserveAspectRatio="xMidYMid meet" font-family="-apple-system,BlinkMacSystemFont,sans-serif">` +
    `<rect width="320" height="300" fill="transparent"/>` +
    axes + rings + wind + dots + you +
    `</svg><div class="radar-cap">${esc(cap)}${w?.windDir ? ` · wind from ${esc(w.windDir)}` : ''}</div></div>`
  );
}
