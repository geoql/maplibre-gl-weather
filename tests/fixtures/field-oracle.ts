/**
 * Independent expected values for the demo snapshot, read from the GRIB2 file by
 * a decoder that is not this repository's code.
 *
 * Oracle: `eccodes` 2.50.0 via `uv run --with eccodes`. The GRIB2 section 3
 * header was also read by hand to fix the source grid's orientation:
 * Ni=1440, Nj=721, La1=90.0, Lo1=0.0, La2=-90.0, Lo2=359.75, Di=Dj=0.25,
 * scanning mode 0 (west to east, north to south). So the file itself is
 * longitude 0..359.75 east and latitude 90..-90 north-first.
 *
 * Message: NOAA NCEP GFS `gfs.20261204/12/atmos/gfs.t12z.pgrb2.0p25`,
 * TMP 2 m above ground and UGRD/VGRD 10 m above ground, forecast hour 3, taken
 * by HTTP range request off the run's `.idx` (the same bytes
 * `example/scripts/fetch-gfs.ts` downloads).
 *
 * Each entry is the value of the cell that *contains* the named place, read at
 * the cell's north-west grid point, because that is the cell the layer's lookup
 * returns: `col = floor((lon - lonMin) / step)`, `row = floor((latMax - lat) / step)`.
 * Regenerate with `example/scripts/grib-to-grid.py`-adjacent tooling, not with
 * anything under `src/`.
 */

/** Where a value was read and what the file says it is. */
export interface OraclePoint {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  /** The grid point whose cell contains `lon`/`lat`. */
  readonly cellLon: number;
  readonly cellLat: number;
  /** 2 m temperature, degrees Celsius. */
  readonly celsius: number;
  /**
   * The temperature at `(-cellLat, cellLon + 180)`, the point a 180° rotation of
   * the field puts under this place. A negative control, not an expectation:
   * where it differs from `celsius`, the drawn value must be `celsius`.
   */
  readonly antipodeCelsius: number;
}

/** 2 m temperature at six places spread over both hemispheres. */
export const TEMPERATURE_ORACLE: readonly OraclePoint[] = [
  {
    name: 'New Delhi',
    lon: 77.2,
    lat: 28.6,
    cellLon: 77,
    cellLat: 28.75,
    celsius: 20.868,
    antipodeCelsius: 20.948,
  },
  {
    name: 'Sahara',
    lon: 5,
    lat: 25,
    cellLon: 5,
    cellLat: 25,
    celsius: 21.508,
    antipodeCelsius: 21.468,
  },
  {
    name: 'La Paz',
    lon: -68.1,
    lat: -16.5,
    cellLon: -68.25,
    cellLat: -16.5,
    celsius: 11.008,
    antipodeCelsius: 26.658,
  },
  {
    name: 'Moscow',
    lon: 37.6,
    lat: 55.8,
    cellLon: 37.5,
    cellLat: 56,
    celsius: -5.282,
    antipodeCelsius: 3.878,
  },
  {
    name: 'Sydney',
    lon: 151.2,
    lat: -33.9,
    cellLon: 151,
    cellLat: -33.75,
    celsius: 20.028,
    antipodeCelsius: 20.738,
  },
  {
    name: 'Honolulu',
    lon: -157.9,
    lat: 21.3,
    cellLon: -158,
    cellLat: 21.5,
    celsius: 20.668,
    antipodeCelsius: 33.938,
  },
];

/** A 10 m wind vector, eastward `u` and northward `v`, in m/s. */
export interface OracleWind {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly u: number;
  readonly v: number;
}

/**
 * 10 m wind at the two belts the brief names, plus one control.
 *
 * `westerlies-45S-90E` is the brief's point, but on this snapshot the flow
 * there is an easterly anomaly (u = -8.15) inside an otherwise westerly band:
 * the mean u at 45 S is +5.35 m/s and 81 % of the band is westerly. So the belt
 * is also pinned at 45 S 135 E, where the file says +9.82.
 */
export const WIND_ORACLE: readonly OracleWind[] = [
  { name: 'trades-15N-140W', lon: -140, lat: 15, u: -5.65, v: -3.49 },
  { name: 'westerlies-45S-90E', lon: 90, lat: -45, u: -8.15, v: 4.92 },
  { name: 'westerly-belt-45S-135E', lon: 135, lat: -45, u: 9.82, v: -4.05 },
];
