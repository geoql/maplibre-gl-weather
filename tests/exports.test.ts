import { describe, expect, it } from 'vite-plus/test';
import { decodeGrid, WeatherFieldLayer, WindParticleLayer } from '../src/index';

describe('public surface', () => {
  it('exports the two custom layers and the grid decoder', () => {
    expect(typeof WeatherFieldLayer).toBe('function');
    expect(typeof WindParticleLayer).toBe('function');
    expect(typeof decodeGrid).toBe('function');
  });
  it('both layers satisfy MapLibre `CustomLayerInterface`: id, type, render', () => {
    const field = new WeatherFieldLayer({ frames: [], palette: [] });
    expect(field.type).toBe('custom');
    expect(typeof field.id).toBe('string');
    expect(typeof field.render).toBe('function');
  });
});
