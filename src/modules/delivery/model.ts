// Delivery redraw (C-095 to C-099, Heston, Dec 22): what the pages share. The owner's page, the client's and a link's
// all draw the same folders and files; only what may be done with them differs.
export type Kind = "video" | "photo" | "audio" | "file"; // the server's `mediaOf`

export type GFile = {
  _id: string; name: string; size: number | null; media: Kind; thumb: string | null;
  /** the owner's side: whether people can see it yet, when it was added, where it lives */
  published?: boolean; createdAt?: number; source?: "dropbox" | "version" | "file"; shootId?: string | null; wantsPicture?: boolean;
  /** what a link lets people see */
  at?: number; seconds?: number | null; pixels?: string | null; version?: number | null; older?: Array<{ _id: string; number: number }>;
};
export type GFolder = { _id: string; parentId: string | null; kind: string; title: string; coverId: string | null; cover?: string | null; published?: boolean; shootId?: string | null; assets: GFile[] };
export type GPage = {
  title: string; description: string | null; cover: string | null; coverFile: string | null; logo: string | null;
  layout: "fit" | "fill"; display: "grid" | "list"; size: "s" | "m" | "l"; by: string | null;
};
export type Mark = { text: string; position: "tile" | "center" | "tl" | "tr" | "bl" | "br"; size: number };

// ---------- the folder tree ----------

export const kidsOf = (all: GFolder[], id: string | null) => all.filter((i) => (i.parentId ?? null) === id);
/** A folder and every folder inside it (null: all of them). */
export function under(all: GFolder[], id: string | null): GFolder[] {
  if (id === null) return all;
  const out: GFolder[] = [], seen = new Set<string>();
  const add = (i: GFolder) => { if (seen.has(i._id)) return; seen.add(i._id); out.push(i); kidsOf(all, i._id).forEach(add); };
  const top = all.find((i) => i._id === id);
  if (top) add(top);
  return out;
}
/** The folders from the top down to this one. `root`: a link's own folder is the page itself, so it isn't a step. */
export function pathOf(all: GFolder[], id: string | null, root: string | null = null): GFolder[] {
  const out: GFolder[] = [];
  for (let at = id; at && at !== root && out.length < 20;) {
    const i = all.find((x) => x._id === at);
    if (!i) break;
    out.unshift(i);
    at = i.parentId;
  }
  return out;
}
/** Every file in a folder and what's inside it, each with the folders it sits in (for a zip that keeps them). */
export function filesUnder(all: GFolder[], id: string | null, root: string | null = null): Array<{ file: GFile; dir: string[] }> {
  const above = pathOf(all, id, root).length;
  return under(all, id).flatMap((i) => {
    const dir = pathOf(all, i._id, root).slice(above).map((x) => x.title);
    return i.assets.map((file) => ({ file, dir }));
  });
}
export const countOf = (all: GFolder[], id: string | null) => under(all, id).reduce((n, i) => n + i.assets.length, 0);
/** A folder's picture: the one picked for it, else the first one inside. */
export function coverOf(all: GFolder[], f: GFolder): GFile | null {
  const files = under(all, f._id).flatMap((i) => i.assets);
  return files.find((x) => x._id === f.coverId) ?? files.find((x) => x.thumb) ?? files.find((x) => x.media === "photo") ?? null;
}

// ---------- sorting ----------

export type SortBy = "custom" | "name" | "new" | "size" | "kind";
export const SORTS: Array<[SortBy, string]> = [["custom", "Custom"], ["name", "Name"], ["new", "Newest"], ["size", "Largest"], ["kind", "Type"]];
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const when = (x: GFile) => x.createdAt ?? x.at ?? 0;
export function sorted(files: GFile[], by: SortBy): GFile[] {
  if (by === "custom") return files;
  const first = (a: GFile, b: GFile) => (by === "new" ? when(b) - when(a) : by === "size" ? (b.size ?? 0) - (a.size ?? 0) : by === "kind" ? byName(tagOf(a.name), tagOf(b.name)) : 0);
  return [...files].sort((a, b) => first(a, b) || byName(a.name, b.name));
}
export const sortedFolders = (folders: GFolder[], by: SortBy) => (by === "custom" ? folders : [...folders].sort((a, b) => byName(a.title, b.title)));

// ---------- words ----------

export const KIND_NAME: Record<Kind, string> = { video: "Videos", photo: "Photos", audio: "Audio", file: "Other files" };
/** "JPG", "MP4": the end of a file's name. */
export const tagOf = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "file").toUpperCase().replace(/^JPEG$/, "JPG");
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** "4 folders", "12 files", "2 folders and 12 files". */
export function insideText(folders: number, files: number) {
  if (!folders && !files) return "Empty";
  return [folders ? plural(folders, "folder") : null, files ? plural(files, "file") : null].filter(Boolean).join(" and ");
}
export function clock(s: number) {
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
}
export const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
export const usd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
export const linkUrl = (token: string) => `${window.location.origin}/dl/${token}`;
export async function copyText(t: string) { try { await navigator.clipboard.writeText(t); return true; } catch { return false; } }
