import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MaplibreMap,
} from 'maplibre-gl';
import { cameraMotion } from './camera';
import { link } from './gl';
import { parseColor } from './palette';
import { globeProgramSource } from './projection';
import particleDrawVertex from './shaders/particle-draw.vert.glsl';
import particleFragment from './shaders/particle.frag.glsl';
import particleUpdateVertex from './shaders/particle-update.vert.glsl';
import quadVertex from './shaders/quad.vert.glsl';
import trailCompositeFragment from './shaders/trail-composite.frag.glsl';
import trailFadeFragment from './shaders/trail-fade.frag.glsl';
import type { Grid } from './types';

/** Options for {@link WindParticleLayer}. */
export interface ParticleLayerOptions {
  /** Layer id; defaults to `'maplibre-gl-weather-particles'`. */
  readonly id?: string;
  /** Eastward wind in m/s. */
  readonly u: Grid;
  /** Northward wind in m/s. `u` and `v` must share one grid. */
  readonly v: Grid;
  /**
   * Particles on screen. Defaults to about one particle per 320 CSS px² of the
   * window, so a phone gets fewer than a desktop and both look equally dense.
   */
  readonly count?: number;
  /**
   * Screen-speed multiplier. At `1` a 10 m/s wind crosses about 80 CSS pixels
   * per second at every zoom: the step is taken from the map's own scale, not
   * from real-world distance.
   */
  readonly speed?: number;
  /** Overall stroke opacity, `0..1`; defaults to `0.9`. */
  readonly fade?: number;
  /** Particle colour; defaults to `'rgba(255, 255, 255, 0.9)'`. */
  readonly color?: string;
  /** Seconds a stroke stays visible; defaults to `0.9`. */
  readonly trail?: number;
  /**
   * Animate. Defaults to `false` when the user prefers reduced motion, so a
   * static, fully drawn particle snapshot is what they get instead.
   */
  readonly animated?: boolean;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;
type Projection = CustomRenderMethodInput['defaultProjectionData'];

interface ProgramBundle {
  readonly program: WebGLProgram;
  readonly uniforms: Uniforms;
}

interface Buffers {
  source: WebGLBuffer;
  target: WebGLBuffer;
}

/** Where the camera was when the particles were last placed for it. */
interface Camera {
  lon: number;
  lat: number;
  zoom: number;
  /** When the camera was read, in ms. */
  at: number;
}

/** A clock for frame times, also where `performance` is absent (tests). */
const nowMs = (): number =>
  typeof performance === 'undefined' ? Date.now() : performance.now();

/** The view the trail buffer was last drawn in. */
interface TrailView extends Camera {
  /** Bearing and pitch: any change turns the screen, so the trails go. */
  turn: string;
}

const STATE_ATTRIBUTE = 0;
const PREV_ATTRIBUTE = 1;
const CORNER_ATTRIBUTE = 2;

/**
 * While the camera keeps moving, reseed at least this often, in frames. A zoom
 * that never pauses would otherwise keep the particles bunched in the area the
 * previous view covered.
 */
const RESEED_FRAMES = 12;

/** CSS pixels per second, per m/s of wind, at `speed: 1`. */
const PIXELS_PER_SECOND_PER_MS = 8;
/** CSS pixels of window area per particle when `count` is not given. */
const PIXELS_PER_PARTICLE = 320;
const MIN_COUNT = 800;
const MAX_COUNT = 24_000;
/** Stroke width in CSS pixels. */
const STROKE_WIDTH = 1.4;
const METERS_PER_DEGREE = 111_320;
const MAX_LAT = 85;

const UPDATE_UNIFORMS = [
  'u_wind_u',
  'u_wind_v',
  'u_wind_origin',
  'u_wind_scale',
  'u_wind_u_range',
  'u_wind_v_range',
  'u_dt',
  'u_step',
  'u_viewport',
  'u_reseed',
  'u_view_centre',
] as const;

const PROJECTION_UNIFORMS = [
  'u_projection_matrix',
  'u_projection_fallback_matrix',
  'u_projection_clipping_plane',
  'u_projection_tile_origin',
  'u_projection_tile_origin_position',
  'u_projection_transition',
  'u_projection_tile_mercator_coords',
] as const;

const DRAW_UNIFORMS = [
  ...PROJECTION_UNIFORMS,
  'u_canvas',
  'u_half_width',
  'u_dt',
  'u_color',
  'u_alpha',
  'u_projection',
] as const;

const UPDATE_FRAGMENT = [
  'precision mediump float;',
  'out vec4 fragColor;',
  'void main() { fragColor = vec4(0.0); }',
].join('\n');

/** A quad as a triangle strip in clip space. */
const QUAD = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
/** Six corners per stroke: `along` (0 = tail, 1 = head) times `side`. */
const STROKE_CORNERS = new Float32Array([
  0, -1, 1, -1, 0, 1, 0, 1, 1, -1, 1, 1,
]);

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

/**
 * Animated wind particles on a MapLibre globe (or mercator) map.
 *
 * Advection runs in lon/lat on the GPU with transform feedback, one frame step
 * at a time, and each particle draws one short stroke from where it was to where
 * it is. Those strokes accumulate in an offscreen buffer that fades every frame,
 * which is what turns them into trails that read as flow instead of confetti.
 * Add it above the field layer.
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
  private readonly updatePrograms = new Map<string, ProgramBundle>();
  private readonly drawPrograms = new Map<string, ProgramBundle>();
  private fadeBundle: ProgramBundle | null = null;
  private compositeBundle: ProgramBundle | null = null;
  private buffers: Buffers | null = null;
  private updateVao: WebGLVertexArrayObject | null = null;
  private drawVao: WebGLVertexArrayObject | null = null;
  private quadVao: WebGLVertexArrayObject | null = null;
  private cornerBuffer: WebGLBuffer | null = null;
  private trailTexture: WebGLTexture | null = null;
  private trailFramebuffer: WebGLFramebuffer | null = null;
  private trailSize: readonly [number, number] = [0, 0];
  private clearTrail = true;
  private transformFeedback: WebGLTransformFeedback | null = null;
  private readonly windTextures: (WebGLTexture | null)[] = [null, null];
  private readonly uploaded: (Grid | null)[] = [null, null];
  private lastTime = 0;
  private lastView: TrailView | null = null;
  private opacity = 1;
  private lastCamera: Camera | null = null;
  private movingFrames = 0;
  private reseedPending = false;

  constructor(options: ParticleLayerOptions) {
    this.id = options.id ?? 'maplibre-gl-weather-particles';
    const area =
      typeof window === 'undefined'
        ? 0
        : window.innerWidth * window.innerHeight;
    this.count = Math.max(
      1,
      Math.round(
        options.count ??
          clamp(area / PIXELS_PER_PARTICLE, MIN_COUNT, MAX_COUNT),
      ),
    );
    this.u = options.u;
    this.v = options.v;
    this.speed = Number.isFinite(options.speed) ? (options.speed ?? 1) : 1;
    this.fade = clamp(options.fade ?? 0.9, 0, 1);
    this.trail = Math.max(0.05, options.trail ?? 0.9);
    this.color = parseColor(options.color ?? 'rgba(255, 255, 255, 0.9)');
    this.animated = options.animated ?? !prefersReducedMotion();
    this.assertSameGrid(options.u, options.v);
  }

  /** Replace the wind grids. `u` and `v` must share one grid. */
  /**
   * Set the opacity of the particles, `0`–`1`, at run time: it scales the
   * colour's own alpha and `fade`, and keeps the particles and their trails.
   */
  setOpacity(value: number): void {
    this.opacity = clamp(value, 0, 1);
    this.map?.triggerRepaint();
  }

