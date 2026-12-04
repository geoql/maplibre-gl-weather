import type { Grid } from './types';

export { decodeGrid } from './grid';
export type { FieldName, Grid, GridMeta } from './types';

/** Field layer placeholder (Task 1.4 fills this in). */
export class WeatherFieldLayer {
  readonly type = 'custom' as const;
  readonly id: string;

  constructor(options: {
    readonly id?: string;
    readonly frames?: readonly Grid[];
    readonly palette?: readonly string[];
  }) {
    this.id = options.id ?? 'geolith-weather-field';
  }

  render(): void {}
}

/** Particle layer placeholder (Task 1.5 fills this in). */
export class WindParticleLayer {
  readonly type = 'custom' as const;
  readonly id: string;

  constructor(options: { readonly id?: string }) {
    this.id = options.id ?? 'geolith-weather-particles';
  }

  render(): void {}
}
