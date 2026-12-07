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

  // A 200 m/s wind for 600 s is 1.08°: enough to cross the cap from 84.0. The
  // cap is ±85, the last parallel the 10 m wind grid covers, and it is the same
  // bound the update shader clamps to.
  const north = new WindParticleLayer({ u: wind(0), v: wind(200) });
  const south = new WindParticleLayer({ u: wind(0), v: wind(-200) });

  it('clamps a 200 m/s north wind at the grid`s last parallel, 85', () => {
    expect(north.advect(0, 84, 600)[1]).toBe(85);
  });
  it('clamps a 200 m/s south wind at the grid`s last parallel, -85', () => {
    expect(south.advect(0, -84, 600)[1]).toBe(-85);
  });
  it('does not clamp a weak wind short of the cap', () => {
    // 10 m/s for 60 s is 0.005390° of latitude, well inside the 85 cap.
    const weak = new WindParticleLayer({ u: wind(0), v: wind(10) });
    const [, lat] = weak.advect(0, 83, 60);
    expect(lat).toBeCloseTo(83.00539, 5);
    expect(lat).toBeLessThan(85);
  });

  it('derives the particle count from the window, one per 320 px²', () => {
    // The count is what keeps density equal on a phone and a desktop, so stub
    // the window rather than reading the code's own constants.
    const globals = globalThis as unknown as { window?: unknown };
    const had = 'window' in globals;
    const previous = globals.window;
    globals.window = { innerWidth: 1440, innerHeight: 900 };
    try {
      const sized = new WindParticleLayer({ u: grid(100), v: grid(0) });
      expect(sized.count).toBe(Math.round((1440 * 900) / 320));
    } finally {
      if (had) globals.window = previous;
      else delete globals.window;
    }
    // A tiny window still draws something.
    expect(layer.count).toBeGreaterThanOrEqual(800);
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

describe('WindParticleLayer opacity', () => {
  const layer = (): WindParticleLayer =>
    new WindParticleLayer({ id: 'wind', u: wind(5), v: wind(0) });

  it('starts fully opaque', () => {
    expect(layer().getOpacity()).toBe(1);
  });

  it('takes a new opacity at run time, clamped to 0..1', () => {
    const particles = layer();
    particles.setOpacity(0.4);
    expect(particles.getOpacity()).toBe(0.4);
    particles.setOpacity(1.7);
    expect(particles.getOpacity()).toBe(1);
    particles.setOpacity(-2);
    expect(particles.getOpacity()).toBe(0);
  });

  it('repaints the map it is on when the opacity changes', () => {
    const particles = layer();
    let repaints = 0;
    const map = { triggerRepaint: () => (repaints += 1) };
    Object.assign(particles, { map });
    particles.setOpacity(0.5);
    expect(repaints).toBe(1);
  });
});
