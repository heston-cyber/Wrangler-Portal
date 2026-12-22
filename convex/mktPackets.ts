// Marketing › Packets (D242): "finished brand work for a client or project (brand voice, brand kit, final cuts, social
// pieces, websites, portfolio work) to reuse in Flow and other marketing". An item points at the thing itself (a brand
// kit, a cut, a delivery), so it's always the current one, and each kind still needs its own switch to be seen.
//
// A client can open a packet by its view-only link (Heston, Dec 22), off until it's turned on. The link shows only what
// reads as finished: the brand kit, cuts by name and picture, links, files, words, and published articles. Creative
// docs, creative kits, deliveries, unpublished articles and anything marked for the team only are never on it.
import { v, ConvexError } from "convex/values";
import { focusBusiness, mutation, query, visit } from "./lib/functions";
import type { Doc } from "./_generated/dataModel";
import { audit } from "./lib/audit";
import { fileLink } from "./lib/fileLinks";
import { deleteFile } from "./lib/fileOwners";
import { randomToken } from "./lib/hash";
import { label } from "./lib/bookingRows";
import { dropFiles, find, has, homeFor, homesOf, isPicture, lines, marketing, must, oneLine, webLink, type Ctx } from "./lib/mkt";
import { signStillUrl, signedThumbUrl } from "./lib/media";
import { linkLabel } from "./brandKit";
import { brandOf, mayBrand } from "./mktKits";

type Packet = Doc<"mktPackets">;
type Item = Packet["items"][number];
type Kind = Item["kind"];
const homeArg = v.union(v.null(), v.object({ type: v.union(v.literal("client"), v.literal("project")), id: v.string() }));
const POINTS = v.union(v.literal("brandKit"), v.literal("video"), v.literal("delivery"), v.literal("doc"), v.literal("style"), v.literal("article"));
const MAX_PACKETS = 300, MAX_ITEMS = 100, MAX_DOCS = 150;
/** What the client's link can show; the page says so on the others. */
const ON_LINK: Kind[] = ["brandKit", "video", "article", "link", "file", "words"];

