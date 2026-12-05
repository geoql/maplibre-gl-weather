import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  WeatherFieldLayer,
  WindParticleLayer,
  decodeGrid,
  type Grid,
  type GridMeta,
} from '@geoql/maplibre-gl-weather';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './style.css';
import { installDebugOverlay } from './debug-overlay';
import { keepMapSized } from './map-size';

maplibregl.setWorkerUrl(workerUrl);

/** The demo's palette: cold → warm, the same list as the legend. */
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

/**
 * The band the palette is spread over, in °C.
 *
 * The grid's bytes cover −47…+41 °C (the quantisation range, chosen so no
 * weather on Earth clips). Painting that whole span would put every temperate
 * cell in one colour, so the demo spreads the ramp over the band a reader
 * actually cares about and clamps the tails to the end colours.
 */
const DISPLAY_BAND: readonly [number, number] = [-20, 45];

/** Interpolate the palette stops at `t` in 0..1, as `#rrggbb`. */
function mixStops(t: number): string {
  const last = PALETTE.length - 1;
  const position = Math.min(Math.max(t, 0), 1) * last;
  const low = Math.min(Math.floor(position), last - 1);
  const high = low + 1;
  const f = position - low;
  const channels = [0, 1, 2].map((channel) => {
    const a = PALETTE[low]?.slice(1 + channel * 2, 3 + channel * 2) ?? '00';
    const b = PALETTE[high]?.slice(1 + channel * 2, 3 + channel * 2) ?? '00';
    const value = Number.parseInt(a, 16) * (1 - f) + Number.parseInt(b, 16) * f;
    return Math.round(value).toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

/**
 * The 256-stop palette the layer samples, positioned by {@link DISPLAY_BAND}.
 * The layer maps a byte to a ramp texel, so this is a palette, not a shader
 * change: the grid stays the 8-bit wire format.
 */
function displayPalette(offset: number, scale: number): string[] {
  const [low, high] = DISPLAY_BAND;
  const byteLow = (low - offset) / scale;
  const byteHigh = (high - offset) / scale;
  return Array.from({ length: 256 }, (_, byte) => {
    const colour = mixStops((byte - byteLow) / (byteHigh - byteLow));
    // `?ramp=clear` leaves everything at or under 5 °C transparent, to show a
    // ramp that carries its own alpha (a dry cell that is no wash at all).
    const clear = params.get('ramp') === 'clear' && offset + byte * scale <= 5;
    return clear ? `${colour}00` : colour;
  });
}

interface FrameMeta {
  hour: number;
  day: string;
  unit: string;
  offset: number;
  scale: number;
  file: string;
}

interface Manifest {
  source: string;
  attribution: string;
  run: string;
  runIso: string;
  grid: {
    width: number;
    height: number;
    lonMin: number;
    latMax: number;
    step: number;
  };
  frames: FrameMeta[];
  wind: {
    u: string;
    v: string;
    hour: number;
    unit: string;
    offset: number;
    scale: number;
  };
}

/** The demo's test surface: what a headless check reads, nothing more. */
export interface WeatherDebug {
  ready: boolean;
  run: string;
  map: maplibregl.Map;
  field: WeatherFieldLayer;
  particles: WindParticleLayer;
  pointer: [number, number] | null;
  setMix(mix: number): void;
  sample(lon: number, lat: number): [number, number, number, number];
  project(lon: number, lat: number): [number, number];
  toggleParticles(on: boolean): void;
  jump(center: [number, number], zoom: number): Promise<void>;
  spin(ms: number): Promise<{ fps: number; p95: number; frames: number }>;
  loseContext(): boolean;
  restoreContext(): void;
  /** Frames MapLibre has painted since load. */
  renders(): number;
}

declare global {
  interface Window {
    __weather?: WeatherDebug;
    __weatherError?: string;
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
}

const params = new URLSearchParams(window.location.search);
const qa = params.has('qa');
const reducedMotion = window.matchMedia(
  '(prefers-reduced-motion: reduce)',
).matches;
const narrow = window.matchMedia('(max-width: 720px)').matches;

document.documentElement.style.setProperty('--ramp', PALETTE.join(', '));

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
        attribution: '© EOX IT Services GmbH — S2 Cloudless',
      },
    },
    layers: [{ id: 'satellite', type: 'raster', source: 'satellite' }],
    sky: { 'atmosphere-blend': 0.35, 'sky-color': '#0b0d14' },
  },
  center: [70, 20],
  zoom: 1.7,
  maxPitch: 70,
  // Only the QA harness reads the framebuffer back; a normal visitor does not
  // pay for `preserveDrawingBuffer`.
  ...(qa ? { canvasContextAttributes: { preserveDrawingBuffer: true } } : {}),
});

if (!narrow) {
  map.addControl(
    new maplibregl.NavigationControl({ visualizePitch: true }),
    'top-right',
  );
}

