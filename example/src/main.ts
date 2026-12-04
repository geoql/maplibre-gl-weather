import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  WeatherFieldLayer,
  WindParticleLayer,
  type Grid,
} from '@geoql/maplibre-gl-weather';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './style.css';
import { PALETTE, temperature, windU, windV } from './sample';

maplibregl.setWorkerUrl(workerUrl);

/** The demo's test surface: what a headless check reads, nothing more. */
export interface WeatherDebug {
  ready: boolean;
  field: WeatherFieldLayer;
  particles: WindParticleLayer;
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

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
}

const frames: readonly Grid[] = [temperature(0), temperature(1)];
const field = new WeatherFieldLayer({
  frames,
  palette: PALETTE,
  opacity: 0.85,
  fadeRamp: [6, 9],
});
const narrow = window.matchMedia('(max-width: 720px)').matches;
const particles = new WindParticleLayer({
  u: windU,
  v: windV,
  count: narrow ? 9_000 : 20_000,
  speed: 400,
  trail: narrow ? 44 : 36,
  // A 1 px streak at 3× DPR needs more alpha to read on a phone.
  color: narrow ? 'rgba(255, 255, 255, 0.78)' : 'rgba(255, 255, 255, 0.5)',
});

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
  // The demo's own QA reads the framebuffer back; without this the canvas is
  // cleared before `drawImage` can copy it.
  canvasContextAttributes: { preserveDrawingBuffer: true },
});

map.addControl(
  new maplibregl.NavigationControl({ visualizePitch: true }),
  'top-right',
);

const $blend = byId<HTMLInputElement>('blend');
const $blendValue = byId<HTMLOutputElement>('blend-value');
const $particles = byId<HTMLInputElement>('particles');
const $readout = byId<HTMLOutputElement>('readout');
const $readoutLabel = byId<HTMLElement>('readout-label');

let scrubbing = false;

const scratch = document.createElement('canvas');

const debug: WeatherDebug = {
  ready: false,
  pointer: null,
  field,
  particles,
  setMix(mix: number) {
    scrubbing = true;
    field.setMix(mix);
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
    if (on && !map.getLayer(particles.id)) map.addLayer(particles);
    if (!on && map.getLayer(particles.id)) map.removeLayer(particles.id);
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
      const deltas: number[] = [];
      const start = performance.now();
      let last = start;
      let bearing = map.getBearing();
      const tick = (now: number): void => {
        deltas.push(now - last);
        last = now;
        bearing = (bearing + 0.35) % 360;
        map.setBearing(bearing);
        if (now - start < ms) {
          requestAnimationFrame(tick);
          return;
        }
        const sorted = [...deltas].sort((a, b) => a - b);
        const seconds = (now - start) / 1000;
        resolve({
          frames: deltas.length,
          fps: deltas.length / seconds,
          p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        });
      };
      requestAnimationFrame(tick);
    });
  },
};

window.__weather = debug;

map.on('load', () => {
  map.addLayer(field);
  map.addLayer(particles);

  const started = performance.now();
  const loop = (now: number): void => {
    if (!scrubbing) {
      const mix = ((now - started) % 4000) / 4000;
      field.setMix(mix);
      $blend.value = String(Math.round(mix * 1000));
      $blendValue.value = `${Math.round(mix * 100)}%`;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  map.once('idle', () => {
    requestAnimationFrame(() => {
      debug.ready = true;
    });
  });
});

$blend.addEventListener('input', () => {
  scrubbing = true;
  const mix = Number($blend.value) / 1000;
  field.setMix(mix);
  $blendValue.value = `${Math.round(mix * 100)}%`;
});

$particles.addEventListener('change', () => {
  debug.toggleParticles($particles.checked);
});

map.on('mousemove', (event) => {
  debug.pointer = [event.lngLat.lng, event.lngLat.lat];
  const value = field.valueAt(event.lngLat.lng, event.lngLat.lat);
  $readoutLabel.textContent = 'Temperature at cursor';
  $readout.value = value === null ? 'no data' : `${value.toFixed(1)} °C`;
});

map.on('mouseout', () => {
  $readout.value = 'move over the globe';
});
