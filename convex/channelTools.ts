// Channels, the round of Dec 23 (Heston, C-181 to C-183 and C-192): a channel's description and what's pinned to its top,
// emoji reactions, looking through messages, and what's been said to or about someone. Who may open a channel, and from
// which message on, is decided by channels.ts `opens` alone: everything here starts from `mine`, `must` or `openTo`, and
// nothing here ever shows, counts or hints at a message from before that.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { LEFT, biz, caller, fileView, headOf, memberIn, mine, must, nowhere, openTo, shut, tends, type Channel } from "./channels";
import { internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { deleteFile, recordFile } from "./lib/fileOwners";
import { okUrl, plain } from "./lib/linkTags";
import { bump } from "./lib/rate";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { tidy } from "./messages";

type Ctx = QueryCtx | MutationCtx;
type Message = Doc<"channelMessages">;
const MAX_PINS = 30, MAX_KINDS = 20, FOUND = 40, LOOKED_IN = 40;
const CLOSED = "Nobody can write in this channel now.";
const GONE = "That message isn't here any more.";

/** The message a caller means by its number, counted from where they start; never one from before that. */
async function messageAt(ctx: Ctx, c: Channel, from: number, seq: number): Promise<Message | null> {
  if (!Number.isInteger(seq) || seq < 1) return null;
  return await ctx.db.query("channelMessages").withIndex("by_channel", (q) => q.eq("channelId", c._id).eq("seq", from + seq)).first();
}
const snippet = (m: Message, max = 160) => { const t = m.text.replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1).trim()}…` : t; };

// ---------- the top of a channel ----------

/** What's at the top (C-182): its description, what's pinned, and whether this person may change them. `fresh`: as in `get`. */
export const top = query({
  args: { channelId: v.string(), fresh: v.optional(v.number()) },
  handler: async (ctx, { channelId }) => {
    if (await nowhere(ctx)) return null;
    const { me, c, from, since } = await mine(ctx, channelId);
    if (!c) return null;
    const pins = [];
    for (const p of await ctx.db.query("channelPins").withIndex("by_channel", (q) => q.eq("channelId", c._id)).order("desc").take(MAX_PINS)) {
      const one = { _id: p._id, at: p.createdAt };
      if (p.link) { if (p.createdAt >= since) pins.push({ ...one, kind: "link" as const, label: p.link.label, url: p.link.url }); continue; }
      const m = p.seq !== undefined && p.seq > from ? await messageAt(ctx, c, 0, p.seq) : null; // from before they joined: as if it weren't there
      if (!m) continue;
      const f = p.file !== undefined ? m.files[p.file] : undefined;
      if (f) pins.push({ ...one, kind: "file" as const, seq: m.seq - from, name: m.name, file: await fileView(f) });
      else pins.push({ ...one, kind: "message" as const, seq: m.seq - from, name: m.name, text: snippet(m) || m.link?.label || (m.files.length ? m.files.map((x) => x.name).join(", ").slice(0, 160) : "") });
    }
    const open = !(await shut(ctx, c, me)), may = open && tends(me, c);
    // Written for the client the project had before: not for the new one's people, and whoever may change it is told so.
    const old = !!c.about && (c.aboutAt ?? 0) < (c.clientFromAt ?? 0);
    return { about: old && me.m.role === "client" ? "" : c.about ?? "", aboutOld: old && may, pins, canPin: may, canDescribe: may && (c.kind === "project" || c.kind === "team") };
  },
});

/** For a change to a channel's top: only who may, and only while it can be written in. */
async function toTend(ctx: MutationCtx, channelId: Id<"channels">) {
  const x = await must(ctx, channelId);
  if (!tends(x.me, x.c)) throw new ConvexError("Not allowed.");
  if (await shut(ctx, x.c, x.me)) throw new ConvexError(CLOSED);
  return x;
}
export const describe = mutation({
  args: { channelId: v.id("channels"), about: v.string() },
  handler: async (ctx, a) => {
    const { c } = await toTend(ctx, a.channelId);
    if (c.kind !== "project" && c.kind !== "team") throw new ConvexError("Only a channel has a description.");
    await ctx.db.patch(c._id, { about: tidy(a.about).slice(0, 500).trim() || undefined, aboutAt: Date.now() });
  },
});

/** Pins a message, one of its files, or a web address. Pinning the same thing again changes nothing, but for an address,
 *  which counts as pinned from now: so people who have joined since see it. */
export const pin = mutation({
  args: { channelId: v.id("channels"), seq: v.optional(v.number()), file: v.optional(v.number()), link: v.optional(v.object({ url: v.string(), label: v.optional(v.string()) })) },
  handler: async (ctx, a) => {
    const { me, c, from } = await toTend(ctx, a.channelId);
    let what: Pick<Doc<"channelPins">, "seq" | "file" | "link">;
    if (a.link) {
      const raw = a.link.url.trim(), u = okUrl(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`); // "vimeo.com/123" is meant as one
      if (!u || a.seq !== undefined) throw new ConvexError("That isn't a web address that can be pinned. It starts with https://.");
      what = { link: { url: u.href, label: plain(a.link.label, 80) || u.hostname.replace(/^www\./, "") } };
    } else {
      const m = a.seq !== undefined ? await messageAt(ctx, c, from, a.seq) : null;
      if (!m || (a.file !== undefined && !m.files[a.file])) throw new ConvexError(GONE);
      what = { seq: m.seq, ...(a.file !== undefined ? { file: a.file } : {}) };
    }
    const have = await ctx.db.query("channelPins").withIndex("by_channel", (q) => q.eq("channelId", c._id)).collect();
    const now = Date.now(), same = have.find((p) => (what.link ? p.link?.url === what.link.url : !p.link && p.seq === what.seq && p.file === what.file));
    if (what.link) await ctx.db.patch(c._id, { pinnedAt: now });
    if (same) { if (what.link) await ctx.db.patch(same._id, { createdAt: now, ...(a.link?.label?.trim() ? { link: what.link } : {}) }); return; }
    if (have.length >= MAX_PINS) throw new ConvexError(`Up to ${MAX_PINS} things can be pinned. Take one off first.`);
    await ctx.db.insert("channelPins", { channelId: c._id, ...what, memberId: me.m._id, createdAt: now });
  },
});
export const unpin = mutation({
  args: { pinId: v.id("channelPins"), channelId: v.id("channels") },
  handler: async (ctx, a) => {
    const { c } = await toTend(ctx, a.channelId), p = await ctx.db.get(a.pinId);
    if (p && p.channelId === c._id) await ctx.db.delete(p._id); // gone already is fine
  },
});

