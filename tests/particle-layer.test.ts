import { describe, expect, it } from 'vite-plus/test';
import { WindParticleLayer } from '../src/particle-layer';
import { decodeGrid } from '../src/grid';
import type { Grid } from '../src/types';

// A global 1° wind grid (360 × 181 cells, row 0 = 90N). The plan's 4×3 window
// cannot reach the antimeridian or the poles, which are exactly the cases
// these tests exist to pin.
const WIND = {
  field: 'wind-u',
  run: '2026-12-05T00Z',
  day: '2026-12-05',
  width: 360,
  height: 181,
  lonMin: -180,
  latMax: 90,
  step: 1,
  scale: 0.1,
  offset: 0,
  unit: 'm/s',
} as const;

const grid = (byte: number, offset = 0): Grid =>
  decodeGrid(Uint8Array.from(Array(360 * 181).fill(byte)), {
    ...WIND,
    offset,
  });

/** A uniform wind of `metresPerSecond`, encoded as one byte per m/s. */
const wind = (metresPerSecond: number): Grid => {
  const offset = metresPerSecond < 0 ? -400 : 0;
  const byte = metresPerSecond - offset;
  return decodeGrid(Uint8Array.from(Array(360 * 181).fill(byte)), {
    ...WIND,
    scale: 1,
    offset,
  });
};

describe('WindParticleLayer advection', () => {
  // Earth's equator: 111 320 m per degree. 600 m is 0.005390° of longitude.
  const layer = new WindParticleLayer({ u: grid(100), v: grid(0) });

  it('moves east when u is positive: 10 m/s for 60 s is 0.00622° at 30N', () => {
    const next = layer.advect(70, 30, 60);
    // 600 m / (111 320 m/deg × cos 30°) = 0.0062238°.
    expect(next[0]).toBeCloseTo(70.0062238, 5);
    expect(next[1]).toBeCloseTo(30, 9);
  });
  it('wraps the antimeridian instead of leaving the texture', () => {
    // 600 m at the equator is 0.005390°; 179.999 + that wraps past 180.
    const [lon] = layer.advect(179.999, 0, 60);
    expect(lon).toBeCloseTo(-179.99561, 4);
  });
  it('stops where the grid has no wind', () => {
    const empty = new WindParticleLayer({ u: grid(255), v: grid(0) });
    expect(empty.advect(70, 30, 60)).toEqual([70, 30]);
  });

  // A 200 m/s wind for 600 s is 1.08°: enough to cross the cap from 89.0.
  const north = new WindParticleLayer({ u: wind(0), v: wind(200) });
  const south = new WindParticleLayer({ u: wind(0), v: wind(-200) });

  it('clamps a 200 m/s north wind at exactly 89.5', () => {
    expect(north.advect(0, 89, 600)[1]).toBe(89.5);
  });
  it('clamps a 200 m/s south wind at exactly -89.5', () => {
    expect(south.advect(0, -89, 600)[1]).toBe(-89.5);
  });
  it('does not clamp a weak wind short of the cap', () => {
    // 10 m/s for 60 s is 0.005390° of latitude, well inside the 89.5 cap.
    const weak = new WindParticleLayer({ u: wind(0), v: wind(10) });
    const [, lat] = weak.advect(0, 88, 60);
    expect(lat).toBeCloseTo(88.00539, 5);
    expect(lat).toBeLessThan(89.5);
  });

  it('defaults to the spike`s 42k particles', () => {
    expect(layer.count).toBe(42_000);
  });
  it('animates unless told otherwise', () => {
    expect(layer.animated).toBe(true);
    expect(
      new WindParticleLayer({ u: grid(100), v: grid(0), animated: false })
        .animated,
    ).toBe(false);
  });
  it('is custom and keeps its id', () => {
    expect(layer.type).toBe('custom');
    expect(layer.id).toBe('maplibre-gl-weather-particles');
  });
});
