// C-168: the aerial photo under Sun Planner's shadows, straight from USGS's public photo services (US only). It's asked for
// the map's whole square, never the spot someone put the pin on.
import type { Place } from "./engine/place";

// `quick` is USGS's ready-made picture: about 2 seconds, a little soft. `sharp` is cut from the newest photo when it's asked
// for: 7 to 30 seconds on a good day, and over a minute on a bad one (Dec 23).
const SERVICES = {
  quick: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export",
  sharp: "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage",
}, SIZE = 1280, WAIT_MS = 90_000;

/** In degrees both ways, so a pixel is the same step east or north as the map's own meters. */
export function photoUrl({ lat, lng, half }: Pick<Place, "lat" | "lng" | "half">, which: keyof typeof SERVICES = "sharp"): string {
  const up = half / 111_195, side = half / (111_320 * Math.cos((lat * Math.PI) / 180));
  return `${SERVICES[which]}?${new URLSearchParams({ bbox: [lng - side, lat - up, lng + side, lat + up].map((v) => v.toFixed(6)).join(), bboxSR: "4326", imageSR: "4326", size: `${SIZE},${SIZE}`, adjustAspectRatio: "false", format: "jpg", f: "image" })}`;
}

async function photoOf(url: string, signal: AbortSignal): Promise<ImageBitmap> {
  const r = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(WAIT_MS)]), credentials: "omit", referrerPolicy: "no-referrer" });
  if (!r.ok || !r.headers.get("content-type")?.startsWith("image/")) throw new Error("no photo"); // its errors come as JSON with a 200
  return createImageBitmap(await r.blob());
}

/** Shows the quick photo first and the sharp one over it when it comes. Says "failed" only when neither did. */
export async function photosOf(w: Pick<Place, "lat" | "lng" | "half">, signal: AbortSignal, show: (p: ImageBitmap | "failed") => void): Promise<void> {
  let sharp = false;
  const one = async (which: keyof typeof SERVICES) => {
    const p = await photoOf(photoUrl(w, which), signal);
    if (which === "sharp") sharp = true; else if (sharp) return;
    if (!signal.aborted) show(p);
  };
  const done = await Promise.allSettled([one("quick"), one("sharp")]);
  if (!signal.aborted && done.every((x) => x.status === "rejected")) show("failed");
}
