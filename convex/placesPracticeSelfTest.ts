// TEMPORARY (MT3, plan test T3.10): on the practice deployment only, gives the practice business's owner places in three
// made-up businesses and an invite to a fourth, so switching can be tried on the preview. `clear` takes it all away again.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation } from "./lib/functions";
import { SUGGESTED } from "./lib/perms";
import { BUSINESS_TABLES } from "./lib/tenancy";

const MADE = [["practice-storyline", "Storyline Creative", "team"], ["practice-juniper", "Juniper Films", "client"], ["practice-redbarn", "Red Barn Studio", "vendor"], ["practice-north", "North Fork Media", "invite"]] as const;

export const makeSelfTest = internalMutation({
  args: { clear: v.optional(v.boolean()) },
  handler: async (ctx, { clear }) => {
    if (!process.env.EMAIL_ONLY_TO) throw new Error("Only on the practice deployment.");
    let gone = 0;
    for (const [slug] of MADE) {
      const b = await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
      if (!b) continue;
      for (const table of BUSINESS_TABLES) if (table !== "calendarAccounts") for (const r of await ctx.db.query(table as "tasks").withIndex("by_business", (q) => q.eq("businessId", b._id)).collect()) { await ctx.db.delete(r._id); gone++; }
      for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", b._id)).collect()) await ctx.db.delete(m._id);
      await ctx.db.delete(b._id);
    }
    if (clear) return { ok: true, gone };
    const own = (await ctx.db.query("businesses").collect()).find((b) => b.protected);
    const m = own ? (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", own._id)).collect()).find((x) => x.role === "owner" && !x.revokedAt) : null;
    const user = m ? await ctx.db.query("users").withIndex("email", (q) => q.eq("email", m.email)).first() : null;
    if (!m || !user) throw new Error("No practice owner.");
    const now = Date.now(), email = m.email;
    for (const [slug, name, role] of MADE) {
      const businessId: Id<"businesses"> = await ctx.db.insert("businesses", { slug, name, ownerName: "Sam Practice", createdAt: now, setupDoneAt: now });
      const clientId = await ctx.db.insert("clients", { businessId, name: `${name} client`, createdAt: now });
      const projectId = await ctx.db.insert("projects", { businessId, name: `${name} project`, client: `${name} client`, clientId, createdAt: now });
      if (role === "invite") { await ctx.db.insert("invites", { businessId, email, createdAt: now, expiresAt: now + 86_400_000 }); continue; }
      await ctx.db.insert("memberships", { businessId, email, userId: user._id, role, createdAt: now, ...(role === "team" ? { teamRole: "producer" as const, perms: SUGGESTED.producer } : {}) });
      if (role === "client") {
        await ctx.db.insert("invites", { businessId, email, createdAt: now, acceptedAt: now, userId: user._id });
        await ctx.db.insert("clientPeople", { businessId, clientId, email, role: "contact", createdAt: now });
        await ctx.db.insert("inboxItems", { businessId, clientId, email, kind: "note", title: `Hello from ${name}`, text: "A practice note.", source: { module: "inbox", id: "practice" }, key: "practice", createdAt: now });
        await ctx.db.insert("shares", { businessId, token: `practice${crypto.randomUUID().replaceAll("-", "")}`, kind: "project", projectId, access: "view", who: "invited", allVersions: false, downloads: false, emailNewVersions: false, createdAt: now, createdBy: user._id });
      }
      if (role === "vendor") await ctx.db.insert("vendors", { businessId, name: "Practice vendor", email, roles: ["Editor"], rates: [], invitedAt: now, joinedAt: now, createdAt: now, updatedAt: now });
      if (role === "team") for (let i = 0; i < 2; i++) await ctx.db.insert("bellItems", { businessId, userId: user._id, kind: "notes", title: `New note in ${name}`, key: `practice${i}`, at: now });
    }
    return { ok: true, made: MADE.length, gone };
  },
});

/** First-time setup's Mac alert check: one new Inbox item for that same person as a client of Juniper Films. No email. */
export const inboxSelfTest = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!process.env.EMAIL_ONLY_TO) throw new Error("Only on the practice deployment.");
    const b = await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "practice-juniper")).first();
    const p = b && await ctx.db.query("clientPeople").withIndex("by_business", (q) => q.eq("businessId", b._id)).first();
    if (!b || !p) throw new Error("The practice businesses aren't there.");
    const now = Date.now();
    await ctx.db.insert("inboxItems", { businessId: b._id, clientId: p.clientId, email: p.email, kind: "note", title: "Practice alert from Juniper Films", text: "A practice note.", source: { module: "inbox", id: "practice" }, key: `practice${now}`, createdAt: now });
    return { ok: true };
  },
});

/** The setup tracker's client and vendor checks (Dec 23): that same person as a client and a vendor invited after setup
 *  existed, with nothing done yet. North Fork Media gets them as its client's contact; Red Barn Studio's vendor record gets
 *  an invite date. Run again to start both over. No email. */
export const setupTrackSelfTest = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!process.env.EMAIL_ONLY_TO) throw new Error("Only on the practice deployment.");
    const biz = (slug: string) => ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
    const north = await biz("practice-north"), barn = await biz("practice-redbarn");
    const invite = north && await ctx.db.query("invites").withIndex("by_business", (q) => q.eq("businessId", north._id)).first();
    const client = north && await ctx.db.query("clients").withIndex("by_business", (q) => q.eq("businessId", north._id)).first();
    const vendor = barn && await ctx.db.query("vendors").withIndex("by_business", (q) => q.eq("businessId", barn._id)).first();
    if (!north || !barn || !invite || !client || !vendor) throw new Error("The practice businesses aren't there.");
    const people = await ctx.db.query("clientPeople").withIndex("by_business", (q) => q.eq("businessId", north._id)).collect();
    for (const p of people) await ctx.db.delete(p._id);
    await ctx.db.insert("clientPeople", { businessId: north._id, clientId: client._id, email: invite.email, role: "contact", createdAt: Date.now() });
    await ctx.db.patch(invite._id, { expiresAt: Date.now() + 86_400_000 });
    await ctx.db.patch(vendor._id, { inviteExpiresAt: Date.now() + 86_400_000, onboard: undefined, w9: undefined, payMethod: undefined });
    let gone = 0;
    for (const b of [north, barn]) for (const r of await ctx.db.query("setupTracks").withIndex("by_business", (q) => q.eq("businessId", b._id)).collect()) { await ctx.db.delete(r._id); gone++; }
    return { ok: true, gone };
  },
});
