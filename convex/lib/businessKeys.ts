// Keys that act as the whole business (the older connectors' and the Google Sheet's) don't say who holds them. When a
// co-owner goes, by leaving or by deleting their login, they stop, and the owner who's left makes new ones (security
// check, Dec 22, L4). Claude keys (portalKeys) need nothing here: each works only while its maker owns the business.
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export async function stopBusinessKeys(ctx: MutationCtx, businessId: Id<"businesses">, now = Date.now()) {
  let stopped = 0;
  for (const t of ["connectorKeys", "wsConnectorKeys"] as const) {
    for (const k of await ctx.db.query(t).withIndex("by_business", (q) => q.eq("businessId", businessId)).collect()) if (!k.revokedAt) { await ctx.db.patch(k._id, { revokedAt: now }); stopped++; }
  }
  for (const k of await ctx.db.query("sheetKeys").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect()) { await ctx.db.delete(k._id); stopped++; }
  if (stopped) await ctx.db.insert("auditLog", { businessId, at: now, kind: "team", who: "Wrangler Portal", role: "System", text: "stopped the business's connector and sheet keys, because an owner left. Make new ones in Settings", where: "Settings" });
}
