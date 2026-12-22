// Marketing › Journal (D242): write blog posts and put them on your website or elsewhere. The words are written in the
// Notes editor and cleaned the same way (lib/noteBody.ts); they live in their own table, so the list never reads them.
// For now an article is copied or downloaded and marked published with its address (Heston, Dec 22: publishing straight
// to Webflow is the second step).
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./lib/functions";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { audit } from "./lib/audit";
import { deleteFile } from "./lib/fileOwners";
import { EMPTY_BODY, MAX_NOTE_SEARCH, cleanBody, cleanTags, snippetOf, whole } from "./lib/noteBody";
import { FOUND_MAX, LIST_MAX, dropFiles, filesOut, find, homeFor, homesOf, lines, marketing, must, oneLine, webLink, type Ctx, type MktFile } from "./lib/mkt";
import { ideaName } from "./mktIdeas";

type Article = Doc<"mktArticles">;
const homeArg = v.union(v.null(), v.object({ type: v.union(v.literal("client"), v.literal("project")), id: v.string() }));
export const MAX_ARTICLE_TITLE = 200, MAX_SUMMARY = 500;
const DAY = 86_400_000;
const bodyOf = (ctx: Ctx, a: Article) => ctx.db.query("mktArticleBodies").withIndex("by_article", (q) => q.eq("articleId", a._id)).unique();
const searched = (title: string, summary: string, text: string) => whole([title, summary, text].filter(Boolean).join("\n"), MAX_NOTE_SEARCH);

async function rowsOf(ctx: Ctx, list: Article[]) {
  const home = await homesOf(ctx), out = [];
  for (const a of list) {
    const c = a.files?.find((f) => f.id === a.coverId);
    out.push({ _id: a._id, title: a.title, snippet: a.summary || a.snippet, status: a.status, publishedUrl: a.publishedUrl ?? null, publishedOn: a.publishedOn ?? null, tags: a.tags ?? [], cover: c ? await ctx.storage.getUrl(c.storageId) : null, home: await home(a), updatedAt: a.updatedAt });
  }
  return out;
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const { biz } = await marketing(ctx);
    const got = await ctx.db.query("mktArticles").withIndex("by_changed", (q) => q.eq("businessId", biz)).order("desc").take(LIST_MAX);
    return { articles: await rowsOf(ctx, got), more: got.length === LIST_MAX };
  },
});

export const search = query({
  args: { text: v.string() },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const text = a.text.trim().slice(0, 200);
    if (!text) return [];
    const found: Article[] = [];
    for (const b of await ctx.db.query("mktArticleBodies").withSearchIndex("words", (q) => q.search("text", text).eq("businessId", biz)).take(FOUND_MAX)) { const x = await ctx.db.get(b.articleId); if (x) found.push(x); }
    return await rowsOf(ctx, found);
  },
});

export const get = query({
  args: { articleId: v.string() },
  handler: async (ctx, { articleId }) => {
    await marketing(ctx);
    const a = await find(ctx, "mktArticles", articleId);
    if (!a) return null;
    const idea = a.ideaId ? await ctx.db.get(a.ideaId) : null;
    return { ...(await rowsOf(ctx, [a]))[0]!, summary: a.summary, coverId: a.coverId ?? null, body: (await bodyOf(ctx, a))?.body ?? EMPTY_BODY, rev: a.rev, files: await filesOut(ctx, a.files), idea: idea && { _id: idea._id, name: ideaName(idea) }, createdAt: a.createdAt };
  },
});

/** A new article; from an idea, it starts with the idea's title, words, link, tags and home. */
export const create = mutation({
  args: { title: v.optional(v.string()), body: v.optional(v.string()), summary: v.optional(v.string()), ideaId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const i = a.ideaId ? await must(ctx, "mktIdeas", a.ideaId) : null, now = Date.now();
    const p = (text: string, href?: string) => ({ type: "paragraph", content: [{ type: "text", text, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) }] });
    const from = i ? JSON.stringify({ type: "doc", content: [...i.text.split("\n").filter((x) => x.trim()).map((x) => p(x)), ...(i.link ? [p(i.link, i.link)] : [])] }) : a.body;
    const c = from === undefined ? { body: EMPTY_BODY, text: "" } : cleanBody(from, new Set());
    const title = oneLine(a.title ?? i?.title ?? "", MAX_ARTICLE_TITLE), summary = lines(a.summary ?? "", MAX_SUMMARY);
    const id = await ctx.db.insert("mktArticles", { title, summary, snippet: snippetOf(c.text), status: "draft", ...(i ? { ideaId: i._id, ...(i.tags ? { tags: i.tags } : {}), ...(i.clientId ? { clientId: i.clientId } : {}), ...(i.projectId ? { projectId: i.projectId } : {}) } : {}), rev: 1, createdAt: now, updatedAt: now });
    await ctx.db.insert("mktArticleBodies", { articleId: id, body: c.body, text: searched(title, summary, c.text) });
    return id;
  },
});

