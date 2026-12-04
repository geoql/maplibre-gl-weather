import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MaplibreMap,
} from 'maplibre-gl';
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
  /** Layer id; defaults to `'geolith-weather-field'`. */
  readonly id?: string;
  /** One frame, or two to blend between forecast hours. */
  readonly frames: readonly Grid[];
  /** `0` shows `frames[0]`, `1` shows `frames[1]`; defaults to `0`. */
  readonly mix?: number;
  /** 1..256 hex stops, low → high. */
  readonly palette: readonly string[];
  /** Overall opacity, `0..1`; defaults to `0.85`. */
  readonly opacity?: number;
  /** Zoom range over which the field fades out; defaults to `[7, 9]`. */
  readonly fadeRamp?: readonly [number, number];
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

function compile(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('could not create a shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`weather layer shader failed: ${log ?? 'unknown'}`);
  }
  return shader;
}

function link(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('could not create a program');
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`weather layer program failed: ${log ?? 'unknown'}`);
  }
  return program;
}

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;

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
  private readonly fadeRamp: readonly [number, number];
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
    this.id = options.id ?? 'geolith-weather-field';
    if (options.frames.length > 2) {
      throw new Error('WeatherFieldLayer blends at most two frames');
    }
    this.frames = options.frames;
    this.mix = clamp01(options.mix ?? 0);
    this.palette = options.palette;
    this.opacity = clamp01(options.opacity ?? 0.85);
    const fade = options.fadeRamp ?? [7, 9];
    this.fadeRamp = [Math.min(fade[0], fade[1]), Math.max(fade[0], fade[1])];
  }

  /** Replace the frame(s) on screen. `mix` defaults to the current value. */
  setFrames(frames: readonly Grid[], mix?: number): void {
    if (frames.length > 2) {
      throw new Error('WeatherFieldLayer blends at most two frames');
    }
    this.frames = frames;
    if (mix !== undefined) this.mix = clamp01(mix);
    this.map?.triggerRepaint();
  }

  /** Set the overall opacity, `0..1`. */
  setOpacity(opacity: number): void {
    this.opacity = clamp01(opacity);
    this.map?.triggerRepaint();
  }

  /**
   * The value under the pointer, read from the frame the screen mostly shows.
   * `null` when no frame is set, outside the grid, or on a no-data cell.
   */
  valueAt(lon: number, lat: number): number | null {
    const frame = this.shownFrame();
    return frame ? frame.valueAt(lon, lat) : null;
  }

  onAdd(
    map: MaplibreMap,
    gl: WebGLRenderingContext | WebGL2RenderingContext,
  ): void {
    this.map = map;
    this.context = gl as WebGL2RenderingContext;
  }

  onRemove(): void {
    const gl = this.context;
    if (gl) {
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
      if (this.vao) gl.deleteVertexArray(this.vao);
    }
    this.programs.clear();
    this.meshes.clear();
    this.frameTextures.fill(null);
    this.uploadedFrames.fill(null);
    this.rampTexture = null;
    this.rampKey = '';
    this.vao = null;
    this.map = null;
    this.context = null;
  }

  render(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    options: CustomRenderMethodInput,
  ): void {
    const context = gl as WebGL2RenderingContext;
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

  private shownFrame(): Grid | null {
    if (this.frames.length === 0) return null;
    if (this.frames.length === 1) return this.frames[0] ?? null;
    return this.frames[this.mix >= 0.5 ? 1 : 0] ?? null;
  }

  private fade(): number {
    const zoom = this.map?.getZoom() ?? 0;
    const [start, end] = this.fadeRamp;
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
    const program = link(gl, source.vertex, source.fragment);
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
