import {
  decodeGrid,
  type FieldName,
  type Grid,
} from '@geoql/maplibre-gl-weather';

/**
 * Colour stops, cold → warm. The demo and the legend share this list so the
 * bar under the globe always matches the field.
 */
export const PALETTE: readonly string[] = [
  '#2b1c66',
  '#1f4fbf',
  '#2aa7c9',
  '#7fd1a3',
  '#f2e38b',
  '#f0a04b',
  '#dd5a3c',
  '#a81f3c',
];

const WIDTH = 360;
const HEIGHT = 181;
const STEP = 1;
const LON_MIN = -180;
const LAT_MAX = 90;
const RAD = Math.PI / 180;

const BASE = {
  run: '2026-12-05T00Z',
  day: '2026-12-05',
  width: WIDTH,
  height: HEIGHT,
  lonMin: LON_MIN,
  latMax: LAT_MAX,
  step: STEP,
} as const;

/**
 * Quantise a global 1° field into a grid.
 *
 * The sample data is synthetic — a smooth temperature belt plus a wave — so
 * the demo needs no network, no key and no forecast feed. It is generated at
 * one-degree steps and quantised exactly like a decoded forecast grid.
 */
function globalGrid(
  field: FieldName,
  offset: number,
  scale: number,
  unit: string,
  value: (lon: number, lat: number) => number,
): Grid {
  const bytes = new Uint8Array(WIDTH * HEIGHT);
  for (let row = 0; row < HEIGHT; row += 1) {
    const lat = LAT_MAX - row * STEP;
    for (let col = 0; col < WIDTH; col += 1) {
      const lon = LON_MIN + col * STEP;
      const quantised = Math.round((value(lon, lat) - offset) / scale);
      bytes[row * WIDTH + col] = Math.min(Math.max(quantised, 0), 254);
    }
  }
  return decodeGrid(bytes, { ...BASE, field, offset, scale, unit });
}

/**
 * A temperature field in °C. Frame 1 is six degrees warmer below 60°N (a warm
 * front) and identical above it, so a blend shows a change in the tropics and
 * none at the pole.
 */
export function temperature(frame: 0 | 1): Grid {
  return globalGrid('tmax', -40, 0.5, '°C', (lon, lat) => {
    const tropics = Math.cos(lat * RAD);
    const wave = Math.sin(lon * 3 * RAD) * 6 * tropics;
    const band = 4 * Math.sin(lat * 4 * RAD);
    const base = 30 * tropics - 25 + wave + band;
    // Frame 1 is six degrees warmer below 60°N and byte-identical above it,
    // so a blend visibly changes the tropics and provably not the pole.
    return frame === 1 && lat < 60 ? base + 6 : base;
  });
}

/** Eastward wind in m/s: a wavy zonal jet. */
export const windU = globalGrid(
  'wind-u',
  -50,
  0.4,
  'm/s',
  (lon, lat) =>
    22 * Math.cos((lat - 8) * 3 * RAD) - 6 * Math.sin((lon + 40) * 2 * RAD),
);

/** Northward wind in m/s. */
export const windV = globalGrid(
  'wind-v',
  -50,
  0.4,
  'm/s',
  (lon, lat) =>
    6 * Math.sin(lon * 2 * RAD) * Math.cos(lat * RAD) +
    4 * Math.cos(lat * 3 * RAD),
);
