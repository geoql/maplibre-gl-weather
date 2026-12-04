import { describe, expect, it } from 'vite-plus/test';
import { decodeGrid } from '../src/grid';
import { BYTES, META } from './fixtures/grid-t2m';

describe('decodeGrid', () => {
  const grid = decodeGrid(BYTES, META);
  it('reads (70E, 30N) as the quantised 12.3 °C, row-major from the north', () => {
    expect(grid.valueAt(70, 30)).toBeCloseTo(12.3, 6);
  });
  it('reads the north-west cell first, not the south-west', () => {
    const first = decodeGrid(
      Uint8Array.from([200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      META,
    );
    // -12 + 200 × 0.1 = 8 °C in the north-west cell.
    expect(first.valueAt(68, 32)).toBeCloseTo(8, 6);
    // The same column one row south still holds byte 0 → -12 °C, so row 0 is
    // the northern edge and the 200 came from the north-west cell.
    expect(first.valueAt(68, 30)).toBeCloseTo(-12, 6);
  });
  it('a 255 cell is no-data, not the warmest cell', () => {
    expect(grid.valueAt(71, 30)).toBeNull();
  });
  it('outside the grid is null, never a clamped edge value', () => {
    expect(grid.valueAt(0, 0)).toBeNull();
    expect(grid.valueAt(70, 40)).toBeNull();
  });
  it('wraps longitude 180 to the first column instead of reporting no data', () => {
    // A global grid: column 0 starts at -180, so 180 is the same meridian.
    const bytes = new Uint8Array(360 * 3);
    bytes[0] = 7;
    const global = decodeGrid(bytes, { ...META, width: 360, lonMin: -180 });
    expect(global.valueAt(-180, 32)).toBeCloseTo(-12 + 0.7, 6);
    expect(global.valueAt(180, 32)).toBeCloseTo(-12 + 0.7, 6);
  });
  it('rejects a byte count that is not width × height', () => {
    expect(() => decodeGrid(BYTES.subarray(1), META)).toThrow(
      /expected 12 bytes, got 11/,
    );
  });
  it('decodes a production-size 1440×721 grid, row-major from the north', () => {
    const meta = {
      ...META,
      width: 1440,
      height: 721,
      lonMin: -180,
      latMax: 90,
      step: 0.25,
    };
    const bytes = new Uint8Array(1440 * 721);
    bytes[0] = 123; // north-west corner: (-180, 90)
    bytes[720 * 1440 + 1] = 45; // south edge, second column: (-179.75, -90)
    const real = decodeGrid(bytes, meta);
    expect(real.valueAt(-180, 90)).toBeCloseTo(-12 + 123 * 0.1, 6);
    expect(real.valueAt(-179.75, -90)).toBeCloseTo(-12 + 45 * 0.1, 6);
    // 180 is the wrapped first column of the last row.
    expect(real.valueAt(180, 90)).toBeCloseTo(-12 + 123 * 0.1, 6);
  });
});