/** "business", "client:<id>" or "kit:<id>": which brand kit a brandKit item points at. */
const brandRef = (ref: string) => { const [kind, id] = ref.split(":"); return kind === "business" ? { kind: "business" as const } : { kind: kind === "client" ? "client" as const : "kit" as const, id: id ?? "" }; };
/** The cut a packet shows for a video: its approved final, else its newest one that's ready. */
async function cutOf(ctx: Ctx, d: Doc<"videos">) {
  const all = (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", d._id)).order("desc").take(20)).filter((x) => x.status === "ready");
  return all.find((x) => x.number === d.final?.version) ?? all[0] ?? null;
}
/** Its picture, by a signed address that runs out, as every other page shows one. */
const pictureOf = async (c: Doc<"versions"> | null) => (c ? (await signStillUrl(c.posterUrl)) ?? (await signedThumbUrl(c)) : null);

type Shown = { id: string; kind: Kind; state: "ok" | "gone" | "closed"; title: string; sub: string; to: string | null; url: string | null; picture: string | null; colors: string[]; text: string; team: boolean; onLink: boolean };
async function show(ctx: Ctx, p: Packet, i: Item): Promise<Shown> {
  const out: Shown = { id: i.id, kind: i.kind, state: "ok", title: "", sub: "", to: null, url: null, picture: null, colors: [], text: "", team: !!i.team, onLink: !i.team && ON_LINK.includes(i.kind) };
  const gone = () => ({ ...out, state: "gone" as const, onLink: false }), closed = () => ({ ...out, state: "closed" as const });
  const ref = i.ref ?? "";
  if (i.kind === "link") return { ...out, title: i.title ?? "", sub: (i.url ?? "").replace(/^https?:\/\/(www\.)?/, ""), url: i.url ?? null };
  if (i.kind === "words") return { ...out, title: i.title ?? "", text: i.text ?? "" };
  if (i.kind === "file") {
    const f = (p.files ?? []).find((x) => x.id === ref);
    if (!f) return gone();
    const url = await ctx.storage.getUrl(f.storageId);
    return { ...out, title: i.title || f.name, sub: `${(f.size / 1024 / 1024).toFixed(1)} MB`, url, picture: isPicture(f.type) ? url : null };
  }
  if (i.kind === "brandKit") {
    const at = brandRef(ref);
    if (!(await mayBrand(ctx, at.kind))) return closed();
    const b = await brandOf(ctx, at, p.businessId);
    return b ? { ...out, title: b.name, sub: "Brand kit", to: b.to, colors: b.kit.colors.slice(0, 8).map((c) => c.hex) } : gone();
  }
  if (i.kind === "video") {
    if (!(await has(ctx, "review"))) return closed();
    const id = ctx.db.normalizeId("videos", ref), d = id ? await ctx.db.get(id) : null;
    if (!d) return gone();
    const c = await cutOf(ctx, d);
    return { ...out, title: d.title, sub: d.final && c?.number === d.final.version ? `Final · v${c.number}` : c ? `Newest cut · v${c.number}` : "No cut yet", to: `/v/${d._id}`, picture: await pictureOf(c) };
  }
  if (i.kind === "article") {
    const id = ctx.db.normalizeId("mktArticles", ref), d = id ? await ctx.db.get(id) : null;
    return d ? { ...out, title: d.title || "Untitled", sub: d.status !== "published" ? "Article · not published" : d.publishedUrl ? "Article · published" : "Article · published, no website address yet", to: `/marketing/journal/${d._id}`, onLink: out.onLink && d.status === "published" && !!d.publishedUrl } : gone();
  }
  if (i.kind === "style") {
    const id = ctx.db.normalizeId("mktKits", ref), d = id ? await ctx.db.get(id) : null;
    return d ? { ...out, title: d.name, sub: "Creative kit", to: `/marketing/kit/${d._id}`, colors: d.colors.slice(0, 8).map((c) => c.hex) } : gone();
  }
  if (!(await has(ctx, "projects"))) return closed();
  if (i.kind === "delivery") {
    const id = ctx.db.normalizeId("deliveries", ref), d = id ? await ctx.db.get(id) : null, pr = d && (await ctx.db.get(d.projectId));
    return d && pr ? { ...out, title: label(pr), sub: d.state === "published" ? "Delivery · published" : d.state === "ended" ? "Delivery · ended" : "Delivery · draft", to: `/delivery/${d.projectId}` } : gone();
  }
  const id = ctx.db.normalizeId("creativeDocs", ref), d = id ? await ctx.db.get(id) : null, b = d && (await ctx.db.get(d.buildId));
  return d && b ? { ...out, title: b.title, sub: "Creative doc", to: `/creative/docs/${d._id}` } : gone();
}

/** Something on the client's link that this person can't open themselves: they don't get the link's address either. */
const hides = (items: Shown[]) => items.some((i) => i.state === "closed" && i.onLink);

export const list = query({
  args: {},
  handler: async (ctx) => {
    const { biz } = await marketing(ctx);
    const home = await homesOf(ctx), out = [];
    for (const p of await ctx.db.query("mktPackets").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_PACKETS)) {
      const count = (...k: Kind[]) => p.items.filter((i) => k.includes(i.kind)).length;
      out.push({ _id: p._id, name: p.name, about: p.about, home: await home(p), items: p.items.length, cuts: count("video"), files: count("file"), links: count("link"), shared: !!p.share?.on, updatedAt: p.updatedAt });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  },
});

export const get = query({
  args: { packetId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const p = await find(ctx, "mktPackets", a.packetId);
    if (!p) return null;
    const items = [];
    for (const i of p.items) items.push(await show(ctx, p, i));
    return { _id: p._id, name: p.name, about: p.about, home: await (await homesOf(ctx))(p), items, share: p.share?.on ? { on: true, token: hides(items) ? null : p.share.token } : null, rev: p.rev, updatedAt: p.updatedAt };
  },
});

type Choice = { ref: string; name: string; sub: string; here: boolean };
/** What can be added, one kind at a time. `here`: it belongs to this packet's client or project, so it's listed first. */
export const choices = query({
  args: { packetId: v.string(), kind: POINTS },
  handler: async (ctx, a): Promise<Choice[]> => {
    const { biz } = await marketing(ctx);
    const p = await must(ctx, "mktPackets", a.packetId);
    const has_ = new Set(p.items.filter((i) => i.kind === a.kind).map((i) => i.ref));
    const clientId = p.clientId ?? (p.projectId ? (await ctx.db.get(p.projectId))?.clientId : undefined);
    const out: Choice[] = [];
    const here = (d: { projectId?: string; clientId?: string }) => (p.projectId ? d.projectId === p.projectId : !!clientId && d.clientId === clientId);
    const add = (ref: string, name: string, sub: string, h: boolean) => { if (!has_.has(ref)) out.push({ ref, name, sub, here: h }); };
    if (a.kind === "brandKit") {
      if (!(await mayBrand(ctx, "business"))) return [];
      const b = await ctx.db.get(biz);
      if (b) add("business", b.name, "Your own brand kit", !clientId && !p.projectId);
      if (await mayBrand(ctx, "client")) for (const c of await ctx.db.query("clients").collect()) if (c.brandKit) add(`client:${c._id}`, c.name, "Client's brand kit", c._id === clientId);
      for (const k of await ctx.db.query("brandKits").collect()) add(`kit:${k._id}`, k.name, "Creative planning", here(k) || (!!clientId && k.clientId === clientId));
    } else if (a.kind === "video") {
      if (!(await has(ctx, "review"))) return [];
      const projects = new Map((await ctx.db.query("projects").collect()).map((x) => [x._id as string, x]));
      for (const d of await ctx.db.query("videos").collect()) { const pr = projects.get(d.projectId); add(d._id, d.title, [pr && label(pr), d.final && "Final"].filter(Boolean).join(" · "), here({ projectId: d.projectId, clientId: pr?.clientId })); }
    } else if (a.kind === "article") {
      for (const d of await ctx.db.query("mktArticles").withIndex("by_changed", (q) => q.eq("businessId", biz)).order("desc").take(200)) add(d._id, d.title || "Untitled", d.status === "published" ? "Published" : d.status === "ready" ? "Ready" : "Draft", here(d));
    } else if (a.kind === "style") {
      for (const d of await ctx.db.query("mktKits").withIndex("by_business", (q) => q.eq("businessId", biz)).take(200)) add(d._id, d.name, d.inUse ? "In use" : "", here(d));
    } else {
      if (!(await has(ctx, "projects"))) return [];
      const projects = new Map((await ctx.db.query("projects").collect()).map((x) => [x._id as string, x]));
      if (a.kind === "delivery") for (const d of await ctx.db.query("deliveries").collect()) { const pr = projects.get(d.projectId); if (pr) add(d._id, label(pr), d.state === "published" ? "Published" : d.state === "ended" ? "Ended" : "Draft", here({ projectId: d.projectId, clientId: pr.clientId })); }
      else {
        // A doc's title is on its page, which can be long: only this client's or project's and the newest are read.
        const near = (d: Doc<"creativeDocs">) => here({ projectId: d.projectId, clientId: d.clientId ?? projects.get(d.projectId ?? "")?.clientId });
        const docs = (await ctx.db.query("creativeDocs").order("desc").collect()).map((d) => ({ d, near: near(d) })).sort((x, y) => Number(y.near) - Number(x.near));
        for (const x of docs.slice(0, MAX_DOCS)) { const b = await ctx.db.get(x.d.buildId); if (b) add(x.d._id, b.title, "", x.near); }
      }
    }
    return out.sort((x, y) => Number(y.here) - Number(x.here) || x.name.localeCompare(y.name)).slice(0, 500);
  },
});

export const create = mutation({
  args: { name: v.string(), home: v.optional(homeArg) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    if ((await ctx.db.query("mktPackets").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_PACKETS)).length >= MAX_PACKETS) throw new ConvexError(`Up to ${MAX_PACKETS} packets. Delete one you don't use.`);
    const h = await homeFor(ctx, a.home ?? null), now = Date.now();
    return await ctx.db.insert("mktPackets", { name: oneLine(a.name, 120) || "Packet", about: "", ...(h.clientId ? { clientId: h.clientId } : {}), ...(h.projectId ? { projectId: h.projectId } : {}), items: [], rev: 1, createdAt: now, updatedAt: now });
  },
});

