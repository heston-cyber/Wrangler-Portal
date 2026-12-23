"""Makes one area of the Sun Planner's map: ground, roads, land, buildings with their roofs, and trees.

Usage: python area.py LAT LNG OUT.json.gz [HALF] (HALF is half the area's side in meters, 400 unless given)
Needs index.npz (make_index.py) and scans.geojson, the outlines of USGS's public scans, beside it or in SUNPLANNER_DATA.
"""
import datetime
import gzip
import json
import math
import multiprocessing as mp
import os
import sys
import time

import numpy as np
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from shapely import affinity, contains_xy
from shapely.geometry import Polygon

import elsewhere
import maps
import scan
import trees
from roofs import pieces, split
from scan import KIND, RETURN
from shared import Area, Picture, fill, r1, r2

DATA = os.environ.get("SUNPLANNER_DATA", os.path.dirname(os.path.abspath(__file__)))
TALLEST = 560  # meters; higher points are birds and planes
UNKNOWN = 4  # meters, for a building nobody gives a height for


def snap(lat, lng):
    """The middle of the shared area for a spot: never more than about 150 m away."""
    wide = 0.002 / max(0.2, math.cos(math.radians(round(lat, 0))))
    return round(round(lat / 0.002) * 0.002, 6), round(round(lng / wide) * wide, 6)


def in_leaf(date, lat):
    """Whether leaves were out on the day of the scan. The same rule of thumb as leafDays in the engine's crown.ts."""
    if not date or abs(lat) < 24:
        return True
    day, far = datetime.date.fromisoformat(date).timetuple().tm_yday, abs(lat) - 35.5
    if lat < 0:
        day = (day + 181) % 365 + 1
    return min(170, max(45, 92 + far * 4)) + 8 < day < max(255, min(345, 308 - far * 3)) + 12


class Scanned:
    """The laser points of an area, cleaned up, with the ground worked out under them."""

    def __init__(self, points, half):
        self.half, self.pic = half, Picture(half, 2.0)
        low = points[points[:, KIND] == 2].astype("f8")
        self.ground = nd.gaussian_filter(fill(self.pic.mean(low, low[:, 2])), 1.2)
        self.level = float(np.median(self.ground))
        self.ground -= self.level
        points = points.astype("f8")
        points[:, 2] -= self.level
        high = points[:, 2] - self.at(points[:, 0], points[:, 1])
        keep = high < TALLEST
        self.p, self.h = points[keep], high[keep]
        self.up = np.where((self.p[:, RETURN] == 1) & (self.h > 1.8))[0]
        self.tree = cKDTree(self.p[self.up, :2])

    def at(self, x, y):
        return self.pic.read(self.ground, x, y)

    def shift(self, outlines):
        """How far the map's outlines sit from the scan's roofs, in meters east and north."""
        first = self.p[:, RETURN] == 1
        pic = Picture(self.half, trees.STEP)
        tall = nd.median_filter((fill(pic.highest(self.p[first], self.h[first])) > 2.3).astype("f4"), 3)
        there, n = trees.covered(outlines, self.half, 0), pic.n

        def share(dx, dy):
            a = tall[max(0, dy):n + min(0, dy), max(0, dx):n + min(0, dx)]
            b = there[max(0, -dy):n - max(0, dy), max(0, -dx):n - max(0, dx)]
            return a[b].mean() if b.any() else 0
        _, dx, dy = max((share(dx, dy) - 1e-4 * math.hypot(dx, dy), dx, dy) for dx in range(-6, 7) for dy in range(-6, 7))
        return dx * trees.STEP, dy * trees.STEP


def ring(line, z):
    return [[r2(x), r2(y), r2(z(x, y))] for x, y in list(line.coords)[:-1]]


def block(q, base, height, name):
    """A building with a flat top."""
    tall = height or UNKNOWN
    b = dict(b=r2(base), s=r1(height), h=r1(tall), p=[[r2(x), r2(y)] for x, y in list(q.exterior.coords)[:-1]], f=[[ring(q.exterior, lambda x, y: base + tall)] + [ring(h, lambda x, y: base + tall) for h in q.interiors]])
    return {**b, "n": name} if name else b


