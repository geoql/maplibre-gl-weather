"""Decode one GFS GRIB2 message into the package's u8 grid.

Usage: grib-to-grid.py <message.grib2> <out.bin> <offset> <scale> [kelvin]

cfgrib returns latitude ascending, so the array is flipped to row-major from
the north. A missing value becomes byte 255; every other value is clamped to
0..254 after quantisation (value = offset + byte * scale).
"""
import sys

from cfgrib.xarray_store import open_dataset
import numpy as np

source, target, offset, scale = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4])

dataset = open_dataset(source, indexpath="")
name = next(iter(dataset.data_vars))
values = dataset[name].values.astype("float32")
if len(sys.argv) > 5 and sys.argv[5] == "kelvin":
    # GFS temperatures are Kelvin; the package's tmax unit is degrees Celsius.
    values = values - 273.15
values = np.flipud(values)

if values.shape != (721, 1440):
    raise SystemExit(f"expected 721x1440, got {values.shape}")

quantised = (values - offset) / scale
missing = ~np.isfinite(values)
bytes_ = np.clip(np.rint(quantised), 0, 254).astype("uint8")
bytes_[missing] = 255
bytes_.tofile(target)

finite = values[~missing]
print(
    f"{source.rsplit('/', 1)[-1]}: {finite.min():.1f}..{finite.max():.1f}, "
    f"{int(missing.sum())} missing, {bytes_.nbytes} bytes"
)
