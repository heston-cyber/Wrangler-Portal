// Dec 9: when a folder is renamed or moved (on the portal or in Dropbox), everything the portal remembers by its
// Dropbox path moves with it: a version's original, a project's final files and delivery files, a saved testimonial,
// and the drop list's own rows. Without this a download link made before the rename would point at a path that's gone,
// and the files inside would look new and be imported a second time.
//
// Dec 14 (step 7 review M3): it used to read five whole tables each time, once per project under a renamed client,
// which could run a sync past what one step may read and stop every import. Now the drop list (the big one: a row for
// every file Dropbox has reported) is read by its path index, only the rows under the folder; the versions that came
// from Dropbox (by their own index, so browser uploads aren't read) and saved testimonials are read once per step
// however many folders moved in it, and final files and delivery files by a range under the folder. A very large
// folder is finished in further steps.
// A version is found by its own path, not through the drop row: a render saved again over the same file leaves the
// earlier version with no row of its own, and its original must still follow the folder.
import { internal } from "../_generated/api";
import type { Id, TableNames } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

// Read once per step: versions from Dropbox (they keep Dropbox's capitals, so no lower-case range finds them) and saved
// testimonials (a handful, also with capitals). Final files and delivery files keep lower-case paths and are read by a
// range under the folder (second review N-L2: a delivery can hold 2,000 files).
const SMALL = ["versions", "testimonials"] as const;
type Small = (typeof SMALL)[number];
const RANGED = ["deliveryFiles", "deliveryAssets"] as const;
/** Drop rows moved in one step; a folder holding more is finished by dropbox.repathMore. */
export const REPATH_BATCH = 1500;
/** Everything at `folder/…` in an index on a lower-case path ("0" is the character right after "/"). */
export const inside = (folder: string) => ({ from: folder + "/", to: folder + "0" });

export type Repath = (oldLower: string, newLower: string) => Promise<number>;

/** A repath for one mutation: call it for each folder that moved. */
export function repather(ctx: MutationCtx): Repath {
  const cache: Partial<Record<Small, Array<{ _id: Id<TableNames>; dropboxPath: string }>>> = {};
  const small = async (t: Small) => (cache[t] ??= (t === "versions"
    ? await ctx.db.query("versions").withIndex("by_dropbox_path", (q) => q.gte("dropboxPath", "")).collect() // only those with a path
    : await ctx.db.query(t).collect())
    .filter((r) => !!(r as { dropboxPath?: string }).dropboxPath).map((r) => ({ _id: r._id as Id<TableNames>, dropboxPath: (r as { dropboxPath?: string }).dropboxPath! })));
  return async (oldLower, newLower) => {
    if (!oldLower || oldLower === newLower) return 0;
    const swap = (p: string | undefined) => {
      if (!p) return null;
      const low = p.toLowerCase();
      return low === oldLower || low.startsWith(oldLower + "/") ? newLower + p.slice(oldLower.length) : null;
    };
    let n = 0;
    const r = inside(oldLower);
    const rows = await ctx.db.query("dropFiles").withIndex("by_path", (q) => q.gte("pathLower", r.from).lt("pathLower", r.to)).take(REPATH_BATCH);
    for (const f of rows) {
      const lower = swap(f.pathLower);
      if (!lower) continue;
      await ctx.db.patch(f._id, { pathLower: lower.toLowerCase(), pathDisplay: swap(f.pathDisplay) ?? lower });
      n++;
    }
    if (rows.length === REPATH_BATCH) await ctx.scheduler.runAfter(0, internal.dropbox.repathMore, { from: oldLower, to: newLower });
    for (const t of RANGED) {
      const under = t === "deliveryFiles"
        ? await ctx.db.query("deliveryFiles").withIndex("by_dropbox_path", (q) => q.gte("dropboxPath", r.from).lt("dropboxPath", r.to)).collect()
        : await ctx.db.query("deliveryAssets").withIndex("by_dropbox_path", (q) => q.gte("dropboxPath", r.from).lt("dropboxPath", r.to)).collect();
      for (const row of under) {
        const to = swap(row.dropboxPath);
        if (to) { await ctx.db.patch(row._id as never, { dropboxPath: to.toLowerCase() } as never); n++; }
      }
    }
    for (const t of SMALL) {
      for (const row of await small(t)) {
        const to = swap(row.dropboxPath);
        if (to) { await ctx.db.patch(row._id as never, { dropboxPath: to } as never); row.dropboxPath = to; n++; }
      }
    }
    return n;
  };
}

/** One folder moved: its stored paths follow (see repather for several in one step). */
export const repathStored = (ctx: MutationCtx, oldLower: string, newLower: string) => repather(ctx)(oldLower, newLower);

/** The projects or videos whose own folder is inside a folder that moved: their folder follows. Returns how many. */
export async function refolder(ctx: MutationCtx, table: "projects" | "videos", oldLower: string, newLower: string): Promise<number> {
  if (!oldLower || oldLower === newLower) return 0;
  const r = inside(oldLower);
  const rows = table === "projects"
    ? await ctx.db.query("projects").withIndex("by_dropbox_folder", (q) => q.gte("dropboxFolder", r.from).lt("dropboxFolder", r.to)).collect()
    : await ctx.db.query("videos").withIndex("by_dropbox_folder", (q) => q.gte("dropboxFolder", r.from).lt("dropboxFolder", r.to)).collect();
  for (const row of rows) await ctx.db.patch(row._id as never, { dropboxFolder: newLower + row.dropboxFolder!.slice(oldLower.length) } as never);
  return rows.length;
}
