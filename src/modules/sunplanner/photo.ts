// C-168: the aerial photo under Sun Planner's shadows, straight from USGS's public photo service (US only). It's asked for
// the map's whole square, never the spot someone put the pin on.
import type { Place } from "./engine/place";

const SERVICE = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage", SIZE = 1280, WAIT_MS = 60_000;

/** In degrees both ways, so a pixel is the same step east or north as the map's own meters. */
export function photoUrl({ lat, lng, half }: Pick<Place, "lat" | "lng" | "half">): string {
  const up = half / 111_195, side = half / (111_320 * Math.cos((lat * Math.PI) / 180));
  return `${SERVICE}?${new URLSearchParams({ bbox: [lng - side, lat - up, lng + side, lat + up].map((v) => v.toFixed(6)).join(), bboxSR: "4326", imageSR: "4326", size: `${SIZE},${SIZE}`, adjustAspectRatio: "false", format: "jpg", f: "image" })}`;
}

export async function photoOf(w: Place, signal: AbortSignal): Promise<ImageBitmap> {
  const r = await fetch(photoUrl(w), { signal: AbortSignal.any([signal, AbortSignal.timeout(WAIT_MS)]), credentials: "omit", referrerPolicy: "no-referrer" });
  if (!r.ok || !r.headers.get("content-type")?.startsWith("image/")) throw new Error("no photo"); // its errors come as JSON with a 200
  return createImageBitmap(await r.blob());
}