// `?debug=1` reports what a phone cannot show a desktop inspector: the viewport
// against the canvas backing store, the GL limits, and how much of the basemap
// arrived.
if (params.has('debug')) installDebugOverlay(map);

// A canvas measured before the stylesheet applied is never measured again; see
// `keepMapSized`.
keepMapSized(map);

const $blend = byId<HTMLInputElement>('blend');
const $blendValue = byId<HTMLOutputElement>('blend-value');
const $particles = byId<HTMLInputElement>('particles');
const $readout = byId<HTMLOutputElement>('readout');
const $readoutLabel = byId<HTMLElement>('readout-label');
const $run = byId<HTMLElement>('run-label');
const $source = byId<HTMLElement>('source-label');
const $legendLow = byId<HTMLElement>('legend-low');
const $legendHigh = byId<HTMLElement>('legend-high');

const scratch = document.createElement('canvas');
let contextLoss: WEBGL_lose_context | null = null;
let renderCount = 0;
map.on('render', () => {
  renderCount += 1;
});
let scrubbing = reducedMotion;
let ready = false;
let field: WeatherFieldLayer | null = null;
let particles: WindParticleLayer | null = null;

const debug: WeatherDebug = {
  ready: false,
  run: '',
  map,
  get field(): WeatherFieldLayer {
    if (!field) throw new Error('the field layer is not ready');
    return field;
  },
  get particles(): WindParticleLayer {
    if (!particles) throw new Error('the particle layer is not ready');
    return particles;
  },
  pointer: null,
  setMix(mix: number) {
    scrubbing = true;
    field?.setMix(mix);
    $blend.value = String(Math.round(mix * 1000));
    $blendValue.value = `${Math.round(mix * 100)}%`;
  },
  sample(lon: number, lat: number) {
    const canvas = map.getCanvas();
    const context = scratch.getContext('2d', { willReadFrequently: true });
    if (!context) return [0, 0, 0, 0];
    scratch.width = canvas.width;
    scratch.height = canvas.height;
    context.drawImage(canvas, 0, 0);
    const point = map.project([lon, lat]);
    const ratio = canvas.width / canvas.clientWidth;
    const x = Math.round(point.x * ratio);
    const y = Math.round(point.y * ratio);
    if (x < 0 || y < 0 || x >= scratch.width || y >= scratch.height) {
      return [0, 0, 0, 0];
    }
    const data = context.getImageData(x, y, 1, 1).data;
    return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0];
  },
  project(lon: number, lat: number) {
    const point = map.project([lon, lat]);
    return [point.x, point.y];
  },
  toggleParticles(on: boolean) {
    if (on && particles && !map.getLayer(particles.id)) map.addLayer(particles);
    if (!on && particles && map.getLayer(particles.id)) {
      map.removeLayer(particles.id);
    }
    map.triggerRepaint();
  },
  jump(center: [number, number], zoom: number) {
    return new Promise((resolve) => {
      map.jumpTo({ center, zoom });
      map.once('idle', () => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });
  },
  spin(ms: number) {
    return new Promise((resolve) => {
      // Count frames MapLibre actually painted, not rAF ticks: a GPU-bound
      // paint still lets the main thread idle at vsync.
      const stamps: number[] = [];
      const start = performance.now();
      let bearing = map.getBearing();
      const onRender = (): void => {
        stamps.push(performance.now());
        bearing = (bearing + 0.35) % 360;
        map.setBearing(bearing);
        if (performance.now() - start < ms) return;
        map.off('render', onRender);
        const deltas = stamps.slice(1).map((t, i) => t - (stamps[i] ?? t));
        const sorted = [...deltas].sort((a, b) => a - b);
        const seconds = (performance.now() - start) / 1000;
        resolve({
          frames: stamps.length,
          fps: stamps.length / seconds,
          p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        });
      };
      map.on('render', onRender);
      map.triggerRepaint();
    });
  },
  loseContext() {
    const gl = map.getCanvas().getContext('webgl2');
    // A lost context answers getExtension() with null, so keep the extension.
    contextLoss = gl?.getExtension('WEBGL_lose_context') ?? null;
    if (!contextLoss) return false;
    contextLoss.loseContext();
    return true;
  },
  restoreContext() {
    contextLoss?.restoreContext();
    map.triggerRepaint();
  },
  renders() {
    return renderCount;
  },
};

window.__weather = debug;

/**
 * Fetch a gzipped u8 grid and decode it with the package's own decoder.
 *
 * Static hosts differ: one sends `.gz` with `Content-Encoding: gzip` (the
 * browser already inflated it), another sends the file as-is. The gzip magic
 * says which happened, so this works on both without trusting a header.
 */
async function loadGrid(url: string, meta: GridMeta): Promise<Grid> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  const raw = new Uint8Array(await response.arrayBuffer());
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return decodeGrid(raw, meta);
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('this browser cannot decompress the sample grid');
  }
  const stream = new Blob([raw])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const bytes = await new Response(stream).arrayBuffer();
  return decodeGrid(new Uint8Array(bytes), meta);
}