def roofed(job):
    """One building with the roof the scan shows. Runs in several processes at once, so it reads the scan from `_scan`."""
    number, (q, height, name) = job
    s, rng = _scan, np.random.default_rng(number)
    c = q.centroid
    base = float(s.at(*np.array(q.exterior.coords).T).min())
    reach = max(math.hypot(x - c.x, y - c.y) for x, y in q.exterior.coords)
    on = s.up[s.tree.query_ball_point([c.x, c.y], reach)]
    on = on[contains_xy(q.buffer(-0.25), s.p[on, 0], s.p[on, 1])]
    if len(on) < 15:  # put up since the scan
        return {**block(q, base, height, name), "new": 1}
    p = s.p[on, :3]
    if len(p) > 24000:
        p = p[rng.choice(len(p), 24000, False)]
    which, found = pieces(p, rng)
    if not found:
        return {**block(q, base, float(np.median(p[:, 2])) - base, name), "s": r1(height)}
    faces = []
    for outline, k in split(q, p, which, found):
        a, b, c0, lo, hi = found[k]
        z = lambda x, y: min(max(a * x + b * y + c0, lo - 0.5), hi + 0.5)
        faces.append([ring(outline.exterior, z)] + [ring(h, z) for h in outline.interiors])
    out = block(q, base, height, name)
    return {**out, "h": r1(max(v[2] for f in faces for v in f[0]) - base), "f": faces}


_scan = None


def make(lat, lng, half=400, say=lambda *_: None, data=DATA):
    global _scan
    began = time.time()
    said = lambda what: say(f"{time.time() - began:5.1f}s  {what}")
    area = Area(lat, lng, half)
    index = np.load(os.path.join(data, "index.npz"))
    with open(os.path.join(data, "scans.geojson")) as f:
        scans = json.load(f)
    found = maps.read(index, area)
    outlines = [(q.simplify(0.15), h, n) for q, h, n in maps.buildings(found["building"], area)]
    said(f"map: {len(outlines)} buildings")
    pick = scan.best(scans, area)
    points = pick.points() if pick else None
    if points is not None and (points[:, KIND] == 2).sum() < 500:
        pick = points = None  # a scan of the sea floor or a corner: nothing to stand on
    if pick:
        said(f"scan {pick.name}, {pick.date}: {len(points) / pick.square:.1f} points a square meter")
        s = _scan = Scanned(points, half)
        dx, dy = s.shift([q for q, _, _ in outlines])
        moved = [(affinity.translate(q, dx, dy), h, n) for q, h, n in outlines]
        jobs = sorted(enumerate(moved), key=lambda j: -j[1][0].area)  # the big ones first, so no process ends up waiting
        with mp.get_context("fork").Pool(min(4, os.cpu_count() or 1)) as pool:
            made = dict(zip([j[0] for j in jobs], pool.map(roofed, jobs, chunksize=1)))
        buildings = [made[i] for i in range(len(jobs))]
        said("roofs")
        wood = trees.from_scan(s.p, s.h, [q for q, _, _ in moved], half, s.at)
        # Leafy crowns stop the laser as evergreens do, so a summer scan can't tell the two apart. Those trees count as leafy.
        summer = in_leaf(pick.date, lat)
        if summer:
            wood = [[*t[:6], max(t[6], 0.5), t[7]] for t in wood]
        level, at = s.level, s.at
        source = dict(scan=pick.name, date=pick.date, density=r1(pick.density), summer=summer, new=sum("new" in b for b in buildings))
    else:
        said("no scan here")
        pic = Picture(half, 4.0)
        rise = elsewhere.ground(area, pic)
        level = float(np.median(rise))
        at = lambda x, y: pic.read(rise - level, x, y)
        buildings = [block(q, float(at(*np.array(q.exterior.coords).T).min()), h, n) for q, h, n in outlines]
        tall = elsewhere.tree_heights(area)
        wood = trees.from_heights(tall, [q for q, _, _ in outlines], half, at) if tall is not None else []
        source = dict(scan=None, date=None, density=0, unknown=sum(not h for _, h, _ in outlines))
    land = maps.land(found, area)
    for w in land:  # wires, masts and bridges over water look like trees to a laser
        if w["c"] == "water" and wood:
            wet = contains_xy(Polygon(w["p"]).buffer(-1), [t[0] for t in wood], [t[1] for t in wood])
            wood = [t for t, out in zip(wood, wet) if not out]
    said(f"trees: {len(wood)}")
    grid = int(2 * half / 5) + 1
    side = np.linspace(-half, half, grid)
    X, Y = np.meshgrid(side, side)
    ground = [round(float(v) * 10) for v in np.asarray(at(X, Y)).ravel()]
    return dict(
        map=dict(lat=lat, lng=lng, half=half, alt=r1(level), grid=grid, ground=ground, roads=maps.roads(found["segment"], area), land=land),
        buildings=buildings, trees=wood, source=dict(source, maps=str(index["release"])),
    )


if __name__ == "__main__":
    place = make(float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[4]) if len(sys.argv) > 4 else 400, lambda *a: print(*a, flush=True))
    with gzip.open(sys.argv[3], "wt", compresslevel=6) as f:
        json.dump(place, f, separators=(",", ":"))
    print(json.dumps(place["source"]), os.path.getsize(sys.argv[3]) // 1024, "KB")
