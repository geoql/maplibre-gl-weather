import { expect, test, type Page } from '@playwright/test';

interface WeatherDebug {
  ready: boolean;
  run: string;
  field: {
    id: string;
    valueAt(lon: number, lat: number): number | null;
    setOpacity(opacity: number): void;
    setMix(mix: number): void;
  };
  particles: { id: string; count: number; animated: boolean };
  setMix(mix: number): void;
  sample(lon: number, lat: number): [number, number, number, number];
  project(lon: number, lat: number): [number, number];
  pointer: [number, number] | null;
  toggleParticles(on: boolean): void;
  jump(center: [number, number], zoom: number): Promise<void>;
  spin(ms: number): Promise<{ fps: number; p95: number; frames: number }>;
  loseContext(): boolean;
  restoreContext(): void;
  renders(): number;
}

declare global {
  interface Window {
    __weather?: WeatherDebug;
    __weatherError?: string;
  }
}

/**
 * The demo's view constants: eight palette stops spread over a display band.
 * They are a presentation choice, not library logic — the test copies them so
 * it can decode a pixel back to a byte independently of the layer's code.
 */
const PALETTE: readonly string[] = [
  '#2b1c66',
  '#1f4fbf',
  '#2aa7c9',
  '#7fd1a3',
  '#f2e38b',
  '#f0a04b',
  '#dd5a3c',
  '#a81f3c',
];
const BAND: readonly [number, number] = [-20, 45];
// The demo's GFS snapshot is quantised with offset -80 °C and scale 0.5 °C.
const OFFSET = -80;
const SCALE = 0.5;

const channels = (hex: string): number[] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

/** The colour the shader shows for one 0..255 byte, as the demo paints it. */
function rampColor(byte: number): [number, number, number] {
  const last = PALETTE.length - 1;
  const position =
    Math.min(
      Math.max(
        (byte - (BAND[0] - OFFSET) / SCALE) /
          ((BAND[1] - OFFSET) / SCALE - (BAND[0] - OFFSET) / SCALE),
        0,
      ),
      1,
    ) * last;
  const low = Math.min(Math.floor(position), last - 1);
  const high = low + 1;
  const f = position - low;
  const a = channels(PALETTE[low] ?? '#000000');
  const b = channels(PALETTE[high] ?? '#000000');
  return [
    Math.round((a[0] ?? 0) + ((b[0] ?? 0) - (a[0] ?? 0)) * f),
    Math.round((a[1] ?? 0) + ((b[1] ?? 0) - (a[1] ?? 0)) * f),
    Math.round((a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * f),
  ];
}

/** The ramp entry whose colour is closest to a measured pixel. */
function nearestByte(pixel: readonly number[]): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let byte = 0; byte < 255; byte += 1) {
    const colour = rampColor(byte);
    const distance =
      ((pixel[0] ?? 0) - colour[0]) ** 2 +
      ((pixel[1] ?? 0) - colour[1]) ** 2 +
      ((pixel[2] ?? 0) - colour[2]) ** 2;
    if (distance < bestDistance) {
      best = byte;
      bestDistance = distance;
    }
  }
  return best;
}

/** A 1×1 dark tile, so the checks need no third-party network. */
const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

// CI runs Chromium on SwiftShader: the same assertions hold, but brightness
// deltas and frame counts are an order of magnitude smaller.
const software = Boolean(process.env['CI']);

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
  // `?qa=1` enables preserveDrawingBuffer, which only the read-back needs.
  await page.goto('/?qa=1');
  await page.waitForFunction(() => window.__weather?.ready === true, null, {
    timeout: 60_000,
  });
  await settle(page);
  const error = await page.evaluate(() => window.__weatherError ?? null);
  expect(error, 'the demo must load the GFS snapshot').toBeNull();
}

test.beforeEach(async ({ page }) => {
  await open(page);
  // Stop the four-second blend loop so a snapshot is stable.
  await page.evaluate(() => window.__weather?.setMix(0));
  await settle(page);
});

