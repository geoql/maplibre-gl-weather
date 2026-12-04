import { expect, test, type Page } from '@playwright/test';

interface WeatherDebug {
  ready: boolean;
  field: {
    valueAt(lon: number, lat: number): number | null;
    setOpacity(opacity: number): void;
  };
  particles: { count: number };
  setMix(mix: number): void;
  sample(lon: number, lat: number): [number, number, number, number];
  project(lon: number, lat: number): [number, number];
  pointer: [number, number] | null;
  toggleParticles(on: boolean): void;
  jump(center: [number, number], zoom: number): Promise<void>;
  spin(ms: number): Promise<{ fps: number; p95: number; frames: number }>;
}

declare global {
  interface Window {
    __weather?: WeatherDebug;
  }
}

/** The demo's palette, cold → warm; the ramp the shader samples. */
const PALETTE: readonly (readonly [number, number, number])[] = [
  [0x2b, 0x1c, 0x66],
  [0x1f, 0x4f, 0xbf],
  [0x2a, 0xa7, 0xc9],
  [0x7f, 0xd1, 0xa3],
  [0xf2, 0xe3, 0x8b],
  [0xf0, 0xa0, 0x4b],
  [0xdd, 0x5a, 0x3c],
  [0xa8, 0x1f, 0x3c],
];

// The demo quantises temperature with offset -40 °C and scale 0.5 °C.
const OFFSET = -40;
const SCALE = 0.5;

/** A 1×1 dark tile, so the checks need no third-party network. */
const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function rampColor(byte: number): [number, number, number] {
  const last = PALETTE.length - 1;
  const position = (byte / 255) * last;
  const low = Math.min(Math.floor(position), last - 1);
  const high = Math.min(low + 1, last);
  const mix = position - low;
  const a = PALETTE[low] ?? [0, 0, 0];
  const b = PALETTE[high] ?? a;
  return [
    Math.round(a[0] + (b[0] - a[0]) * mix),
    Math.round(a[1] + (b[1] - a[1]) * mix),
    Math.round(a[2] + (b[2] - a[2]) * mix),
  ];
}

const settle = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }),
  );

async function open(page: Page): Promise<void> {
  await page.route('https://tiles.maps.eox.at/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: TILE,
    }),
  );
  await page.goto('/');
  await page.waitForFunction(() => window.__weather?.ready === true, null, {
    timeout: 60_000,
  });
  await settle(page);
}

test.beforeEach(async ({ page }) => {
  await open(page);
  // Stop the four-second blend loop so a snapshot is stable.
  await page.evaluate(() => window.__weather?.setMix(0));
  await settle(page);
});

test('draws the quantised field colour at a projected cell', async ({
  page,
}) => {
  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
  });
  await settle(page);

  const { rgb, value } = await page.evaluate(() => ({
    rgb: window.__weather?.sample(70, 30) ?? [0, 0, 0, 0],
    value: window.__weather?.field.valueAt(70, 30) ?? null,
  }));

  // The demo's documented formula at (70E, 30N), frame 0, is 1.85 °C; the
  // 0.5 °C quantisation stores it as 2.0 °C. If valueAt disagreed with the
  // shader the two would not land on the same ramp entry.
  expect(value).not.toBeNull();
  expect(value).toBeGreaterThan(1.5);
  expect(value).toBeLessThan(2.5);

  const byte = Math.round(((value ?? 0) - OFFSET) / SCALE);
  const expected = rampColor(byte);
  for (let i = 0; i < 3; i += 1) {
    expect(Math.abs((rgb[i] ?? 0) - (expected[i] ?? 0))).toBeLessThanOrEqual(
      25,
    );
  }
});

test('blends two frames, and leaves the polar band untouched', async ({
  page,
}) => {
  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
    window.__weather?.setMix(0);
  });
  await settle(page);
  const first = await page.evaluate(() => ({
    tropics: window.__weather?.sample(70, 30) ?? [0, 0, 0, 0],
    pole: window.__weather?.sample(0, 70) ?? [0, 0, 0, 0],
  }));

  await page.evaluate(() => window.__weather?.setMix(1));
  await settle(page);
  const second = await page.evaluate(() => ({
    tropics: window.__weather?.sample(70, 30) ?? [0, 0, 0, 0],
    pole: window.__weather?.sample(0, 70) ?? [0, 0, 0, 0],
  }));

  const delta = (a: number[], b: number[]): number =>
    Math.max(...[0, 1, 2].map((i) => Math.abs((a[i] ?? 0) - (b[i] ?? 0))));

  // Frame 1 is six degrees warmer below 60°N and identical above it.
  expect(delta(first.tropics, second.tropics)).toBeGreaterThan(8);
  expect(delta(first.pole, second.pole)).toBeLessThanOrEqual(4);
});

