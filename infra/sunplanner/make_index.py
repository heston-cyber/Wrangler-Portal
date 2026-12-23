"""Makes index.npz: where in Overture's world files each part of the map is. Run once for each Overture release.

Without it a new area has to open the end of every file first, which takes about a minute; with it, only the parts that touch
the area are read. Overture keeps only its last two releases online, so this has to run every month (worker.js does).
Usage: python make_index.py OUT_DIR writes index.npz and scans.geojson, the outlines of USGS's public scans.
"""
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pyarrow.fs as fs
import pyarrow.parquet as pq

KINDS = {"building": "buildings", "segment": "transportation", "land_use": "base", "water": "base"}
SCANS = "https://raw.githubusercontent.com/hobuinc/usgs-lidar/master/boundaries/resources.geojson"
EDGES = ("xmin", "xmax", "ymin", "ymax")


def look(store, path):
    meta = pq.read_metadata(path, filesystem=store)
    names = [meta.schema.column(i).path for i in range(meta.num_columns)]
    at = [names.index(f"bbox.{e}") for e in EDGES]
    rows = []
    for g in range(meta.num_row_groups):
        s = [meta.row_group(g).column(i).statistics for i in at]
        rows.append((g, s[0].min, s[1].max, s[2].min, s[3].max))
    return rows


def main(out):
    store = fs.S3FileSystem(anonymous=True, region="us-west-2", endpoint_override="s3.us-west-2.amazonaws.com")
    release = max(i.base_name for i in store.get_file_info(fs.FileSelector("overturemaps-us-west-2/release")) if i.base_name[:2] == "20")
    keep = {"release": np.array(release)}
    for kind, theme in KINDS.items():
        folder = f"overturemaps-us-west-2/release/{release}/theme={theme}/type={kind}/"
        files = sorted(i.path for i in store.get_file_info(fs.FileSelector(folder)) if i.path.endswith(".parquet"))
        with ThreadPoolExecutor(8) as pool:
            found = list(pool.map(lambda p: look(store, p), files))
        keep[f"{kind}_files"] = np.array([p.rsplit("/", 1)[1] for p in files])
        keep[f"{kind}_at"] = np.array([(f, r[0]) for f, rows in enumerate(found) for r in rows], "i4")
        keep[f"{kind}_box"] = np.array([r[1:] for rows in found for r in rows], "f4")
        print(kind, len(files), "files", len(keep[f"{kind}_at"]), "parts", flush=True)
    np.savez_compressed(os.path.join(out, "index.npz"), **keep)
    urllib.request.urlretrieve(SCANS, os.path.join(out, "scans.geojson"))
    return release


if __name__ == "__main__":
    main(sys.argv[1])