test('draws the quantised value of the projected cell', async ({ page }) => {
  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
  });

  // Four points, each brought to the middle of the disc (a point on the far
  // side projects onto the near hemisphere and would read the wrong pixel).
  // The nearest ramp entry must be that cell's byte: a transposed row, a
  // one-cell offset or a half-texel shift moves the answer off it.
  const points = [
    [70.125, 29.875],
    [-120.125, 44.875],
    [10.125, -29.875],
    [140.125, 59.875],
  ] as const;

  for (const [lon, lat] of points) {
    await page.evaluate(
      ([centreLon, centreLat]) =>
        window.__weather?.jump([centreLon ?? 0, centreLat ?? 0], 2),
      [lon, lat],
    );
    await settle(page);

    const { rgb, value } = await page.evaluate(
      ([sampleLon, sampleLat]) => ({
        rgb: window.__weather?.sample(sampleLon ?? 0, sampleLat ?? 0) ?? [
          0, 0, 0, 0,
        ],
        value:
          window.__weather?.field.valueAt(sampleLon ?? 0, sampleLat ?? 0) ??
          null,
      }),
      [lon, lat],
    );
    expect(value, `${lon},${lat}`).not.toBeNull();

    const byte = Math.round(((value ?? 0) - OFFSET) / SCALE);
    const expected = rampColor(byte);
    for (let i = 0; i < 3; i += 1) {
      expect(
        Math.abs((rgb[i] ?? 0) - (expected[i] ?? 0)),
        `${lon},${lat} channel ${i}`,
      ).toBeLessThanOrEqual(8);
    }
    // ±1 ramp entry: the ramp is sampled with a half-texel offset.
    expect(
      Math.abs(nearestByte(rgb) - byte),
      `${lon},${lat} ramp entry`,
    ).toBeLessThanOrEqual(1);
  }
});

test('blends two forecast hours and reports the blended value', async ({
  page,
}) => {
  // Pick a cell where the two GFS hours differ, then verify the screen and the
  // readout agree there. A fixed pair would silently pass whenever the hours
  // happen to quantise to the same byte.
  const spot = await page.evaluate(() => {
    const w = window.__weather;
    if (!w) return null;
    let best: { lon: number; lat: number; a: number; b: number } | null = null;
    for (let lat = -60; lat <= 60; lat += 5) {
      for (let lon = -175; lon <= 175; lon += 5) {
        w.setMix(0);
        const a = w.field.valueAt(lon, lat);
        w.setMix(1);
        const b = w.field.valueAt(lon, lat);
        if (a === null || b === null) continue;
        if (!best || Math.abs(a - b) > Math.abs(best.a - best.b)) {
          best = { lon, lat, a, b };
        }
      }
    }
    return best;
  });
  expect(spot).not.toBeNull();
  const { lon, lat } = spot ?? { lon: 0, lat: 0, a: 0, b: 0 };
  expect(Math.abs((spot?.a ?? 0) - (spot?.b ?? 0))).toBeGreaterThan(0.5);

  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
  });
  await page.evaluate(
    ([l, t]) => window.__weather?.jump([l ?? 0, t ?? 0], 3),
    [lon, lat],
  );

  const read = async (
    mix: number,
  ): Promise<{ rgb: number[]; value: number }> => {
    await page.evaluate((m) => window.__weather?.setMix(m), mix);
    await settle(page);
    return page.evaluate(
      ([l, t]) => ({
        rgb: window.__weather?.sample(l ?? 0, t ?? 0) ?? [0, 0, 0, 0],
        value: window.__weather?.field.valueAt(l ?? 0, t ?? 0) ?? Number.NaN,
      }),
      [lon, lat],
    );
  };

  const first = await read(0);
  const second = await read(1);
  const quarter = await read(0.25);

  expect(first.rgb).not.toEqual(second.rgb);
  // The hover value is the same continuous blend the shader draws.
  expect(quarter.value).toBeCloseTo(
    first.value + (second.value - first.value) * 0.25,
    6,
  );
});

test('readout shows the value under the cursor', async ({ page }) => {
  await page.evaluate(() => window.__weather?.toggleParticles(false));
  await settle(page);
  const [pointerX, pointerY] = await page.evaluate(
    () => window.__weather?.project(70.5, 29.5) ?? [0, 0],
  );
  await page.mouse.move(pointerX, pointerY);
  await expect(page.locator('#readout')).toContainText('°C');

  // The readout must show valueAt for the cell the pointer landed on; at this
  // zoom one pixel is more than one cell, so the test uses the pointer the map
  // reported rather than a guessed coordinate.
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
  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
  });
  await page.evaluate(async () => {
    await window.__weather?.jump([0, 88], 1.2);
  });
  await page.evaluate(() => window.__weather?.setMix(0));
  await settle(page);

  const withField = await page.evaluate(
    () => window.__weather?.sample(0, 89.5) ?? [0, 0, 0, 0],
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
  // The cap draws the field, not the basemap: no hole, no black.
  expect(delta).toBeGreaterThan(25);
  expect(Math.max(...withField.slice(0, 3))).toBeGreaterThan(40);

  // Above the Web Mercator limit the globe's y clamps to its north edge, so the
  // cap is painted from the northern band of the grid (rows 18–22 here). It is
  // not row 0, not the south edge and not the basemap.
  const edge = await page.evaluate(() => {
    const w = window.__weather;
    if (!w) return [];
    const bytes: number[] = [];
    for (let lat = 85.25; lat >= 84; lat -= 0.25) {
      const value = w.field.valueAt(0, lat);
      if (value !== null) bytes.push(Math.round((value + 80) / 0.5));
    }
    return bytes;
  });
  expect(edge.length).toBeGreaterThan(3);
  const cap = nearestByte(withField);
  expect(cap).toBeGreaterThanOrEqual(Math.min(...edge) - 2);
  expect(cap).toBeLessThanOrEqual(Math.max(...edge) + 2);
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
  await page.waitForTimeout(1500);
  const movingB = await light();

  // Particles add brightness, and they are in a different place 500 ms later.
  await page.evaluate(() => window.__weather?.toggleParticles(false));
  await settle(page);
  const stillA = await light();
  await page.waitForTimeout(1500);
  const stillB = await light();

  expect(movingA).toBeGreaterThan(stillA);
  expect(Math.abs(movingA - movingB)).toBeGreaterThan(software ? 300 : 1000);
  expect(stillA).toBe(stillB);
});

