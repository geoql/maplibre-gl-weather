import { expect, test, type Page } from '@playwright/test';
import { TEMPERATURE_ORACLE, WIND_ORACLE } from '../fixtures/field-oracle';

interface WeatherDebug {
  ready: boolean;
  run: string;
  map: {
    project(point: [number, number]): { x: number; y: number };
    unproject(point: [number, number]): { lng: number; lat: number };
    getCanvas(): HTMLCanvasElement;
    once(event: string, listener: () => void): void;
    getCenter(): { lng: number; lat: number };
    setCenter(centre: [number, number] | { lng: number; lat: number }): void;
  };
  pointer: [number, number] | null;
  field: {
    id: string;
    valueAt(lon: number, lat: number): number | null;
    setOpacity(opacity: number): void;
    setMix(mix: number): void;
  };
  particles: {
    id: string;
    count: number;
    animated: boolean;
    advect(
      lon: number,
      lat: number,
      seconds: number,
    ): readonly [number, number];
    readStates(limit?: number): Float32Array;
    setOpacity(opacity: number): void;
  };
  setMix(mix: number): void;
  sample(lon: number, lat: number): [number, number, number, number];
  project(lon: number, lat: number): [number, number];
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
// The demo's GFS snapshot is quantised with offset -80 °C and scale 0.5 °C, on
// a 0.25° lattice.
const OFFSET = -80;
const SCALE = 0.5;
const GRID_STEP = 0.25;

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

test('draws each place its own temperature, not its antipode', async ({
  page,
}) => {
  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
    window.__weather?.setMix(0);
  });
  await settle(page);

  for (const point of TEMPERATURE_ORACLE) {
    // The readout is checked at the place itself. The pixel is checked at the
    // centre of the same cell, because the shader samples bilinearly and a cell
    // corner blends four cells (up to 9 °C apart across the Andes).
    const sampleLon = point.cellLon + GRID_STEP / 2;
    const sampleLat = point.cellLat - GRID_STEP / 2;
    // Centre the point and zoom in: at z5 one screen pixel spans 0.18 of a cell,
    // so the sampled pixel is that cell's value and not a blend of neighbours.
    // (The globe fades out over z6..z9, so z5 is the last fully opaque zoom.)
    await page.evaluate(
      ([lon, lat]) => window.__weather?.jump([lon ?? 0, lat ?? 0], 5),
      [sampleLon, sampleLat],
    );
    await settle(page);

    const { rgb, hover, pixel } = await page.evaluate(
      ([lon, lat, centreLon, centreLat]) => ({
        rgb: window.__weather?.sample(centreLon ?? 0, centreLat ?? 0) ?? [
          0, 0, 0, 0,
        ],
        hover: window.__weather?.field.valueAt(lon ?? 0, lat ?? 0) ?? null,
        pixel:
          window.__weather?.field.valueAt(centreLon ?? 0, centreLat ?? 0) ??
          null,
      }),
      [point.lon, point.lat, sampleLon, sampleLat],
    );

    // The expected value comes from the GRIB2 file through eccodes (see
    // `tests/fixtures/field-oracle.ts`), never from `valueAt`, which is the
    // lookup under test. 0.3 °C is the quantisation step's half plus slack; the
    // oracle is this cell's own value, so anything beyond is a wrong cell.
    expect(hover, `${point.name} hover`).not.toBeNull();
    expect(
      Math.abs((hover ?? 0) - point.celsius),
      `${point.name} hover reads this cell`,
    ).toBeLessThanOrEqual(0.3);
    expect(
      Math.abs((pixel ?? 0) - point.celsius),
      `${point.name} cell centre reads this cell`,
    ).toBeLessThanOrEqual(0.3);

    // The readout and the pixel are one value: the shader samples the same cell.
    const byte = Math.round((point.celsius - OFFSET) / SCALE);
    const expected = rampColor(byte);
    for (let i = 0; i < 3; i += 1) {
      expect(
        Math.abs((rgb[i] ?? 0) - (expected[i] ?? 0)),
        `${point.name} pixel channel ${i}`,
      ).toBeLessThanOrEqual(8);
    }
    expect(
      Math.abs(nearestByte(rgb) - byte),
      `${point.name} pixel ramp entry`,
    ).toBeLessThanOrEqual(1);

    // The defect this replaces: the field was rotated 180° about the earth's
    // axis, so every place drew its antipode's temperature. Where the two
    // differ, the near value must win.
    if (Math.abs(point.celsius - point.antipodeCelsius) > 2) {
      expect(
        Math.abs((hover ?? 0) - point.antipodeCelsius),
        `${point.name} is not its antipode's value`,
      ).toBeGreaterThan(2);
    }
  }
});

