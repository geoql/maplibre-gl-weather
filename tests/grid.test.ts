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
  it('rejects a byte count that is not width × height', () => {
    expect(() => decodeGrid(BYTES.subarray(1), META)).toThrow(
      /expected 12 bytes, got 11/,
    );
  });
});
