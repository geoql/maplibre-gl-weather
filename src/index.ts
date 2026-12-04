export { decodeGrid } from './grid';
export { WeatherFieldLayer } from './field-layer';
export type { FieldLayerOptions } from './field-layer';
export {
  TILE_EXTENT,
  globeProgramSource,
  plateCarreeMesh,
  projectionUniforms,
} from './projection';
export type { ProjectionMatrices, ProjectionUniforms } from './projection';
export type { FieldName, Grid, GridMeta } from './types';

/** Particle layer placeholder (Task 1.5 fills this in). */
export class WindParticleLayer {
  readonly type = 'custom' as const;
  readonly id: string;

  constructor(options: { readonly id?: string }) {
    this.id = options.id ?? 'geolith-weather-particles';
  }

  render(): void {}
}