export const save = mutation({
  args: { packetId: v.string(), rev: v.number(), name: v.string(), about: v.string() },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    await marketing(ctx);
    const p = await must(ctx, "mktPackets", a.packetId);
    if (p.rev !== a.rev) return { rev: p.rev, conflict: true };
    await ctx.db.patch(p._id, { name: oneLine(a.name, 120) || "Packet", about: lines(a.about, 2000), rev: p.rev + 1, updatedAt: Date.now() });
    return { rev: p.rev + 1, conflict: false };
  },
});

/** Who it's for. Moving it to someone else turns its link off: the old client still has the address. */
export const setHome = mutation({
  args: { packetId: v.string(), home: homeArg },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const p = await must(ctx, "mktPackets", a.packetId);
    if ((a.home?.id ?? null) === (p.projectId ?? p.clientId ?? null)) return { linkOff: false };
    await ctx.db.patch(p._id, { ...(await homeFor(ctx, a.home, p)), ...(p.share ? { share: undefined } : {}), updatedAt: Date.now() });
    return { linkOff: !!p.share?.on };
  },
});

/** Points the packet at something that's already in the portal. */
export const addItem = mutation({
  args: { packetId: v.string(), kind: POINTS, ref: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const p = await must(ctx, "mktPackets", a.packetId);
    if (p.items.some((i) => i.kind === a.kind && i.ref === a.ref)) return null;
    if (p.items.length >= MAX_ITEMS) throw new ConvexError(`Up to ${MAX_ITEMS} things in a packet.`);
    const item: Item = { id: randomToken(9), kind: a.kind, ref: a.ref };
    const s = await show(ctx, p, item);
    if (s.state === "closed") throw new ConvexError("Not allowed.");
    if (s.state === "gone") throw new ConvexError("That isn't here any more.");
    await ctx.db.patch(p._id, { items: [...p.items, item], updatedAt: Date.now() });
    return item.id;
  },
});