  /** The opacity set with {@link WindParticleLayer.setOpacity}, `1` by default. */
  getOpacity(): number {
    return this.opacity;
  }

  setWind(u: Grid, v: Grid): void {
    this.assertSameGrid(u, v);
    this.u = u;
    this.v = v;
    this.uploaded[0] = null;
    this.uploaded[1] = null;
    this.clearTrail = true;
    this.map?.triggerRepaint();
  }

  /**
   * Move one point along the real wind for `seconds`, in degrees.
   *
   * This is the geographic twin of the advection, kept for measurement: on screen
   * the layer deliberately moves faster than real time so a 10 m/s wind is
   * visible, so a screen step is not a real-world one. Longitude wraps at the
   * antimeridian; latitude clamps at ±85 so a particle never crosses the pole.
   * A point with no wind stays put.
   */
  advect(lon: number, lat: number, seconds: number): readonly [number, number] {
    const startLat = clamp(lat, -MAX_LAT, MAX_LAT);
    const u = this.u?.valueAt(lon, startLat) ?? null;
    const v = this.v?.valueAt(lon, startLat) ?? null;
    if (u === null || v === null) return [lon, startLat];

    const cosLat = Math.max(Math.cos(startLat * (Math.PI / 180)), 0.02);
    const movedLon = lon + (u * seconds) / (METERS_PER_DEGREE * cosLat);
    const nextLon = ((((movedLon + 180) % 360) + 360) % 360) - 180;
    const nextLat = clamp(
      startLat + (v * seconds) / METERS_PER_DEGREE,
      -MAX_LAT,
      MAX_LAT,
    );
    return [nextLon, nextLat];
  }