const meta = (
  manifest: Manifest,
  frame: FrameMeta | Manifest['wind'],
  fieldName: GridMeta['field'],
): GridMeta => ({
  field: fieldName,
  run: manifest.runIso,
  day: 'day' in frame ? frame.day : (manifest.run.split(' ')[0] ?? ''),
  width: manifest.grid.width,
  height: manifest.grid.height,
  lonMin: manifest.grid.lonMin,
  latMax: manifest.grid.latMax,
  step: manifest.grid.step,
  scale: frame.scale,
  offset: frame.offset,
  unit: frame.unit,
});

async function setup(): Promise<void> {
  $readout.value = 'loading NOAA GFS…';
  const manifest = (await fetch('data/manifest.json').then((response) => {
    if (!response.ok) throw new Error(`${response.status} data/manifest.json`);
    return response.json();
  })) as Manifest;

  const frames = await Promise.all(
    manifest.frames.map((frame) =>
      loadGrid(`data/${frame.file}`, meta(manifest, frame, 'tmax')),
    ),
  );
  const windU = await loadGrid(
    `data/${manifest.wind.u}`,
    meta(manifest, manifest.wind, 'wind-u'),
  );
  const windV = await loadGrid(
    `data/${manifest.wind.v}`,
    meta(manifest, manifest.wind, 'wind-v'),
  );

  const column = new WeatherFieldLayer({
    frames,
    palette: displayPalette(
      manifest.frames[0]?.offset ?? -80,
      manifest.frames[0]?.scale ?? 0.5,
    ),
    opacity: 0.85,
  });
  const streaks = new WindParticleLayer({
    u: windU,
    v: windV,
    color: narrow ? 'rgba(255, 255, 255, 0.85)' : 'rgba(255, 255, 255, 0.75)',
    animated: !reducedMotion,
  });

  field = column;
  particles = streaks;

  // The legend describes the band the palette is spread over, not the
  // quantisation range; the tails clamp to the end colours.
  $legendLow.textContent = `${DISPLAY_BAND[0]} °C`;
  $legendHigh.textContent = `+${DISPLAY_BAND[1]} °C`;

  $run.textContent = `${manifest.run} · f${manifest.frames[0]?.hour ?? 3} + f${
    manifest.frames[1]?.hour ?? 6
  }`;
  $source.textContent = manifest.source;
  $readout.value = 'move over the globe';

  if (!map.getLayer(column.id)) map.addLayer(column);
  if (!map.getLayer(streaks.id)) map.addLayer(streaks);

  // MapLibre removes custom layers when the WebGL context is lost, so the host
  // puts the same instances back once it is restored; their GL objects are
  // rebuilt on the next render. The style reports "not done loading" for a few
  // frames after the restore, hence the retry.
  const readd = (attempt = 0): void => {
    if (attempt > 300) return;
    if (!map.isStyleLoaded()) {
      requestAnimationFrame(() => readd(attempt + 1));
      return;
    }
    if (!map.getLayer(column.id)) map.addLayer(column);
    if (!map.getLayer(streaks.id)) map.addLayer(streaks);
    map.triggerRepaint();
  };
  map.on('webglcontextrestored', () => readd());

  if (!reducedMotion) {
    const started = performance.now();
    const loop = (now: number): void => {
      if (!scrubbing) {
        const mix = ((now - started) % 4000) / 4000;
        column.setMix(mix);
        $blend.value = String(Math.round(mix * 1000));
        $blendValue.value = `${Math.round(mix * 100)}%`;
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  } else {
    column.setMix(0);
    $blendValue.value = '0%';
  }

  ready = true;
  debug.ready = true;
  debug.run = manifest.run;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      $readout.value = 'move over the globe';
    }),
  );
}

map.on('load', () => {
  setup().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    window.__weatherError = message;
    $readout.value = message;
    $readoutLabel.textContent = 'Data failed';
    console.error('weather demo:', message);
  });
});

$blend.addEventListener('input', () => {
  scrubbing = true;
  const mix = Number($blend.value) / 1000;
  field?.setMix(mix);
  $blendValue.value = `${Math.round(mix * 100)}%`;
});

$particles.addEventListener('change', () => {
  debug.toggleParticles($particles.checked);
});

map.on('mousemove', (event) => {
  debug.pointer = [event.lngLat.lng, event.lngLat.lat];
  if (!field) return;
  const value = field.valueAt(event.lngLat.lng, event.lngLat.lat);
  $readoutLabel.textContent = 'Temperature at cursor';
  $readout.value = value === null ? 'no data' : `${value.toFixed(1)} °C`;
});

map.on('mouseout', () => {
  if (ready) $readout.value = 'move over the globe';
});

if (reducedMotion) {
  $particles.checked = false;
}