// ---------- reactions (C-192) ----------

const HUE = "(?:\\p{Emoji_Modifier}|\\uFE0F)?", ONE = `\\p{Extended_Pictographic}${HUE}`;
/** One emoji and nothing else: a flag, a keycap, or a picture with its skin tone and what it's joined to. */
const EMOJI = new RegExp(`^(?:\\p{Regional_Indicator}{2}|[0-9#*]\\uFE0F?\\u20E3|${ONE}(?:[\\u{E0020}-\\u{E007E}]{1,8}\\u{E007F})?(?:\\u200D${ONE}){0,6})$`, "u");
const same = (a: string, b: string) => a.replace(/\uFE0F/g, "") === b.replace(/\uFE0F/g, ""); // ❤ and ❤️ are one

/** Adds or takes back the caller's own reaction. It tells nobody, marks nothing unread and moves no channel up the list. */
export const react = mutation({
  args: { channelId: v.id("channels"), seq: v.number(), emoji: v.string(), on: v.boolean() },
  handler: async (ctx, a) => {
    const { me, c, from } = await must(ctx, a.channelId);
    if (await shut(ctx, c, me)) throw new ConvexError(CLOSED);
    if (a.emoji.length > 40 || !EMOJI.test(a.emoji)) throw new ConvexError("Pick an emoji.");
    const m = await messageAt(ctx, c, from, a.seq);
    if (!m) throw new ConvexError(GONE);
    await bump(ctx, "msgReact", String(me.userId));
    const all = m.reactions ?? [], had = all.find((r) => same(r.emoji, a.emoji));
    if (!!had?.by.includes(me.m._id) === a.on) return;
    if (a.on && !had && all.length >= MAX_KINDS) throw new ConvexError(`Up to ${MAX_KINDS} different emoji on one message.`);
    const next = !had ? [...all, { emoji: a.emoji, by: [me.m._id] }]
      : all.map((r) => (r === had ? { ...r, by: a.on ? [...r.by, me.m._id] : r.by.filter((x) => x !== me.m._id) } : r)).filter((r) => r.by.length);
    await ctx.db.patch(m._id, { reactions: next.length ? next : undefined });
  },
});

// ---------- looking through messages ----------

