# @geoql/maplibre-gl-weather

Weather fields and animated wind particles for [MapLibre GL JS](https://maplibre.org/) globe projections.

[![npm version](https://img.shields.io/npm/v/@geoql/maplibre-gl-weather.svg)](https://www.npmjs.com/package/@geoql/maplibre-gl-weather)
[![npm bundle size](https://img.shields.io/bundlephobia/minzip/@geoql/maplibre-gl-weather)](https://bundlephobia.com/package/@geoql/maplibre-gl-weather)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

[![oxlint](https://img.shields.io/badge/linter-oxlint-7c5dfa?logo=oxc)](https://oxc.rs)
[![tsdown](https://img.shields.io/badge/bundler-tsdown-3178c6)](https://tsdown.dev/)
[![typescript](https://img.shields.io/npm/dependency-version/@geoql/maplibre-gl-weather/dev/typescript?logo=TypeScript)](https://www.typescriptlang.org/)

**[Live demo](https://maplibre-gl-weather.geoql.in/?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather)** · [npm](https://www.npmjs.com/package/@geoql/maplibre-gl-weather)

Two MapLibre custom layers and the grid decoder they share:

- **`WeatherFieldLayer`** draws a quantised global grid as a smooth field, blending two forecast hours into each other.
- **`WindParticleLayer`** animates wind particles from an east/north pair of grids, with transform feedback in lon/lat.
- **`decodeGrid`** wraps the quantised bytes your server already ships, so a hover readout and the shader agree on every cell.

Both layers draw with MapLibre's `projectTile`, so they follow the globe through the mercator transition and the horizon clip without any matrix of their own.

## Context loss and reduced motion

MapLibre drops custom layers when the WebGL context is lost, so the host puts the
same instances back once it is restored; their GL objects are rebuilt on the next
render:

```ts
map.on('webglcontextrestored', () => {
  if (!map.getLayer(field.id)) map.addLayer(field);
  map.triggerRepaint();
});
```

`WindParticleLayer` defaults `animated` to `false` when the user prefers reduced
motion, so the particles draw once as a still frame and stop repainting. The
field layer never animates by itself: its two-frame blend moves only when you
call `setMix()`. Pass `animated: true` to override the particle default.

## Requirements

- MapLibre GL JS `>= 6.21.0`, on a map created with `projection: 'globe'` (mercator also works: the layers fall back to the projection matrix MapLibre supplies).
- A **WebGL2** context. Both layers use `R8` textures, and the particle layer uses transform feedback, neither of which WebGL1 has.
- Node.js `>= 24.0.0` to build from source (CI and `.nvmrc` use 26).

## Installation

```bash
# npm
npm install @geoql/maplibre-gl-weather maplibre-gl

# pnpm
pnpm add @geoql/maplibre-gl-weather maplibre-gl

# yarn
yarn add @geoql/maplibre-gl-weather maplibre-gl
```

## Usage

```typescript
import * as maplibregl from 'maplibre-gl';
import {
  WeatherFieldLayer,
  WindParticleLayer,
  decodeGrid,
} from '@geoql/maplibre-gl-weather';
import 'maplibre-gl/dist/maplibre-gl.css';

const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    projection: { type: 'globe' },
    sources: {
      satellite: {
        type: 'raster',
        tiles: [
          'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg',
        ],
        tileSize: 256,
      },
    },
    layers: [{ id: 'satellite', type: 'raster', source: 'satellite' }],
  },
  center: [70, 20],
  zoom: 1.7,
});

map.on('load', () => {
  const frame = decodeGrid(bytes, {
    field: 'tmax',
    run: '2026-12-05T00Z',
    day: '2026-12-05',
    width: 1440,
    height: 721,
    lonMin: -180,
    latMax: 90,
    step: 0.25,
    scale: 0.1,
    offset: -12,
    unit: '°C',
  });

  const field = new WeatherFieldLayer({
    frames: [frame],
    palette: ['#2b1c66', '#1f4fbf', '#7fd1a3', '#f2e38b', '#dd5a3c'],
  });
  map.addLayer(field);

  const particles = new WindParticleLayer({ u: windU, v: windV });
  map.addLayer(particles);

  map.on('mousemove', (event) => {
    const value = field.valueAt(event.lngLat.lng, event.lngLat.lat);
    console.log(value === null ? 'no data' : `${value.toFixed(1)} °C`);
  });
});
```

## The grid format

One field is one `Uint8Array` of `width × height` cells, row-major from the north:

| Property   | Meaning                                                           |
| ---------- | ----------------------------------------------------------------- |
| index      | `row * width + col`                                               |
| `row 0`    | `latMax` (the northern edge)                                      |
| `col 0`    | `lonMin` (the western edge)                                       |
| cell size  | `step` degrees in both directions                                 |
| value      | `offset + byte * scale`                                           |
| byte `255` | no data — `valueAt` returns `null`, the shader discards the pixel |

`decodeGrid(bytes, meta)` validates the byte count, holds the bytes without copying, and returns a `Grid` whose `valueAt(lon, lat)` is the cell lookup the shader performs (floored to a cell, so the readout and the texture sample the same texel centre).

## `WeatherFieldLayer`

| Option     | Type               | Default                       | Description                                                                                              |
| ---------- | ------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `id`       | `string`           | `'maplibre-gl-weather-field'` | Layer id                                                                                                 |
| `frames`   | `Grid[]`           | —                             | One frame, or two to blend between                                                                       |
| `mix`      | `number`           | `0`                           | `0` shows `frames[0]`, `1` shows `frames[1]`                                                             |
| `palette`  | `string[]`         | —                             | 1..256 stops (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`), low → high; a stop's alpha is honoured |
| `opacity`  | `number`           | `0.85`                        | Overall opacity                                                                                          |
| `fadeRamp` | `[number, number]` | off                           | Zoom range over which the field fades out, when you want it to                                           |
| `maxzoom`  | `number`           | `Infinity`                    | Zoom above which the field is not drawn at all                                                           |

| Method                    | Description                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `setFrames(frames, mix?)` | Replace the frame(s) on screen                                                                                     |
| `setMix(mix)`             | Move the blend, `0..1`                                                                                             |
| `setOpacity(opacity)`     | Set the overall opacity                                                                                            |
| `valueAt(lon, lat)`       | The value under the pointer, interpolated between the frames by `mix` — the same continuous blend the shader draws |

## `WindParticleLayer`

| Option  | Type     | Default                           | Description                                            |
| ------- | -------- | --------------------------------- | ------------------------------------------------------ |
| `id`    | `string` | `'maplibre-gl-weather-particles'` | Layer id                                               |
| `u`     | `Grid`   | —                                 | Eastward wind, m/s                                     |
| `v`     | `Grid`   | —                                 | Northward wind, m/s; `u` and `v` must share one grid   |
| `count` | `number` | one per 320 px²                   | Particles on screen, between 800 and 24 000            |
| `speed` | `number` | `1`                               | Screen-speed multiplier; 1 is about 80 px/s for 10 m/s |
| `fade`  | `number` | `0.9`                             | Overall particle opacity                               |
| `color` | `string` | `'rgba(255, 255, 255, 0.9)'`      | Particle colour                                        |
| `trail` | `number` | `0.9`                             | Seconds a stroke stays visible                         |

| Method                      | Description                               |
| --------------------------- | ----------------------------------------- |
| `setWind(u, v)`             | Replace the wind grids                    |
| `advect(lon, lat, seconds)` | Move one point along the wind, in degrees |
| `setOpacity(opacity)`       | Set the opacity at run time, `0`–`1`      |
| `getOpacity()`              | The opacity set with `setOpacity`         |

`advect` is the geographic twin of the GPU advection: real wind, real seconds, so longitude wraps at the antimeridian, latitude clamps at ±85°, and a cell with no wind leaves the particle where it is. It is exported so a hover readout, a test or a tooltip can ask the wind a question without reading the screen.

On screen the layer deliberately moves faster than real time: a 10 m/s wind crosses about 80 CSS pixels a second at every zoom, because the step is taken from the map's own scale (`map.project`) rather than from metres. Without that a 10 m/s wind would move a fraction of a pixel a frame at z5 and the field would look frozen. Each particle draws one frame's stroke into an offscreen buffer that fades over `trail` seconds, so the streaks are accumulated history and never a single long line; the buffer is dropped whenever the camera moves, except for a slow drift (slower than 0.06 of the canvas diagonal a second, with no zoom, bearing or pitch change), so a globe that turns slowly on its own keeps its streaks. `setOpacity` scales the trails where they are put on the map, so it dims the streaks at once without dropping them.

## How it works

1. **Tiles, not a quad.** The field layer draws the world as sixteen z2 tiles, each meshed by `createTileMesh`. The north and south edges of the polar rows are extended to MapLibre's pole sentinel (`y = ±32767`), so the globe has a filled cap instead of the black hole a hand-built mercator quad leaves.
2. **`projectTile`, not `mainMatrix`.** The vertex shader calls `projectTile(a_pos)`, which follows the globe, the mercator transition and the horizon clip. Programs are compiled per `shaderData.variantName`, and `#version 300 es` always precedes MapLibre's prelude.
3. **Two `R8` textures.** Each frame is uploaded as one byte per cell; the fragment shader samples both, mixes them, and looks the byte up in a 256-texel palette ramp.
4. **Transform feedback in lon/lat.** Particle state (lon, lat, age, seed) ping-pongs between two vertex buffers. Advection is `metres per second → degrees` with a `cos(lat)` longitude correction, and each particle draws as a short streak along its wind vector, so nothing depends on the viewport or the zoom.

## Demo

The demo in `example/` runs at [maplibre-gl-weather.geoql.in](https://maplibre-gl-weather.geoql.in).

It draws a **real** NOAA GFS 0.25° snapshot, committed under `example/public/data/`
(2026-12-04 12Z, T2M at f003 and f006 plus the 10 m wind, 1.2 MB gzipped, public
domain). `example/scripts/fetch-gfs.ts` regenerates it from NOAA's public
`noaa-gfs-bdp-pds` S3 endpoint by HTTP range request off the run's `.idx` files, then
decodes with `cfgrib` and quantises to the package's u8 grid:

```bash
node example/scripts/fetch-gfs.ts            # newest complete run
node example/scripts/fetch-gfs.ts --run 20261204/12
```

The demo reads the gzipped `.grid` files, decodes them with `decodeGrid`, and
needs no key and no private feed. The page shows the run it is drawing.

```bash
pnpm install
pnpm run dev:demo     # build the library, then the demo dev server
pnpm run build:demo   # build the library, then the demo
```

## Contributing

1. Fork and create a feature branch from `main`
2. Make changes following [conventional commits](https://www.conventionalcommits.org/)
3. Ensure commits are signed ([why?](https://withblue.ink/2020/05/17/how-and-why-to-sign-git-commits.html))
4. Submit a PR

```bash
pnpm install
pnpm test
pnpm build
pnpm lint
pnpm format
pnpm typecheck
```

See [AGENTS.md](./AGENTS.md) for the house rules this repo enforces.

## More from the author

- [maplibre-gl-starfield](https://maplibre-gl-starfield.geoql.in/?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather) — starfield skybox for MapLibre globes
- [maplibre-gl-wind](https://maplibre-gl-wind.geoql.in/?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather) — wind particle animation layer
- [maplibre-gl-snow](https://maplibre-gl-snow.geoql.in/?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather) — WebGPU snow particle layer
- [maplibre-gl-compare](https://maplibre-gl-compare.geoql.in/?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather) — swipe-style map comparison control
- [v-maplibre](https://v-maplibre.geoql.in/?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather) — 50+ Vue 3 components for MapLibre GL

See every project at [vinayakkulkarni.dev/projects](https://vinayakkulkarni.dev/projects?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather) and [geoql.in](https://geoql.in/?utm_source=github&utm_medium=readme&utm_campaign=maplibre-gl-weather).

## License

[MIT](./LICENSE)
