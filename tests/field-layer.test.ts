import { describe, expect, it } from 'vite-plus/test';
import { WeatherFieldLayer } from '../src/field-layer';
import { decodeGrid } from '../src/grid';
import { BYTES, META } from './fixtures/grid-t2m';

const grid = decodeGrid(BYTES, META);

describe('WeatherFieldLayer', () => {
  it('answers hover from the frame on screen, not the blend', () => {
    const layer = new WeatherFieldLayer({
      frames: [grid],
      palette: ['#000000', '#ffffff'],
    });
    expect(layer.valueAt(70, 30)).toBeCloseTo(12.3, 6);
    expect(layer.valueAt(71, 30)).toBeNull();
  });
  it('answers from frames[0] at mix 0 and frames[1] at mix 1', () => {
    // A second frame on the same grid with offset 20: byte 87 → 20 + 8.7 = 28.7 °C.
    const other = decodeGrid(
      Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 87, 255]),
      { ...META, offset: 20 },
    );
    const layer = new WeatherFieldLayer({
      frames: [grid, other],
      mix: 0,
      palette: ['#000', '#fff'],
    });
    expect(layer.valueAt(70, 30)).toBeCloseTo(12.3, 6);
    layer.setFrames([grid, other], 1);
    expect(layer.valueAt(70, 30)).toBeCloseTo(28.7, 6);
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
});
