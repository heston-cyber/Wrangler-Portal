// C-168: getting an area onto the page. The team's page asks by a spot, the crew's by a saved view; the rest is the same:
// one at a time, the newest ask wins, and what's here already isn't asked for again.
import { useCallback, useRef, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { errText } from "../../lib/errText";
import { keep, keptArea, openArea, type Area } from "./area";
import { placeOnMap, type Point } from "./find";
import type { Start } from "./MapView";

type File = { zone: string; file: ArrayBuffer };
export type View = FunctionReturnType<typeof api.vendorSun.views>[number];
export type Opened<T> = { n: number; area: Area; start: Start; on: T };

/** How a saved view starts: its spot, day, hour, camera and layers. The camera is in meters from the view's own middle. */
export function startOf(v: View, area: Area): Start {
  const by = placeOnMap(area.w, v.middle);
  return { spot: { lat: v.lat, lng: v.lng, up: v.up, about: v.about ?? "" }, date: v.date, minute: v.minute, camera: { ...v.camera, x: v.camera.x + by.x, y: v.camera.y + by.y }, layers: v.layers };
}

export function useOpening<T>() {
  const [now, setNow] = useState<Opened<T> | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<{ text: string; again: () => void } | null>(null), n = useRef(0);
  /** `middle`: the map must be the very one with this middle, not just one the spot is on. */
  const open = useCallback(async (p: Point, middle: boolean, ask: () => Promise<File>, start: (a: Area) => Start, on: T) => {
    const me = ++n.current, had = keptArea(p, middle); setError(null);
    if (had) { setBusy(false); setNow({ n: me, area: had, start: start(had), on }); return true; }
    setBusy(true);
    try {
      const area = keep(await openArea(await ask()));
      if (n.current === me) setNow({ n: me, area, start: start(area), on });
      return n.current === me;
    } catch (e) {
      if (n.current === me) setError({ text: errText(e), again: () => void open(p, middle, ask, start, on) });
      return false;
    } finally { if (n.current === me) setBusy(false); }
  }, []);
  const close = useCallback(() => { n.current++; setNow(null); setBusy(false); setError(null); }, []);
  return { now, busy, error, open, close, setNow };
}
