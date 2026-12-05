import { expect, test, type Page } from '@playwright/test';

/** A 1x1 black basemap tile: then the only light on the canvas is wind. */
const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==',
  'base64',
);

/** India, where the owner zoomed in and back out. */
const INDIA: readonly [number, number] = [73.5, 18.5];

interface Survey {
  /** Coefficient of variation of particles per screen cell, normalised by globe area. */
  cv: number;
  inside: number;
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
  await page.evaluate(() => window.__weather?.field.setOpacity(0));
}

/**
 * How evenly the particles cover the screen.
 *
 * Density per cell is divided by the share of the cell that is actually globe:
 * at z3 more than a third of the canvas is sky, and a particle can only sit on
 * the sphere, so a raw count per cell would call an honest distribution uneven.
 */
const survey = (page: Page): Promise<Survey | null> =>
  page.evaluate(() => {
    const weather = window.__weather;
    if (!weather) return null;
    const map = weather.map;
    const canvas = map.getCanvas();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const cell = (x: number, y: number): number =>
      Math.min(3, Math.floor((y / height) * 4)) * 4 +
      Math.min(3, Math.floor((x / width) * 4));

    const expected = new Array<number>(16).fill(0);
    let onGlobe = 0;
    for (let i = 0; i < 20_000; i += 1) {
      const x = ((i % 200) + 0.5) * (width / 200);
      const y = (Math.floor(i / 200) + 0.5) * (height / 100);
      const ll = map.unproject([x, y]);
      const back = map.project([ll.lng, ll.lat]);
      if (Math.hypot(back.x - x, back.y - y) > 3) continue;
      onGlobe += 1;
      expected[cell(x, y)] = (expected[cell(x, y)] ?? 0) + 1;
    }

    const states = weather.particles.readStates();
    const observed = new Array<number>(16).fill(0);
    let inside = 0;
    for (let i = 0; i < states.length / 4; i += 1) {
      const at = map.project([states[i * 4] ?? 0, states[i * 4 + 1] ?? 0]);
      if (at.x < 0 || at.y < 0 || at.x >= width || at.y >= height) continue;
      inside += 1;
      observed[cell(at.x, at.y)] = (observed[cell(at.x, at.y)] ?? 0) + 1;
    }

    const ratios: number[] = [];
    for (let i = 0; i < 16; i += 1) {
      const share = (expected[i] ?? 0) / Math.max(1, onGlobe);
      // A sliver of a cell holds a handful of particles whatever the layer does;
      // its own counting noise would swamp the measurement.
      if (share < 0.01) continue;
      ratios.push((observed[i] ?? 0) / (inside * share));
    }
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    const variance =
      ratios.reduce((a, b) => a + (b - mean) ** 2, 0) / ratios.length;
    return {
      cv: Math.round((Math.sqrt(variance) / mean) * 1000) / 1000,
      inside,
    };
  });

/**
 * Move the camera the way the map does under a gesture, then wait for it to
 * stop: `duration` drives an animated zoom whose frames keep arriving after the
 * call returns.
 */
const moveTo = (
  page: Page,
  centre: readonly [number, number],
  zoom: number,
  duration: number,
): Promise<void> =>
  page.evaluate(
    ([lon, lat, z, ms]) =>
      new Promise<void>((resolve) => {
        const weather = window.__weather;
        if (!weather) return resolve();
        const map = weather.map as unknown as {
          once(event: string, listener: () => void): void;
          jumpTo(options: { center: [number, number]; zoom: number }): void;
          flyTo(options: {
            center: [number, number];
            zoom: number;
            duration: number;
            essential: boolean;
          }): void;
        };
        if (ms === 0) {
          map.jumpTo({ center: [lon ?? 0, lat ?? 0], zoom: z ?? 1 });
          resolve();
          return;
        }
        map.once('moveend', () => resolve());
        map.flyTo({
          center: [lon ?? 0, lat ?? 0],
          zoom: z ?? 1,
          duration: ms ?? 0,
          essential: true,
        });
      }),
    [centre[0], centre[1], zoom, duration],
  );

