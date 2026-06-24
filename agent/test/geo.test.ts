import { describe, it, expect } from 'vitest';
import { haversineMiles, corridorWaypoints, minMilesToPath } from '../src/museums/geo';

describe('haversineMiles', () => {
  it('~0 for the same point', () => {
    expect(haversineMiles(33.4, -112.0, 33.4, -112.0)).toBeCloseTo(0, 5);
  });
  it('Phoenix -> Tucson is ~110 mi', () => {
    const d = haversineMiles(33.4484, -112.0740, 32.2226, -110.9747);
    expect(d).toBeGreaterThan(95); expect(d).toBeLessThan(125);
  });
});

describe('corridorWaypoints + minMilesToPath', () => {
  it('a point ON the line has ~0 min distance', () => {
    const wp = corridorWaypoints({ lat: 33, lon: -112 }, { lat: 32, lon: -111 }, 20);
    expect(minMilesToPath(32.5, -111.5, wp)).toBeLessThan(20);
  });
  it('a far-off point exceeds the corridor', () => {
    const wp = corridorWaypoints({ lat: 33, lon: -112 }, { lat: 32, lon: -111 }, 20);
    expect(minMilesToPath(40, -100, wp)).toBeGreaterThan(50);
  });
});