test('rebuilds both layers after a context loss', async ({ page }) => {
  await page.evaluate(() => {
    window.__weather?.toggleParticles(true);
    window.__weather?.field.setOpacity(1);
  });
  await settle(page);

  const before = await page.evaluate(
    () => window.__weather?.sample(70.125, 29.875) ?? [0, 0, 0, 0],
  );
  expect(before[3]).toBeGreaterThan(0);

  const lost = await page.evaluate(
    () => window.__weather?.loseContext() ?? false,
  );
  expect(lost).toBe(true);
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__weather?.restoreContext());
  // The host re-adds the layers once the restored style reports loaded.
  await page.waitForTimeout(2000);
  await settle(page);

  const after = await page.evaluate(
    () => window.__weather?.sample(70.125, 29.875) ?? [0, 0, 0, 0],
  );
  const value = await page.evaluate(
    () => window.__weather?.field.valueAt(70.125, 29.875) ?? null,
  );
  const byte = Math.round(((value ?? 0) - OFFSET) / SCALE);
  const expected = rampColor(byte);
  for (let i = 0; i < 3; i += 1) {
    expect(
      Math.abs((after[i] ?? 0) - (expected[i] ?? 0)),
      `channel ${i} after restore`,
    ).toBeLessThanOrEqual(10);
  }

  const layers = await page.evaluate(() => {
    const w = window.__weather;
    return w ? [w.field.id, w.particles.id] : [];
  });
  expect(layers).toHaveLength(2);

  // And the map is animating again: the particle layer keeps repainting, so
  // MapLibre keeps presenting frames (a frozen canvas would stop counting).
  const frameA = await page.evaluate(() => window.__weather?.renders() ?? 0);
  await page.waitForTimeout(1500);
  const frameB = await page.evaluate(() => window.__weather?.renders() ?? 0);
  // Software rendering presents far fewer frames; the point is that the loop
  // resumed, so CI only requires progress.
  expect(frameB).toBeGreaterThan(frameA);
  if (!software) expect(frameB - frameA).toBeGreaterThan(20);
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('draws a static field and pauses the particles', async ({ page }) => {
    await page.evaluate(() => window.__weather?.field.setOpacity(1));
    await settle(page);
    const animated = await page.evaluate(
      () => window.__weather?.particles.animated ?? true,
    );
    expect(animated).toBe(false);

    const sampled = await page.evaluate(
      () => window.__weather?.sample(70.125, 29.875) ?? [0, 0, 0, 0],
    );
    const value = await page.evaluate(
      () => window.__weather?.field.valueAt(70.125, 29.875) ?? null,
    );
    const expected = rampColor(Math.round(((value ?? 0) - OFFSET) / SCALE));
    for (let i = 0; i < 3; i += 1) {
      expect(
        Math.abs((sampled[i] ?? 0) - (expected[i] ?? 0)),
      ).toBeLessThanOrEqual(10);
    }

    // Let the raster basemap finish its own fade first, then two snapshots
    // half a second apart must be identical: nothing animates.
    await page.waitForTimeout(1500);
    const shot = (): Promise<string> =>
      page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        const ctx = document
          .createElement('canvas')
          .getContext('2d', { willReadFrequently: true });
        if (!canvas || !ctx) return '';
        ctx.canvas.width = 240;
        ctx.canvas.height = 240;
        ctx.drawImage(canvas, 0, 0, 240, 240);
        return ctx.getImageData(0, 0, 240, 240).data.join(',');
      });
    const first = await shot();
    await page.waitForTimeout(500);
    expect(await shot()).toBe(first);
  });
});

test('holds the frame rate while rotating', async ({ page, browserName }) => {
  // CI runners have no GPU; the frame-rate floor is a local gate.
  test.skip(Boolean(process.env['CI']), 'no GPU on CI runners');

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
