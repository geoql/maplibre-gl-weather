import type { Grid, GridMeta } from './types';

/** A quantised cell with this byte has no data. */
const NO_DATA = 255;

/**
 * Wrap a quantised grid's bytes in a {@link Grid}.
 *
 * The bytes are held, never copied. Index `row * width + col` with `row 0` at
 * `latMax` (north) and `col 0` at `lonMin`; a cell's value is
 * `offset + byte * scale`, and byte `255` is no data.
 *
 * @param bytes - `width × height` quantised cells, row-major from the north.
 * @param meta - Where the grid sits on the earth and how a byte becomes a value.
 * @throws When `bytes.length` is not `meta.width × meta.height`.
 */
export function decodeGrid(bytes: Uint8Array, meta: GridMeta): Grid {
  const expected = meta.width * meta.height;
  if (bytes.length !== expected) {
    throw new Error(`expected ${expected} bytes, got ${bytes.length}`);
  }
  if (!(meta.step > 0)) {
    throw new Error(`step must be positive, got ${meta.step}`);
  }

  const { width, height, lonMin, latMax, step, scale, offset } = meta;

  return {
    meta,
    bytes,
    valueAt(lon: number, lat: number): number | null {
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
      // Longitude 180 is the same meridian as -180; wrap it so a pointer on the
      // antimeridian reads the first column instead of reporting no data.
      const wrapped = lon === 180 ? -180 : lon;
      const col = Math.floor((wrapped - lonMin) / step);
      const row = Math.floor((latMax - lat) / step);
      if (col < 0 || col >= width || row < 0 || row >= height) return null;
      const byte = bytes[row * width + col];
      if (byte === undefined || byte === NO_DATA) return null;
      return offset + byte * scale;
    },
  };
}
