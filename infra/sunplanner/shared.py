"""What every part of the area builder shares: meters round the middle of an area, and simple height pictures."""
import math

import numpy as np
from pyproj import Transformer
from scipy import ndimage as nd
from shapely.ops import transform

TO_METERS = Transformer.from_crs(4326, 3857, always_xy=True)


class Area:
    """A square of the world. x is east and y is north of its middle, in true meters."""

    def __init__(self, lat, lng, half):
        self.lat, self.lng, self.half = lat, lng, half
        self.stretch = 1 / math.cos(math.radians(lat))  # the web map's meters are this much too long here
        self.cx, self.cy = TO_METERS.transform(lng, lat)

    def box(self):
        """West, south, east and north in degrees."""
        h = self.half * self.stretch
        w, s = TO_METERS.transform(self.cx - h, self.cy - h, direction="INVERSE")
        e, n = TO_METERS.transform(self.cx + h, self.cy + h, direction="INVERSE")
        return w, s, e, n

    def local(self, shape):
        """A shape in degrees, in this area's meters."""
        def move(x, y, z=None):
            X, Y = TO_METERS.transform(np.asarray(x), np.asarray(y))
            return (X - self.cx) / self.stretch, (Y - self.cy) / self.stretch
        return transform(move, shape)


class Picture:
    """A square height picture over the area, with row 0 in the south."""

    def __init__(self, half, step):
        self.half, self.step, self.n = half, step, int(2 * half / step)

    def cells(self, x, y):
        at = lambda v: np.clip(((np.asarray(v) + self.half) / self.step).astype(int), 0, self.n - 1)
        return at(y), at(x)

    def mean(self, p, v):
        j, i = self.cells(p[:, 0], p[:, 1])
        q, size = j * self.n + i, self.n * self.n
        with np.errstate(all="ignore"):
            return (np.bincount(q, v, minlength=size) / np.bincount(q, minlength=size)).reshape(self.n, self.n)

    def highest(self, p, v):
        j, i = self.cells(p[:, 0], p[:, 1])
        a = np.full(self.n * self.n, -np.inf)
        np.maximum.at(a, j * self.n + i, v)
        a[a == -np.inf] = np.nan
        return a.reshape(self.n, self.n)

    def read(self, a, x, y):
        at = lambda v: (np.asarray(v) + self.half) / self.step - 0.5
        got = nd.map_coordinates(a, [np.atleast_1d(at(y)), np.atleast_1d(at(x))], order=1, mode="nearest")
        return got if np.ndim(x) else float(got[0])


def fill(a):
    """Gives every empty cell its nearest neighbor's value."""
    gaps = np.isnan(a)
    if gaps.all():
        return np.zeros_like(a)
    return a[tuple(nd.distance_transform_edt(gaps, return_distances=False, return_indices=True))]


def r1(v):
    return round(float(v), 1)


def r2(v):
    return round(float(v), 2)
