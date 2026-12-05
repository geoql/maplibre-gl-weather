import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MaplibreMap,
} from 'maplibre-gl';
import { link } from './gl';
import { buildRamp } from './palette';
import {
  globeProgramSource,
  tileMesh,
  worldTiles,
  type WorldTile,
} from './projection';
import fieldFragment from './shaders/field.frag.glsl';
import fieldVertex from './shaders/field.vert.glsl';
import type { Grid } from './types';

/** Options for {@link WeatherFieldLayer}. */
export interface FieldLayerOptions {
  /** Layer id; defaults to `'maplibre-gl-weather-field'`. */
  readonly id?: string;
  /** One frame, or two to blend between forecast hours. */
  readonly frames: readonly Grid[];
  /** `0` shows `frames[0]`, `1` shows `frames[1]`; defaults to `0`. */
  readonly mix?: number;
  /**
   * 1..256 hex stops, low → high. A stop's alpha (`#rrggbbaa`, `rgba()`) is
   * honoured: a transparent stop shows the basemap, so a cell can fade out by
   * value without a no-data byte.
   */
  readonly palette: readonly string[];
  /** Overall opacity, `0..1`; defaults to `0.85`. */
  readonly opacity?: number;
  /**
   * Zoom range over which the field fades out, `[from, to]`. Off by default: the
   * field is drawn at every zoom the map allows, so zooming into a coast does not
   * replace the weather with a bare basemap.
   */
  readonly fadeRamp?: readonly [number, number];
  /**
   * Zoom above which the field is not drawn at all; defaults to `Infinity`.
   *
   * For a consumer that wants the weather to give way to street detail, this is
   * the honest switch: one cut at a zoom, instead of a fade that leaves the layer
   * half-there.
   */
  readonly maxzoom?: number;
}

interface ProgramBundle {
  readonly program: WebGLProgram;
  readonly aPos: number;
  readonly uniforms: Record<string, WebGLUniformLocation | null>;
}

interface MeshRecord {
  readonly vbo: WebGLBuffer;
  readonly ibo: WebGLBuffer;
  readonly count: number;
}

const UNIFORMS = [
  'u_projection_matrix',
  'u_projection_fallback_matrix',
  'u_projection_clipping_plane',
  'u_projection_tile_origin',
  'u_projection_tile_origin_position',
  'u_projection_transition',
  'u_projection_tile_mercator_coords',
  'u_matrix',
  'u_merc',
  'u_frame_a',
  'u_frame_b',
  'u_ramp',
  'u_mix',
  'u_opacity',
  'u_fade',
  'u_uv_origin',
  'u_uv_scale',
] as const;

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;

/**
 * Two frames must describe the same grid: the shader samples both with one set
 * of `u_uv_*` uniforms taken from `frames[0]`.
 */
function assertFrames(frames: readonly Grid[]): void {
  if (frames.length > 2) {
    throw new Error('WeatherFieldLayer blends at most two frames');
  }
  const [first, second] = frames;
  if (!first || !second) return;
  const same =
    first.meta.width === second.meta.width &&
    first.meta.height === second.meta.height &&
    first.meta.lonMin === second.meta.lonMin &&
    first.meta.latMax === second.meta.latMax &&
    first.meta.step === second.meta.step;
  if (!same) throw new Error('WeatherFieldLayer frames must share one grid');
}

/**
 * Draws a quantised weather grid on a MapLibre globe (or mercator) map.
 *
 * The layer tiles the world at z2, projects each tile with MapLibre's
 * `projectTile`, and samples two `R8` grid textures so a forecast hour can be
 * blended into the next. Add it above the basemap and below labels.
 */
export class WeatherFieldLayer implements CustomLayerInterface {
  readonly type = 'custom' as const;
  readonly id: string;

  private frames: readonly Grid[];
  private mix: number;
  private readonly palette: readonly string[];
  private opacity: number;
  private readonly fadeRamp: readonly [number, number] | null;
  private readonly maxzoom: number;
  private readonly tiles: readonly WorldTile[] = worldTiles();

  private map: MaplibreMap | null = null;
  private context: WebGL2RenderingContext | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private readonly programs = new Map<string, ProgramBundle>();
  private readonly meshes = new Map<string, MeshRecord>();
  private readonly frameTextures: (WebGLTexture | null)[] = [null, null];
  private readonly uploadedFrames: (Grid | null)[] = [null, null];
  private rampTexture: WebGLTexture | null = null;
  private rampKey = '';

  constructor(options: FieldLayerOptions) {
    this.id = options.id ?? 'maplibre-gl-weather-field';
    assertFrames(options.frames);
    this.frames = options.frames;
    this.mix = clamp01(options.mix ?? 0);
    this.palette = options.palette;
    this.opacity = clamp01(options.opacity ?? 0.85);
    const fade = options.fadeRamp ?? null;
    this.fadeRamp = fade
      ? [Math.min(fade[0], fade[1]), Math.max(fade[0], fade[1])]
      : null;
    this.maxzoom = options.maxzoom ?? Number.POSITIVE_INFINITY;
  }

