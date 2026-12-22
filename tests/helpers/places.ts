// MT3 tests: businesses, and one login with places in several of them.
import type { Id } from "../../convex/_generated/dataModel";
import type { setup } from "../matrix";
import { SUGGESTED } from "../../convex/lib/perms";

export type T = Awaited<ReturnType<typeof setup>>["t"];
export type Biz = Id<"businesses">;
export type Role = "owner" | "team" | "client" | "vendor";
/** A business with one project, named after it. */
export async function business(t: T, name: string) {
  return await t.run(async (ctx) => {
    const biz = await ctx.db.insert("businesses", { slug: name.toLowerCase().replace(/\W+/g, "-"), name, createdAt: 1 });
    const boss = await ctx.db.insert("users", { email: `boss@${name.split(" ")[0].toLowerCase()}.example`, name: `${name} boss`, role: "owner", emailVerificationTime: 1 });
    await ctx.db.insert("memberships", { businessId: biz, email: `boss@${name.split(" ")[0].toLowerCase()}.example`, userId: boss, role: "owner", createdAt: 1 });
    const client = await ctx.db.insert("clients", { businessId: biz, name: `${name} client`, createdAt: 0 });
    const project = await ctx.db.insert("projects", { businessId: biz, name: `${name} project`, client: `${name} client`, clientId: client, createdAt: 0 });
    return { biz, project, client, bossSub: `${boss}|${await ctx.db.insert("authSessions", { userId: boss, expirationTime: Date.now() + 3_600_000 })}` };
  });
}
/** One login in the named places, oldest first, with `devices` signed-in devices. */
export async function person(t: T, email: string, places: Array<[Biz, Role]>, devices = 1) {
  return await t.run(async (ctx) => {
    const role = places.some(([, r]) => r === "owner") ? "owner" : places[0]?.[1] ?? "client";
    const user = await ctx.db.insert("users", { email, name: "Robin Reyes", role, emailVerificationTime: 1 });
    const ids: Array<Id<"memberships">> = [];
    let at = 10;
    for (const [businessId, r] of places) {
      ids.push(await ctx.db.insert("memberships", { businessId, email, userId: user, role: r, ...(r === "team" ? { teamRole: "producer" as const, perms: SUGGESTED.producer } : {}), createdAt: at++ } as never));
      if (r === "client") {
        await ctx.db.insert("invites", { businessId, email, createdAt: 0, acceptedAt: 1, userId: user });
        const c = (await ctx.db.query("clients").collect()).find((x) => x.businessId === businessId);
        if (c) await ctx.db.insert("clientPeople", { businessId, clientId: c._id, email, role: "contact", createdAt: 0 });
      }
      if (r === "vendor") await ctx.db.insert("vendors", { businessId, name: "Robin Reyes", email, roles: [], rates: [], invitedAt: 1, joinedAt: 1, createdAt: 0, updatedAt: 0 });
    }
    const subs: string[] = [];
    for (let i = 0; i < devices; i++) subs.push(`${user}|${await ctx.db.insert("authSessions", { userId: user, expirationTime: Date.now() + 3_600_000 })}`);
    return { user, ids, subs };
  });
}
