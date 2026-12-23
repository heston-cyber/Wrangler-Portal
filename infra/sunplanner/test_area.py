"""Tests with a made-up scan, so they need no network: python -m unittest test_area.py"""
import unittest

import numpy as np
from shapely.geometry import Polygon, box

import area
import trees
from maps import land
from shared import Area
from shapely import wkb

RNG = np.random.default_rng(5)


def cloud(n, half, height, kind, returns):
    xy = RNG.uniform(-half, half, (n, 2))
    z = height(xy[:, 0], xy[:, 1])
    keep = ~np.isnan(z)
    m = keep.sum()
    return np.c_[xy[keep], z[keep] + RNG.normal(0, 0.03, m), np.full(m, kind), np.ones(m), np.full(m, returns)]


def world():
    """Flat ground 100 m up, a house with a ridge running east to west, and one round tree."""
    house = lambda x, y: np.where((abs(x) < 8) & (abs(y - 20) < 5), 100 + 7 - abs(y - 20) * 0.6, np.nan)
    crown = lambda x, y: np.where(np.hypot(x + 25, y + 10) < 4, 100 + 6 + 5 * np.sqrt(np.maximum(0, 1 - np.hypot(x + 25, y + 10) ** 2 / 16)), np.nan)
    ground = lambda x, y: np.where((abs(x) < 8) & (abs(y - 20) < 5), np.nan, 100.0)
    return np.concatenate([cloud(40000, 50, ground, 2, 1), cloud(60000, 50, house, 1, 1), cloud(60000, 50, crown, 1, 3)])


class Areas(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = area._scan = area.Scanned(world(), 50)
        cls.house = box(-8, 15, 8, 25)

    def test_a_ridge_roof_gets_two_faces_at_the_right_heights(self):
        b = area.roofed((0, (self.house, 5.0, "Test house")))
        self.assertEqual(len(b["f"]), 2)
        tops = [p[2] for f in b["f"] for p in f[0]]
        self.assertAlmostEqual(max(tops), 7, delta=0.25)
        self.assertAlmostEqual(min(tops), 4, delta=0.25)
        self.assertAlmostEqual(sum(Polygon([p[:2] for p in f[0]]).area for f in b["f"]), self.house.area, delta=2)
        self.assertEqual((b["n"], b["s"]), ("Test house", 5.0))

    def test_a_building_newer_than_the_scan_is_a_marked_block(self):
        b = area.roofed((0, (box(20, -40, 30, -30), 12.0, "")))
        self.assertEqual((b["new"], b["h"], b["f"][0][0][0][2]), (1, 12.0, 12.0))
        self.assertEqual(area.roofed((0, (box(20, -40, 30, -30), 0, "")))["h"], area.UNKNOWN)

    def test_the_tree_is_found_with_its_shape(self):
        (x, y, z, top, under, r, through, edge), = trees.from_scan(self.s.p, self.s.h, [self.house], 50, self.s.at)
        for got, want, off in ((x, -25, 0.4), (y, -10, 0.4), (z, 0, 0.1), (top, 11, 0.5), (r, 4, 0.4), (edge, 6, 0.9)):
            self.assertAlmostEqual(got, want, delta=off)
        self.assertLess(under, edge)

    def test_outlines_move_onto_the_scan(self):
        dx, dy = self.s.shift([box(-6, 14, 10, 24)])
        self.assertAlmostEqual(dx, -2, delta=0.5)
        self.assertAlmostEqual(dy, 1, delta=0.5)

    def test_areas_are_shared_and_never_far(self):
        for lat, lng in ((35.4676, -97.5164), (61.2, -149.9), (-33.86, 151.2), (0.01, 179.999)):
            a, b = area.snap(lat, lng)
            here = Area(a, b, 400)
            p = here.local(Polygon([(lng, lat), (lng + 1e-7, lat), (lng, lat + 1e-7)])).exterior.coords[0]
            self.assertLess(np.hypot(*p), 170)
            self.assertEqual(area.snap(a, b), (a, b))

    def test_the_scans_day_tells_if_leaves_were_out(self):
        self.assertTrue(area.in_leaf("2019-07-01", 40))
        self.assertFalse(area.in_leaf("2019-02-01", 40))
        self.assertFalse(area.in_leaf("2019-07-20", -37))
        self.assertTrue(area.in_leaf(None, 40))

    def test_a_sea_is_cut_to_the_area(self):
        a = Area(43.658, -70.253, 400)
        sea = wkb.dumps(box(-71, 43, -70.253, 44))
        w, = land({"land_use": [], "water": [{"geometry": sea, "names": None}]}, a)
        self.assertAlmostEqual(Polygon(w["p"]).area, 400 * 800, delta=2000)


if __name__ == "__main__":
    unittest.main()