  /**
   * Diagnostics: the current state of up to `limit` particles, four floats each
   * (`lon`, `lat`, `age`, `seed`).
   *
   * This reads the GPU buffer back and stalls the pipeline, so it is for tests
   * and a debug overlay, never for a render loop.
   *
   * @param limit - How many particles to read; defaults to all of them.
   */
  readStates(limit: number = this.count): Float32Array {
    const gl = this.context;
    const buffers = this.buffers;
    const wanted = Math.min(Math.max(Math.round(limit), 0), this.count);
    const out = new Float32Array(wanted * 4);
    if (!gl || !buffers || wanted === 0) return out;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.source);
    gl.getBufferSubData(gl.ARRAY_BUFFER, 0, out, 0, wanted * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return out;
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
    if (gl) this.dispose(gl);
    this.release();
    this.map = null;
    this.context = null;
    this.lastTime = 0;
  }

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    this.context = gl;
    if (!this.u || !this.v) return;
    this.ensure(gl);
    const buffers = this.buffers;
    if (!buffers || !this.updateVao || !this.drawVao || !this.quadVao) return;

    const variant = options.shaderData.variantName;
    const prelude = `${options.shaderData.vertexShaderPrelude}\n${options.shaderData.define}`;
    const update = this.program(
      this.updatePrograms,
      gl,
      variant,
      prelude,
      particleUpdateVertex,
      UPDATE_FRAGMENT,
      ['a_state'],
      ['v_state'],
      [...UPDATE_UNIFORMS, ...PROJECTION_UNIFORMS],
    );
    const draw = this.program(
      this.drawPrograms,
      gl,
      variant,
      prelude,
      particleDrawVertex,
      particleFragment,
      ['a_state', 'a_prev', 'a_corner'],
      undefined,
      DRAW_UNIFORMS,
    );

    this.uploadWind(gl);
    this.ensureTrail(gl);
    const projection = options.defaultProjectionData;
    const dt = this.animated ? this.advanceTime() : 0;
    if (this.animated) this.evaluateCamera();

    if (this.animated) {
      this.stepParticles(gl, update, buffers, dt, projection);
      const previous = buffers.source;
      buffers.source = buffers.target;
      buffers.target = previous;
    } else {
      // Paused: advance nothing, but treat a long pause as "now" so a later
      // resume does not jump the particles forward by the paused duration.
      this.lastTime = 0;
    }