/** Words in messages (C-182, C-183): in one channel, with its files' names, or in the channels written in last. */
export const search = query({
  args: { text: v.string(), channelId: v.optional(v.string()), businessId: biz },
  handler: async (ctx, a) => {
    const none = { found: [] as Array<ReturnType<typeof hit>>, some: false };
    const text = a.text.trim().slice(0, 100);
    if (text.length < 2 || (await nowhere(ctx))) return none;
    // Someone who reads from partway on: only what they can read is ever looked at, so not even what's left out of the answer
    // says anything about the rest. (The search index can't be asked for a part of a channel.)
    const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const look = async (c: Channel, from: number, n: number, back: number) => {
      if (!from) return await ctx.db.query("channelMessages").withSearchIndex("words", (q) => q.search("text", text).eq("businessId", c.businessId).eq("channelId", c._id)).take(n);
      const rows = await ctx.db.query("channelMessages").withIndex("by_channel", (q) => q.eq("channelId", c._id).gt("seq", from)).order("desc").take(back);
      return rows.filter((m) => { const has = m.text.toLowerCase().split(/[^\p{L}\p{N}]+/u); return words.some((w) => has.some((x) => x.startsWith(w))); }).slice(0, n);
    };
    const hit = (c: Channel, from: number, title: string, me: Id<"memberships">, m: Message) => ({ channelId: c._id, kind: c.kind, title, seq: m.seq - from, name: m.name, mine: m.memberId === me, at: m.createdAt, text: snippet(m, 200), files: m.files.map((f) => f.name) });
    if (a.channelId !== undefined) {
      const { me, c, from } = await mine(ctx, a.channelId);
      if (!c) return none;
      const { title } = await headOf(ctx, c, me), low = text.toLowerCase(), got = new Map<string, Message>();
      for (const m of await look(c, from, 200, 1000)) got.set(m._id, m);
      for (const m of await ctx.db.query("channelMessages").withIndex("by_channel_shared", (q) => q.eq("channelId", c._id).eq("shared", true).gt("seq", from)).order("desc").take(200))
        if (m.files.some((f) => f.name.toLowerCase().includes(low)) || m.link?.label.toLowerCase().includes(low)) got.set(m._id, m);
      return { found: [...got.values()].sort((x, y) => y.seq - x.seq).slice(0, FOUND).map((m) => hit(c, from, title, me.m._id, m)), some: false };
    }
    const me = await caller(ctx, a.businessId), open = await openTo(ctx, me);
    const found = [];
    let back = 2000; // read one by one, across every channel they joined partway
    for (const { c, from } of open.filter(({ c, from }) => c.seq > from).slice(0, LOOKED_IN)) {
      const ms = await look(c, from, 8, Math.min(150, back));
      if (from) back = Math.max(1, back - Math.min(150, c.seq - from));
      if (ms.length) { const { title } = await headOf(ctx, c, me); found.push(...ms.map((m) => hit(c, from, title, me.m._id, m))); }
    }
    return { found: found.sort((x, y) => y.at - x.at).slice(0, FOUND), some: open.length > LOOKED_IN }; // some: older channels weren't looked in
  },
});

/** Activity (C-183): the latest messages that name this person, and reactions to what they wrote. */
export const activity = query({
  args: { businessId: biz },
  handler: async (ctx, { businessId }) => {
    if (await nowhere(ctx)) return [];
    const me = await caller(ctx, businessId), out = [];
    for (const { c, from } of (await openTo(ctx, me)).filter(({ c, from }) => c.seq > from).slice(0, 25)) {
      const rows = await ctx.db.query("channelMessages").withIndex("by_channel", (q) => q.eq("channelId", c._id).gt("seq", from)).order("desc").take(40);
      const about = rows.map((m) => ({ m, named: !!m.mentions?.includes(me.m._id), got: m.memberId === me.m._id ? (m.reactions ?? []).map((r) => ({ emoji: r.emoji, by: r.by.filter((x) => x !== me.m._id) })).filter((r) => r.by.length) : [] })).filter((x) => x.named || x.got.length);
      if (!about.length) continue;
      const { title } = await headOf(ctx, c, me);
      for (const { m, named, got } of about) out.push({
        kind: named ? "named" as const : "reaction" as const, channelId: c._id, channel: c.kind, title, seq: m.seq - from, at: m.createdAt, text: snippet(m) || m.files[0]?.name || m.link?.label || "",
        name: named ? m.name : (await memberIn(ctx, me, got.at(-1)!.by.at(-1)!))?.name ?? LEFT, emoji: got.map((r) => r.emoji), n: got.reduce((n, r) => n + r.by.length, 0),
      });
    }
    return out.sort((a, b) => b.at - a.at).slice(0, 50);
  },
});

// ---------- link previews (C-181) ----------

/** What the server found at an address in a message (linkPreview.ts), kept on the message itself: it shows to exactly who can read it. */
export const keepPreview = internalMutation({
  args: { messageId: v.id("channelMessages"), preview: v.object({ url: v.string(), site: v.string(), title: v.string(), text: v.optional(v.string()), image: v.optional(v.id("_storage")) }) },
  handler: async (ctx, { messageId, preview }) => {
    const m = await ctx.db.get(messageId);
    if (!m?.businessId || m.previews?.length) { if (preview.image) await ctx.storage.delete(preview.image); return; }
    if (preview.image) await recordFile(ctx, preview.image, m.businessId, "message");
    await ctx.db.patch(m._id, { previews: [preview] });
  },
});

/** The small pictures on a message that nobody has looked at yet, and what's done with them (linkPreview.ts small). */
export const heldOf = internalQuery({
  args: { messageId: v.id("channelMessages") },
  handler: async (ctx, { messageId }) => ((await ctx.db.get(messageId))?.files ?? []).flatMap((f) => (f.held ? [f.held] : [])),
});
export const keepSmall = internalMutation({
  args: { messageId: v.id("channelMessages"), good: v.array(v.id("_storage")) },
  handler: async (ctx, { messageId, good }) => {
    const m = await ctx.db.get(messageId);
    if (!m) return;
    for (const f of m.files) if (f.held && !good.includes(f.held)) await deleteFile(ctx, f.held, m.businessId ?? null);
    await ctx.db.patch(m._id, { files: m.files.map(({ held, ...f }) => (held && good.includes(held) ? { ...f, thumb: held } : f)) });
  },
});