test('fills the viewport when the stylesheet lands after the map', async ({
  page,
}) => {
  // On a slow link the stylesheet applies after the map has been constructed, so
  // MapLibre measures an unstyled container: a 393 px phone gives a 377 px box
  // (body margin) and the wrong height. `#map` is `inset: 0` once the CSS lands,
  // so the container never changes size again and its ResizeObserver never
  // corrects the canvas — the globe stays in a band at the top of a half-size
  // buffer, and the rest of the screen is black. This is the portrait defect
  // seen on a real iPhone, reproduced without one.
  await page.route('**/*.css', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await page.reload();
  await page.waitForFunction(() => window.__weather?.ready === true, null, {
    timeout: 90_000,
  });
  // Give a late resize every chance to happen; the defect is that none does.
  await page.waitForTimeout(2000);
  await settle(page);

  const box = await page.evaluate(() => {
    const container = document.getElementById('map') as HTMLElement | null;
    const canvas = document.querySelector('canvas') as HTMLCanvasElement | null;
    if (!container || !canvas) return null;
    const ctx = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    });
    const rows = 120;
    const profile: number[] = [];
    if (ctx) {
      ctx.canvas.width = 60;
      ctx.canvas.height = rows;
      ctx.drawImage(canvas, 0, 0, 60, rows);
      const data = ctx.getImageData(0, 0, 60, rows).data;
      for (let y = 0; y < rows; y += 1) {
        let max = 0;
        for (let x = 0; x < 60; x += 1) {
          const i = (y * 60 + x) * 4;
          const lum = (data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0);
          if (lum > max) max = lum;
        }
        profile.push(max);
      }
    }
    return {
      container: [container.clientWidth, container.clientHeight],
      canvasCss: [canvas.clientWidth, canvas.clientHeight],
      canvasPixels: [canvas.width, canvas.height],
      dpr: window.devicePixelRatio,
      profile,
    };
  });
  expect(box).not.toBeNull();

  // The backing store must cover the container: no half-size canvas.
  expect(box?.canvasCss, 'canvas fills its container').toEqual(box?.container);
  expect(
    box?.canvasPixels,
    'backing store is the CSS box at the device ratio',
  ).toEqual([
    Math.round((box?.container[0] ?? 0) * (box?.dpr ?? 1)),
    Math.round((box?.container[1] ?? 0) * (box?.dpr ?? 1)),
  ]);

  // And the picture proves it: no fully black band inside the drawn globe.
  const profile = box?.profile ?? [];
  const first = profile.findIndex((max) => max > 12);
  const last =
    profile.length - 1 - [...profile].reverse().findIndex((max) => max > 12);
  const holes: number[] = [];
  for (let y = first; y <= last; y += 1) {
    if ((profile[y] ?? 0) <= 12) holes.push(y);
  }
  expect(first, 'the globe is drawn').toBeGreaterThanOrEqual(0);
  expect(holes, 'no black band inside the globe').toEqual([]);
});

