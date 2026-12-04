/**
 * Fetch a real GFS 0.25° snapshot for the demo.
 *
 * Source: NOAA's public GFS S3 endpoint (`noaa-gfs-bdp-pds`, no key). We take
 * four single-message GRIB2 files by HTTP range request off the run's `.idx`,
 * decode them with `cfgrib` (eccodes), quantise to the package's u8 grid and
 * write gzipped `.grid` files plus a manifest the demo reads.
 *
 *   node example/scripts/fetch-gfs.ts [--run 20261204/12]
 *
 * Needs `uv` on PATH (it provisions cfgrib + eccodes + numpy + xarray per run).
 * Run from the repo root; Node 26 strips the types itself.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUCKET = 'https://noaa-gfs-bdp-pds.s3.amazonaws.com';
const OUT = 'example/public/data';
const TMP = 'example/.data-tmp';

interface FieldSpec {
  readonly key: string;
  readonly variable: 'TMP' | 'UGRD' | 'VGRD';
  readonly level: string;
  readonly hour: 3 | 6;
  readonly offset: number;
  readonly scale: number;
  readonly unit: '°C' | 'm/s';
  readonly kelvin?: true;
}

/** Quantisation per field: value = offset + byte * scale, 255 = no data. */
const FIELDS: readonly FieldSpec[] = [
  {
    key: 't2m-f003',
    variable: 'TMP',
    level: '2 m above ground',
    hour: 3,
    offset: -80,
    scale: 0.5,
    unit: '°C',
    kelvin: true,
  },
  {
    key: 't2m-f006',
    variable: 'TMP',
    level: '2 m above ground',
    hour: 6,
    offset: -80,
    scale: 0.5,
    unit: '°C',
    kelvin: true,
  },
  {
    key: 'ugrd10-f003',
    variable: 'UGRD',
    level: '10 m above ground',
    hour: 3,
    offset: -60,
    scale: 0.5,
    unit: 'm/s',
  },
  {
    key: 'vgrd10-f003',
    variable: 'VGRD',
    level: '10 m above ground',
    hour: 3,
    offset: -60,
    scale: 0.5,
    unit: 'm/s',
  },
];

interface Frame {
  readonly hour: number;
  readonly day: string;
  readonly unit: string;
  readonly offset: number;
  readonly scale: number;
  readonly file: string;
}

/** Where a decoded grid sits and how a byte becomes a value. */
interface GridMeta {
  readonly width: number;
  readonly height: number;
  readonly lonMin: number;
  readonly latMax: number;
  readonly step: number;
}

const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

