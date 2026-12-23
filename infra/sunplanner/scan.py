"""The laser scan of a US area: picks the newest good one of USGS's public scans and reads its points."""
import datetime
import io
import json
from concurrent.futures import ThreadPoolExecutor

import laspy
import numpy as np
import requests
from shapely.geometry import Point, shape

ROOT = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/"
GOOD = 2.0  # points a square meter; under this, roofs come out rough
ENOUGH, MOST = 4.5, 9.0  # stop looking deeper at the first; more than the second only takes longer
X, Y, Z, KIND, RETURN, RETURNS = range(6)
GPS_START = datetime.datetime(1980, 1, 6)


def scans_at(scans, lat, lng):
    spot = Point(lng, lat)
    return [f["properties"]["name"] for f in scans["features"] if shape(f["geometry"]).contains(spot)]


class Scan:
    """One of the public scans, over one area. Its points sit in cubes, each level adding detail to the ones above."""

    def __init__(self, web, name, area):
        self.web, self.name, self.area = web, name, area
        top = web.get(f"{ROOT}{name}/ept.json", timeout=20)
        top.raise_for_status()
        b = top.json()["bounds"]
        self.corner, self.size = b[:3], b[3] - b[0]
        self.square = (2 * area.half) ** 2
        self.levels, self.date = self._cubes(), None
        self.density = sum(n for level in self.levels for _, n in level) / self.square

    def _cubes(self):
        a, known = self.area, {}
        h = a.half * a.stretch

        def page(key):
            known.update(self.web.get(f"{ROOT}{self.name}/ept-hierarchy/{key}.json", timeout=20).json())
        page("0-0-0-0")
        levels, now = [], [(0, 0, 0)]
        while now:
            depth, side, found, below = len(levels), self.size / 2 ** len(levels), [], []
            now = [c for c in now if self.corner[0] + c[0] * side < a.cx + h and self.corner[0] + (c[0] + 1) * side > a.cx - h and self.corner[1] + c[1] * side < a.cy + h and self.corner[1] + (c[1] + 1) * side > a.cy - h]
            deeper = [f"{depth}-{x}-{y}-{z}" for x, y, z in now if known.get(f"{depth}-{x}-{y}-{z}") == -1]
            with ThreadPoolExecutor(8) as pool:
                list(pool.map(page, deeper))
            for x, y, z in now:
                key = f"{depth}-{x}-{y}-{z}"
                if known.get(key) is None:
                    continue
                if known[key] > 0:
                    # A big cube covers far more than the area, so only its share counts.
                    found.append((key, known[key] * min(1.0, self.square * a.stretch**2 / side**2)))
                below += [(2 * x + (i & 1), 2 * y + (i >> 1 & 1), 2 * z + (i >> 2)) for i in range(8)]
            levels.append(found)
            now = below
        return levels

    def _tile(self, key):
        raw = self.web.get(f"{ROOT}{self.name}/ept-data/{key}.laz", timeout=60)
        raw.raise_for_status()
        return laspy.read(io.BytesIO(raw.content))

    def find_date(self):
        """The middle day of the points here. The scan's name only gives a year, and often the year it was handed in."""
        small = [c for level in self.levels for c in level][-1:]
        if small:
            t = self._tile(small[0][0])
            clock = np.asarray(t.gps_time) if "gps_time" in t.point_format.dimension_names else np.zeros(1)
            sec = float(np.median(clock))
            # "Adjusted" GPS seconds are a billion short. Smaller numbers only count the seconds of a week, so the day is unknown.
            if 0 < abs(sec) and t.header.global_encoding.gps_time_type == laspy.header.GpsTimeType.STANDARD or sec > 1e7:
                day = GPS_START + datetime.timedelta(seconds=sec + 1e9)
                if 2000 <= day.year <= datetime.date.today().year:
                    self.date = day.date().isoformat()
        return self.date

    def points(self):
        a, tiles, total = self.area, [], 0.0
        for level in self.levels:
            count = sum(n for _, n in level) / self.square
            if total >= ENOUGH:
                break
            share = min(1.0, (MOST - total) / count) if count else 1.0
            tiles, total = tiles + [(k, share) for k, _ in level], total + count * share

        def one(job):
            key, share = job
            t = self._tile(key)
            x, y = (np.asarray(t.x) - a.cx) / a.stretch, (np.asarray(t.y) - a.cy) / a.stretch
            m = (abs(x) < a.half) & (abs(y) < a.half)
            if share < 1:
                m &= np.random.default_rng(len(x)).random(len(x)) < share
            return np.stack([np.asarray(v)[m] for v in (x, y, t.z, t.classification, t.return_number, t.number_of_returns)], 1).astype("f4")
        with ThreadPoolExecutor(8) as pool:
            p = np.concatenate(list(pool.map(one, tiles)))
        return p[~np.isin(p[:, KIND], [7, 18])]  # noise


def best(scans, area):
    """The newest scan with enough points here; without one, the densest. None where there is no scan."""
    web = requests.Session()
    web.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=24, max_retries=4))
    found = []
    for name in scans_at(scans, area.lat, area.lng):
        try:
            s = Scan(web, name, area)
            if s.density > 0.3:
                s.find_date()
                found.append(s)
        except (requests.RequestException, json.JSONDecodeError, KeyError) as e:
            print("skipped", name, type(e).__name__, flush=True)
    good = [s for s in found if s.density >= GOOD]
    if good:
        return max(good, key=lambda s: s.date or "")
    return max(found, key=lambda s: s.density, default=None)
