import { describe, expect, it } from 'vite-plus/test';
import { WindParticleLayer } from '../src/particle-layer';
import { decodeGrid } from '../src/grid';

// A global 1° wind grid (360 × 181 cells, row 0 = 90N), uniform over the whole
// world, scale 0.1. offset 0 makes a byte 0…254 read 0…25.4 m/s; offset -20
// makes it -20…+5.4 m/s. The plan's 4×3 window cannot reach the antimeridian
// or the poles, which are exactly the cases these tests exist to pin.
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

const grid = (byte: number, offset = 0) =>
  decodeGrid(Uint8Array.from(Array(360 * 181).fill(byte)), {
    ...WIND,
    offset,
  });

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
  it('clamps a northward wind at the pole instead of crossing it', () => {
    const north = new WindParticleLayer({ u: grid(0), v: grid(100) });
    expect(north.advect(0, 89.99, 60)[1]).toBeLessThanOrEqual(89.5);
  });
  it('clamps a southward wind at the pole', () => {
    const south = new WindParticleLayer({ u: grid(0), v: grid(100, -20) });
    expect(south.advect(0, -89.99, 60)[1]).toBeGreaterThanOrEqual(-89.5);
  });
  it('stops where the grid has no wind', () => {
    const empty = new WindParticleLayer({ u: grid(255), v: grid(0) });
    expect(empty.advect(70, 30, 60)).toEqual([70, 30]);
  });
  it('defaults to the spike`s 42k particles', () => {
    expect(layer.count).toBe(42_000);
  });
  it('is custom and keeps its id', () => {
    expect(layer.type).toBe('custom');
    expect(layer.id).toBe('maplibre-gl-weather-particles');
  });
});
