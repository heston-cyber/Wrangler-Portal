"""Where there is no laser scan: the ground from the world's height map, and trees from Meta and WRI's map of tree heights."""
import io
import math

import numpy as np
import requests
from PIL import Image
from scipy import ndimage as nd

from shared import TO_METERS, Picture

GROUND = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
HEIGHTS = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/{key}.tif"
WORLD = 2 * math.pi * 6378137


def _spots(area, pic):
    """The web map's meters for the middle of every cell of a picture over the area."""
    side = (np.arange(pic.n) + 0.5) * pic.step - area.half
    return area.cx + side * area.stretch, area.cy + side * area.stretch


def ground(area, pic, zoom=13):
    """Smoothed a lot: this map was measured from space, so towers and trees show in it as low hills."""
    x, y = _spots(area, pic)
    tile = WORLD / 2**zoom
    px, py = (x + WORLD / 2) / tile * 256, (WORLD / 2 - y) / tile * 256
    x0, x1, y0, y1 = (int(v // 256) for v in (px.min() - 9, px.max() + 9, py.min() - 9, py.max() + 9))
    whole = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256))
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            got = requests.get(GROUND.format(z=zoom, x=tx, y=ty), timeout=20)
            got.raise_for_status()
            a = np.asarray(Image.open(io.BytesIO(got.content)).convert("RGB"), float)
            whole[(ty - y0) * 256:(ty - y0 + 1) * 256, (tx - x0) * 256:(tx - x0 + 1) * 256] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    cell = tile / 256 / area.stretch
    whole = nd.gaussian_filter(nd.median_filter(whole, 5), 45 / cell)
    Y, X = np.meshgrid(py - y0 * 256 - 0.5, px - x0 * 256 - 0.5, indexing="ij")
    return nd.map_coordinates(whole, [Y, X], order=1, mode="nearest")


def _key(x, y, zoom=10):
    """The name of the map square at a spot: one digit for each zoom level."""
    tx, ty = int((x + WORLD / 2) / WORLD * 2**zoom), int((WORLD / 2 - y) / WORLD * 2**zoom)
    return "".join(str((tx >> i & 1) + 2 * (ty >> i & 1)) for i in reversed(range(zoom)))


def tree_heights(area, step=0.5):
    """A picture of how tall the trees are, or None where the map has no square."""
    import rasterio
    from rasterio.windows import from_bounds

    pic = Picture(area.half, step)
    x, y = _spots(area, pic)
    out, any_square = np.zeros((pic.n, pic.n), "f4"), False
    for key in {_key(a, b) for a in (x[0], x[-1]) for b in (y[0], y[-1])}:
        try:
            with rasterio.open("/vsicurl/" + HEIGHTS.format(key=key)) as f:
                w = from_bounds(x[0], y[0], x[-1], y[-1], f.transform).round_offsets().round_lengths()
                a = f.read(1, window=w, boundless=True, fill_value=0).astype("f4")
                a[a >= 250] = 0  # no data
                left, top = f.window_transform(w) * (0, 0)
                cell = f.transform.a
        except rasterio.errors.RasterioIOError:
            continue
        any_square = True
        Y, X = np.meshgrid((top - y) / cell - 0.5, (x - left) / cell - 0.5, indexing="ij")
        out = np.maximum(out, nd.map_coordinates(a, [Y, X], order=1, mode="constant"))
    return out if any_square else None
