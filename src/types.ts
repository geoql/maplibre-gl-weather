/**
 * The weather fields this package knows how to draw. The string is the value
 * of `GridMeta.field`, so a layer can label a readout without guessing.
 */
export type FieldName = 'rain' | 'tmax' | 'tmin' | 'wind-u' | 'wind-v';

/**
 * Everything a layer needs to place a quantised grid on the earth.
 *
 * The grid is equirectangular and row-major from the north: `row * width + col`
 * with `row 0` at `latMax`, `col 0` at `lonMin`. A cell's value is
 * `offset + byte * scale`; the byte `255` means no data.
 */
export interface GridMeta {
  readonly field: FieldName;
  /** Model run, e.g. `'2026-12-05T00Z'`. */
  readonly run: string;
  /** Forecast day, e.g. `'2026-12-05'`. */
  readonly day: string;
  readonly width: number;
  readonly height: number;
  readonly lonMin: number;
  readonly latMax: number;
  /** Cell size in degrees, e.g. `0.25`. */
  readonly step: number;
  /** `value = offset + byte * scale`. */
  readonly scale: number;
  readonly offset: number;
  /** Display unit, e.g. `'°C'` or `'mm'`. */
  readonly unit: string;
}

/** A decoded field: its placement, its bytes, and a point lookup. */
export interface Grid {
  readonly meta: GridMeta;
  /** The raw quantised cells, `width × height` bytes, row-major from the north. */
  readonly bytes: Uint8Array;
  /** The field's value at lon/lat, or null outside the grid or on a no-data cell. */
  valueAt(lon: number, lat: number): number | null;
}