test('readout shows the value under the cursor', async ({ page }) => {
  await page.evaluate(() => window.__weather?.toggleParticles(false));
  await settle(page);
  const [pointerX, pointerY] = await page.evaluate(
    () => window.__weather?.project(70.5, 29.5) ?? [0, 0],
  );
  await page.mouse.move(pointerX, pointerY);
  await expect(page.locator('#readout')).toContainText('°C');

  // The readout must show valueAt for the cell the pointer actually landed
  // on; at this zoom one pixel is more than one cell, so the test uses the
  // pointer the map reported rather than a guessed coordinate.
  const readout = await page.evaluate(() => {
    const w = window.__weather;
    if (!w?.pointer) return null;
    const [lon, lat] = w.pointer;
    return {
      expected: w.field.valueAt(lon, lat),
      text: document.querySelector('#readout')?.textContent ?? '',
    };
  });
  expect(readout?.expected).not.toBeNull();
  expect(readout?.text).toBe(`${(readout?.expected ?? 0).toFixed(1)} °C`);
});

test('fills the polar cap instead of leaving a hole', async ({ page }) => {
  await page.evaluate(() => window.__weather?.toggleParticles(false));
  await page.evaluate(async () => {
    await window.__weather?.jump([0, 88], 1.2);
  });
  await page.evaluate(() => window.__weather?.setMix(0));
  await page.evaluate(() => window.__weather?.field.setOpacity(1));
  await settle(page);

  const withField = await page.evaluate(
    () => window.__weather?.sample(0, 89.5) ?? [0, 0, 0, 0],
  );
  const value = await page.evaluate(
    () => window.__weather?.field.valueAt(0, 89.5) ?? null,
  );

  await page.evaluate(() => window.__weather?.field.setOpacity(0));
  await settle(page);
  const withoutField = await page.evaluate(
    () => window.__weather?.sample(0, 89.5) ?? [0, 0, 0, 0],
  );

  const delta = Math.max(
    ...[0, 1, 2].map((i) =>
      Math.abs((withField[i] ?? 0) - (withoutField[i] ?? 0)),
    ),
  );
  // The cap draws the field, not the basemap, and it is not a black hole.
  expect(delta).toBeGreaterThan(25);
  expect(value).not.toBeNull();
  const expected = rampColor(Math.round(((value ?? 0) - OFFSET) / SCALE));
  for (let i = 0; i < 3; i += 1) {
    expect(
      Math.abs((withField[i] ?? 0) - (expected[i] ?? 0)),
    ).toBeLessThanOrEqual(30);
  }
});

test('animates particles and stops when they are removed', async ({ page }) => {
  await page.evaluate(() => {
    window.__weather?.toggleParticles(true);
    window.__weather?.field.setOpacity(0.85);
  });
  await settle(page);

  const count = await page.evaluate(
    () => window.__weather?.particles.count ?? 0,
  );
  expect(count).toBeGreaterThan(0);

  /** Mean channel sum of the middle 300 px of the canvas. */
  const light = async (): Promise<number> =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      const ctx = document
        .createElement('canvas')
        .getContext('2d', { willReadFrequently: true });
      if (!canvas || !ctx) return 0;
      const size = 300;
      ctx.canvas.width = size;
      ctx.canvas.height = size;
      ctx.drawImage(
        canvas,
        (canvas.width - size) / 2,
        (canvas.height - size) / 2,
        size,
        size,
        0,
        0,
        size,
        size,
      );
      const data = ctx.getImageData(0, 0, size, size).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum += (data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0);
      }
      return sum;
    });

  const movingA = await light();
  await page.waitForTimeout(500);
  const movingB = await light();

  // Particles add brightness, and they are in a different place 500 ms later.
  await page.evaluate(() => window.__weather?.toggleParticles(false));
  await settle(page);
  const stillA = await light();
  await page.waitForTimeout(500);
  const stillB = await light();

  expect(movingA).toBeGreaterThan(stillA);
  expect(Math.abs(movingA - movingB)).toBeGreaterThan(1000);
  expect(stillA).toBe(stillB);
});

test('holds the frame rate while rotating', async ({ page, browserName }) => {
  const result = await page.evaluate(() => window.__weather?.spin(6000));
  expect(result).toBeDefined();
  const fps = result?.fps ?? 0;
  // Desktop WebKit is not an A-series GPU, so the mobile floor is the spec's
  // low-power bar (30 fps), not the desktop one.
  const floor = browserName === 'chromium' ? 55 : 30;
  test.info().annotations.push({
    type: 'fps',
    description: `${browserName}: ${fps.toFixed(1)} fps, p95 ${(result?.p95 ?? 0).toFixed(1)} ms, ${result?.frames ?? 0} frames`,
  });
  expect(fps).toBeGreaterThanOrEqual(floor);
});