test('moves particles along the real 10 m wind', async ({ page }) => {
  await page.evaluate(() => window.__weather?.toggleParticles(true));
  await settle(page);

  // One minute of travel, converted on the sphere by hand rather than by
  // asking the layer: 111 320 m per degree, cos(lat) on the longitude axis.
  // `advect` is the geographic twin of the advection: real wind, real seconds.
  // The grid is quantised at 0.5 m/s, so the magnitude is checked to 10 % and
  // the direction exactly.
  const seconds = 60;
  const metresPerDegree = 111_320;

  for (const wind of WIND_ORACLE) {
    const next = await page.evaluate(
      ([lon, lat, dt]) =>
        window.__weather?.particles.advect(lon ?? 0, lat ?? 0, dt ?? 0) ?? [
          0, 0,
        ],
      [wind.lon, wind.lat, seconds],
    );
    const deltaLon = (next[0] ?? 0) - wind.lon;
    const deltaLat = (next[1] ?? 0) - wind.lat;
    const expectedLon =
      (wind.u * seconds) /
      (metresPerDegree * Math.cos((wind.lat * Math.PI) / 180));
    const expectedLat = (wind.v * seconds) / metresPerDegree;

    // Sign first: the belt's direction is the point of the check.
    expect(
      Math.sign(deltaLon),
      `${wind.name} moves east when u is eastward`,
    ).toBe(Math.sign(wind.u));
    expect(
      Math.sign(deltaLat),
      `${wind.name} moves north when v is northward`,
    ).toBe(Math.sign(wind.v));
    // Then magnitude, to 10 %: a lookup that reads the antipode is out by a
    // factor, not by a rounding error.
    expect(
      Math.abs(deltaLon - expectedLon),
      `${wind.name} u travel`,
    ).toBeLessThanOrEqual(Math.abs(expectedLon) * 0.1 + 0.005);
    expect(
      Math.abs(deltaLat - expectedLat),
      `${wind.name} v travel`,
    ).toBeLessThanOrEqual(Math.abs(expectedLat) * 0.1 + 0.005);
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

  // The cap is painted from the grid's own rows up to the pole, not from the
  // 85 degree row and not from the basemap: the pixel must be the colour of the
  // grid's value at the point sampled.
  const grid = await page.evaluate(
    () => window.__weather?.field.valueAt(0, 89.5) ?? null,
  );
  expect(grid).not.toBeNull();
  const cap = nearestByte(withField);
  const expected = Math.round(((grid ?? 0) - OFFSET) / SCALE);
  expect(Math.abs(cap - expected)).toBeLessThanOrEqual(3);
});

test('draws the cap with the latitude it is at, not a fan of the 85° row', async ({
  page,
}) => {
  await page.evaluate(() => {
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
  });
  // The pole straight on, close enough that the whole cap is in view.
  await page.evaluate(async () => {
    await window.__weather?.jump([0, 90], 2.2);
  });
  await page.evaluate(() => window.__weather?.setMix(0));
  await settle(page);

  // The cap spans 85.05° to 90°, and the GFS grid has a row every 0.25° up to
  // the pole. A point at 89.5° or 88° must show the grid's own value there. A
  // cap stretched from the 85.05° row instead gives each longitude the value it
  // has at 85.05°, a wedge per longitude that meets at the pole.
  const lo = Math.round((BAND[0] - OFFSET) / SCALE);
  const hi = Math.round((BAND[1] - OFFSET) / SCALE);
  const misses: string[] = [];
  for (const lat of [89.5, 88]) {
    for (let lon = -165; lon < 180; lon += 30) {
      const point = await page.evaluate(
        ([x, y]) => {
          const w = window.__weather;
          return {
            pixel: w?.sample(x ?? 0, y ?? 0) ?? [0, 0, 0, 0],
            value: w?.field.valueAt(x ?? 0, y ?? 0) ?? null,
          };
        },
        [lon, lat],
      );
      expect(
        point.value,
        `the grid has a value at ${lon}, ${lat}`,
      ).not.toBeNull();
      // The colour the ramp gives that grid byte (the band's ends hold past
      // it), against the pixel drawn: a few levels of rounding, no more.
      const byte = Math.round(((point.value ?? 0) - OFFSET) / SCALE);
      const colour = rampColor(Math.min(Math.max(byte, lo), hi));
      const off = Math.max(
        ...colour.map((c, i) => Math.abs(c - (point.pixel[i] ?? 0))),
      );
      if (off > 12) {
        misses.push(
          `${lon}, ${lat}: drew rgb(${point.pixel.slice(0, 3)}), the grid's ${point.value} °C is rgb(${colour})`,
        );
      }
    }
  }
  expect(misses).toEqual([]);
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
    // The field's colour is what is sampled below; the particles would draw over
    // it, so the check is that the field comes back, not that a pixel is clean.
    window.__weather?.toggleParticles(false);
    window.__weather?.field.setOpacity(1);
  });
  // Zoom in on one cell centre: at the default camera a screen pixel spans
  // ~1.7 cells, so the sampled pixel is a bilinear blend and not one value.
  await page.evaluate(() => window.__weather?.jump([70.125, 29.875], 5));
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
  // The host re-adds the layers once the restored style reports loaded; the
  // particles come back with the field, so they are taken off again before the
  // field's own colour is read.
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.__weather?.toggleParticles(false));
  await settle(page);

  const value = await page.evaluate(
    () => window.__weather?.field.valueAt(70.125, 29.875) ?? null,
  );
  const byte = Math.round(((value ?? 0) - OFFSET) / SCALE);
  const expected = rampColor(byte);
  // A software renderer takes a while to rebuild the textures, so wait for the
  // colour rather than for a fixed number of milliseconds: the property under
  // test is that the field comes back, not how fast.
  await expect
    .poll(
      async () => {
        const sampled = await page.evaluate(
          () => window.__weather?.sample(70.125, 29.875) ?? [0, 0, 0, 0],
        );
        return Math.max(
          ...expected.map((channel, i) =>
            Math.abs((sampled[i] ?? 0) - channel),
          ),
        );
      },
      {
        timeout: 20_000,
        message: 'the field is drawn again after the restore',
      },
    )
    .toBeLessThanOrEqual(10);

  // The frame counter below needs a layer that repaints; the particles are the
  // one that does, so they go back on now that the field has been read.
  await page.evaluate(() => window.__weather?.toggleParticles(true));
  await settle(page);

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

    // One cell centre at a zoom where one screen pixel is inside a single cell.
    await page.evaluate(() => window.__weather?.jump([70.125, 29.875], 5));
    await settle(page);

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
