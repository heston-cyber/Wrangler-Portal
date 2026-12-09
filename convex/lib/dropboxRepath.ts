// Dec 9: when a folder is renamed or moved (on the portal or in Dropbox), everything the portal remembers by its
// Dropbox path moves with it: a version's original, a project's final files and delivery files, a saved testimonial,
// and the drop list's own rows. Without this a download link made before the rename would point at a path that's gone,
// and the files inside would look new and be imported a second time.
import type { MutationCtx } from "../_generated/server";

const TABLES = ["versions", "deliveryFiles", "deliveryAssets", "testimonials"] as const;

export async function repathStored(ctx: MutationCtx, oldLower: string, newLower: string): Promise<number> {
  if (!oldLower || oldLower === newLower) return 0;
  const swap = (p: string | undefined) => {
    if (!p) return null;
    const low = p.toLowerCase();
    return low === oldLower || low.startsWith(oldLower + "/") ? newLower + p.slice(oldLower.length) : null;
  };
  let n = 0;
  for (const t of TABLES) {
    for (const r of await ctx.db.query(t).collect()) {
      const to = swap((r as { dropboxPath?: string }).dropboxPath);
      if (to) { await ctx.db.patch(r._id, { dropboxPath: to } as never); n++; }
    }
  }
  for (const f of await ctx.db.query("dropFiles").collect()) {
    const lower = swap(f.pathLower), display = swap(f.pathDisplay);
    if (lower) { await ctx.db.patch(f._id, { pathLower: lower.toLowerCase(), pathDisplay: display ?? lower }); n++; }
  }
  return n;
}
