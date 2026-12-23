"use node";
// C-181: the small card under a message with a web address in it: the page's title, a line about it and its picture.
// Asked for once, by the server, when the message is sent (channels.ts lookAt). The picture is kept here and shown from
// here, so nobody who reads the message is seen by that site. How an address is opened safely: lib/safeFetch.ts.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { demoFlag } from "./lib/demo";
import { internalAction } from "./lib/functions";
import { cardOf, cardOfOembed, oembedOf, pictureType, type Card } from "./lib/linkTags";
import { safeGet } from "./lib/safeFetch";

const ALL_MS = 12_000, PAGE_BYTES = 1_000_000, PICTURE_BYTES = 3_000_000;
const words = (b: Uint8Array, type: string) => {
  const set = /charset\s*=\s*"?([\w-]{2,20})/i.exec(type)?.[1] ?? "utf-8";
  try { return new TextDecoder(set).decode(b); } catch { return new TextDecoder().decode(b); }
};

export const look = internalAction({
  args: { messageId: v.id("channelMessages"), url: v.string() },
  handler: async (ctx, { messageId, url }) => {
    if (demoFlag()) return; // a demo copy reaches nothing outside (its guard covers fetch, not this)
    const until = AbortSignal.timeout(ALL_MS), special = oembedOf(url);
    let card: Card | null = null;
    if (special) { const r = await safeGet(special, { types: /^(application|text)\/json\b/i, max: 100_000, until }); card = r ? cardOfOembed(words(r.body, r.type), r.url) : null; }
    if (!card) { const r = await safeGet(url, { types: /^(text\/html|application\/xhtml\+xml)\b/i, max: PAGE_BYTES, part: true, until }); card = r ? cardOf(words(r.body, r.type), r.url) : null; }
    if (!card) return;
    const pic = card.image ? await safeGet(card.image, { types: /^(image\/|application\/octet-stream)/i, max: PICTURE_BYTES, until }) : null, type = pic ? pictureType(pic.body) : null;
    const image: Id<"_storage"> | undefined = pic && type ? await ctx.storage.store(new Blob([pic.body as BlobPart], { type })) : undefined;
    await ctx.runMutation(internal.channelTools.keepPreview, { messageId, preview: { url, title: card.title, ...(card.text ? { text: card.text } : {}), ...(image ? { image } : {}) } });
  },
});
