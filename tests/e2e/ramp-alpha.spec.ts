import { expect, test, type Page } from '@playwright/test';
import { TEMPERATURE_ORACLE } from '../fixtures/field-oracle';

/**
 * A ramp stop that carries alpha is honoured: a cell whose colour is transparent
 * shows the basemap, a cell whose colour is opaque shows the ramp. The demo's
 * `?ramp=clear` makes every value at or under 5 °C transparent. Moscow is
 * −5.3 °C and the Sahara 21.5 °C in the GFS snapshot (GRIB2 via eccodes, see
 * `tests/fixtures/field-oracle.ts`), so the expected outcome comes from the file,
 * not from the shader.
 */
const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type Sample = [number, number, number, number];

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }),
  );
}

/** The canvas pixel at a place, at a zoom where one pixel is inside one cell. */
async function pixelAt(
  page: Page,
  lon: number,
  lat: number,
  opacity: number,
): Promise<Sample> {
  await page.evaluate(
    ([x, y, o]) => {
      window.__weather?.toggleParticles(false);
      window.__weather?.setMix(0);
      window.__weather?.field.setOpacity(o ?? 1);
      return window.__weather?.jump([x ?? 0, y ?? 0], 5);
    },
    [lon, lat, opacity],
  );
  await settle(page);
  return page.evaluate(
    ([x, y]) => window.__weather?.sample(x ?? 0, y ?? 0) ?? [0, 0, 0, 0],
    [lon, lat],
  ) as Promise<Sample>;
}

test('a transparent ramp stop shows the basemap, an opaque one the ramp', async ({
  page,
}) => {
  await page.route('https://tiles.maps.eox.at/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: TILE,
    }),
  );
  await page.goto('/?qa=1&ramp=clear');
  await page.waitForFunction(() => window.__weather?.ready === true, null, {
    timeout: 60_000,
  });
  const cold = TEMPERATURE_ORACLE.find((point) => point.name === 'Moscow');
  const warm = TEMPERATURE_ORACLE.find((point) => point.name === 'Sahara');
  expect(cold?.celsius, 'Moscow is below the clear threshold').toBeLessThan(0);
  expect(warm?.celsius, 'the Sahara is above it').toBeGreaterThan(15);
  if (cold === undefined || warm === undefined) return;

  const coldBase = await pixelAt(
    page,
    cold.cellLon + 0.125,
    cold.cellLat - 0.125,
    0,
  );
  const coldField = await pixelAt(
    page,
    cold.cellLon + 0.125,
    cold.cellLat - 0.125,
    1,
  );
  const warmBase = await pixelAt(
    page,
    warm.cellLon + 0.125,
    warm.cellLat - 0.125,
    0,
  );
  const warmField = await pixelAt(
    page,
    warm.cellLon + 0.125,
    warm.cellLat - 0.125,
    1,
  );

  const distance = (a: Sample, b: Sample): number =>
    Math.max(
      Math.abs(a[0] - b[0]),
      Math.abs(a[1] - b[1]),
      Math.abs(a[2] - b[2]),
    );
  expect(
    distance(coldField, coldBase),
    'Moscow shows the basemap through a transparent stop',
  ).toBeLessThanOrEqual(3);
  expect(
    distance(warmField, warmBase),
    'the Sahara shows its ramp colour',
  ).toBeGreaterThan(40);
});
