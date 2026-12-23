"""A building's roof from the laser points on it: the flat pieces the points lie on, and where along the outline they meet."""
import math

import numpy as np
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from shapely import contains_xy
from shapely.geometry import LineString
from shapely.ops import polygonize, unary_union

NEAR = 0.22  # meters a point may be off its piece of roof
FAR = 300


def pieces(p, rng):
    """Which piece each point is on (-1: none), and each piece as height = a*x + b*y + c with its lowest and highest point."""
    n, near = len(p), cKDTree(p).query(p, k=min(10, len(p)))[1]
    q = p[near] - p[near].mean(1, keepdims=True)
    spread, axes = np.linalg.eigh(np.einsum("nki,nkj->nij", q, q))
    normal = axes[:, :, 0]
    normal = normal * np.sign(normal[:, 2:3] + 1e-9)
    rough = np.sqrt(np.maximum(spread[:, 0], 0) / near.shape[1])
    on, free, found, need = np.full(n, -1), np.ones(n, bool), [], max(14, int(0.02 * n))
    while free.sum() >= need and len(found) < 26:
        idx = np.where(free)[0]
        smooth = idx[rough[idx] < 0.12]
        if len(smooth) < 8:
            break
        some = idx if len(idx) < 2500 else rng.choice(idx, 2500, False)
        tries = rng.choice(smooth, min(70, len(smooth)), False)
        tries = tries[normal[tries][:, 2] > 0.35]
        if not len(tries):
            break
        off = np.abs(normal[tries] @ p[some].T - np.einsum("si,si->s", normal[tries], p[tries])[:, None])
        fits = (off < NEAR) & (normal[tries] @ normal[some].T > 0.93)
        first = tries[fits.sum(1).argmax()]
        m = normal[first]
        c = m @ p[first]
        for _ in range(3):
            mine = idx[(np.abs(p[idx] @ m - c) < NEAR) & (normal[idx] @ m > 0.9)]
            if len(mine) < 8:
                break
            mid = p[mine, :2].mean(0)
            slope = np.linalg.lstsq(np.c_[p[mine, :2] - mid, np.ones(len(mine))], p[mine, 2], rcond=None)[0]
            m = np.array([-slope[0], -slope[1], 1.0])
            m /= np.linalg.norm(m)
            c = m @ np.array([*mid, slope[2]])
        if len(mine) < 8:
            free[first] = False
            continue
        mine = idx[np.abs(p[idx] @ m - c) < 0.28]
        mine = _largest_patch(p, mine)
        if len(mine) < need:
            free[mine] = free[first] = False
            continue
        if m[2] > 0.9985:
            a = b = 0.0
        else:
            a, b = -m[0] / m[2], -m[1] / m[2]
        height = float(np.median(p[mine, 2] - a * p[mine, 0] - b * p[mine, 1]))
        on[mine] = len(found)
        free[mine] = False
        found.append((a, b, height, p[mine, 2].min(), p[mine, 2].max()))
    return on, found


def _largest_patch(p, mine):
    cell = (p[mine, :2] - p[mine, :2].min(0)).astype(int)
    a = np.zeros(cell.max(0) + 3, bool)
    a[tuple((cell + 1).T)] = True
    patch = nd.label(nd.binary_closing(a) | a, np.ones((3, 3)))[0][tuple((cell + 1).T)]
    return mine[patch == np.bincount(patch).argmax()]


def _corner_lines(outline, middle, out):
    """Two pieces that meet round a corner, such as a tower on a wider base: one line for each side, square to the building."""
    ring = np.array(outline.exterior.coords)
    sides = np.diff(ring, axis=0)
    main = sides[np.hypot(*sides.T).argmax()]
    main = main / np.hypot(*main)
    for d in (main, np.array([-main[1], main[0]])):
        across = np.array([-d[1], d[0]])
        v = middle @ across
        count, edges = np.histogram(v, bins=max(3, int(np.ptp(v) / 0.8) + 1))
        for i in np.argsort(count)[::-1][:2]:
            if count[i] >= 5:
                at = across * np.median(v[(v >= edges[i]) & (v <= edges[i + 1])]) + d * (middle.mean(0) @ d)
                out.append(LineString([at - d * FAR, at + d * FAR]))


def split(outline, p, on, found):
    """The outline cut into faces, each with the piece of roof it belongs to."""
    if len(found) == 1:
        return [(outline, 0)]
    q, piece, lines = p[on >= 0, :2], on[on >= 0], []
    for i in range(len(found)):
        mine = q[piece == i]
        tree = cKDTree(mine)
        for j in range(i + 1, len(found)):
            other = q[piece == j]
            gap, k = tree.query(other, distance_upper_bound=2.2)
            touch = np.isfinite(gap)
            if touch.sum() < 4:
                continue
            middle = (other[touch] + mine[k[touch]]) / 2
            a, b, c = (found[i][t] - found[j][t] for t in range(3))
            steep = math.hypot(a, b)
            if steep > 0.09 and np.median(np.abs(middle @ [a, b] + c) / steep) < 0.9:
                # A ridge or valley: the line where the two pieces are equally high.
                d, at = np.array([-b, a]) / steep, middle.mean(0)
                at = at - np.array([a, b]) * (at @ [a, b] + c) / steep**2
            else:
                at = np.median(middle, 0)
                _, size, axes = np.linalg.svd(middle - middle.mean(0), full_matrices=False)
                d = axes[0]
                if size[1] / len(middle) ** 0.5 > 1.6 and len(middle) > 12:
                    _corner_lines(outline, middle, lines)
                    continue
            reach = FAR if len(found) < 9 else max(4, np.abs((middle - at) @ d).max() + 5)
            lines.append(LineString([at - d * reach, at + d * reach]))
    if not lines:
        return [(outline, int(np.bincount(piece).argmax()))]
    cells = [c for c in polygonize(unary_union([outline.boundary] + [x.intersection(outline) for x in lines])) if outline.contains(c.representative_point())]
    tree, groups = cKDTree(q), {}
    for c in cells:
        inside = contains_xy(c, q[:, 0], q[:, 1]) if c.area > 0.7 else np.zeros(1, bool)
        if inside.sum() >= 3:
            votes = piece[inside]
        else:
            r = c.representative_point()
            votes = piece[np.atleast_1d(tree.query([r.x, r.y], k=min(5, len(q)))[1])]
        groups.setdefault(int(np.bincount(votes).argmax()), []).append(c)
    faces = []
    for k, cs in groups.items():
        whole = unary_union([c.buffer(0.01, join_style=2) for c in cs]).intersection(outline)
        for x in whole.geoms if hasattr(whole, "geoms") else [whole]:
            if x.geom_type == "Polygon" and x.area > 0.3:
                faces.append((x.simplify(0.12), k))
    return faces
