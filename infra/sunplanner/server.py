"""The area builder as a small web server, for the container that worker.js starts. It keeps nothing between requests.

POST /area?lat=&lng=  with the data file as the body: answers with the area, as gzipped JSON.
POST /data            makes a new data file (index.npz and scans.geojson, zipped) and answers with it.
"""
import gzip
import io
import json
import os
import sys
import tempfile
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import area
import make_index

FILES = ("index.npz", "scans.geojson")
MOST = 50 << 20
IDLE = 180
one_at_a_time = threading.Lock()  # an area uses every processor and several gigabytes
last = time.monotonic()


def stop_when_idle():
    """worker.js stops the container after each job. If it never gets to, this does: Cloudflare charges by the second."""
    while time.monotonic() - last < IDLE or one_at_a_time.locked():
        time.sleep(5)
    os._exit(0)


def new_data():
    with tempfile.TemporaryDirectory() as d:
        make_index.main(d)
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            for f in FILES:
                z.write(f"{d}/{f}", f)
        return out.getvalue()


def new_area(lat, lng, data):
    with tempfile.TemporaryDirectory() as d:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for f in FILES:
                z.extract(f, d)
        place = area.make(lat, lng, say=lambda *a: None, data=d)
    return gzip.compress(json.dumps(place, separators=(",", ":")).encode(), 6)


def spot_in(query):
    q = parse_qs(query)
    try:
        lat, lng = float(q["lat"][0]), float(q["lng"][0])
    except (KeyError, ValueError):
        return None
    return (lat, lng) if abs(lat) <= 84 and abs(lng) <= 180 else None


class Handler(BaseHTTPRequestHandler):
    def answer(self, code, body, kind="text/plain"):
        global last
        last = time.monotonic()
        self.send_response(code)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.answer(200, b"ready")

    def do_POST(self):
        url = urlsplit(self.path)
        size = int(self.headers.get("content-length") or 0)
        if size > MOST:
            return self.answer(413, b"too big")
        body = self.rfile.read(size)
        try:
            if url.path == "/data":
                with one_at_a_time:
                    return self.answer(200, new_data(), "application/zip")
            if url.path != "/area":
                return self.answer(404, b"nothing here")
            spot = spot_in(url.query)
            if not spot:
                return self.answer(400, b"not a place")
            with one_at_a_time:
                self.answer(200, new_area(*spot, body), "application/gzip")
        except Exception as e:
            print(f"failed: {type(e).__name__}", flush=True)  # what it says could have the area's own address in it
            self.answer(500, b"could not build this area")

    def log_message(self, *_):
        pass  # the spots people look at aren't written down


if __name__ == "__main__":
    threading.Thread(target=stop_when_idle, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", int(sys.argv[1]) if len(sys.argv) > 1 else 8080), Handler).serve_forever()
