# AGENTS.md — @geoql/maplibre-gl-weather

Rules for anyone (human or agent) changing this repo. They win over generic
habits.

## What this package is

A public, MIT-licensed library: two MapLibre GL JS custom layers (a weather
field and wind particles) plus the grid decoder they share. It draws; it knows
no product, plan, country or API. If a change needs an HTTP call, a token or a
product word, it belongs in a consuming app, not here.

## Commands (the gate list)

| Command           | What it must do                     |
| ----------------- | ----------------------------------- |
| `pnpm test`       | unit tests, exit 0                  |
| `pnpm build`      | `dist/index.js` + `dist/index.d.ts` |
| `pnpm lint`       | oxlint, exit 0                      |
| `pnpm format`     | oxfmt check, exit 0                 |
| `pnpm typecheck`  | `tsc` on `src` and `tests`, exit 0  |
| `pnpm build:demo` | the example app builds              |
| `pnpm test:e2e`   | Playwright globe proofs + fps       |

`vp fmt` and `vp lint` are the formatter and linter. Do not add a second one.

`example/scripts/fetch-gfs.ts` regenerates the committed NOAA GFS snapshot the
demo draws (`example/public/data/`, ~1.2 MB gzipped, public domain). Re-run it
only when the snapshot should move; the demo must always draw a real run and
label it. `example/scripts/grib-to-grid.py` is the GRIB2 decoder it shells out to
(`uv --with cfgrib`).

`test:e2e` runs against the built demo in Chromium (1440×900) and WebKit
(393×852): field colour at a projected cell, time blend, hover readout, the
polar cap, particle motion and frame rate. The frame-rate assertion needs a
GPU, so it is a local gate, not a CI job. The example's lint target is explicit
(`vp lint src`) because `vp lint` finds no files when run inside a workspace
member that the root config does not include.

## Code rules

- TypeScript, `strict`, no `any` in new code, no non-null `!` on a value that
  can be absent.
- Public API is additive in a minor release; a breaking change needs a major.
- Every public export has a doc comment. Keep a source file under ~200 lines;
  split rather than grow.
- No module-level mutable WebGL state and no module-level `Promise` (rule 8 of
  the house fleet): a program, texture or buffer lives on the layer instance
  and is keyed per `shaderData.variantName`.
- `maplibre-gl` is a peer dependency, never a bundled one (`neverBundle`).
- Shaders live in `src/shaders/*.glsl` and are imported as text.
- A test's expected value comes from outside the code under test (fixture
  bytes, a published constant, a measurement). A test that repeats the
  implementation is a tautology and is rejected.

## Globe rules (the two that break silently)

1. `#version 300 es` must be the first line, before MapLibre's prelude.
2. `projectTile()` for the globe, `mainMatrix` only for the mercator variant;
   never the other way round. Programs are cached by `variantName`.

## Demo

`example/` is the live demo at <https://maplibre-gl-weather.geoql.in>. It uses
a synthetic sample grid generated in the page and a public basemap. It must not
name or call a private service, and it must not ship a secret. Deploy with
`pnpm deploy:demo` only (Cloudflare Worker, static assets).

## Commits and releases

- Conventional commits, lowercase subject, signed (`git commit -S`).
- Work on a `feat/…` / `fix/…` branch; open a PR; merge with `--merge`.
- release-please owns versions and `CHANGELOG.md`. A release PR
  (`chore(main): release …`) is merged by the maintainer, never by an agent.
- Publish with `pnpm publish:npm` / `pnpm publish:jsr` after the release PR.

## Security for a public repo

Never name a private repo, an internal Worker, a bucket, an account id, a
private host, a local `/Users/…` path or a personal email in code, README,
demo or test fixture. The demo reads public data or the committed sample only.
