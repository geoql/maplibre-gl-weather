/** One RGBA colour, 0..255 per channel. */
export type Rgba = readonly [number, number, number, number];

const HEX = /^#?([0-9a-f]{3,8})$/i;

/**
 * Parse a hex colour (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`).
 *
 * @param value - The colour text.
 * @throws When the text is not hex of one of those lengths.
 */
export function parseColor(value: string): Rgba {
  const match = HEX.exec(value.trim());
  const digits = match?.[1];
  if (!digits) {
    throw new Error(`palette colour must be hex, got '${value}'`);
  }
  const expand = (text: string): number[] =>
    text.split('').map((d) => Number.parseInt(d + d, 16));

  let channels: number[];
  if (digits.length === 3 || digits.length === 4) {
    channels = expand(digits);
  } else if (digits.length === 6 || digits.length === 8) {
    channels = [];
    for (let i = 0; i < digits.length; i += 2) {
      channels.push(Number.parseInt(digits.slice(i, i + 2), 16));
    }
  } else {
    throw new Error(`palette colour must be hex, got '${value}'`);
  }

  const [r = 0, g = 0, b = 0, a = 255] = channels;
  return [r, g, b, a];
}

/**
 * Build a 256-texel RGBA ramp from evenly spaced palette stops, low → high.
 *
 * The ramp is what the field shader samples, so a two-colour palette still
 * yields a smooth 256-step gradient. An empty palette yields a transparent
 * ramp (the field draws nothing) rather than an opaque black one.
 *
 * @param palette - 1..256 hex stops; stop `i` sits at `i / (n - 1)`.
 */
export function buildRamp(palette: readonly string[]): Uint8Array {
  const ramp = new Uint8Array(256 * 4);
  if (palette.length === 0) return ramp;

  const stops = palette.map(parseColor);
  const last = stops.length - 1;

  for (let i = 0; i < 256; i += 1) {
    const t = i / 255;
    const position = t * last;
    const lowIndex = Math.min(Math.floor(position), Math.max(last - 1, 0));
    const highIndex = Math.min(lowIndex + 1, last);
    const low = stops[lowIndex];
    const high = stops[highIndex];
    const mix = last === 0 ? 0 : position - lowIndex;

    ramp[i * 4] = Math.round(
      (low?.[0] ?? 0) + ((high?.[0] ?? 0) - (low?.[0] ?? 0)) * mix,
    );
    ramp[i * 4 + 1] = Math.round(
      (low?.[1] ?? 0) + ((high?.[1] ?? 0) - (low?.[1] ?? 0)) * mix,
    );
    ramp[i * 4 + 2] = Math.round(
      (low?.[2] ?? 0) + ((high?.[2] ?? 0) - (low?.[2] ?? 0)) * mix,
    );
    ramp[i * 4 + 3] = Math.round(
      (low?.[3] ?? 0) + ((high?.[3] ?? 0) - (low?.[3] ?? 0)) * mix,
    );
  }

  return ramp;
}