  /** Replace the frame(s) on screen. `mix` defaults to the current value. */
  setFrames(frames: readonly Grid[], mix?: number): void {
    assertFrames(frames);
    this.frames = frames;
    if (mix !== undefined) this.mix = clamp01(mix);
    this.map?.triggerRepaint();
  }

  /** Set the blend position, `0` = first frame, `1` = second. */
  setMix(mix: number): void {
    this.mix = clamp01(mix);
    this.map?.triggerRepaint();
  }

  /** Set the overall opacity, `0..1`. */
  setOpacity(opacity: number): void {
    this.opacity = clamp01(opacity);
    this.map?.triggerRepaint();
  }

  /**
   * The value under the pointer, at the same blended position the shader draws.
   * Interpolated between the two frames by `mix`; a cell that has data in only
   * one frame returns that frame's value instead of a half-blend of nothing.
   * `null` when no frame is set, outside the grid, or no data in either frame.
   */
  valueAt(lon: number, lat: number): number | null {
    const first = this.frames[0]?.valueAt(lon, lat) ?? null;
    const second = this.frames[1]?.valueAt(lon, lat) ?? first;
    if (first === null) return second;
    if (second === null) return first;
    return first + (second - first) * this.mix;
  }

  onAdd(map: MaplibreMap, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.context = gl;
    map.on('webglcontextlost', this.onContextLost);
  }

  onRemove(): void {
    this.map?.off('webglcontextlost', this.onContextLost);
    const gl = this.context;
    if (gl && this.vao) {
      for (const bundle of this.programs.values())
        gl.deleteProgram(bundle.program);
      for (const mesh of this.meshes.values()) {
        gl.deleteBuffer(mesh.vbo);
        gl.deleteBuffer(mesh.ibo);
      }
      for (const texture of this.frameTextures) {
        if (texture) gl.deleteTexture(texture);
      }
      if (this.rampTexture) gl.deleteTexture(this.rampTexture);
      gl.deleteVertexArray(this.vao);
    }
    this.release();
    this.map = null;
    this.context = null;
  }

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    const context = gl;
    this.context = context;
    const frame = this.shownFrame();
    if (!frame) return;

    const variant = options.shaderData.variantName;
    const bundle = this.program(context, variant, options);
    this.uploadFrames(context);
    this.uploadRamp(context);

    if (!this.vao) this.vao = context.createVertexArray();
    context.bindVertexArray(this.vao);

    context.disable(context.DEPTH_TEST);
    context.disable(context.CULL_FACE);
    context.enable(context.BLEND);
    context.blendFunc(context.SRC_ALPHA, context.ONE_MINUS_SRC_ALPHA);
    context.useProgram(bundle.program);

    const uniforms = bundle.uniforms;
    context.activeTexture(context.TEXTURE0);
    context.bindTexture(context.TEXTURE_2D, this.frameTextures[0] ?? null);
    context.activeTexture(context.TEXTURE1);
    context.bindTexture(context.TEXTURE_2D, this.frameTextures[1] ?? null);
    context.activeTexture(context.TEXTURE2);
    context.bindTexture(context.TEXTURE_2D, this.rampTexture);
    context.uniform1i(uniforms['u_frame_a'] ?? null, 0);
    context.uniform1i(uniforms['u_frame_b'] ?? null, 1);
    context.uniform1i(uniforms['u_ramp'] ?? null, 2);

    const meta = frame.meta;
    context.uniform2f(
      uniforms['u_uv_origin'] ?? null,
      meta.lonMin,
      meta.latMax,
    );
    context.uniform2f(
      uniforms['u_uv_scale'] ?? null,
      1 / (meta.width * meta.step),
      1 / (meta.height * meta.step),
    );
    context.uniform1f(uniforms['u_mix'] ?? null, this.mix);
    context.uniform1f(uniforms['u_opacity'] ?? null, this.opacity);
    context.uniform1f(uniforms['u_fade'] ?? null, this.fade());

