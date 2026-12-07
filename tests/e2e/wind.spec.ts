import { expect, test, type Page } from '@playwright/test';

/** CI has no GPU: frames are long, so a step of the same time is many more pixels. */
const software = Boolean(process.env['CI']);

const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==',
  'base64',
);

/** The windy westerly belt, and the light winds over India. */
const WINDY: readonly [number, number] = [45, -45];
const CALM: readonly [number, number] = [77.2, 28.6];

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
}

/** Median of a list, 0 for an empty one. */
const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

interface Survey {
  count: number;
  inside: number;
  area: number;
  steps: number[];
  /** Particle `i` moved (lon, lat) degrees by (dLon, dLat) this frame. */
  moves: {
    lon: number;
    lat: number;
    dLon: number;
    dLat: number;
    age: number;
  }[];
}

/**
 * Move the camera, let it settle, then read every particle twice `frames` renders
 * apart and measure the screen distance each one travelled.
 */
async function survey(
  page: Page,
  centre: readonly [number, number],
  zoom: number,
  frames = 1,
): Promise<Survey> {
  await page.evaluate(
    ([lon, lat, z]) => window.__weather?.jump([lon ?? 0, lat ?? 0], z ?? 1),
    [centre[0], centre[1], zoom],
  );
  await page.waitForTimeout(700);
  return page.evaluate(async (count) => {
    const weather = window.__weather;
    if (!weather) throw new Error('the demo did not load');
    const map = weather.map;
    const canvas = map.getCanvas();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const before = weather.particles.readStates();
    const render = (): Promise<void> =>
      new Promise((resolve) => map.once('render', () => resolve()));
    for (let i = 0; i < count; i += 1) await render();
    const after = weather.particles.readStates();

    const steps: number[] = [];
    const moves: Survey['moves'] = [];
    let inside = 0;
    for (let i = 0; i < before.length / 4; i += 1) {
      const lon = before[i * 4] ?? 0;
      const lat = before[i * 4 + 1] ?? 0;
      const nextLon = after[i * 4] ?? 0;
      const nextLat = after[i * 4 + 1] ?? 0;
      const age = after[i * 4 + 2] ?? 0;
      const at = map.project([lon, lat]);
      if (at.x >= 0 && at.y >= 0 && at.x < width && at.y < height) inside += 1;
      if (age < 0.03) continue;
      if (Math.abs(nextLon - lon) > 5 || Math.abs(nextLat - lat) > 5) continue;
      const to = map.project([nextLon, nextLat]);
      steps.push(Math.hypot(to.x - at.x, to.y - at.y) / count);
      moves.push({ lon, lat, dLon: nextLon - lon, dLat: nextLat - lat, age });
    }
    return {
      count: before.length / 4,
      inside,
      area: width * height,
      steps,
      moves,
    };
  }, frames);
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test('keeps the particle count proportional to the screen', async ({
  page,
}) => {
  const expected = await page.evaluate(
    () => (window.innerWidth * window.innerHeight) / 320,
  );
  const count = await page.evaluate(
    () => window.__weather?.particles.count ?? 0,
  );
  // One particle per 320 CSS px², so a phone gets fewer than a desktop.
  expect(count).toBe(Math.round(expected));
});

test('keeps a constant density of particles on screen at every zoom', async ({
  page,
}) => {
  const densities: number[] = [];
  for (const zoom of [1.5, 3, 5, 7]) {
    const result = await survey(page, [70, 20], zoom);
    // Every particle was born where it can be seen, so almost none is wasted on
    // the far side of the globe or outside the canvas.
    expect(
      result.inside / result.count,
      `z${zoom} particles inside the canvas`,
    ).toBeGreaterThan(0.95);
    densities.push((result.inside / result.area) * 100_000);
  }
  const mean = densities.reduce((a, b) => a + b, 0) / densities.length;
  for (const [index, density] of densities.entries()) {
    expect(
      Math.abs(density - mean) / mean,
      `z${[1.5, 3, 5, 7][index]} density ${density.toFixed(1)} per 100k px²`,
    ).toBeLessThan(0.3);
  }
});

test('moves particles a visible step at every zoom', async ({ page }) => {
  for (const zoom of [1.5, 3, 5, 7]) {
    const result = await survey(page, WINDY, zoom, 10);
    const step = median(result.steps);
    expect(result.moves.length, `z${zoom} measured particles`).toBeGreaterThan(
      20,
    );
    // Windy's targets: half a pixel to three pixels a frame for a working wind.
    expect(step, `z${zoom} median step ${step.toFixed(2)} px`).toBeGreaterThan(
      0.05,
    );
    expect(step, `z${zoom} median step ${step.toFixed(2)} px`).toBeLessThan(3);
  }
});

test('moves faster where the wind is stronger', async ({ page }) => {
  const windy = median((await survey(page, WINDY, 5, 10)).steps);
  const calm = median((await survey(page, CALM, 5, 10)).steps);
  // The westerly belt runs near 10 m/s; the winds over India are light.
  expect(
    windy,
    `belt ${windy.toFixed(2)} px vs India ${calm.toFixed(2)} px`,
  ).toBeGreaterThan(calm * 1.5);
  expect(windy).toBeCloseTo((calm * 10) / 3, -1);
});

test('never draws the jump of a respawned particle', async ({ page }) => {
  // Every particle draws one frame's step. A particle that was reborn this frame
  // draws nothing, so no stroke can be longer than its neighbours' step: a long
  // streak here would be the old bug, a reset segment between two unrelated
  // positions.
  for (const zoom of [2, 5]) {
    const result = await survey(page, WINDY, zoom, 1);
    expect(result.steps.length).toBeGreaterThan(100);
    const sorted = [...result.steps].sort((a, b) => a - b);
    const longest = sorted[sorted.length - 1] ?? 0;
    const p99 = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
    // Compared with the tail of the distribution, not with a pixel count: a
    // frame can be long on a software renderer, so an honest step scales with
    // it, while a reset segment joins two unrelated places and is a hundred
    // pixels whatever the frame rate.
    expect(
      longest,
      `z${zoom}: longest stroke ${longest.toFixed(2)} px against p99 ${p99.toFixed(2)} px`,
    ).toBeLessThan(Math.max(p99 * 3, 4));
  }
});

/** How much of the canvas the wind has lit, in device pixels. */
const lit = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const canvas = document.querySelector('canvas') as HTMLCanvasElement | null;
    const ctx = document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx) return 0;
    ctx.canvas.width = canvas.width;
    ctx.canvas.height = canvas.height;
    ctx.drawImage(canvas, 0, 0);
    const data = ctx.getImageData(
      0,
      0,
      ctx.canvas.width,
      ctx.canvas.height,
    ).data;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0) > 120)
        lit += 1;
    }
    return lit;
  });

