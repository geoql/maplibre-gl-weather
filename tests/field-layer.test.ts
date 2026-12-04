import { describe, expect, it } from 'vite-plus/test';
import { WeatherFieldLayer } from '../src/field-layer';
import { decodeGrid } from '../src/grid';
import { BYTES, META } from './fixtures/grid-t2m';

const grid = decodeGrid(BYTES, META);
const PALETTE = ['#000000', '#ffffff'];

// A second frame on the same grid with offset 20: byte 87 → 20 + 8.7 = 28.7 °C.
const other = decodeGrid(
  Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 87, 255]),
  { ...META, offset: 20 },
);

describe('WeatherFieldLayer', () => {
  it('answers hover from the frame on screen, not the blend', () => {
    const layer = new WeatherFieldLayer({ frames: [grid], palette: PALETTE });
    expect(layer.valueAt(70, 30)).toBeCloseTo(12.3, 6);
    expect(layer.valueAt(71, 30)).toBeNull();
  });
  it('answers from frames[0] at mix 0 and frames[1] at mix 1', () => {
    const layer = new WeatherFieldLayer({
      frames: [grid, other],
      mix: 0,
      palette: PALETTE,
    });
    expect(layer.valueAt(70, 30)).toBeCloseTo(12.3, 6);
    layer.setFrames([grid, other], 1);
    expect(layer.valueAt(70, 30)).toBeCloseTo(28.7, 6);
  });

  // The shader blends continuously (`mix(a, b, u_mix)`), so the readout must
  // too: a step at 0.5 would report the wrong hour across half the loop.
  const a = 12.3;
  const b = 28.7;
  for (const mix of [0.25, 0.75]) {
    it(`interpolates the hover value at mix ${mix}`, () => {
      const layer = new WeatherFieldLayer({
        frames: [grid, other],
        mix,
        palette: PALETTE,
      });
      expect(layer.valueAt(70, 30)).toBeCloseTo(a + (b - a) * mix, 6);
    });
  }

  it('falls back to the frame that has data instead of blending with nothing', () => {
    const blank = decodeGrid(Uint8Array.from(Array(12).fill(255)), META);
    const layer = new WeatherFieldLayer({
      frames: [blank, other],
      mix: 0.5,
      palette: PALETTE,
    });
    expect(layer.valueAt(70, 30)).toBeCloseTo(28.7, 6);
    expect(layer.valueAt(71, 30)).toBeNull();
  });

  it('has no value before any frame is set', () => {
    expect(
      new WeatherFieldLayer({ frames: [], palette: [] }).valueAt(70, 30),
    ).toBeNull();
  });
  it('is custom and keeps its id', () => {
    const layer = new WeatherFieldLayer({
      frames: [],
      palette: [],
      id: 'rain',
    });
    expect(layer.type).toBe('custom');
    expect(layer.id).toBe('rain');
  });
  it('refuses two frames on different grids', () => {
    const shifted = decodeGrid(BYTES, { ...META, lonMin: 60 });
    expect(
      () =>
        new WeatherFieldLayer({ frames: [grid, shifted], palette: PALETTE }),
    ).toThrow(/share one grid/);
    const layer = new WeatherFieldLayer({ frames: [grid], palette: PALETTE });
    expect(() => layer.setFrames([grid, shifted])).toThrow(/share one grid/);
  });
});
