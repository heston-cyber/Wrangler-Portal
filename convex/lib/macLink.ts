// WP for Mac's files (Heston, Dec 22: never open to everyone). The portal signs a link to one file; the download server
// (heston-cyber/wrangler-portal-apps, desktop/download-site/gate.mjs) checks it and serves the file. Both hold
// DOWNLOAD_LINK_KEY and must sign the same words: "wp-download:v1", the file's path, and when the link ends, one per line.
export const LINK_SECONDS = 3600;
const secret = () => { const s = process.env.DOWNLOAD_LINK_KEY ?? ""; return s.length >= 32 ? s : ""; };
const base = () => (process.env.DOWNLOADS_URL || "https://downloads.wranglerportal.com").replace(/\/+$/, "");
/** Which builds this copy of the portal hands out: "live" or "preview". Said outright, so a preview copy that isn't told
 *  gives nothing rather than the live app. */
const channel = () => { const c = process.env.DOWNLOADS_CHANNEL; return c === "live" || c === "preview" ? c : ""; };

const FILE = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,150}$/;
const b64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** An address that opens this one file for an hour. */
export async function signedDownload(file: string, now = Date.now()): Promise<string> {
  if (!secret() || !channel()) throw new Error("The Mac download isn't set up (DOWNLOAD_LINK_KEY and DOWNLOADS_CHANNEL).");
  if (!FILE.test(file) || file.includes("..")) throw new Error("Not a file name.");
  const path = `/desktop/${channel()}/${file}`, e = Math.floor(now / 1000) + LINK_SECONDS;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = b64url(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`wp-download:v1\n${path}\n${e}`)));
  return `${base()}${path.split("/").map(encodeURIComponent).join("/")}?e=${e}&s=${s}`;
}

/** The newest build: its version, file and size. null when there's none, or the server's own switch is off. */
export async function newestBuild(): Promise<{ version: string; file: string; size: number } | null> {
  const r = await fetch(await signedDownload("current.json"));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`The download server answered ${r.status}.`);
  const j = await r.json() as { version?: unknown; file?: unknown; size?: unknown };
  if (typeof j.version !== "string" || !/^\d+\.\d+\.\d+$/.test(j.version) || typeof j.file !== "string" || !/\.dmg$/i.test(j.file) || !FILE.test(j.file) || typeof j.size !== "number") throw new Error("The download server's answer wasn't understood.");
  return { version: j.version, file: j.file, size: j.size };
}
