import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MaplibreMap,
} from 'maplibre-gl';
import { link } from './gl';
import { parseColor } from './palette';
import { globeProgramSource } from './projection';
import particleDrawVertex from './shaders/particle-draw.vert.glsl';
import particleFragment from './shaders/particle.frag.glsl';
import particleUpdateVertex from './shaders/particle-update.vert.glsl';
import type { Grid } from './types';

/** Options for {@link WindParticleLayer}. */
export interface ParticleLayerOptions {
  /** Layer id; defaults to `'maplibre-gl-weather-particles'`. */
  readonly id?: string;
  /** Eastward wind in m/s. */
  readonly u: Grid;
  /** Northward wind in m/s. `u` and `v` must share one grid. */
  readonly v: Grid;
  /** Particles on screen; defaults to the spike's measured 42 000. */
  readonly count?: number;
  /** Multiplier on the wind speed; defaults to `1`. */
  readonly speed?: number;
  /** Overall particle opacity, `0..1`; defaults to `0.96`. */
  readonly fade?: number;
  /** Particle colour; defaults to `'rgba(255, 255, 255, 0.9)'`. */
  readonly color?: string;
  /** Seconds of motion a streak draws; defaults to `90`. */
  readonly trail?: number;
  /**
   * Animate. Defaults to `false` when the user prefers reduced motion, so a
   * static, fully drawn particle snapshot is what they get instead.
   */
  readonly animated?: boolean;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

interface UpdateBundle {
  readonly program: WebGLProgram;
  readonly uniforms: Uniforms;
}

interface DrawBundle {
  readonly program: WebGLProgram;
  readonly uniforms: Uniforms;
}

const METERS_PER_DEGREE = 111_320;
const MAX_LAT = 89.5;
const DEG = Math.PI / 180;
const STATE_ATTRIBUTE = 0;
const CORNER_ATTRIBUTE = 1;

const UPDATE_UNIFORMS = [
  'u_wind_u',
  'u_wind_v',
  'u_wind_origin',
  'u_wind_scale',
  'u_wind_u_range',
  'u_wind_v_range',
  'u_dt',
  'u_speed',
] as const;

const DRAW_UNIFORMS = [
  ...UPDATE_UNIFORMS,
  // The draw pass calls projectTile(), so it needs MapLibre's own projection
  // uniforms; the update pass never projects and does not.
  'u_projection_matrix',
  'u_projection_fallback_matrix',
  'u_projection_clipping_plane',
  'u_projection_tile_origin',
  'u_projection_tile_origin_position',
  'u_projection_transition',
  'u_projection_tile_mercator_coords',
  'u_trail',
  'u_projection',
  'u_color',
] as const;

const UPDATE_FRAGMENT = [
  '#version 300 es',
  'precision mediump float;',
  'out vec4 fragColor;',
  'void main() { fragColor = vec4(0.0); }',
].join('\n');

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);

/** `true` when the user asked the OS to reduce motion (and we are in a browser). */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** A tiny deterministic PRNG so a screenshot of the demo is reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrapLon = (lon: number): number =>
  ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * Animated wind particles on a MapLibre globe (or mercator) map.
 *
 * Advection runs in lon/lat on the GPU with transform feedback ping-pong, and
 * each particle draws as a short streak along its own wind vector, so no
 * viewport-dependent logic is needed. Add it above the field layer.
 */
export class WindParticleLayer implements CustomLayerInterface {
  readonly type = 'custom' as const;
  readonly id: string;
  readonly count: number;
  /** Whether the layer advects and repaints; see {@link ParticleLayerOptions.animated}. */
  readonly animated: boolean;

  private u: Grid | null;
  private v: Grid | null;
  private readonly speed: number;
  private readonly fade: number;
  private readonly trail: number;
  private readonly color: readonly [number, number, number, number];

  private map: MaplibreMap | null = null;
  private context: WebGL2RenderingContext | null = null;
  private update: UpdateBundle | null = null;
  private readonly drawPrograms = new Map<string, DrawBundle>();
  private buffers: { source: WebGLBuffer; target: WebGLBuffer } | null = null;
  private updateVao: WebGLVertexArrayObject | null = null;
  private drawVao: WebGLVertexArrayObject | null = null;
  private cornerBuffer: WebGLBuffer | null = null;
  private transformFeedback: WebGLTransformFeedback | null = null;
  private readonly windTextures: (WebGLTexture | null)[] = [null, null];
  private readonly uploaded: (Grid | null)[] = [null, null];
  private lastTime = 0;