test('builds trails, and clears them when the camera moves', async ({
  page,
}) => {
  await page.evaluate(() => window.__weather?.field.setOpacity(0));
  const go = (lon: number, lat: number): Promise<void> =>
    page.evaluate(
      ([l, t]) =>
        window.__weather?.jump([l ?? 0, t ?? 0], 3) ?? Promise.resolve(),
      [lon, lat],
    );

  await go(45, -45);
  await page.waitForTimeout(2000);
  const settled = await lit(page);
  const count = await page.evaluate(
    () => window.__weather?.particles.count ?? 0,
  );
  // A trail is many pixels of ink per particle; a single frame's stroke would
  // light two or three.
  expect(
    settled / count,
    `${(settled / count).toFixed(1)} lit px per particle`,
  ).toBeGreaterThan(8);

  // Leave and come back. The trails that belonged to the old view are dropped,
  // so the first frame back has only its own strokes behind it.
  await go(-60, 10);
  await page.waitForTimeout(300);
  await go(45, -45);
  await page.waitForTimeout(40);
  const cleared = await lit(page);
  await page.waitForTimeout(1500);
  const rebuilt = await lit(page);

  expect(
    cleared,
    `cleared ${Math.round(cleared)} against settled ${Math.round(settled)}`,
  ).toBeLessThan(settled * (software ? 0.9 : 0.5));
  // Software rendering presents a tenth of the frames, so a second of fading
  // holds fewer, longer strokes; the direction is what is asserted.
  expect(rebuilt, `rebuilt ${Math.round(rebuilt)}`).toBeGreaterThan(
    cleared * (software ? 1.1 : 1.5),
  );
});

/**
 * Mean streak length, in device pixels: the lit ink over the particles that
 * are on screen and on the near side of the globe. One frame's stroke lights
 * two or three pixels per particle; a trail lights many more.
 */
const streak = (page: Page, background: number): Promise<number> =>
  Promise.all([
    lit(page).then((ink) => Math.max(0, ink - background)),
    page.evaluate(() => {
      const weather = window.__weather;
      if (!weather) return 1;
      const map = weather.map;
      const canvas = map.getCanvas();
      const states = weather.particles.readStates();
      let visible = 0;
      for (let i = 0; i < states.length / 4; i += 1) {
        const lon = states[i * 4] ?? 0;
        const lat = states[i * 4 + 1] ?? 0;
        if ((states[i * 4 + 2] ?? 0) <= 0) continue;
        const at = map.project([lon, lat]);
        if (at.x < 0 || at.y < 0) continue;
        if (at.x >= canvas.clientWidth || at.y >= canvas.clientHeight) continue;
        // The far side projects onto the disc too; unproject proves the side.
        const back = map.unproject([at.x, at.y]);
        if (Math.abs(back.lng - lon) > 0.5 || Math.abs(back.lat - lat) > 0.5)
          continue;
        visible += 1;
      }
      return Math.max(1, visible);
    }),
  ]).then(([ink, visible]) => ink / visible);

