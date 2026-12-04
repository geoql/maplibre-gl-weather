import { describe, expect, it } from 'vite-plus/test';
import { buildRamp, parseColor } from '../src/palette';

describe('palette', () => {
  it('parses short and long hex plus rgba()', () => {
    expect(parseColor('#000')).toEqual([0, 0, 0, 255]);
    expect(parseColor('#ffffff')).toEqual([255, 255, 255, 255]);
    expect(parseColor('#2aa7c9')).toEqual([42, 167, 201, 255]);
    expect(parseColor('rgba(255, 0, 0, 0.5)')).toEqual([255, 0, 0, 128]);
  });
  it('rejects a colour that is not hex or rgb()', () => {
    expect(() => parseColor('rebeccapurple')).toThrow(/hex or rgb/);
  });
  it('builds a 256-texel ramp from two stops, black to white', () => {
    const ramp = buildRamp(['#000000', '#ffffff']);
    expect(ramp.length).toBe(256 * 4);
    expect([...ramp.slice(0, 4)]).toEqual([0, 0, 0, 255]);
    expect([...ramp.slice(255 * 4)]).toEqual([255, 255, 255, 255]);
    // The midpoint is grey, not a copy of either end.
    const mid = ramp[128 * 4] ?? 0;
    expect(mid).toBeGreaterThan(120);
    expect(mid).toBeLessThan(136);
  });
  it('refuses an empty palette or more than 256 stops', () => {
    expect(() => buildRamp([])).toThrow(/1\.\.256/);
    expect(() => buildRamp(Array.from({ length: 257 }, () => '#000'))).toThrow(
      /1\.\.256/,
    );
  });
});