    this.paintTrails(gl, draw, buffers, dt, projection, options);
    if (this.animated) this.map?.triggerRepaint();
  }

  /**
   * One transform-feedback step: read each particle, move it along the wind by
   * one screen-space step, and write its new state.
   */
  private stepParticles(
    gl: WebGL2RenderingContext,
    update: ProgramBundle,
    buffers: Buffers,
    dt: number,
    projection: Projection,
  ): void {
    gl.useProgram(update.program);
    this.bindWindTextures(gl);
    this.setWindUniforms(gl, update.uniforms);
    this.setProjectionUniforms(gl, update.uniforms, projection);
    gl.uniform1f(update.uniforms['u_dt'] ?? null, dt);
    gl.uniform1f(update.uniforms['u_step'] ?? null, this.stepDegrees(dt));
    gl.uniform4f(update.uniforms['u_viewport'] ?? null, ...this.viewport());
    const centre = this.map?.getCenter();
    gl.uniform2f(
      update.uniforms['u_view_centre'] ?? null,
      centre?.lng ?? 0,
      centre?.lat ?? 0,
    );
    gl.uniform1f(
      update.uniforms['u_reseed'] ?? null,
      this.reseedPending ? 1 : 0,
    );
    this.reseedPending = false;

    gl.bindVertexArray(this.updateVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.source);
    gl.enableVertexAttribArray(STATE_ATTRIBUTE);
    gl.vertexAttribPointer(STATE_ATTRIBUTE, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(STATE_ATTRIBUTE, 0);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.transformFeedback);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffers.target);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, this.count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindVertexArray(null);
  }

  /** Draw this frame's strokes into the fading trail buffer, then composite it. */
  private paintTrails(
    gl: WebGL2RenderingContext,
    draw: ProgramBundle,
    buffers: Buffers,
    dt: number,
    projection: Projection,
    options: CustomRenderMethodInput,
  ): void {
    const fade = this.fadeBundle;
    const composite = this.compositeBundle;
    if (!fade || !composite || !this.trailFramebuffer) return;

    const savedFramebuffer = gl.getParameter(
      gl.FRAMEBUFFER_BINDING,
    ) as WebGLFramebuffer | null;
    const savedViewport = Array.from(
      gl.getParameter(gl.VIEWPORT) as Int32Array,
    );
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFramebuffer);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.bindVertexArray(this.quadVao);

    if (this.clearTrail || this.hasMoved()) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.clearTrail = false;
    } else {
      // Fade what is already there: dst *= (1 - fade), alpha included.
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(fade.program);
      gl.uniform1f(
        fade.uniforms['u_fade'] ?? null,
        clamp(dt / this.trail, 0, 1),
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(draw.program);
    gl.uniform2f(draw.uniforms['u_canvas'] ?? null, width, height);
    gl.uniform1f(
      draw.uniforms['u_half_width'] ?? null,
      (STROKE_WIDTH * (width / Math.max(1, this.canvasWidth()))) / 2,
    );
    gl.uniform1f(draw.uniforms['u_dt'] ?? null, dt);
    gl.uniform1f(
      draw.uniforms['u_projection'] ?? null,
      options.shaderData.variantName === 'globe' ? 1 : 0,
    );
    gl.uniform4f(
      draw.uniforms['u_color'] ?? null,
      this.color[0] / 255,
      this.color[1] / 255,
      this.color[2] / 255,
      1,
    );
    gl.uniform1f(
      draw.uniforms['u_alpha'] ?? null,
      (this.color[3] / 255) * this.fade,
    );
    this.setProjectionUniforms(gl, draw.uniforms, projection);

    gl.bindVertexArray(this.drawVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.source);
    gl.enableVertexAttribArray(STATE_ATTRIBUTE);
    gl.vertexAttribPointer(STATE_ATTRIBUTE, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(STATE_ATTRIBUTE, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.target);
    gl.enableVertexAttribArray(PREV_ATTRIBUTE);
    gl.vertexAttribPointer(PREV_ATTRIBUTE, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(PREV_ATTRIBUTE, 1);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);

    gl.bindFramebuffer(gl.FRAMEBUFFER, savedFramebuffer);
    gl.viewport(
      savedViewport[0] ?? 0,
      savedViewport[1] ?? 0,
      savedViewport[2] ?? width,
      savedViewport[3] ?? height,
    );

    gl.useProgram(composite.program);
    gl.uniform1i(composite.uniforms['u_trail'] ?? null, 0);
    gl.uniform1f(composite.uniforms['u_opacity'] ?? null, this.opacity);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.trailTexture);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Degrees of longitude a 1 m/s wind crosses this frame, from the map scale. */
  private stepDegrees(dt: number): number {
    const map = this.map;
    if (!map || dt <= 0) return 0;
    const centre = map.getCenter();
    const a = map.project([centre.lng, centre.lat]);
    const b = map.project([centre.lng + 1, centre.lat]);
    const pxPerDegree = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(pxPerDegree > 0)) return 0;
    return (dt * PIXELS_PER_SECOND_PER_MS * this.speed) / pxPerDegree;
  }

  /**
   * Decide whether this frame starts every particle again.
   *
   * A particle is only replaced when it leaves the screen or its life runs out,
   * which is wrong the moment the camera moves: zoom out and the particles of the
   * previous, smaller view are still on screen, so they stay bunched in the part
   * of the new view the old one covered, and only disperse as they die one at a
   * time. A camera change therefore reseeds: at once for a jump (or the frame
   * motion stops), and every {@link RESEED_FRAMES} frames while it keeps moving.
   */
  private evaluateCamera(): void {
    const map = this.map;
    if (!map) return;
    const centre = map.getCenter();
    const camera: Camera = {
      lon: centre.lng,
      lat: centre.lat,
      zoom: map.getZoom(),
      at: nowMs(),
    };
    const last = this.lastCamera;
    this.lastCamera = camera;
    if (!last) return;

    const motion = cameraMotion(
      Math.abs(camera.zoom - last.zoom),
      this.panFraction(last, camera),
      (camera.at - last.at) / 1000,
    );

    if (motion === 'jump') {
      this.reseedPending = true;
      this.movingFrames = 0;
      return;
    }
    // A slow drift (a globe turning on its own) is `still`: see `SLOW_PAN_PER_SECOND`.
    if (motion === 'moving') {
      this.movingFrames += 1;
      if (this.movingFrames >= RESEED_FRAMES) {
        this.reseedPending = true;
        this.movingFrames = 0;
      }
      return;
    }
    // Settled: the last frame of a move redistributes, so the view is uniform as
    // soon as the camera stops rather than after the particles die.
    if (this.movingFrames > 0) this.reseedPending = true;
    this.movingFrames = 0;
  }

  /** How far the camera panned, as a fraction of the canvas diagonal. */
  private panFraction(from: Camera, to: Camera): number {
    const map = this.map;
    const canvas = map?.getCanvas();
    if (!map || !canvas) return 0;
    const a = map.project([from.lon, from.lat]);
    const b = map.project([to.lon, to.lat]);
    const diagonal = Math.hypot(canvas.clientWidth, canvas.clientHeight) || 1;
    return Math.hypot(b.x - a.x, b.y - a.y) / diagonal;
  }

  /** The lon/lat box a particle may be born in. */
  private viewport(): [number, number, number, number] {
    const map = this.map;
    if (!map) return [-180, -MAX_LAT, 180, MAX_LAT];
    const bounds = map.getBounds();
    const west = Math.max(-180, bounds.getWest());
    const east = Math.min(180, bounds.getEast());
    const south = Math.max(-MAX_LAT, bounds.getSouth());
    const north = Math.min(MAX_LAT, bounds.getNorth());
    // A globe at low zoom reports the whole world, and a wrapped box reports
    // west > east; both are widened rather than seeded backwards. The shader
    // rejects the far side of the globe, so a wide box costs nothing.
    if (!(east > west) || east - west > 359)
      return [-180, -MAX_LAT, 180, MAX_LAT];
    if (!(north > south)) return [west, -MAX_LAT, east, MAX_LAT];
    return [west, south, east, north];
  }

  /**
   * `true` when the camera moved enough since the last frame that the trails
   * are stale: any zoom, bearing or pitch change, or a pan at
   * `SLOW_PAN_PER_SECOND` or faster. A slow drift keeps them, so a slowly turning globe still shows flow.
   */
  private hasMoved(): boolean {
    const map = this.map;
    if (!map) return false;
    const centre = map.getCenter();
    const view: TrailView = {
      lon: centre.lng,
      lat: centre.lat,
      zoom: map.getZoom(),
      at: nowMs(),
      turn: `${map.getBearing()}|${map.getPitch()}`,
    };
    const last = this.lastView;
    this.lastView = view;
    if (!last) return true;
    if (view.turn !== last.turn) return true;
    const motion = cameraMotion(
      Math.abs(view.zoom - last.zoom),
      this.panFraction(last, view),
      (view.at - last.at) / 1000,
    );
    return motion !== 'still';
  }

  private canvasWidth(): number {
    return this.map?.getCanvas().clientWidth ?? 1;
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

  private readonly onContextLost = (): void => {
    // MapLibre removes custom layers when the context is lost and calls
    // onRemove(); this handler only guarantees no stale handle survives if a
    // host re-adds the same instance. See README "Context loss".
    this.release();
  };

  private release(): void {
    this.updatePrograms.clear();
    this.drawPrograms.clear();
    this.fadeBundle = null;
    this.compositeBundle = null;
    this.buffers = null;
    this.updateVao = null;
    this.drawVao = null;
    this.quadVao = null;
    this.cornerBuffer = null;
    this.trailTexture = null;
    this.trailFramebuffer = null;
    this.trailSize = [0, 0];
    this.transformFeedback = null;
    this.windTextures.fill(null);
    this.uploaded.fill(null);
  }

  private dispose(gl: WebGL2RenderingContext): void {
    for (const bundle of this.updatePrograms.values()) {
      gl.deleteProgram(bundle.program);
    }
    for (const bundle of this.drawPrograms.values()) {
      gl.deleteProgram(bundle.program);
    }
    if (this.fadeBundle) gl.deleteProgram(this.fadeBundle.program);
    if (this.compositeBundle) gl.deleteProgram(this.compositeBundle.program);
    if (this.buffers) {
      gl.deleteBuffer(this.buffers.source);
      gl.deleteBuffer(this.buffers.target);
    }
    if (this.cornerBuffer) gl.deleteBuffer(this.cornerBuffer);
    if (this.updateVao) gl.deleteVertexArray(this.updateVao);
    if (this.drawVao) gl.deleteVertexArray(this.drawVao);
    if (this.quadVao) gl.deleteVertexArray(this.quadVao);
    if (this.trailTexture) gl.deleteTexture(this.trailTexture);
    if (this.trailFramebuffer) gl.deleteFramebuffer(this.trailFramebuffer);
    if (this.transformFeedback)
      gl.deleteTransformFeedback(this.transformFeedback);
    for (const texture of this.windTextures) {
      if (texture) gl.deleteTexture(texture);
    }
  }

  private program(
    cache: Map<string, ProgramBundle>,
    gl: WebGL2RenderingContext,
    variant: string,
    prelude: string,
    vertex: string,
    fragment: string,
    attributes: readonly string[],
    varyings: readonly string[] | undefined,
    names: readonly string[],
  ): ProgramBundle {
    const cached = cache.get(variant);
    if (cached) return cached;

    const source = globeProgramSource(variant, prelude, { vertex, fragment });
    const program = link(
      gl,
      source.vertex,
      source.fragment,
      varyings ? [...varyings] : undefined,
      [...attributes],
    );
    const uniforms: Uniforms = {};
    for (const name of names) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    const bundle = { program, uniforms };
    cache.set(variant, bundle);
    return bundle;
  }

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.buffers) return;

    const random = mulberry32(0x9e3779b9);
    const states = new Float32Array(this.count * 4);
    for (let i = 0; i < this.count; i += 1) {
      states[i * 4] = random() * 360 - 180;
      states[i * 4 + 1] = random() * 160 - 80;
      // Already past its life, so the first update respawns it inside the view
      // rather than wherever this placeholder landed.
      states[i * 4 + 2] = 1e6;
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
    gl.bufferData(gl.ARRAY_BUFFER, STROKE_CORNERS, gl.STATIC_DRAW);
    this.buffers = { source, target };
    this.cornerBuffer = corner;

    const quadBuffer = gl.createBuffer();
    if (!quadBuffer) throw new Error('could not create a quad buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    // Feedback and draw each get their own VAO: a buffer being written by
    // transform feedback must not be referenced by any bound attribute.
    const updateVao = gl.createVertexArray();
    const drawVao = gl.createVertexArray();
    const quadVao = gl.createVertexArray();
    if (!updateVao || !drawVao || !quadVao) {
      throw new Error('could not create VAOs');
    }
    this.updateVao = updateVao;
    this.drawVao = drawVao;
    this.quadVao = quadVao;

    gl.bindVertexArray(drawVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.enableVertexAttribArray(CORNER_ATTRIBUTE);
    gl.vertexAttribPointer(CORNER_ATTRIBUTE, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(CORNER_ATTRIBUTE, 0);

    gl.bindVertexArray(quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.transformFeedback = gl.createTransformFeedback();

    this.fadeBundle = this.simpleProgram(gl, quadVertex, trailFadeFragment, [
      'u_fade',
    ]);
    this.compositeBundle = this.simpleProgram(
      gl,
      quadVertex,
      trailCompositeFragment,
      ['u_trail', 'u_opacity'],
    );
  }

  /** A screen-space program: no MapLibre prelude, no projection. */
  private simpleProgram(
    gl: WebGL2RenderingContext,
    vertex: string,
    fragment: string,
    names: readonly string[],
  ): ProgramBundle {
    const program = link(
      gl,
      `#version 300 es\n${vertex}`,
      `#version 300 es\n${fragment}`,
      undefined,
      ['a_corner'],
    );
    const uniforms: Uniforms = {};
    for (const name of names) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  private ensureTrail(gl: WebGL2RenderingContext): void {
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    if (width === 0 || height === 0) return;
    if (
      this.trailTexture &&
      this.trailSize[0] === width &&
      this.trailSize[1] === height
    ) {
      return;
    }

    if (this.trailTexture) gl.deleteTexture(this.trailTexture);
    if (this.trailFramebuffer) gl.deleteFramebuffer(this.trailFramebuffer);

    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) throw new Error('could not create the trail');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0,
    );
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.trailTexture = texture;
    this.trailFramebuffer = framebuffer;
    this.trailSize = [width, height];
    this.clearTrail = true;
  }

  private bindWindTextures(gl: WebGL2RenderingContext): void {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.windTextures[0] ?? null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.windTextures[1] ?? null);
    gl.activeTexture(gl.TEXTURE0);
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

  private setProjectionUniforms(
    gl: WebGL2RenderingContext,
    uniforms: Uniforms,
    projection: Projection,
  ): void {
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
    gl.activeTexture(gl.TEXTURE0);
  }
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