  constructor(options: ParticleLayerOptions) {
    this.id = options.id ?? 'maplibre-gl-weather-particles';
    this.count = Math.max(1, Math.round(options.count ?? 42_000));
    this.u = options.u;
    this.v = options.v;
    this.speed = Number.isFinite(options.speed) ? (options.speed ?? 1) : 1;
    this.fade = clamp(options.fade ?? 0.96, 0, 1);
    this.trail = Math.max(0, options.trail ?? 90);
    this.color = parseColor(options.color ?? 'rgba(255, 255, 255, 0.9)');
    this.animated = options.animated ?? !prefersReducedMotion();
    this.assertSameGrid(options.u, options.v);
  }

  /** Replace the wind grids. `u` and `v` must share one grid. */
  setWind(u: Grid, v: Grid): void {
    this.assertSameGrid(u, v);
    this.u = u;
    this.v = v;
    this.uploaded[0] = null;
    this.uploaded[1] = null;
    this.map?.triggerRepaint();
  }

  /**
   * Move one point along the wind for `seconds`, in degrees.
   *
   * Longitude wraps at the antimeridian; latitude clamps at ±89.5 so a
   * particle never crosses the pole. A point with no wind stays put.
   */
  advect(lon: number, lat: number, seconds: number): readonly [number, number] {
    const startLat = clamp(lat, -MAX_LAT, MAX_LAT);
    const u = this.u?.valueAt(lon, startLat) ?? null;
    const v = this.v?.valueAt(lon, startLat) ?? null;
    if (u === null || v === null) return [lon, startLat];

    const travel = seconds * this.speed;
    const cosLat = Math.max(Math.cos(startLat * DEG), 0.02);
    const nextLon = wrapLon(lon + (u * travel) / (METERS_PER_DEGREE * cosLat));
    const nextLat = clamp(
      startLat + (v * travel) / METERS_PER_DEGREE,
      -MAX_LAT,
      MAX_LAT,
    );
    return [nextLon, nextLat];
  }

  onAdd(map: MaplibreMap, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.context = gl;
    map.on('webglcontextlost', this.onContextLost);
    this.ensure(gl);
  }

  onRemove(): void {
    this.map?.off('webglcontextlost', this.onContextLost);
    const gl = this.context;
    if (gl && this.update) {
      if (this.update) gl.deleteProgram(this.update.program);
      for (const bundle of this.drawPrograms.values()) {
        gl.deleteProgram(bundle.program);
      }
      if (this.buffers) {
        gl.deleteBuffer(this.buffers.source);
        gl.deleteBuffer(this.buffers.target);
      }
      if (this.cornerBuffer) gl.deleteBuffer(this.cornerBuffer);
      if (this.updateVao) gl.deleteVertexArray(this.updateVao);
      if (this.drawVao) gl.deleteVertexArray(this.drawVao);
      if (this.transformFeedback) {
        gl.deleteTransformFeedback(this.transformFeedback);
      }
      for (const texture of this.windTextures) {
        if (texture) gl.deleteTexture(texture);
      }
    }
    this.release();
    this.map = null;
    this.context = null;
    this.lastTime = 0;
  }

  /** Drop every driver handle. Safe while the context is already lost. */
  private release(): void {
    this.update = null;
    this.drawPrograms.clear();
    this.buffers = null;
    this.cornerBuffer = null;
    this.updateVao = null;
    this.drawVao = null;
    this.transformFeedback = null;
    this.windTextures.fill(null);
    this.uploaded.fill(null);
  }

  private readonly onContextLost = (): void => {
    // MapLibre removes custom layers when the context is lost and calls
    // onRemove(); this handler only guarantees no stale handle survives if a
    // host re-adds the same instance. See README "Context loss".
    this.release();
  };

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    const context = gl;
    this.context = context;
    if (!this.u || !this.v) return;
    this.ensure(context);
    const update = this.update;
    const buffers = this.buffers;
    if (!update || !buffers || !this.updateVao || !this.drawVao) return;

    const draw = this.drawProgram(context, options);
    this.uploadWind(context);

