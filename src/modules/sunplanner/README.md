# Sun Planner (C-168)

A 3D map that shows where the shadows fall for a place, a day and a time. Plan approved by Heston on Dec 23, 2026.

- `sun.ts` is a copy of the phone app's `mobile/src/tools/sun.ts` (wrangler-portal-apps), byte for byte, so Sun Planner and
  the Sun Tracker always give the same times. Change it there first, then copy it here.
- `engine/` draws the map and answers "is this spot in the sun". It knows nothing about pages, sign-in or Convex.
  - `place.ts` checks a place's data before anything draws it.
  - `solid.ts` turns roofs into triangles. `crown.ts` holds the shape and the season of a tree.
  - `light.ts` works out sun, bare branches or shade for a spot. Nothing in it needs a screen, so it is tested directly.
  - `camera.ts` is the hand and mouse math. `ground.ts` paints the map. `scene.ts` puts it together with three.js.

Lengths are meters. `x` is east and `y` is north of the place's middle, heights are over its median ground.
The pages that use it come in step 3.