/** A link (a website, a post, a reel) or words (a brand voice, a caption), added or changed. */
export const putItem = mutation({
  args: { packetId: v.string(), itemId: v.optional(v.string()), kind: v.union(v.literal("link"), v.literal("words")), title: v.string(), url: v.optional(v.string()), text: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const p = await must(ctx, "mktPackets", a.packetId);
    const was = a.itemId ? p.items.find((i) => i.id === a.itemId && i.kind === a.kind) : undefined;
    if (a.itemId && !was) throw new ConvexError("That isn't in the packet any more.");
    if (!was && p.items.length >= MAX_ITEMS) throw new ConvexError(`Up to ${MAX_ITEMS} things in a packet.`);
    let item: Item = { id: was?.id ?? randomToken(9), kind: a.kind, title: oneLine(a.title, 160), ...(was?.team ? { team: true } : {}) };
    if (a.kind === "link") {
      const url = webLink(a.url);
      if (!url) throw new ConvexError("Add the web address.");
      item = { ...item, url, title: item.title || linkLabel(url) };
    } else {
      const text = lines(a.text ?? "", 5000);
      if (!text) throw new ConvexError("Write something first.");
      item = { ...item, text, title: item.title || "Words" };
    }
    await ctx.db.patch(p._id, { items: was ? p.items.map((i) => (i.id === was.id ? item : i)) : [...p.items, item], updatedAt: Date.now() });
    return item.id;
  },
});

/** One item: up or down the list, seen by the team only, or taken out (a file it held goes with it). */
export const editItem = mutation({
  args: { packetId: v.string(), itemId: v.string(), move: v.optional(v.union(v.literal("up"), v.literal("down"))), team: v.optional(v.boolean()), remove: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const p = await must(ctx, "mktPackets", a.packetId);
    const at = p.items.findIndex((i) => i.id === a.itemId);
    if (at < 0) return null;
    let items = [...p.items], files = p.files;
    if (a.remove) {
      const [gone] = items.splice(at, 1);
      const f = gone!.kind === "file" ? files?.find((x) => x.id === gone!.ref) : undefined;
      if (f) { await deleteFile(ctx, f.storageId, biz); files = files!.filter((x) => x.id !== f.id); }
    } else {
      // Shown to the client again only by someone who may open it themselves.
      if (a.team === false && (await show(ctx, p, items[at]!)).state === "closed") throw new ConvexError("Not allowed.");
      if (a.team !== undefined) items = items.map((i) => { if (i.id !== a.itemId) return i; const { team, ...rest } = i; void team; return a.team ? { ...rest, team: true } : rest; });
      const to = a.move === "up" ? at - 1 : a.move === "down" ? at + 1 : at;
      if (to !== at && to >= 0 && to < items.length) { const [x] = items.splice(at, 1); items.splice(to, 0, x!); }
    }
    await ctx.db.patch(p._id, { items, files: files?.length ? files : undefined, updatedAt: Date.now() });
    return null;
  },
});