    if (this.animated) {
      const dt = this.advanceTime();
      this.bindWindTextures(context);
      context.useProgram(update.program);
      this.setWindUniforms(context, update.uniforms);
      context.uniform1f(update.uniforms['u_dt'] ?? null, dt);
      context.uniform1f(update.uniforms['u_speed'] ?? null, this.speed);

      context.bindVertexArray(this.updateVao);
      context.bindTransformFeedback(
        context.TRANSFORM_FEEDBACK,
        this.transformFeedback,
      );
      context.bindBufferBase(
        context.TRANSFORM_FEEDBACK_BUFFER,
        0,
        buffers.target,
      );
      context.enable(context.RASTERIZER_DISCARD);
      context.beginTransformFeedback(context.POINTS);
      context.drawArrays(context.POINTS, 0, this.count);
      context.endTransformFeedback();
      context.disable(context.RASTERIZER_DISCARD);
      context.bindBufferBase(context.TRANSFORM_FEEDBACK_BUFFER, 0, null);
      context.bindTransformFeedback(context.TRANSFORM_FEEDBACK, null);

      const previous = buffers.source;
      buffers.source = buffers.target;
      buffers.target = previous;
      this.bindStateBuffer(context, buffers.source);
    } else {
      // Paused: advance nothing, but treat a long pause as "now" so a later
      // resume does not jump the particles forward by the paused duration.
      this.lastTime = 0;
    }

    context.bindVertexArray(this.drawVao);
    context.useProgram(draw.program);
    this.bindWindTextures(context);
    this.setWindUniforms(context, draw.uniforms);
    this.setProjectionUniforms(context, draw.uniforms, options);
    context.uniform1f(draw.uniforms['u_trail'] ?? null, this.trail);
    context.uniform1f(draw.uniforms['u_speed'] ?? null, this.speed);
    context.uniform1f(
      draw.uniforms['u_projection'] ?? null,
      options.shaderData.variantName === 'globe' ? 1 : 0,
    );
    context.uniform4f(
      draw.uniforms['u_color'] ?? null,
      this.color[0] / 255,
      this.color[1] / 255,
      this.color[2] / 255,
      (this.color[3] / 255) * this.fade,
    );

    context.disable(context.DEPTH_TEST);
    context.disable(context.CULL_FACE);
    context.enable(context.BLEND);
    context.blendFunc(context.SRC_ALPHA, context.ONE_MINUS_SRC_ALPHA);
    context.drawArraysInstanced(context.LINES, 0, 2, this.count);
    context.disable(context.BLEND);
    context.bindVertexArray(null);

