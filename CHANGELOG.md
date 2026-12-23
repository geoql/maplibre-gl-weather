# Changelog

## [0.2.5](https://github.com/geoql/maplibre-gl-weather/compare/v0.2.4...v0.2.5) (2026-12-23)


### Bug Fixes

* **field:** draw the polar cap with the latitude it is at ([f93619d](https://github.com/geoql/maplibre-gl-weather/commit/f93619d47c63251ccbf5b702a95d51e7b02210aa))
* **field:** draw the polar cap with the latitude it is at ([0c97033](https://github.com/geoql/maplibre-gl-weather/commit/0c97033af0e6c2b91ffc9727f0bf45123d789077))

## [0.2.4](https://github.com/geoql/maplibre-gl-weather/compare/v0.2.3...v0.2.4) (2026-12-10)


### Miscellaneous

* **deps:** take the newest released dependencies ([163eaae](https://github.com/geoql/maplibre-gl-weather/commit/163eaae463a0b2da6a0862d5db1a87571cfad08b))
* **deps:** take the newest released dependencies ([9e1e596](https://github.com/geoql/maplibre-gl-weather/commit/9e1e596cbf62139a88b69312ab7d9d87f2b57e8c))
* **deps:** vite-plus 1.10.0 with the core it requires ([89d9d72](https://github.com/geoql/maplibre-gl-weather/commit/89d9d729003c491513e175b95ef424b3e3cc2902))

## [0.2.3](https://github.com/geoql/maplibre-gl-weather/compare/v0.2.2...v0.2.3) (2026-12-07)


### Features

* run-time opacity for the wind particle layer ([4c57efa](https://github.com/geoql/maplibre-gl-weather/commit/4c57efa89f2631597b7453e309bb7a3143577635))


### Bug Fixes

* keep wind trails while the camera drifts slowly ([5b257e0](https://github.com/geoql/maplibre-gl-weather/commit/5b257e06aad106b1bb3b4c9eb9c9702009fe3b03))
* keep wind trails while the camera drifts slowly, and run-time particle opacity ([d9a280c](https://github.com/geoql/maplibre-gl-weather/commit/d9a280c68bb39cf10c310d7add4714381a12da81))
* measure a slow drift as a speed, so a slow frame stays a drift ([c392107](https://github.com/geoql/maplibre-gl-weather/commit/c3921077eb1750eaf2886fe9ec86beac9dc568ea))

## [0.2.2](https://github.com/geoql/maplibre-gl-weather/compare/v0.2.1...v0.2.2) (2026-12-05)


### Features

* honour the alpha of a ramp stop ([bfd7a1c](https://github.com/geoql/maplibre-gl-weather/commit/bfd7a1cfdc9deb02773f4d638b8301d53c79d192))
* honour the alpha of a ramp stop ([9db81d4](https://github.com/geoql/maplibre-gl-weather/commit/9db81d4b69100e0bbcda263a8e3adfbf009c38e2))

## [0.2.1](https://github.com/geoql/maplibre-gl-weather/compare/v0.2.0...v0.2.1) (2026-12-05)


### Documentation

* **readme:** drop the JSR badge, link and install until it is registered ([b76662d](https://github.com/geoql/maplibre-gl-weather/commit/b76662dfa717df81a9d44ef5b103438f85ff6342))
* **readme:** drop the JSR badge, link and install until it is registered ([f0c0a66](https://github.com/geoql/maplibre-gl-weather/commit/f0c0a664803cf8fcc4d0aca85ed080e047ccd069))

## [0.2.0](https://github.com/geoql/maplibre-gl-weather/compare/v0.1.0...v0.2.0) (2026-12-05)


### ⚠ BREAKING CHANGES

* narrow the public api to the decoder and the two layers

### Features

* add the globe weather demo ([2e064be](https://github.com/geoql/maplibre-gl-weather/commit/2e064bed96c4e7a465ef85d71e4a6c3300699b88))
* add the weather field and wind particle globe layers ([1efd39d](https://github.com/geoql/maplibre-gl-weather/commit/1efd39dc4778e9864c218c7669a0d72aec3aa02d))
* animate wind particles on the globe ([bb4078f](https://github.com/geoql/maplibre-gl-weather/commit/bb4078f181f082e3bc46ac71ed2b2bef05f63b69))
* decode the quantised global grid ([4f55425](https://github.com/geoql/maplibre-gl-weather/commit/4f5542509facdd61489591e2a65cf3de231af846))
* **demo:** draw a real noaa gfs snapshot ([f3238c5](https://github.com/geoql/maplibre-gl-weather/commit/f3238c5f847b00c033be96c492d0f0680ff4f72c))
* draw a weather field on the globe ([5d2fe09](https://github.com/geoql/maplibre-gl-weather/commit/5d2fe090b3342cc0386bf0dd7e31040fb7698479))
* draw onto the globe with projectTile ([8498262](https://github.com/geoql/maplibre-gl-weather/commit/8498262ea2c2f306b63b7095b22daf600d5f9e2f))
* **example:** report the device's own limits with ?debug=1 ([72bd353](https://github.com/geoql/maplibre-gl-weather/commit/72bd3535e8c91f063b1360ba73290eda3d11c9e8))
* **particle-layer:** draw screen-space wind trails that follow the map ([a1d6993](https://github.com/geoql/maplibre-gl-weather/commit/a1d6993b0496f6ed2ae8c8721b8bf8eff57e328e))
* **particle-layer:** draw screen-space wind trails that follow the map ([63b5d69](https://github.com/geoql/maplibre-gl-weather/commit/63b5d69436111d7ee8cd9f389c25325f14c6e86d))
* scaffold the weather layer package ([55504ff](https://github.com/geoql/maplibre-gl-weather/commit/55504ff2ccdc3a308442864d115827c05f6caa94))
* ship the demo page for the globe layers ([df8eacb](https://github.com/geoql/maplibre-gl-weather/commit/df8eacb34e46747bc57d44ac85de90621ff11e33))


### Bug Fixes

* answer hover at the blended value, and rebuild after context loss ([b06229d](https://github.com/geoql/maplibre-gl-weather/commit/b06229db77a70dbee947eb897e178330b7228626))
* close the m1 review findings ([6e7e1e8](https://github.com/geoql/maplibre-gl-weather/commit/6e7e1e889d3b68b520caf3c5b5043b0a061d21d7))
* **demo:** keep the basemap attribution clear of the controls on a phone ([b7f085b](https://github.com/geoql/maplibre-gl-weather/commit/b7f085bd9442967e449a6b8fdf9e941a59c873c2))
* **demo:** keep the basemap attribution clear of the controls on a phone ([f964cdb](https://github.com/geoql/maplibre-gl-weather/commit/f964cdb9ae0babd0ea1c124886dc82f616c0529c))
* **example:** re-measure the map after the stylesheet applies ([966b5b3](https://github.com/geoql/maplibre-gl-weather/commit/966b5b3055749802210f9a961197a66271f5a9e9))
* **example:** register the GFS snapshot and report the device's limits ([e982a41](https://github.com/geoql/maplibre-gl-weather/commit/e982a41d1a68d08df3c059ec29aba55d52506e66))
* **example:** register the GFS snapshot to the planet ([d45d825](https://github.com/geoql/maplibre-gl-weather/commit/d45d825ac1f782076eaa5e19f5d36906f8089199))
* **example:** size the canvas after the stylesheet lands ([0f95b2a](https://github.com/geoql/maplibre-gl-weather/commit/0f95b2a0a70c5a6a26ad7ced39c4a3be64d5c1ca))
* **field-layer:** draw the field at every zoom, not only below it ([51ea32c](https://github.com/geoql/maplibre-gl-weather/commit/51ea32c3b45fb7a2737a9c8ab1945de69aded42a))
* **particle-layer:** place the particles for the view they are in ([6bc4443](https://github.com/geoql/maplibre-gl-weather/commit/6bc4443d713428d354eb3faa5010821592184588))
* **particle-layer:** place the particles for the view they are in ([ee2936d](https://github.com/geoql/maplibre-gl-weather/commit/ee2936d472bed9a1d191a823f7eb1ffb36ff96d9))
* scope the default layer ids to this package ([4bb5ea7](https://github.com/geoql/maplibre-gl-weather/commit/4bb5ea7b3455de6116c6a7311568ae64abae6733))


### Documentation

* document the public api and the globe rules ([686edf6](https://github.com/geoql/maplibre-gl-weather/commit/686edf671e90e978e9eb98fb2b132f1b45e9e918))
* state the particle options as they now behave ([a93ca29](https://github.com/geoql/maplibre-gl-weather/commit/a93ca29cc1545a1091f888771f1ed79af29fda2a))
* state the particle options as they now behave ([ef51283](https://github.com/geoql/maplibre-gl-weather/commit/ef51283d8006b4077f2f01f1e843cc16f7fbf407))


### Miscellaneous

* correct the four stale claims the M1 re-review found ([72ce2cd](https://github.com/geoql/maplibre-gl-weather/commit/72ce2cd8c9ad61547c14bf86ecdf25f61e86237b))
* **deps:** every dependency on its newest release ([b902483](https://github.com/geoql/maplibre-gl-weather/commit/b90248319fe5c4cadd516023ab0d6da57a4342b6))


### Code Refactoring

* narrow the public api to the decoder and the two layers ([c29214f](https://github.com/geoql/maplibre-gl-weather/commit/c29214f855f36618db8faca5bed32db1a7eb3777))