    for (const tile of this.tiles) {
      const mesh = this.mesh(context, tile);
      const tileId = {
        wrap: 0,
        canonical: { x: tile.x, y: tile.y, z: tile.z },
      };
      const projection = options.getProjectionData({
        tileID: tileId,
        applyGlobeMatrix: true,
      });

      context.uniformMatrix4fv(
        uniforms['u_projection_matrix'] ?? null,
        false,
        projection.mainMatrix,
      );
      context.uniformMatrix4fv(
        uniforms['u_projection_fallback_matrix'] ?? null,
        false,
        projection.fallbackMatrix,
      );
      context.uniform4f(
        uniforms['u_projection_clipping_plane'] ?? null,
        ...projection.clippingPlane,
      );
      context.uniform4f(
        uniforms['u_projection_tile_origin'] ?? null,
        ...projection.tileOrigin,
      );
      context.uniform2f(
        uniforms['u_projection_tile_origin_position'] ?? null,
        ...projection.tileOriginPosition,
      );
      context.uniform1f(
        uniforms['u_projection_transition'] ?? null,
        projection.projectionTransition,
      );
      context.uniform4f(
        uniforms['u_projection_tile_mercator_coords'] ?? null,
        ...projection.tileMercatorCoords,
      );
      context.uniformMatrix4fv(
        uniforms['u_matrix'] ?? null,
        false,
        projection.mainMatrix,
      );

      const scale = 1 / (1 << tile.z);
      context.uniform3f(
        uniforms['u_merc'] ?? null,
        tile.x * scale,
        tile.y * scale,
        scale,
      );

      context.bindBuffer(context.ARRAY_BUFFER, mesh.vbo);
      context.bindBuffer(context.ELEMENT_ARRAY_BUFFER, mesh.ibo);
      context.enableVertexAttribArray(bundle.aPos);
      context.vertexAttribPointer(bundle.aPos, 2, context.SHORT, false, 0, 0);
      context.drawElements(
        context.TRIANGLES,
        mesh.count,
        context.UNSIGNED_SHORT,
        0,
      );
    }

    context.bindVertexArray(null);
    context.disable(context.BLEND);
  }

  /** Drop every driver handle. Safe while the context is already lost. */
  private release(): void {
    this.programs.clear();
    this.meshes.clear();
    this.frameTextures.fill(null);
    this.uploadedFrames.fill(null);
    this.rampTexture = null;
    this.rampKey = '';
    this.vao = null;
  }

  private readonly onContextLost = (): void => {
    // MapLibre removes custom layers when the context is lost and calls
    // onRemove(); this handler only guarantees no stale handle survives if a
    // host re-adds the same instance. See README "Context loss".
    this.release();
  };

  private shownFrame(): Grid | null {
    if (this.frames.length === 0) return null;
    if (this.frames.length === 1) return this.frames[0] ?? null;
    return this.frames[this.mix >= 0.5 ? 1 : 0] ?? null;
  }

  private fade(): number {
    const zoom = this.map?.getZoom() ?? 0;
    if (zoom > this.maxzoom) return 0;
    const ramp = this.fadeRamp;
    if (!ramp) return 1;
    const [start, end] = ramp;
    if (end <= start) return zoom >= end ? 0 : 1;
    const t = clamp01((zoom - start) / (end - start));
    return 1 - t * t * (3 - 2 * t);
  }

  private program(
    gl: WebGL2RenderingContext,
    variant: string,
    options: CustomRenderMethodInput,
  ): ProgramBundle {
    const cached = this.programs.get(variant);
    if (cached) return cached;

    const prelude = `${options.shaderData.vertexShaderPrelude}\n${options.shaderData.define}`;
    const source = globeProgramSource(variant, prelude, {
      vertex: fieldVertex,
      fragment: fieldFragment,
    });
    const program = link(gl, source.vertex, source.fragment, undefined, [
      'a_pos',
    ]);
    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const name of UNIFORMS) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    const bundle = {
      program,
      aPos: gl.getAttribLocation(program, 'a_pos'),
      uniforms,
    };
    this.programs.set(variant, bundle);
    return bundle;
  }

  private uploadFrames(gl: WebGL2RenderingContext): void {
    const wanted: (Grid | null)[] = [
      this.frames[0] ?? null,
      this.frames[1] ?? this.frames[0] ?? null,
    ];
    for (let i = 0; i < 2; i += 1) {
      const frame = wanted[i] ?? null;
      if (frame === this.uploadedFrames[i]) continue;
      let texture = this.frameTextures[i] ?? null;
      if (!texture) {
        texture = gl.createTexture();
        this.frameTextures[i] = texture;
      }
      const meta = frame?.meta;
      if (!texture || !meta) continue;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        meta.width,
        meta.height,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        frame?.bytes ?? new Uint8Array(0),
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.uploadedFrames[i] = frame;
    }
  }

  private uploadRamp(gl: WebGL2RenderingContext): void {
    const key = this.palette.join('|');
    if (key === this.rampKey && this.rampTexture) return;
    const texture = this.rampTexture ?? gl.createTexture();
    this.rampTexture = texture;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      256,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      buildRamp(this.palette),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.rampKey = key;
  }

  private mesh(gl: WebGL2RenderingContext, tile: WorldTile): MeshRecord {
    const granularity =
      this.map?.style?.projection?.subdivisionGranularity.tile.getGranularityForZoomLevel(
        tile.z,
      ) ?? 32;
    const north = tile.y === 0;
    const south = tile.y === (1 << tile.z) - 1;
    const key = `${granularity}|${north}|${south}`;
    const cached = this.meshes.get(key);
    if (cached) return cached;

    const mesh = tileMesh(granularity, north, south);
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    if (!vbo || !ibo) throw new Error('could not create tile buffers');
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

    const record: MeshRecord = {
      vbo,
      ibo,
      count: mesh.indices.byteLength / Uint16Array.BYTES_PER_ELEMENT,
    };
    this.meshes.set(key, record);
    return record;
  }
}
