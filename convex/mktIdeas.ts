// Marketing › Ideas (D242): "Store and clip ideas with notes, and turn an idea into content in Flow." An idea is a few
// words, a link it came from, pictures and tags, and can be for a client or project. The page's Clip button (a bookmark)
// opens this page with the form filled in; nothing is saved until Save, and the server never fetches the page it came from.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc } from "./_generated/dataModel";
import { audit } from "./lib/audit";
import { cleanTags, snippetOf } from "./lib/noteBody";
import { FOUND_MAX, LIST_MAX, dropFiles, filesOut, find, homeFor, homesOf, lines, marketing, must, oneLine, picturesOf, webLink, type Ctx } from "./lib/mkt";

const homeArg = v.optional(v.union(v.null(), v.object({ type: v.union(v.literal("client"), v.literal("project")), id: v.string() })));
export const MAX_IDEA_TITLE = 200, MAX_IDEA_TEXT = 5000;
type Idea = Doc<"mktIdeas">;

const wordsOf = (i: { title: string; text: string; link?: string; tags?: string[] }) => [i.title, i.text, (i.link ?? "").replace(/\W+/g, " ").trim(), (i.tags ?? []).join(" ")].filter(Boolean).join("\n");
/** What a card calls it: its title, or the start of its words, or where it came from. */
export const ideaName = (i: { title: string; text: string; link?: string }) => i.title || snippetOf(i.text).slice(0, 80) || (i.link ? new URL(i.link).hostname.replace(/^www\./, "") : "Picture");

async function rowsOf(ctx: Ctx, ideas: Idea[]) {
  const home = await homesOf(ctx), out = [];
  for (const i of ideas) {
    const cover = (await picturesOf(ctx, i.files, 1))[0] ?? null;
    out.push({ _id: i._id, title: i.title, name: ideaName(i), snippet: i.title ? snippetOf(i.text) : "", link: i.link ?? null, tags: i.tags ?? [], pinned: !!i.pinned, archived: i.archived, cover, files: (i.files ?? []).length, home: await home(i), createdAt: i.createdAt, updatedAt: i.updatedAt });
  }
  return out;
}

/** The Ideas page: the ones being kept, or the archive; last changed first. */
export const list = query({
  args: { archived: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const got = await ctx.db.query("mktIdeas").withIndex("by_shown", (q) => q.eq("businessId", biz).eq("archived", !!a.archived)).order("desc").take(LIST_MAX);
    return { ideas: await rowsOf(ctx, got), more: got.length === LIST_MAX };
  },
});

/** Words in an idea's title, note, link or tags, in the archive too. The business is part of the search itself. */
export const search = query({
  args: { text: v.string() },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const text = a.text.trim().slice(0, 200);
    if (!text) return [];
    return await rowsOf(ctx, await ctx.db.query("mktIdeas").withSearchIndex("words", (q) => q.search("words", text).eq("businessId", biz)).take(FOUND_MAX));
  },
});

export const get = query({
  args: { ideaId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const i = await find(ctx, "mktIdeas", a.ideaId);
    if (!i) return null;
    const kits = (await ctx.db.query("mktKits").take(200)).filter((k) => k.ideaIds.includes(i._id)).map((k) => ({ _id: k._id, name: k.name }));
    const flows = (await ctx.db.query("mktRuns").withIndex("by_idea", (q) => q.eq("ideaId", i._id)).order("desc").take(10)).map((r) => ({ _id: r._id, name: r.flowName }));
    return { ...(await rowsOf(ctx, [i]))[0]!, text: i.text, rev: i.rev, fileList: await filesOut(ctx, i.files), kits, flows };
  },
});

const parts = { title: v.string(), text: v.string(), link: v.string(), tags: v.array(v.string()) };
function clean(a: { title: string; text: string; link: string; tags: string[] }) {
  if (a.tags.length > 50) throw new ConvexError("That's too many tags.");
  const p = { title: oneLine(a.title, MAX_IDEA_TITLE), text: lines(a.text, MAX_IDEA_TEXT), link: webLink(a.link), tags: cleanTags(a.tags) };
  return { ...p, tags: p.tags.length ? p.tags : undefined };
}

export const create = mutation({
  args: { ...parts, home: homeArg },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const p = clean(a), now = Date.now();
    const { clientId, projectId } = await homeFor(ctx, a.home ?? null);
    return await ctx.db.insert("mktIdeas", { ...p, ...(clientId ? { clientId } : {}), ...(projectId ? { projectId } : {}), archived: false, words: wordsOf(p), rev: 1, createdAt: now, updatedAt: now });
  },
});

/** Everything on the form at once. `rev` is the copy the form opened with: if someone saved since, nothing is written. */
export const save = mutation({
  args: { ideaId: v.string(), rev: v.number(), ...parts, home: homeArg },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    await marketing(ctx);
    const i = await must(ctx, "mktIdeas", a.ideaId);
    if (i.rev !== a.rev) return { rev: i.rev, conflict: true };
    const p = clean(a);
    const at = i.projectId ?? i.clientId ?? null, moved = a.home !== undefined && (a.home?.id ?? null) !== at;
    await ctx.db.patch(i._id, { ...p, ...(moved ? await homeFor(ctx, a.home ?? null, i) : {}), words: wordsOf(p), rev: i.rev + 1, updatedAt: Date.now() });
    return { rev: i.rev + 1, conflict: false };
  },
});

export const mark = mutation({
  args: { ideaId: v.string(), pinned: v.optional(v.boolean()), archived: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const i = await must(ctx, "mktIdeas", a.ideaId);
    await ctx.db.patch(i._id, { ...(a.pinned !== undefined ? { pinned: a.pinned || undefined } : {}), ...(a.archived !== undefined ? { archived: a.archived, ...(a.archived ? { pinned: undefined } : {}) } : {}) });
    return null;
  },
});

/** Its pictures go; a creative kit that used it, or an article started from it, just goes on without it. */
export const remove = mutation({
  args: { ideaId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const i = await find(ctx, "mktIdeas", a.ideaId);
    if (!i) return null;
    for (const k of await ctx.db.query("mktKits").collect()) if (k.ideaIds.includes(i._id)) await ctx.db.patch(k._id, { ideaIds: k.ideaIds.filter((x) => x !== i._id) });
    await dropFiles(ctx, i);
    await ctx.db.delete(i._id);
    await audit(ctx, { kind: "deleted", text: `deleted the idea ${ideaName(i)}`, where: "Marketing › Ideas" });
    return null;
  },
});
