import { expect, test, type Page } from '@playwright/test';

/** A 1x1 black tile, so a drawn field is the only colour on the canvas. */
const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==',
  'base64',
);

/** The demo's palette, low to high, copied so the test decodes a pixel itself. */
const PALETTE = [
  '#2b1c66',
  '#1f4fbf',
  '#2aa7c9',
  '#7fd1a3',
  '#f2e38b',
  '#e9a34a',
  '#dd5a3c',
  '#a3232b',
];

/** The band the palette spans, in °C. */
const BAND: readonly [number, number] = [-20, 45];
const OFFSET = -80;
const SCALE = 0.5;

const channels = (hex: string): number[] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

/** The colour the shader shows for one 0..255 byte. */
function rampColor(byte: number): [number, number, number] {
  const last = PALETTE.length - 1;
  const lowByte = (BAND[0] - OFFSET) / SCALE;
  const highByte = (BAND[1] - OFFSET) / SCALE;
  const position =
    Math.min(Math.max((byte - lowByte) / (highByte - lowByte), 0), 1) * last;
  const low = Math.min(Math.floor(position), last - 1);
  const a = channels(PALETTE[low] ?? '#000000');
  const b = channels(PALETTE[low + 1] ?? '#000000');
  const f = position - low;
  return [
    Math.round((a[0] ?? 0) + ((b[0] ?? 0) - (a[0] ?? 0)) * f),
    Math.round((a[1] ?? 0) + ((b[1] ?? 0) - (a[1] ?? 0)) * f),
    Math.round((a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * f),
  ];
}

/** A land point in India, on the demo's own forecast. */
const POINT: readonly [number, number] = [77.2, 28.6];

/** The grid the demo's snapshot is on. */
const LON_MIN = -180;
const LAT_MAX = 90;
const STEP = 0.25;

/**
 * The centre of the cell this point falls in. Sampled there, the shader's
 * bilinear filter reads one cell exactly, so the pixel can be compared with the
 * cell's own value; at a cell edge the pixel is a blend and the comparison would
 * be measuring the interpolation instead.
 */
function cellCentre(lon: number, lat: number): [number, number] {
  const column = Math.floor((lon - LON_MIN) / STEP);
  const row = Math.floor((LAT_MAX - lat) / STEP);
  return [LON_MIN + (column + 0.5) * STEP, LAT_MAX - (row + 0.5) * STEP];
}

async function open(page: Page): Promise<void> {
  await page.route('https://tiles.maps.eox.at/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: TILE,
    }),
  );
  await page.goto('/?qa=1');
  await page.waitForFunction(() => window.__weather?.ready === true, null, {
    timeout: 120_000,
  });
  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
  });
}

/**
 * The colour drawn at the centre of the canvas, in device pixels, and a run of
 * 64 pixels across it for the smoothness check.
 */
const readCentre = (page: Page): Promise<{ rgb: number[]; run: number[][] }> =>
  page.evaluate(() => {
    const canvas = document.querySelector('canvas') as HTMLCanvasElement | null;
    const ctx = document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx) return { rgb: [0, 0, 0], run: [] };
    ctx.canvas.width = canvas.width;
    ctx.canvas.height = canvas.height;
    ctx.drawImage(canvas, 0, 0);
    const x = Math.floor(canvas.width / 2);
    const y = Math.floor(canvas.height / 2);
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    const strip = ctx.getImageData(x - 32, y, 64, 1).data;
    const run: number[][] = [];
    for (let i = 0; i < strip.length; i += 4) {
      run.push([strip[i] ?? 0, strip[i + 1] ?? 0, strip[i + 2] ?? 0]);
    }
    return {
      rgb: [pixel[0] ?? 0, pixel[1] ?? 0, pixel[2] ?? 0],
      run,
    };
  });

test.beforeEach(async ({ page }) => {
  await open(page);
});

test('draws the field at every zoom the map allows', async ({ page }) => {
  const [lon, lat] = cellCentre(POINT[0], POINT[1]);
  for (const zoom of [3, 6, 9, 12]) {
    await page.evaluate(
      ([x, y, z]) => window.__weather?.jump([x ?? 0, y ?? 0], z ?? 1),
      [lon, lat, zoom],
    );
    await page.waitForTimeout(500);
    const shot = await readCentre(page);

    // The value under the centre is the oracle for the colour; whether the grid
    // holds the right value in the first place is the eccodes test's job.
    const celsius = await page.evaluate(
      ([lon, lat]) =>
        window.__weather?.field.valueAt(lon ?? 0, lat ?? 0) ?? null,
      [POINT[0], POINT[1]],
    );
    expect(celsius, `z${zoom} has a value at the centre`).not.toBeNull();
    const expected = rampColor(Math.round(((celsius ?? 0) - OFFSET) / SCALE));

    for (let i = 0; i < 3; i += 1) {
      expect(
        Math.abs((shot.rgb[i] ?? 0) - (expected[i] ?? 0)),
        `z${zoom} channel ${i}: drew ${shot.rgb.join(',')} for ${celsius?.toFixed(1)} °C, expected ${expected.join(',')}`,
      ).toBeLessThanOrEqual(10);
    }
  }
});

test('samples the grid smoothly at street zoom', async ({ page }) => {
  // At z12 one 0.25° cell is thousands of pixels wide. Nearest-neighbour
  // sampling would step by a whole ramp colour at every cell edge; bilinear
  // moves a channel by a little at a time.
  await page.evaluate(
    ([lon, lat]) => window.__weather?.jump([lon ?? 0, lat ?? 0], 12),
    [POINT[0], POINT[1]],
  );
  await page.waitForTimeout(500);
  const { run } = await readCentre(page);
  expect(run.length).toBe(64);
  let worst = 0;
  for (let i = 1; i < run.length; i += 1) {
    const a = run[i - 1] ?? [0, 0, 0];
    const b = run[i] ?? [0, 0, 0];
    for (let c = 0; c < 3; c += 1) {
      worst = Math.max(worst, Math.abs((b[c] ?? 0) - (a[c] ?? 0)));
    }
  }
  expect(
    worst,
    `largest step between neighbouring pixels: ${worst}`,
  ).toBeLessThan(6);
});