    if (this.animated) this.map?.triggerRepaint();
  }

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.update) return;

    const updateProgram = link(
      gl,
      `#version 300 es\n${particleUpdateVertex}`,
      UPDATE_FRAGMENT,
      ['v_state'],
      ['a_state'],
    );
    const uniforms: Uniforms = {};
    for (const name of UPDATE_UNIFORMS) {
      uniforms[name] = gl.getUniformLocation(updateProgram, name);
    }
    this.update = { program: updateProgram, uniforms };

    const random = mulberry32(0x9e3779b9);
    const states = new Float32Array(this.count * 4);
    for (let i = 0; i < this.count; i += 1) {
      states[i * 4] = random() * 360 - 180;
      states[i * 4 + 1] = random() * 160 - 80;
      states[i * 4 + 2] = 0.6 + random() * 210;
      states[i * 4 + 3] = random() * 0.999;
    }

    const source = gl.createBuffer();
    const target = gl.createBuffer();
    const corner = gl.createBuffer();
    if (!source || !target || !corner) {
      throw new Error('could not create particle buffers');
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, source);
    gl.bufferData(gl.ARRAY_BUFFER, states, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, target);
    gl.bufferData(gl.ARRAY_BUFFER, states, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1]), gl.STATIC_DRAW);
    this.buffers = { source, target };
    this.cornerBuffer = corner;

    // Feedback and draw each get their own VAO: a buffer being written by
    // transform feedback must not be referenced by any bound attribute.
    const updateVao = gl.createVertexArray();
    const drawVao = gl.createVertexArray();
    if (!updateVao || !drawVao) throw new Error('could not create VAOs');
    this.updateVao = updateVao;
    this.drawVao = drawVao;

    gl.bindVertexArray(updateVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, source);
    gl.enableVertexAttribArray(STATE_ATTRIBUTE);
    gl.vertexAttribPointer(STATE_ATTRIBUTE, 4, gl.FLOAT, false, 0, 0);

    gl.bindVertexArray(drawVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, source);
    gl.enableVertexAttribArray(STATE_ATTRIBUTE);
    gl.vertexAttribPointer(STATE_ATTRIBUTE, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(STATE_ATTRIBUTE, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.enableVertexAttribArray(CORNER_ATTRIBUTE);
    gl.vertexAttribPointer(CORNER_ATTRIBUTE, 1, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.transformFeedback = gl.createTransformFeedback();
  }

  private bindStateBuffer(
    gl: WebGL2RenderingContext,
    buffer: WebGLBuffer,
  ): void {
    if (!this.updateVao || !this.drawVao) return;
    gl.bindVertexArray(this.updateVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(STATE_ATTRIBUTE, 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(this.drawVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(STATE_ATTRIBUTE, 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  private drawProgram(
    gl: WebGL2RenderingContext,
    options: CustomRenderMethodInput,
  ): DrawBundle {
    const variant = options.shaderData.variantName;
    const cached = this.drawPrograms.get(variant);
    if (cached) return cached;

    const prelude = `${options.shaderData.vertexShaderPrelude}\n${options.shaderData.define}`;
    const source = globeProgramSource(variant, prelude, {
      vertex: particleDrawVertex,
      fragment: particleFragment,
    });
    const program = link(gl, source.vertex, source.fragment, undefined, [
      'a_state',
      'a_corner',
    ]);
    const uniforms: Uniforms = {};
    for (const name of DRAW_UNIFORMS) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    const bundle = { program, uniforms };
    this.drawPrograms.set(variant, bundle);
    return bundle;
  }

  private setProjectionUniforms(
    gl: WebGL2RenderingContext,
    uniforms: Uniforms,
    options: CustomRenderMethodInput,
  ): void {
    const projection = options.defaultProjectionData;
    gl.uniformMatrix4fv(
      uniforms['u_projection_matrix'] ?? null,
      false,
      projection.mainMatrix,
    );
    gl.uniformMatrix4fv(
      uniforms['u_projection_fallback_matrix'] ?? null,
      false,
      projection.fallbackMatrix,
    );
    gl.uniform4f(
      uniforms['u_projection_clipping_plane'] ?? null,
      ...projection.clippingPlane,
    );
    gl.uniform4f(
      uniforms['u_projection_tile_origin'] ?? null,
      ...projection.tileOrigin,
    );
    gl.uniform2f(
      uniforms['u_projection_tile_origin_position'] ?? null,
      ...projection.tileOriginPosition,
    );
    gl.uniform1f(
      uniforms['u_projection_transition'] ?? null,
      projection.projectionTransition,
    );
    gl.uniform4f(
      uniforms['u_projection_tile_mercator_coords'] ?? null,
      ...projection.tileMercatorCoords,
    );
  }

  private bindWindTextures(gl: WebGL2RenderingContext): void {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.windTextures[0] ?? null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.windTextures[1] ?? null);
  }

  private setWindUniforms(
    gl: WebGL2RenderingContext,
    uniforms: Uniforms,
  ): void {
    const u = this.u?.meta;
    const v = this.v?.meta;
    if (!u || !v) return;
    gl.uniform1i(uniforms['u_wind_u'] ?? null, 0);
    gl.uniform1i(uniforms['u_wind_v'] ?? null, 1);
    gl.uniform2f(uniforms['u_wind_origin'] ?? null, u.lonMin, u.latMax);
    gl.uniform2f(
      uniforms['u_wind_scale'] ?? null,
      1 / (u.width * u.step),
      1 / (u.height * u.step),
    );
    gl.uniform2f(uniforms['u_wind_u_range'] ?? null, u.offset, u.scale);
    gl.uniform2f(uniforms['u_wind_v_range'] ?? null, v.offset, v.scale);
  }

  private uploadWind(gl: WebGL2RenderingContext): void {
    const grids = [this.u, this.v];
    for (let i = 0; i < 2; i += 1) {
      const grid = grids[i] ?? null;
      if (!grid || grid === this.uploaded[i]) continue;
      let texture = this.windTextures[i] ?? null;
      if (!texture) {
        texture = gl.createTexture();
        this.windTextures[i] = texture;
      }
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        grid.meta.width,
        grid.meta.height,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        grid.bytes,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.uploaded[i] = grid;
    }
  }

  private advanceTime(): number {
    const now =
      typeof performance === 'undefined' ? Date.now() : performance.now();
    const dt = this.lastTime === 0 ? 1 / 60 : (now - this.lastTime) / 1000;
    this.lastTime = now;
    return clamp(dt, 0, 0.05);
  }

  private assertSameGrid(u: Grid, v: Grid): void {
    const same =
      u.meta.width === v.meta.width &&
      u.meta.height === v.meta.height &&
      u.meta.lonMin === v.meta.lonMin &&
      u.meta.latMax === v.meta.latMax &&
      u.meta.step === v.meta.step;
    if (!same) throw new Error('u and v must share one grid');
  }
}