async function text(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

/** The newest complete GFS run whose f003 index exists. */
async function resolveRun(requested: string | undefined): Promise<string> {
  if (requested) return requested;
  const now = Date.now();
  for (let back = 0; back < 4; back += 1) {
    const date = new Date(now - back * 86_400_000)
      .toISOString()
      .slice(0, 10)
      .replaceAll('-', '');
    for (const hour of ['18', '12', '06', '00']) {
      const url = `${BUCKET}/gfs.${date}/${hour}/atmos/gfs.t${hour}z.pgrb2.0p25.f003.idx`;
      const response = await fetch(url, { method: 'HEAD' });
      if (response.ok) return `${date}/${hour}`;
    }
  }
  throw new Error('no complete GFS run found in the last four days');
}

/** Byte ranges from a GRIB2 `.idx`: `n:offset:d=…:VAR:LEVEL:FCST:`. */
function findRange(
  index: string,
  variable: string,
  level: string,
  hour: number,
): { start: number; end: string } {
  const lines = index
    .trim()
    .split('\n')
    .map((line) => line.split(':'));
  const forecast = `${hour} hour fcst`;
  const match = lines.findIndex(
    (parts) =>
      parts[3] === variable && parts[4] === level && parts[5] === forecast,
  );
  if (match < 0)
    throw new Error(`no ${variable} ${level} f${hour} in the index`);
  const start = Number(lines[match]?.[1] ?? '');
  const next = lines[match + 1]?.[1];
  return { start, end: next ? String(Number(next) - 1) : '' };
}

async function download(
  url: string,
  range: { start: number; end: string },
  file: string,
): Promise<void> {
  const response = await fetch(url, {
    headers: { Range: `bytes=${range.start}-${range.end}` },
  });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

async function main(): Promise<void> {
  const run = await resolveRun(arg('run'));
  const [date = '', hour = ''] = run.split('/');
  const stamp = `gfs.${date}/${hour}/atmos/gfs.t${hour}z.pgrb2.0p25`;
  const index = await text(`${BUCKET}/${stamp}.f003.idx`);
  const indexF006 = await text(`${BUCKET}/${stamp}.f006.idx`);

  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(OUT, { recursive: true });

  const files: { field: FieldSpec; file: string }[] = [];
  for (const field of FIELDS) {
    const file = join(TMP, `${field.key}.grib2`);
    const range = findRange(
      field.hour === 3 ? index : indexF006,
      field.variable,
      field.level,
      field.hour,
    );
    const url = `${BUCKET}/${stamp}.f${String(field.hour).padStart(3, '0')}`;
    process.stdout.write(`${field.key} ${range.start}-${range.end} … `);
    await download(url, range, file);
    files.push({ field, file });
    process.stdout.write('ok\n');
  }

  const script = join('example', 'scripts', 'grib-to-grid.py');
  const metas: GridMeta[] = [];
  for (const { field, file } of files) {
    const raw = join(TMP, `${field.key}.bin`);
    const metaFile = join(TMP, `${field.key}.meta.json`);
    execFileSync(
      'uv',
      [
        'run',
        '--quiet',
        '--with',
        'cfgrib',
        '--with',
        'eccodes',
        '--with',
        'numpy',
        '--with',
        'xarray',
        'python',
        script,
        file,
        raw,
        String(field.offset),
        String(field.scale),
        field.kelvin ? 'kelvin' : 'plain',
        metaFile,
      ],
      { stdio: 'inherit' },
    );
    const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as GridMeta;
    const first = metas[0];
    if (first && JSON.stringify(first) !== JSON.stringify(meta)) {
      throw new Error(
        `${field.key} sits on a different grid: ${JSON.stringify(meta)}`,
      );
    }
    metas.push(meta);
    const bytes = gzipSync(readFileSync(raw), { level: 9 });
    writeFileSync(join(OUT, `${field.key}.grid.gz`), bytes);
    console.log(`${field.key}: ${(bytes.length / 1024).toFixed(0)} KB gz`);
  }

  // The grid block is copied from the decoder, never typed by hand: a hardcoded
  // `lonMin`/`latMax` that disagrees with the bytes is how the field ends up
  // drawn on the wrong half of the planet.
  const grid = metas[0];
  if (!grid) throw new Error('no grid decoded');

  const day = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const frame = (hourNumber: number, file: string): Frame => ({
    hour: hourNumber,
    day,
    unit: '°C',
    offset: -80,
    scale: 0.5,
    file,
  });
  const manifest = {
    source: 'NOAA NCEP GFS 0.25° (noaa-gfs-bdp-pds, public domain)',
    attribution: 'NOAA/NCEP GFS, public domain',
    run: `${day} ${hour}Z`,
    runIso: `${day}T${hour}:00:00Z`,
    grid,
    frames: [frame(3, 't2m-f003.grid.gz'), frame(6, 't2m-f006.grid.gz')],
    wind: {
      u: 'ugrd10-f003.grid.gz',
      v: 'vgrd10-f003.grid.gz',
      hour: 3,
      unit: 'm/s',
      offset: -60,
      scale: 0.5,
    },
  };
  writeFileSync(
    join(OUT, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  rmSync(TMP, { recursive: true, force: true });
  console.log(`wrote ${OUT}/manifest.json for ${manifest.runIso}`);
}

await main();
