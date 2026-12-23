"""Buildings, roads, land and water from Overture Maps, read straight from its public files with the index (make_index.py)."""
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.fs as fs
import pyarrow.parquet as pq
from shapely import clip_by_rect, make_valid, wkb
from shapely.geometry import box

from make_index import KINDS
from shared import r1

COLUMNS = {
    "building": ["geometry", "height", "num_floors", "names"],
    "segment": ["geometry", "subtype", "class", "names"],
    "land_use": ["geometry", "class", "names"],
    "water": ["geometry", "names"],
}
FLOOR = 3.2  # meters, for buildings that only say how many floors they have


def read(index, area):
    """Every record of each kind that touches the area."""
    store = fs.S3FileSystem(anonymous=True, region="us-west-2", endpoint_override="s3.us-west-2.amazonaws.com")
    w, s, e, n = area.box()
    jobs = []
    for kind in KINDS:
        b = index[f"{kind}_box"]
        # The index keeps short numbers, so it looks a few meters wider than the area.
        near = (b[:, 0] < e + 1e-4) & (b[:, 1] > w - 1e-4) & (b[:, 2] < n + 1e-4) & (b[:, 3] > s - 1e-4)
        jobs += [(kind, str(index[f"{kind}_files"][f]), int(g)) for f, g in index[f"{kind}_at"][near]]

    def one(job):
        kind, name, group = job
        path = f"overturemaps-us-west-2/release/{index['release']}/theme={KINDS[kind]}/type={kind}/{name}"
        # Only the small boxes first: most parts near an area turn out to hold nothing in it.
        file = pq.ParquetFile(path, filesystem=store, pre_buffer=True)
        b = file.read_row_group(group, columns=["bbox"])["bbox"]
        side = lambda k: pc.struct_field(b, k)
        hit = pc.and_(pc.and_(pc.less(side("xmin"), e), pc.greater(side("xmax"), w)), pc.and_(pc.less(side("ymin"), n), pc.greater(side("ymax"), s)))
        if not pc.any(hit).as_py():
            return kind, []
        return kind, file.read_row_group(group, columns=COLUMNS[kind]).filter(pa.chunked_array(hit.chunks) if isinstance(hit, pa.ChunkedArray) else hit).to_pylist()

    found = {kind: [] for kind in KINDS}
    with ThreadPoolExecutor(8) as pool:
        for kind, rows in pool.map(one, jobs):
            found[kind] += rows
    return found


def name_of(row):
    return (row["names"] or {}).get("primary") or ""


def parts(shape):
    return list(shape.geoms) if hasattr(shape, "geoms") else [shape]


def buildings(rows, area):
    """Outlines whose middle is in the area, with the height the map gives (0 when it gives none) and the name."""
    core, out = box(*[-area.half + 2] * 2, *[area.half - 2] * 2), []
    for r in rows:
        for q in parts(area.local(wkb.loads(r["geometry"])).buffer(0)):
            if q.area > 12 and core.contains(q.centroid):
                for p in parts(q.intersection(core)):
                    if p.geom_type == "Polygon" and p.area > 12:
                        out.append((p, r["height"] or (r["num_floors"] or 0) * FLOOR, name_of(r)))
    return out


def roads(rows, area):
    edge, out = box(*[-area.half] * 2, *[area.half] * 2), []
    for r in rows:
        rail = r["subtype"] == "rail"
        if r["subtype"] == "water" or (r["class"] in (None, "steps", "unknown") and not rail):
            continue
        for line in parts(area.local(wkb.loads(r["geometry"])).intersection(edge)):
            if line.geom_type == "LineString" and line.length > 2:
                out.append(dict(c="rail" if rail else r["class"], n=name_of(r), p=[[r1(x), r1(y)] for x, y in line.simplify(0.3).coords]))
    return out


def land(found, area):
    edge, out = box(*[-area.half] * 2, *[area.half] * 2), []
    # A sea or a bay is one outline with a hundred thousand corners, so it is cut to the area before anything else.
    w, s, e, n = area.box()
    room = (w - 1e-4, s - 1e-4, e + 1e-4, n + 1e-4)
    for kind in ("land_use", "water"):
        for r in found[kind]:
            near = clip_by_rect(wkb.loads(r["geometry"]), *room)
            if near.is_empty:
                continue
            for p in parts(make_valid(area.local(near)).intersection(edge)):
                if p.geom_type == "Polygon" and p.area > 20:
                    out.append(dict(c="water" if kind == "water" else r["class"] or "", n=name_of(r), p=[[r1(x), r1(y)] for x, y in p.simplify(0.4).exterior.coords]))
    return out
