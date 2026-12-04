"""Decode one GFS GRIB2 message into the package's u8 grid, and report where it sits.

Usage: grib-to-grid.py <message.grib2> <out.bin> <offset> <scale> [kelvin] [meta.json]

The wire format the layer reads is: row-major, row 0 at `latMax` (north), column 0
at `lonMin`, a cell's value is `offset + byte * scale`, byte 255 is no data.

The coordinates outrank the label, so nothing here is assumed:

* GFS ships latitude descending (90 -> -90) and longitude 0 -> 359.75 east. A
  grids rows are reordered only when the file actually reports an ascending
  latitude, and a global grid is rolled so its first column is exactly -180, which
  is what the manifest declares.
* The written meta file carries the width, height, `lonMin`, `latMax` and `step`
  the bytes really have. `fetch-gfs.ts` copies it into the manifest, so the label
  cannot drift from the data again.
"""
import json
import sys

from cfgrib.xarray_store import open_dataset
import numpy as np

source, target, offset, scale = sys.argv[1:5]
offset, scale = float(offset), float(scale)
as_kelvin = len(sys.argv) > 5 and sys.argv[5] == "kelvin"
meta_path = sys.argv[6] if len(sys.argv) > 6 else None

dataset = open_dataset(source, indexpath="")
name = next(iter(dataset.data_vars))
field = dataset[name]

try:
    latitudes = field.coords["latitude"].values.astype("float64")
    longitudes = field.coords["longitude"].values.astype("float64")
except KeyError as error:
    raise SystemExit(f"{source} is not a regular lat/lon grid: {error}")

lats_descending = latitudes[0] > latitudes[-1]
lat_step = float(abs(latitudes[1] - latitudes[0]))
lon_step = float(abs(longitudes[1] - longitudes[0]))
lon_span = float(abs(longitudes[-1] - longitudes[0])) + lon_step
global_grid = abs(lon_span - 360.0) < lon_step / 2

values = field.values.astype("float32")
if as_kelvin:
    # GFS temperatures are Kelvin; the package's tmax unit is degrees Celsius.
    values = values - 273.15
if not lats_descending:
    values = np.flipud(values)
if global_grid:
    # Roll the antimeridian seam to the first column so column 0 is -180. The
    # file starts at 0 east and a roll by exactly half the width puts the seam
    # between -180 and 179.75 without resampling anything.
    half = values.shape[1] // 2
    if np.allclose(longitudes[half], 180.0):
        values = np.roll(values, -half, axis=1)
        lon_min = -180.0
    else:
        lon_min = float(((longitudes[0] + 180.0) % 360.0) - 180.0)
else:
    lon_min = float(longitudes[0])

lat_max = float(max(latitudes))
if values.shape != (len(latitudes), len(longitudes)):
    raise SystemExit(f"unexpected array shape {values.shape}")

quantised = (values - offset) / scale
missing = ~np.isfinite(values)
bytes_ = np.clip(np.rint(quantised), 0, 254).astype("uint8")
bytes_[missing] = 255
bytes_.tofile(target)

meta = {
    "width": int(values.shape[1]),
    "height": int(values.shape[0]),
    "lonMin": round(lon_min, 6),
    "latMax": round(lat_max, 6),
    "step": round(lat_step, 6),
}
if lon_step != lat_step:
    raise SystemExit(f"non-square cells: {lon_step} x {lat_step}")
if meta_path:
    with open(meta_path, "w") as handle:
        json.dump(meta, handle, indent=2)
        handle.write("\n")

finite = values[~missing]
print(
    f"{source.rsplit('/', 1)[-1]}: {finite.min():.1f}..{finite.max():.1f}, "
    f"{int(missing.sum())} missing, {bytes_.nbytes} bytes, "
    f"lonMin {meta['lonMin']} latMax {meta['latMax']} step {meta['step']} "
    f"{'rolled' if global_grid and lon_min == -180.0 else 'not rolled'}"
    f"{'' if lats_descending else ', latitude flipped'}"
)
