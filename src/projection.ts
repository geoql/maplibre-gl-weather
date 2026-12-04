import { createTileMesh } from 'maplibre-gl';
import type { Map as MaplibreMap, TileMesh } from 'maplibre-gl';
import positionsVertex from './shaders/positions.vert.glsl';

/**
 * MapLibre's tile-local coordinate extent. A tile's `a_pos` attribute runs
 * 0..8192; divide by this to get 0..1 inside the tile.
 */
export const TILE_EXTENT = 8192;

/** The two GLSL stages of a program, before the version line and prelude. */
export interface ShaderParts {
  readonly vertex: string;
  readonly fragment: string;
}

/** A complete, compilable program source pair. */
export interface ShaderSource {
  readonly vertex: string;
  readonly fragment: string;
}

const DEFAULT_PARTS: ShaderParts = {
  vertex: positionsVertex,
  fragment: [
    'precision highp float;',
    'in vec2 v_uv;',
    'out highp vec4 fragColor;',
    'void main() { fragColor = vec4(v_uv, 0.0, 0.5); }',
  ].join('\n'),
};

/**
 * Assemble one program source for a MapLibre projection variant.
 *
 * `#version 300 es` must be the very first line — MapLibre's prelude is not
 * valid before it. The prelude defines `projectTile()` and, on a globe, the
 * `GLOBE` macro, so bodies branch with `#ifdef GLOBE` rather than on the
 * variant name (MapLibre may rename a variant; the macro is the contract).
 *
 * @param variant - `shaderData.variantName`; also the program cache key.
 * @param prelude - `shaderData.vertexShaderPrelude` plus `shaderData.define`.
 * @param parts - The layer's own GLSL, assembled after the prelude.
 */
export function globeProgramSource(
  variant: string,
  prelude = '',
  parts: ShaderParts = DEFAULT_PARTS,
): ShaderSource {
  // A compile-time marker per variant: it names the source in GLSL error logs
  // and makes the cache key visible in the text.
  const marker = `#define WEATHER_VARIANT_${variant
    .replace(/[^A-Za-z0-9]/g, '_')
    .toUpperCase()} 1`;

  const vertex = [
    '#version 300 es',
    marker,
    `#define WEATHER_EXTENT ${TILE_EXTENT}.0`,
    prelude,
    parts.vertex,
  ]
    .filter((line) => line.length > 0)
    .join('\n');
  const fragment = ['#version 300 es', parts.fragment].join('\n');

  return { vertex: `${vertex}\n`, fragment: `${fragment}\n` };
}

const IDENTITY = new Float32Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]);

/** The matrices MapLibre hands a custom layer. */
export interface ProjectionMatrices {
  readonly projectionMatrix?: Float32Array | null;
  readonly modelViewProjectionMatrix?: Float32Array | null;
}

/** The matrix a world-space draw uses, plus which path it came from. */
export interface ProjectionUniforms {
  readonly uMatrix: Float32Array;
  /** `1` when the globe supplied a projection matrix, `0` for the MVP fallback. */
  readonly uProjection: 1 | 0;
}

/**
 * Pick the matrix a custom layer draws its world with.
 *
 * On the globe MapLibre supplies a projection matrix; the mercator-only path
 * has no globe matrix, so the model-view projection is the fallback. Keeping
 * the choice in one place stops a layer passing a mercator MVP onto the globe
 * (which draws nothing visible and throws no error).
 */
export function projectionUniforms(
  input: ProjectionMatrices,
): ProjectionUniforms {
  const projection = input.projectionMatrix;
  if (projection && projection.length === 16) {
    return { uMatrix: projection, uProjection: 1 };
  }
  return {
    uMatrix: input.modelViewProjectionMatrix ?? IDENTITY,
    uProjection: 0,
  };
}

/**
 * The whole world as one plate carrée tile mesh (z0, both poles extended).
 *
 * `y = ±32767` is the pole sentinel: `projectTile` maps it to the pole, which
 * closes the black hole a hand-built 0..1 mercator grid leaves at each pole.
 */
export function plateCarreeMesh(map: MaplibreMap): TileMesh {
  const granularity =
    map.style?.projection?.subdivisionGranularity.tile.getGranularityForZoomLevel(
      0,
    ) ?? 128;
  return tileMesh(granularity, true, true);
}

/**
 * A quad-divided mesh for one tile of the world grid.
 *
 * The north edge of a `y = 0` tile and the south edge of the last row are
 * extended to the pole sentinel; without that the globe has a polar hole.
 */
export function tileMesh(
  granularity: number,
  north: boolean,
  south: boolean,
): TileMesh {
  return createTileMesh(
    {
      granularity,
      generateBorders: false,
      extendToNorthPole: north,
      extendToSouthPole: south,
    },
    '16bit',
  );
}

/** A tile of the world grid the layers draw. */
export interface WorldTile {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Zoom the field layer tiles the world at: 16 tiles, granularity halved twice. */
export const WORLD_TILE_ZOOM = 2;

/** Every tile that covers the earth at {@link WORLD_TILE_ZOOM}. */
export function worldTiles(): readonly WorldTile[] {
  const size = 1 << WORLD_TILE_ZOOM;
  const tiles: WorldTile[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      tiles.push({ x, y, z: WORLD_TILE_ZOOM });
    }
  }
  return tiles;
}