/** The view-only link, on or off. Turned off and on again it's a new address, so an old copy never comes back to life. */
export const share = mutation({
  args: { packetId: v.string(), on: v.boolean() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const p = await must(ctx, "mktPackets", a.packetId);
    // What the link shows, whoever turns it on (or asks for its address) must be allowed to see themselves.
    if (a.on) for (const i of p.items) if (!i.team && ON_LINK.includes(i.kind) && (await show(ctx, p, i)).state === "closed") throw new ConvexError("There's something in this packet you can't open yourself. Ask someone who can to turn on the link, or mark it for the team only.");
    if (a.on === !!p.share?.on) return p.share?.on ? p.share.token : null;
    const token = randomToken(18);
    await ctx.db.patch(p._id, { share: a.on ? { token, on: true } : undefined });
    await audit(ctx, { kind: "sent", text: `turned ${a.on ? "on" : "off"} the link to the packet ${p.name}`, where: "Marketing › Packets", link: `/marketing/packets/${p._id}` });
    return a.on ? token : null;
  },
});

export const remove = mutation({
  args: { packetId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const p = await find(ctx, "mktPackets", a.packetId);
    if (!p) return null;
    await dropFiles(ctx, p);
    await ctx.db.delete(p._id);
    await audit(ctx, { kind: "deleted", text: `deleted the packet ${p.name}`, where: "Marketing › Packets" });
    return null;
  },
});

/** /pk/<token>: what a client with the link sees. Signed out, by the packet's own long random token while it's on. `at`:
 *  the page's link window, so fresh file links come every 10 minutes (as creative.sharedKit). */
export const shared = query({
  args: { token: v.string(), at: v.optional(v.number()) },
  handler: async (ctx, { token }) => {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
    const p = await visit(ctx, (db) => db.query("mktPackets").withIndex("by_share", (q) => q.eq("share.token", token)).first());
    if (!p?.share?.on) return null;
    focusBusiness(ctx, p.businessId);
    const biz = p.businessId ? await ctx.db.get(p.businessId) : null, items = [];
    for (const i of p.items) {
      if (i.team || !ON_LINK.includes(i.kind)) continue;
      if (i.kind === "link") items.push({ kind: "link" as const, id: String(items.length), title: i.title ?? "", url: i.url ?? "" });
      else if (i.kind === "words") items.push({ kind: "words" as const, id: String(items.length), title: i.title ?? "", text: i.text ?? "" });
      else if (i.kind === "file") {
        const f = (p.files ?? []).find((x) => x.id === i.ref);
        if (f) items.push({ kind: "file" as const, id: String(items.length), title: i.title || f.name, size: f.size, picture: isPicture(f.type), url: await fileLink(f.storageId, f.name) });
      } else if (i.kind === "brandKit") {
        const b = await brandOf(ctx, brandRef(i.ref ?? ""), p.businessId);
        if (b) items.push({ kind: "brandKit" as const, id: String(items.length), title: b.name, logo: await fileLink("logoFileId" in b.row ? b.row.logoFileId : b.kit.logoFileId, "logo"), colors: b.kit.colors, fonts: b.kit.fonts, tone: b.kit.tone, links: b.kit.links });
      } else if (i.kind === "video") {
        const id = ctx.db.normalizeId("videos", i.ref ?? ""), d = id ? await ctx.db.get(id) : null;
        if (d) items.push({ kind: "video" as const, id: String(items.length), title: d.title, picture: await pictureOf(await cutOf(ctx, d)) });
      } else {
        const id = ctx.db.normalizeId("mktArticles", i.ref ?? ""), d = id ? await ctx.db.get(id) : null;
        if (d?.status === "published" && d.publishedUrl) items.push({ kind: "article" as const, id: String(items.length), title: d.title || "Untitled", summary: d.summary, url: d.publishedUrl });
      }
    }
    return { name: p.name, about: p.about, from: biz?.name ?? null, items };
  },
});
