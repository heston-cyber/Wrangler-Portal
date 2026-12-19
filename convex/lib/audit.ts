// Phase 5e step 3 (Nov 5): one line in Settings › Activity. Called where the thing happens (lib/audit callers listed in
// auditLog.ts). Who did it comes from the caller (the owner or a team member, with the device they're signed in on);
// server-side events (a signer signing, Stripe saying an invoice is paid) name the person themselves.
import { getAuthSessionId } from "@convex-dev/auth/server";
import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { viewerOf } from "./access";
import { ROLE_NAMES } from "./perms";
import { familyOf } from "./sessionLock";

export type AuditKind = "sent" | "signed" | "paid" | "deleted" | "settings" | "signin" | "team" | "export" | "moved" | "claude"; // claude: a change Claude made through the connector (Phase 8a)
export type AuditEvent = { kind: AuditKind; text: string; where?: string; link?: string; by?: { name: string; role: string }; businessId?: Id<"businesses"> | null };

export async function audit(ctx: MutationCtx, e: AuditEvent) {
  let who = e.by?.name, role = e.by?.role, userId: Id<"users"> | undefined, device: string | undefined;
  // Phase 8b: the connector runs site functions as the owner; what they record is Claude's doing.
  if (!e.by && (ctx as unknown as { viaClaude?: boolean }).viaClaude) { who = "Claude"; role = "Connector"; }
  else if (!e.by) {
    const v = await viewerOf(ctx);
    if (v.kind === "owner") { who = v.name; role = "Owner"; userId = v.userId; }
    else if (v.kind === "team") { who = v.name; role = ROLE_NAMES[v.team.role]; userId = v.userId; }
    else if (v.kind === "client" || v.kind === "vendor") { who = v.name; role = v.kind === "client" ? "Client" : "Vendor"; userId = v.userId; }
    else { who = "WranglerPortal"; role = "System"; }
    const sid = await getAuthSessionId(ctx).catch(() => null);
    if (sid) {
      const rowOf = async (id: Id<"authSessions">) => (await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", id)).unique())?.label;
      // A page an app opened is recorded on the app's own row (security.seenDevice).
      device = (await rowOf(sid)) ?? (await rowOf((await familyOf(ctx, sid)).root));
    }
  }
  await ctx.db.insert("auditLog", {
    at: Date.now(), kind: e.kind, who: who ?? "Someone", role: role ?? "", text: e.text.slice(0, 200),
    ...(e.where ? { where: e.where.slice(0, 120) } : {}), ...(e.link ? { link: e.link } : {}), ...(userId ? { userId } : {}), ...(device ? { device } : {}),
    ...(e.businessId ? { businessId: e.businessId } : {}),
  });
}
