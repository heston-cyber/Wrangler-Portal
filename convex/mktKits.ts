// Marketing › Creative kit (D242; Dec 5): a style direction built from reference pictures and saved ideas, to inform the
// content made from it. Not a Brand kit: that's the brand's own logo, colours and fonts, and a creative kit can sit on
// one. A business has as many as it likes; one is marked in use.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import { audit } from "./lib/audit";
import { EMPTY_KIT, linkLabel, type Kit } from "./brandKit";
import { dropFiles, filesOut, find, has, homeFor, homesOf, lines, marketing, must, oneLine, picturesOf, webLink, type Ctx } from "./lib/mkt";
import { ideaName } from "./mktIdeas";

const homeArg = v.union(v.null(), v.object({ type: v.union(v.literal("client"), v.literal("project")), id: v.string() }));
const brandArg = v.union(v.null(), v.object({ kind: v.union(v.literal("business"), v.literal("client"), v.literal("kit")), id: v.optional(v.string()) }));
type Brand = NonNullable<Doc<"mktKits">["brand"]>;
export const QUESTIONS = ["audience", "feel", "look", "voice", "always", "never"] as const;
const HEX = /^#[0-9a-f]{6}$/i;
const MAX_KITS = 200, MAX_IDEAS = 40, MAX_LINES = 60, MAX_LINE = 300;

/** The brand kit a creative kit (or a packet) points at, as it is now. Brand kits are Projects'; a client's also needs
 *  Clients. null: gone. "closed": this person can't open it. */
export async function brandOf(ctx: Ctx, b: { kind: "business" | "client" | "kit"; id?: string }, businessId: Id<"businesses"> | undefined): Promise<{ name: string; to: string; kit: Kit; row: Doc<"businesses"> | Doc<"clients"> | Doc<"brandKits"> } | null> {
  const of = (row: Doc<"businesses"> | Doc<"clients"> | Doc<"brandKits">, to: string) => ({ name: row.name, to, kit: { ...EMPTY_KIT, ...((row.brandKit as Partial<Kit> | undefined) ?? {}) }, row });
  if (b.kind === "business") { const r = businessId ? await ctx.db.get(businessId) : null; return r && of(r, "/settings/brand"); }
  if (b.kind === "client") { const id = ctx.db.normalizeId("clients", b.id ?? ""); const r = id ? await ctx.db.get(id) : null; return r && of(r, `/clients/${r._id}?tab=brand`); }
  const id = ctx.db.normalizeId("brandKits", b.id ?? ""); const r = id ? await ctx.db.get(id) : null;
  return r && of(r, `/creative/kits/${r._id}`);
}
export const mayBrand = async (ctx: Ctx, kind: Brand["kind"]) => kind === "client" ? (await has(ctx, "clients")) && (await has(ctx, "projects")) : await has(ctx, "projects");

export const list = query({
  args: {},
  handler: async (ctx) => {
    const { biz } = await marketing(ctx);
    const home = await homesOf(ctx), out = [];
    for (const k of await ctx.db.query("mktKits").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_KITS)) {
      const pictures = await picturesOf(ctx, k.files, 3);
      out.push({ _id: k._id, name: k.name, inUse: !!k.inUse, colors: k.colors.slice(0, 6), pictures, home: await home(k), ideas: k.ideaIds.length, answered: QUESTIONS.filter((x) => k.answers[x]).length, updatedAt: k.updatedAt });
    }
    return out.sort((a, b) => Number(b.inUse) - Number(a.inUse) || b.updatedAt - a.updatedAt);
  },
});

