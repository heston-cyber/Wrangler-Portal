"""Trees: each crown's place, size and shape, from the laser scan or, without one, from a world map of tree heights.

A tree is [x, y, ground, top, underside, radius, share of the laser that reached the ground, height of the crown's edge].
"""
import math

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from skimage.feature import peak_local_max
from skimage.segmentation import watershed

from scan import KIND, RETURNS
from shared import Picture, r1, r2

STEP = 0.5
NOT_TREES = [2, 6, 9, 17, 20]  # ground, building, water, bridge
TALLEST = 45
LIFT = 0.6  # share of a crown's points that end up under its dome


def covered(outlines, half, room):
    """Where buildings stand, with some room round them."""
    pic = Picture(half, STEP)
    im = Image.new("L", (pic.n, pic.n))
    draw = ImageDraw.Draw(im)
    for q in outlines:
        draw.polygon([((x + half) / STEP, (y + half) / STEP) for x, y in q.buffer(room).exterior.coords], fill=1)
    return np.array(im) > 0


def crowns(height):
    """Cuts a height picture into crowns: a number for each cell (0: no tree) and each crown's highest cell."""
    mask = nd.binary_opening(nd.binary_closing(height > 2, np.ones((3, 3))), np.ones((3, 3)))
    height = nd.grey_closing(height, (3, 3))
    smooth = nd.gaussian_filter(height, 2.0)
    tops = peak_local_max(smooth, min_distance=4, threshold_abs=1.6, labels=mask.astype(int))
    seeds = np.zeros_like(mask, int)
    seeds[tuple(tops.T)] = np.arange(1, len(tops) + 1)
    return watershed(-smooth, seeds, mask=mask), tops, height


def dome(cells, height, at, number, half, top):
    """The middle and radius of a crown, and the dome that fits its highest points: how high its edge is and its top."""
    j0, i0 = max(0, at[0] - 40), max(0, at[1] - 40)
    j, i = np.nonzero(cells[j0:at[0] + 40, i0:at[1] + 40] == number)
    z = height[j + j0, i + i0]
    keep = z > 1.5
    if not keep.any():
        return None
    x, y, z = (i[keep] + i0 + 0.5) * STEP - half, (j[keep] + j0 + 0.5) * STEP - half, z[keep]
    mx, my, r = x.mean(), y.mean(), min(math.sqrt(keep.sum() * STEP * STEP / math.pi), 9)
    rise = np.sqrt(np.maximum(0, 1 - ((x - mx) ** 2 + (y - my) ** 2) / r**2))
    fit = np.c_[np.ones(len(rise)), rise]
    low, more = np.linalg.lstsq(fit, z, rcond=None)[0]
    # A shadow ends where a crown's peaks are, and a dome through the middle of the points runs below them. This much lift makes
    # its shadow as long as the one the scan's own points cast, checked against photos of nine towns in summer leaf.
    low += max(0.0, float(np.quantile(z - fit @ [low, more], LIFT)))
    edge = float(max(low, 1.5))
    high = float(np.clip(low + max(more, 0.3), edge + 0.3, max(top, edge + 0.3)))
    if high > top:
        high, edge = top, max(top - 0.3, 0.5)
    return mx, my, r, high, edge


def rough(p):
    """How far points lie from one flat sheet, in meters: a crown's are all over, a canopy's or a truck's are not."""
    a = np.c_[p[:, :2] - p[:, :2].mean(0), np.ones(len(p))]
    return float(np.std(p[:, 2] - a @ np.linalg.lstsq(a, p[:, 2], rcond=None)[0]))


def from_scan(p, h, outlines, half, ground):
    """`h` is each point's height over the ground; `ground` gives the ground's height at a spot."""
    pic, inside = Picture(half, STEP), covered(outlines, half, 0.9)
    j, i = pic.cells(p[:, 0], p[:, 1])
    free = ~inside[j, i]
    leafy = free & (h > 2) & (h < TALLEST) & ~np.isin(p[:, KIND], NOT_TREES)
    if not leafy.any():
        return []
    cells, tops, height = crowns(np.nan_to_num(pic.highest(p[leafy], h[leafy])))
    number = cells[j, i]
    order = np.argsort(number, kind="stable")
    start = np.searchsorted(number[order], np.arange(1, len(tops) + 2))
    # Leaves and branches send back several echoes, solid things one. Some scanners only keep one of each pulse, so there
    # the shape has to tell.
    echoes = (p[leafy, RETURNS] > 1).mean() > 0.03
    out = []
    for k, at in enumerate(tops):
        mine = order[start[k]:start[k + 1]]
        mine = mine[free[mine]]
        z = h[mine]
        up = z > 2
        if up.sum() < 10:
            continue
        size = (cells[max(0, at[0] - 40):at[0] + 40, max(0, at[1] - 40):at[1] + 40] == k + 1).sum() * STEP * STEP
        many = (p[mine, RETURNS][up] > 1).mean() if echoes else min(1.0, rough(p[mine[up]]) / 1.5)
        if size < 5 or many < (0.2 if echoes else 0.3):
            continue
        top, under = np.quantile(z[up], 0.98), np.quantile(z[up], 0.1)
        through = (p[mine, KIND] == 2).mean()
        flat = (np.abs(z[up] - np.median(z[up])) < 0.35).mean()
        if top < 2.8 or flat > 0.45 or (through < 0.06 and (many < 0.45 or (size > 90 and top > 20))):
            continue
        d = dome(cells, height, at, k + 1, half, top)
        if d:
            x, y, r, high, edge = d
            out.append([r1(x), r1(y), r1(ground(x, y)), r1(high), r1(min(under, edge - 0.2)), r1(r), r2(through), r1(edge)])
    return out


def from_heights(height, outlines, half, ground):
    """`height` is a half-meter picture of how tall the trees are. It knows nothing of evergreens or of undersides."""
    height = np.where(covered(outlines, half, 0.9), 0, height)
    cells, tops, height = crowns(height)
    out = []
    for k, at in enumerate(tops):
        top = float(height[at[0], at[1]])
        if top < 3:
            continue
        d = dome(cells, height, at, k + 1, half, top)
        if d and d[2] > 1.2:
            x, y, r, high, edge = d
            out.append([r1(x), r1(y), r1(ground(x, y)), r1(high), r1(min(high * 0.3, edge - 0.2)), r1(r), 0.5, r1(edge)])
    return out
