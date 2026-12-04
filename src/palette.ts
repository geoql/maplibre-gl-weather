/** One RGBA colour, 0..255 per channel. */
export type Rgba = readonly [number, number, number, number];

const HEX = /^#?([0-9a-f]{3,8})$/i;
const FUNCTIONAL = /^rgba?\(([^)]+)\)$/i;

const clampByte = (value: number): number =>
  Math.min(Math.max(Math.round(value), 0), 255);

/**
 * Parse a hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) or functional
 * (`rgb(…)`, `rgba(…)`) colour into 0..255 channels.
 *
 * @param value - The colour text.
 * @throws When the text is neither of those forms.
 */
export function parseColor(value: string): Rgba {
  const text = value.trim();
  const functional = FUNCTIONAL.exec(text);
  if (functional?.[1]) {
    const parts = functional[1]
      .split(/[\s,/]+/)
      .filter((part) => part.length > 0)
      .map(Number);
    if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) {
      throw new Error(`colour must be numeric, got '${value}'`);
    }
    const [r = 0, g = 0, b = 0, a = 1] = parts;
    const alpha = a <= 1 ? a * 255 : a;
    return [clampByte(r), clampByte(g), clampByte(b), clampByte(alpha)];
  }

  const match = HEX.exec(text);
  const digits = match?.[1];
  if (!digits) {
    throw new Error(`colour must be hex or rgb(), got '${value}'`);
  }
  const expand = (chars: string): number[] =>
    chars.split('').map((d) => Number.parseInt(d + d, 16));

  let channels: number[];
  if (digits.length === 3 || digits.length === 4) {
    channels = expand(digits);
  } else if (digits.length === 6 || digits.length === 8) {
    channels = [];
    for (let i = 0; i < digits.length; i += 2) {
      channels.push(Number.parseInt(digits.slice(i, i + 2), 16));
    }
  } else {
    throw new Error(`colour must be hex or rgb(), got '${value}'`);
  }

  const [r = 0, g = 0, b = 0, a = 255] = channels;
  return [r, g, b, a];
}

/**
 * Build a 256-texel RGBA ramp from evenly spaced palette stops, low → high.
 *
 * The ramp is what the field shader samples, so a two-colour palette still
 * yields a smooth 256-step gradient.
 *
 * @param palette - 1..256 stops, `#rrggbb` or `rgb()`/`rgba()`; stop `i` sits at
 * `i / (n - 1)`. An empty palette throws rather than drawing nothing, and one
 * longer than 256 stops throws rather than dropping stops.
 * @throws When there are fewer than 1 or more than 256 stops, or a stop is not a
 * colour.
 */
export function buildRamp(palette: readonly string[]): Uint8Array {
  if (palette.length < 1 || palette.length > 256) {
    throw new Error(`palette needs 1..256 stops, got ${palette.length}`);
  }
  const ramp = new Uint8Array(256 * 4);

  const stops = palette.map(parseColor);
  const last = stops.length - 1;

  for (let i = 0; i < 256; i += 1) {
    const position = (i / 255) * last;
    const lowIndex = Math.min(Math.floor(position), Math.max(last - 1, 0));
    const highIndex = Math.min(lowIndex + 1, last);
    const low = stops[lowIndex] ?? [0, 0, 0, 0];
    const high = stops[highIndex] ?? low;
    const mix = last === 0 ? 0 : position - lowIndex;

    ramp[i * 4] = clampByte(low[0] + (high[0] - low[0]) * mix);
    ramp[i * 4 + 1] = clampByte(low[1] + (high[1] - low[1]) * mix);
    ramp[i * 4 + 2] = clampByte(low[2] + (high[2] - low[2]) * mix);
    ramp[i * 4 + 3] = clampByte(low[3] + (high[3] - low[3]) * mix);
  }

  return ramp;
}