export const get = query({
  args: { kitId: v.string() },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const k = await find(ctx, "mktKits", a.kitId);
    if (!k) return null;
    const ideas = [];
    for (const id of k.ideaIds) { const i = await ctx.db.get(id); if (i) ideas.push({ _id: i._id, name: ideaName(i), text: i.text, link: i.link ?? null, cover: (await picturesOf(ctx, i.files, 1))[0] ?? null }); }
    let brand: { kind: Brand["kind"]; id: string | null; name: string; to: string | null; colors: Kit["colors"]; fonts: Kit["fonts"]; tone: string[] } | null = null;
    if (k.brand) {
      const at = { kind: k.brand.kind, id: k.brand.id ?? null };
      const b = (await mayBrand(ctx, k.brand.kind)) ? await brandOf(ctx, k.brand, biz) : undefined;
      brand = b ? { ...at, name: b.name, to: b.to, colors: b.kit.colors, fonts: b.kit.fonts, tone: b.kit.tone } : { ...at, id: b === null ? at.id : null, name: b === null ? "A brand kit that isn't here any more" : "A brand kit you can't open", to: null, colors: [], fonts: {}, tone: [] };
    }
    return { _id: k._id, name: k.name, inUse: !!k.inUse, answers: k.answers, colors: k.colors, lines: k.lines, links: k.links, ideas, brand, home: await (await homesOf(ctx))(k), files: await filesOut(ctx, k.files), rev: k.rev, updatedAt: k.updatedAt };
  },
});

/** The brand kits a creative kit can sit on, and the ideas it can use: for the two pickers. */
export const choices = query({
  args: {},
  handler: async (ctx) => {
    const { biz } = await marketing(ctx);
    const brands: { kind: Brand["kind"]; id: string | null; name: string; sub: string }[] = [];
    if (await mayBrand(ctx, "business")) {
      const b = await ctx.db.get(biz);
      if (b) brands.push({ kind: "business", id: null, name: b.name, sub: "Your own brand kit" });
      for (const k of await ctx.db.query("brandKits").collect()) brands.push({ kind: "kit", id: k._id, name: k.name, sub: "Creative planning" });
      if (await mayBrand(ctx, "client")) for (const c of await ctx.db.query("clients").collect()) if (c.brandKit) brands.push({ kind: "client", id: c._id, name: c.name, sub: "Client's brand kit" });
    }
    const ideas = [];
    for (const i of await ctx.db.query("mktIdeas").withIndex("by_shown", (q) => q.eq("businessId", biz).eq("archived", false)).order("desc").take(200)) ideas.push({ _id: i._id, name: ideaName(i), tags: i.tags ?? [], cover: (await picturesOf(ctx, i.files, 1))[0] ?? null });
    return { brands, ideas };
  },
});

export const create = mutation({
  args: { name: v.string(), ideaId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const have = await ctx.db.query("mktKits").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_KITS);
    if (have.length >= MAX_KITS) throw new ConvexError(`Up to ${MAX_KITS} creative kits. Delete one you don't use.`);
    const idea = a.ideaId ? await must(ctx, "mktIdeas", a.ideaId) : null, now = Date.now();
    // The first one is the one in use, until another is picked.
    return await ctx.db.insert("mktKits", { name: oneLine(a.name, 120) || "Creative kit", ...(have.length ? {} : { inUse: true }), answers: {}, colors: [], lines: [], links: [], ideaIds: idea ? [idea._id] : [], rev: 1, createdAt: now, updatedAt: now });
  },
});

