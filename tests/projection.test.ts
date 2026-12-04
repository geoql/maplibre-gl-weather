import { describe, expect, it } from 'vite-plus/test';
import { TILE_EXTENT, globeProgramSource } from '../src/projection';

/**
 * A stand-in for MapLibre's globe prelude: it declares `PI`, `projectTile` and
 * the `GLOBE` macro exactly as `shaderData.vertexShaderPrelude` does. Testing
 * against a real-looking prelude is the point — the body must add nothing that
 * collides with it.
 */
const GLOBE_PRELUDE = [
  'precision highp float;',
  '#define GLOBE 1',
  'const float PI = 3.141592653589793;',
  'vec4 projectTile(vec2 p) { return vec4(p, 0.0, 1.0); }',
].join('\n');

const MERCATOR_PRELUDE = [
  'precision highp float;',
  'const float PI = 3.141592653589793;',
  'vec4 projectTile(vec2 p) { return vec4(p, 0.0, 1.0); }',
].join('\n');

const count = (haystack: string, needle: string): number =>
  haystack.split(needle).length - 1;

describe('globe projection plumbing', () => {
  it('puts #version 300 es before the MapLibre prelude, never after', () => {
    const { vertex } = globeProgramSource('globe', GLOBE_PRELUDE);
    expect(vertex.indexOf('#version 300 es')).toBe(0);
    expect(vertex.indexOf(GLOBE_PRELUDE)).toBeGreaterThan(0);
  });
  it('calls projectTile, not the mercator-only mainMatrix', () => {
    const { vertex } = globeProgramSource('globe', GLOBE_PRELUDE);
    expect(vertex).toContain('projectTile(');
    expect(vertex).not.toContain('mainMatrix');
    // The body itself picks the path from MapLibre's macro, not its name.
    expect(vertex).toContain('#ifdef GLOBE');
    expect(vertex).toContain('u_matrix');
  });
  it('does not redeclare the prelude`s PI', () => {
    const { vertex } = globeProgramSource('globe', GLOBE_PRELUDE);
    // Exactly one declaration, the prelude's.
    expect(count(vertex, 'const float PI =')).toBe(1);
  });
  it('pins the tile extent once, from the exported constant', () => {
    const { vertex } = globeProgramSource('globe', GLOBE_PRELUDE);
    expect(vertex).toContain(`#define WEATHER_EXTENT ${TILE_EXTENT}.0`);
    expect(vertex).toContain('/ WEATHER_EXTENT');
    // No shader body divides by a bare literal any more.
    expect(vertex).not.toMatch(/\/\s*8192/);
  });
  it('keys the program by variant, so a cache cannot mix them up', () => {
    const globe = globeProgramSource('globe', GLOBE_PRELUDE).vertex;
    const mercator = globeProgramSource('mercator', MERCATOR_PRELUDE).vertex;
    const marker = (source: string): string =>
      source
        .split('\n')
        .find((line) => line.startsWith('#define WEATHER_VARIANT_')) ?? '';
    expect(marker(globe)).toBe('#define WEATHER_VARIANT_GLOBE 1');
    expect(marker(mercator)).toBe('#define WEATHER_VARIANT_MERCATOR 1');
  });
});