/** The title, summary and words, saved as they're typed. `rev` is the copy the page started from: when someone (or
 *  another tab) saved since, nothing is written and the page is told. */
export const save = mutation({
  args: { articleId: v.string(), rev: v.number(), title: v.string(), summary: v.string(), body: v.string() },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    const { biz } = await marketing(ctx);
    const x = await must(ctx, "mktArticles", a.articleId);
    if (x.rev !== a.rev) return { rev: x.rev, conflict: true };
    const now = Date.now(), title = oneLine(a.title, MAX_ARTICLE_TITLE), summary = lines(a.summary, MAX_SUMMARY);
    const c = cleanBody(a.body, new Set((x.files ?? []).filter((f) => f.inline).map((f) => f.id)));
    // A picture taken out of the words keeps its file for a day (undo brings it back), then it's deleted.
    const files: MktFile[] = [];
    for (const f of x.files ?? []) {
      if (!f.inline || c.images.has(f.id)) { const { goneAt, ...rest } = f; void goneAt; files.push(rest); }
      else if (f.goneAt && f.goneAt < now - DAY) await deleteFile(ctx, f.storageId, biz);
      else {
        if (!f.goneAt) await ctx.scheduler.runAfter(DAY + 60_000, internal.mktJournal.dropGone, { articleId: x._id, fileId: f.id });
        files.push({ ...f, goneAt: f.goneAt ?? now });
      }
    }
    const text = searched(title, summary, c.text), b = await bodyOf(ctx, x);
    await ctx.db.patch(x._id, { title, summary, snippet: snippetOf(c.text), files: files.length ? files : undefined, rev: x.rev + 1, updatedAt: now });
    if (b) await ctx.db.patch(b._id, { body: c.body, text });
    else await ctx.db.insert("mktArticleBodies", { articleId: x._id, body: c.body, text });
    return { rev: x.rev + 1, conflict: false };
  },
});

/** A day after a picture was taken out of the words: its file goes, unless undo put it back since. */
export const dropGone = internalMutation({
  args: { articleId: v.id("mktArticles"), fileId: v.string() },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.articleId), f = x?.files?.find((y) => y.id === a.fileId);
    if (!x || !f?.goneAt || f.goneAt > Date.now() - DAY) return null;
    await deleteFile(ctx, f.storageId, x.businessId ?? null);
    const left = x.files!.filter((y) => y.id !== f.id);
    await ctx.db.patch(x._id, { files: left.length ? left : undefined });
    return null;
  },
});

export const update = mutation({
  args: { articleId: v.string(), status: v.optional(v.union(v.literal("draft"), v.literal("ready"), v.literal("published"))), publishedUrl: v.optional(v.string()), publishedOn: v.optional(v.string()), tags: v.optional(v.array(v.string())), coverId: v.optional(v.union(v.string(), v.null())), home: v.optional(homeArg) },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const x = await must(ctx, "mktArticles", a.articleId);
    const p: Partial<Article> = {};
    if (a.status !== undefined) p.status = a.status;
    if (a.publishedUrl !== undefined) p.publishedUrl = webLink(a.publishedUrl);
    if (a.publishedOn !== undefined) {
      if (a.publishedOn && !(/^\d{4}-\d{2}-\d{2}$/.test(a.publishedOn) && !Number.isNaN(Date.parse(a.publishedOn)))) throw new ConvexError("That isn't a date.");
      p.publishedOn = a.publishedOn || undefined;
    }
    if (a.tags !== undefined) { if (a.tags.length > 50) throw new ConvexError("That's too many tags."); const t = cleanTags(a.tags); p.tags = t.length ? t : undefined; }
    if (a.coverId !== undefined) {
      const f = (x.files ?? []).find((y) => y.id === a.coverId && !y.inline && /^image\//.test(y.type));
      if (a.coverId && !f) throw new ConvexError("That picture isn't on this article.");
      const old = (x.files ?? []).find((y) => y.id === x.coverId && y.id !== a.coverId);
      if (old) { await deleteFile(ctx, old.storageId, x.businessId ?? null); const left = x.files!.filter((y) => y.id !== old.id); p.files = left.length ? left : undefined; } // a cover is only ever the cover
      p.coverId = a.coverId ?? undefined;
    }
    if (a.home !== undefined) Object.assign(p, await homeFor(ctx, a.home, x));
    await ctx.db.patch(x._id, { ...p, updatedAt: Date.now() });
    return null;
  },
});

async function clear(ctx: MutationCtx, x: Article) {
  await dropFiles(ctx, x);
  const b = await bodyOf(ctx, x);
  if (b) await ctx.db.delete(b._id);
  await ctx.db.delete(x._id);
}
export const remove = mutation({
  args: { articleId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const x = await find(ctx, "mktArticles", a.articleId);
    if (!x) return null;
    await clear(ctx, x);
    await audit(ctx, { kind: "deleted", text: `deleted the article ${x.title || "Untitled"}`, where: "Marketing › Journal" });
    return null;
  },
});