export const save = mutation({
  args: {
    kitId: v.string(), rev: v.number(), name: v.string(),
    answers: v.object({ audience: v.optional(v.string()), feel: v.optional(v.string()), look: v.optional(v.string()), voice: v.optional(v.string()), always: v.optional(v.string()), never: v.optional(v.string()) }),
    colors: v.array(v.object({ hex: v.string(), name: v.optional(v.string()) })), lines: v.array(v.string()), links: v.array(v.object({ url: v.string(), label: v.optional(v.string()) })),
  },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    await marketing(ctx);
    const k = await must(ctx, "mktKits", a.kitId);
    if (k.rev !== a.rev) return { rev: k.rev, conflict: true };
    const said = a.lines.map((x) => oneLine(x, 100_000)).filter(Boolean);
    if (a.colors.length > 24) throw new ConvexError("Up to 24 colours in a kit.");
    if (a.links.length > 40) throw new ConvexError("Up to 40 links in a kit.");
    if (said.length > MAX_LINES) throw new ConvexError(`Up to ${MAX_LINES} lines in a kit. There are ${said.length}.`);
    // Refused, never cut short: the words stay in the box to be fixed.
    const long = said.find((x) => x.length > MAX_LINE);
    if (long) throw new ConvexError(`A line can be up to ${MAX_LINE} characters. This one is longer: "${long.slice(0, 40)}…"`);
    const answers: Doc<"mktKits">["answers"] = {};
    for (const q of QUESTIONS) { const t = lines(a.answers[q] ?? "", 2000); if (t) answers[q] = t; }
    const colors = a.colors.map((c) => {
      if (!HEX.test(c.hex.trim())) throw new ConvexError(`"${oneLine(c.hex, 20)}" isn't a colour like #E10600.`);
      const name = oneLine(c.name ?? "", 40);
      return { hex: c.hex.trim().toUpperCase(), ...(name ? { name } : {}) };
    });
    const links = a.links.map((l) => ({ url: webLink(l.url), label: oneLine(l.label ?? "", 80) })).filter((l): l is { url: string; label: string } => !!l.url).map((l) => ({ url: l.url, label: l.label || linkLabel(l.url) }));
    await ctx.db.patch(k._id, { name: oneLine(a.name, 120) || "Creative kit", answers, colors, lines: said, links, rev: k.rev + 1, updatedAt: Date.now() });
    return { rev: k.rev + 1, conflict: false };
  },
});

/** What's changed with one tap: the one in use, who it's for, the brand under it, and its ideas. */
export const set = mutation({
  args: { kitId: v.string(), inUse: v.optional(v.boolean()), home: v.optional(homeArg), brand: v.optional(brandArg), addIdea: v.optional(v.string()), dropIdea: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const k = await must(ctx, "mktKits", a.kitId);
    const p: Partial<Doc<"mktKits">> = {};
    if (a.inUse !== undefined) {
      if (a.inUse) for (const o of await ctx.db.query("mktKits").withIndex("by_business", (q) => q.eq("businessId", biz)).collect()) if (o.inUse && o._id !== k._id) await ctx.db.patch(o._id, { inUse: undefined });
      p.inUse = a.inUse || undefined;
    }
    if (a.home !== undefined) Object.assign(p, await homeFor(ctx, a.home, k));
    if (a.brand !== undefined) {
      if (k.brand && !(await mayBrand(ctx, k.brand.kind))) throw new ConvexError("Not allowed.");
      if (a.brand) {
        if (!(await mayBrand(ctx, a.brand.kind))) throw new ConvexError("Not allowed.");
        const b = await brandOf(ctx, a.brand, biz);
        if (!b) throw new ConvexError("That brand kit isn't here any more.");
        p.brand = { kind: a.brand.kind, ...(a.brand.kind === "business" ? {} : { id: b.row._id as string }) };
      } else p.brand = undefined;
    }
    let ideaIds = k.ideaIds;
    if (a.dropIdea) ideaIds = ideaIds.filter((x) => x !== a.dropIdea);
    if (a.addIdea) {
      const i = await must(ctx, "mktIdeas", a.addIdea);
      if (!ideaIds.includes(i._id)) { if (ideaIds.length >= MAX_IDEAS) throw new ConvexError(`Up to ${MAX_IDEAS} ideas in a kit.`); ideaIds = [...ideaIds, i._id]; }
    }
    if (ideaIds !== k.ideaIds) p.ideaIds = ideaIds;
    await ctx.db.patch(k._id, { ...p, updatedAt: Date.now() });
    return null;
  },
});

export const remove = mutation({
  args: { kitId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const k = await find(ctx, "mktKits", a.kitId);
    if (!k) return null;
    await dropFiles(ctx, k);
    await ctx.db.delete(k._id);
    await audit(ctx, { kind: "deleted", text: `deleted the creative kit ${k.name}`, where: "Marketing › Creative kit" });
    return null;
  },
});