/**
 * What is lit without any particle: the sky and the globe's rim glow are
 * bright too, and at a low zoom they are most of the canvas.
 */
const background = async (page: Page): Promise<number> => {
  await page.evaluate(() => window.__weather?.toggleParticles(false));
  await page.waitForTimeout(300);
  const ink = await lit(page);
  await page.evaluate(() => window.__weather?.toggleParticles(true));
  return ink;
};

/** Three samples 300 ms apart, averaged. */
const meanStreak = async (page: Page, background: number): Promise<number> => {
  let sum = 0;
  for (let i = 0; i < 3; i += 1) {
    sum += await streak(page, background);
    await page.waitForTimeout(300);
  }
  return sum / 3;
};

test('keeps the trails while the globe turns slowly on its own', async ({
  page,
}) => {
  await page.evaluate(() => window.__weather?.field.setOpacity(0));
  // The two opening zooms of a host: a phone-sized and a desktop-sized globe.
  for (const zoom of [1.2, 2.6]) {
    await page.evaluate(
      (z) => window.__weather?.jump([70, 15], z) ?? Promise.resolve(),
      zoom,
    );
    const sky = await background(page);
    // Measured: the ink peaks about a second after a reseed and then settles
    // over several seconds, so both sides are read once it has settled.
    await page.waitForTimeout(4000);
    const still = await meanStreak(page, sky);
    // Turn at 1.2° of longitude a second, one camera step per frame, the way
    // a host's opening turn does, and measure while it turns.
    await page.evaluate(() => {
      const map = window.__weather?.map;
      if (!map) return;
      const target = window as unknown as { turning: boolean };
      target.turning = true;
      let last = performance.now();
      const step = (now: number): void => {
        const centre = map.getCenter();
        map.setCenter([centre.lng + (1.2 * (now - last)) / 1000, centre.lat]);
        last = now;
        if (target.turning) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    await page.waitForTimeout(3000);
    const turning = await meanStreak(page, sky);
    await page.evaluate(() => {
      (window as unknown as { turning: boolean }).turning = false;
    });
    expect(
      turning,
      `z${zoom}: streak ${turning.toFixed(1)} px turning, ${still.toFixed(1)} px still`,
    ).toBeGreaterThanOrEqual(still * 0.6);
  }
});

test('a drag still clears the trails at once', async ({ page }) => {
  await page.evaluate(() => window.__weather?.field.setOpacity(0));
  await page.evaluate(() => window.__weather?.jump([70, 15], 3));
  await page.waitForTimeout(2000);
  const settled = await lit(page);
  // A fast drag, 80 px a frame for eight frames (a fast flick at any frame
  // rate, still under the quarter-screen jump), then read the next frame.
  await page.evaluate(async () => {
    const map = window.__weather?.map;
    if (!map) return;
    for (let i = 0; i < 8; i += 1) {
      const now = map.getCenter();
      const centre = map.project([now.lng, now.lat]);
      map.setCenter(map.unproject([centre.x + 80, centre.y]));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    }
  });
  const dragged = await lit(page);
  expect(
    dragged,
    `dragged ${Math.round(dragged)} against settled ${Math.round(settled)}`,
  ).toBeLessThan(settled * (software ? 0.9 : 0.5));
});

test('setOpacity dims the particles at once, without dropping their trails', async ({
  page,
}) => {
  await page.evaluate(() => window.__weather?.field.setOpacity(0));
  await page.evaluate(() => window.__weather?.jump([70, 15], 3));
  const sky = await background(page);
  await page.waitForTimeout(4000);
  // The opacity applies where the trails are put on the map, so it acts on
  // the next frame: a few frames apart, the wind itself has not changed.
  const full = (await lit(page)) - sky;
  await page.evaluate(() => window.__weather?.particles.setOpacity(0.1));
  await page.waitForTimeout(200);
  const dim = (await lit(page)) - sky;
  await page.evaluate(() => window.__weather?.particles.setOpacity(1));
  await page.waitForTimeout(200);
  const back = (await lit(page)) - sky;
  // Lit means brighter than a third of white: at a tenth almost no stroke
  // stays above it; back at full, the same trails are there again.
  expect(dim, `dim ${dim} against full ${full}`).toBeLessThan(full * 0.3);
  expect(back, `back ${back} against full ${full}`).toBeGreaterThan(full * 0.8);
});