/** The longest stroke this frame, and the p90 to compare it against. */
const strokeLengths = (page: Page): Promise<{ max: number; p90: number }> =>
  page.evaluate(async () => {
    const weather = window.__weather;
    if (!weather) return { max: 0, p90: 0 };
    const map = weather.map;
    const before = weather.particles.readStates();
    await new Promise<void>((resolve) => map.once('render', () => resolve()));
    const after = weather.particles.readStates();
    const lengths: number[] = [];
    for (let i = 0; i < before.length / 4; i += 1) {
      if ((after[i * 4 + 2] ?? 0) < 0.02) continue;
      const lon = before[i * 4] ?? 0;
      const lat = before[i * 4 + 1] ?? 0;
      const nextLon = after[i * 4] ?? 0;
      const nextLat = after[i * 4 + 1] ?? 0;
      if (Math.abs(nextLon - lon) > 5 || Math.abs(nextLat - lat) > 5) continue;
      const a = map.project([lon, lat]);
      const b = map.project([nextLon, nextLat]);
      lengths.push(Math.hypot(b.x - a.x, b.y - a.y));
    }
    lengths.sort((a, b) => a - b);
    return {
      max: lengths[lengths.length - 1] ?? 0,
      p90: lengths[Math.floor(lengths.length * 0.9)] ?? 0,
    };
  });

test.beforeEach(async ({ page }) => {
  await open(page);
});

test('redistributes after zooming out of a port', async ({ page }) => {
  await moveTo(page, INDIA, 7, 0);
  await page.waitForTimeout(600);
  const zoomedIn = await survey(page);
  expect(zoomedIn?.cv, 'the zoomed-in view is even').toBeLessThan(0.25);

  await moveTo(page, INDIA, 3, 0);
  // Two frames: one to notice the camera moved, one to draw the new places.
  await page.waitForTimeout(60);
  const zoomedOut = await survey(page);
  // Nearly every particle is on the globe, whatever the screen size: the count
  // follows the window, so a phone has far fewer than a desktop.
  const count = await page.evaluate(
    () => window.__weather?.particles.count ?? 0,
  );
  expect(zoomedOut?.inside).toBeGreaterThan(count * 0.85);
  expect(
    zoomedOut?.cv,
    `density across the new view, cv ${zoomedOut?.cv}`,
  ).toBeLessThan(0.3);
});

test('redistributes after zooming into a port', async ({ page }) => {
  await moveTo(page, INDIA, 3, 0);
  await page.waitForTimeout(600);
  await moveTo(page, INDIA, 7, 0);
  await page.waitForTimeout(60);
  const result = await survey(page);
  expect(
    result?.cv,
    `density across the new view, cv ${result?.cv}`,
  ).toBeLessThan(0.3);
});

test('redistributes after a pan of one screen', async ({ page }) => {
  await moveTo(page, INDIA, 5, 0);
  await page.waitForTimeout(600);
  // At z5 the canvas spans about 18 degrees, so 40 degrees is more than a screen.
  await moveTo(page, [INDIA[0] + 40, INDIA[1]], 5, 0);
  await page.waitForTimeout(60);
  const result = await survey(page);
  expect(
    result?.cv,
    `density across the new view, cv ${result?.cv}`,
  ).toBeLessThan(0.3);
});

test('redistributes after an animated zoom, and draws no stale streak', async ({
  page,
}) => {
  await moveTo(page, INDIA, 7, 0);
  await page.waitForTimeout(600);
  // Inertia: the camera keeps moving for most of a second, so the reseed has to
  // happen while it moves, not only on the abrupt case.
  await moveTo(page, INDIA, 3, 700);
  await page.waitForTimeout(60);

  const settledCv = await survey(page);
  expect(
    settledCv?.cv,
    `density after an animated zoom, cv ${settledCv?.cv}`,
  ).toBeLessThan(0.3);

  // The trails of the previous zoom must be gone: compare each of the next ten
  // frames against the steady state of this view, so a leftover segment from the
  // old zoom shows up as an outlier rather than as a threshold someone tuned.
  await page.waitForTimeout(900);
  const baseline = await strokeLengths(page);
  // The layer's own ceiling for one step: 60 m/s at 8 px/s per m/s over its
  // 0.05 s frame clamp is 24 px. Nothing honest goes near that; a segment held
  // over from the previous zoom joins two camera positions and is far longer.
  const ceiling = Math.max(baseline.max * 2, 26);
  await moveTo(page, INDIA, 7, 0);
  await page.waitForTimeout(600);
  await moveTo(page, INDIA, 3, 700);
  await page.waitForTimeout(40);
  for (let frame = 0; frame < 10; frame += 1) {
    const { max } = await strokeLengths(page);
    expect(
      max,
      `frame ${frame}: longest stroke ${max.toFixed(2)} px against a settled ${baseline.max.toFixed(2)} px`,
    ).toBeLessThanOrEqual(ceiling);
  }
});
