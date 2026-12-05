// 1440×721 is too big for a unit fixture; use a 4×3 window and state the
// mapping explicitly. The values come from a GFS T2m read-back in the design
// spike: T2m at (70E, 30N) f003 = 12.35 °C, f006 = 16.47 °C. Quantising 12.3 °C
// with scale 0.1 needs a byte of 123 + 3 = 243 at offset -12, which keeps the
// whole window in the 8-bit range the format actually stores (a byte cannot
// hold 323; `Uint8Array` would wrap it to 67 and read -13.3 °C).
export const META = {
  field: 'tmax',
  run: '2026-12-05T00Z',
  day: '2026-12-05',
  width: 4,
  height: 3,
  lonMin: 68,
  latMax: 32,
  step: 1,
  scale: 0.1,
  offset: -12,
  unit: '°C',
} as const;

// row 0 = lat 32, row 1 = lat 31, row 2 = lat 30; col 0 = lon 68 … col 3 = lon 71.
// (70E, 30N) is col 2, row 2 → byte 243 → -12 + 243 × 0.1 = 12.3 °C.
// (71E, 30N) is byte 255 → no data.
export const BYTES: Uint8Array = Uint8Array.from([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 243, 255,
]);
