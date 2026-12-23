# Sun Planner's area service (C-168)

Turns a spot into a map the Sun Planner can draw: buildings, roofs, trees, ground, roads and water for about 800 m around it.
Live at areas.wranglerportal.com since Dec 23, 2026, on Cloudflare's $5 a month Workers Paid plan (Heston's yes). It refuses
everyone until its `KEY` is set; WP's server gets the same key in step 3. `.github/workflows/sunplanner.yml` deploys it.

- `area.py` makes one area. In the US it uses the newest good USGS laser scan and says its date; without one it draws plain
  blocks. `maps.py`, `scan.py`, `roofs.py`, `trees.py` and `elsewhere.py` are its parts. On its own:
  `python make_index.py . && python area.py LAT LNG OUT.json.gz`. Tests: `python -m unittest test_area.py`.
- `server.py` and `Dockerfile` put it in a container. `worker.js` is the Cloudflare Worker in front of it, and `handle.js` holds
  what it does: checks the key, keeps every finished area in R2 for a year, runs at most five builders at once (and one for the
  index), and stops each one as soon as it is done. Tests: `tests/sunplannerWorker.test.ts`.
- The map index is made again every week, because Overture keeps only its last two monthly releases online.

An area says nothing about who asked for it, and the spots people look at aren't written to any log.
Map data: Overture Maps (ODbL, needs its credit on the map), USGS 3DEP, Meta and WRI tree heights.
