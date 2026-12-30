// Marketing › Threads (D242; Heston, Dec 22: email blasts first, texts later). Write an email, choose who it's for, look
// at it, send a test to yourself, and press Send. Only the owner's Send ever sends one: nothing here is scheduled, and
// through the Claude connector only when the owner asked for it in the chat (C-197).
//
// Blasts go out through their own account and address (BLAST_* below), never the one that carries sign-in codes,
// contracts and invoices: a few spam complaints can close an email account, and those must keep arriving. Until all
// three are set, sending says it isn't set up.
//
// How a send runs: send() writes down who gets it, in groups of up to 100, and nobody is added after. step (an action)
// takes the next group (nextBatch), emails it in one request, writes down each one (record) and starts the next. Each
// group has a fixed key at the email service, so trying a group again after a lost connection can't email anyone twice.
// People who unsubscribe while it runs are left out from then on.
import { ALL_BLASTS_A_DAY, EMAILS_A_DAY, OVER_ALL, allBlastsKey, countOf, emailKey, emailsLeft, onNewLimits } from "./lib/newLimits";
import { pauseOf } from "./lib/paused";
import { isReadOnly } from "./lib/readOnly";
import { v, ConvexError } from "convex/values";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { action, internalAction, internalMutation, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireOwner } from "./lib/access";
import { audit } from "./lib/audit";
import { blastMail, type Letter } from "./lib/blastMail";
import { isDemoDeployment } from "./lib/demo";
import { FROM, previewHolds } from "./lib/email";
import { randomToken } from "./lib/hash";
import { fromAddress, mailBrandOf, type MailBrand } from "./lib/mail";
import { EMPTY_BODY, cleanBody, cleanTags, snippetOf } from "./lib/noteBody";
import { dropFiles, filesOut, find, keepPictures, marketing, must, oneLine, webLink, type Ctx } from "./lib/mkt";
import { bump } from "./lib/rate";
import { reaches, stopUrl, whoGets } from "./mktPeople";

type Blast = Doc<"mktBlasts">;
export const GROUP = 100, GROUP_BYTES = 4_000_000, DAY_MAX = 2000, BLASTS_SHOWN = 100, COPIES = 5, MAX_LETTER = 60_000, MAX_MAIL = 100_000;
const MINUTE = 60_000, HOUR = 60 * MINUTE, TRIES = 6;
const UNKNOWN = "Not known if it arrived";
const NONE = { total: 0, sent: 0, failed: 0, bounced: 0, complained: 0, off: 0 };

/** The blast account, or null while any part is missing. Never the portal's own email key or domain. */
function sender(): { key: string; address: string } | null {
  const key = (process.env.BLAST_RESEND_API_KEY ?? "").trim(), domain = (process.env.BLAST_FROM_DOMAIN ?? "").trim().toLowerCase();
  if (!key || key === (process.env.RESEND_API_KEY ?? "").trim() || FROM().toLowerCase().replace(/>?\s*$/, "").endsWith(`@${domain}`) || !process.env.BLAST_WEBHOOK_SECRET || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)) return null;
  return { key, address: `hello@${domain}` };
}
const NOT_SET = "Sending isn't set up yet: email blasts need their own sending address first.";
const letterOf = (x: Blast): Letter => ({ subject: x.subject, preview: x.preview, body: x.body, ...(x.button ? { button: x.button } : {}) });
async function picturesFor(ctx: Ctx, x: Blast): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of x.files ?? []) if (!f.goneAt) { const u = await ctx.storage.getUrl(f.storageId); if (u) out[f.id] = u; }
  return out;
}
const row = (x: Blast) => ({ _id: x._id, subject: x.subject, snippet: x.preview || x.snippet, status: x.status, note: x.note ?? null, halted: !!x.halted, counts: x.counts, tags: x.tags ?? [], nextAt: x.status === "sending" ? x.nextAt ?? null : null, leaveOut: !!x.leaveOut?.length && !x.everyone, startedAt: x.startedAt ?? null, finishedAt: x.finishedAt ?? null, updatedAt: x.updatedAt });

export const list = query({
  args: {},
  handler: async (ctx) => {
    const { biz } = await marketing(ctx);
    const got = await ctx.db.query("mktBlasts").withIndex("by_changed", (q) => q.eq("businessId", biz)).order("desc").take(BLASTS_SHOWN);
    return { blasts: got.map(row), more: got.length === BLASTS_SHOWN };
  },
});

export const get = query({
  args: { blastId: v.string() },
  handler: async (ctx, a) => {
    const { me, biz } = await marketing(ctx);
    const x = await find(ctx, "mktBlasts", a.blastId);
    if (!x) return null;
    const b = await ctx.db.get(biz);
    return { ...row(x), preview: x.preview, body: x.body, button: x.button ?? null, rev: x.rev, files: await filesOut(ctx, x.files), owner: !me.team, ready: { address: !!b?.address?.trim(), sender: isDemoDeployment() || !!sender() } };
  },
});

/** The email as a person on the list gets it, for the preview. Its unsubscribe link goes nowhere. */
export const preview = query({
  args: { blastId: v.string() },
  handler: async (ctx, a) => {
    const { me, biz } = await marketing(ctx);
    const x = await find(ctx, "mktBlasts", a.blastId);
    if (!x) return null;
    const brand = x.brand ? JSON.parse(x.brand) as MailBrand : await mailBrandOf(ctx, biz), m = blastMail(brand, letterOf(x), { name: me.name, stop: "#" }, await picturesFor(ctx, x));
    return { from: fromAddress(brand, sender()?.address ?? "address not set up"), replyTo: brand.replyTo, subject: m.subject, html: m.html, heavy: size(m.html) > MAX_MAIL };
  },
});
const size = (s: string) => new TextEncoder().encode(s).length;

/** A new email; from an article it starts with its title, summary and words; a copy starts with everything but the
 *  pictures (they belong to the email they were put in). A copy of one that is still going out, or stopped part way,
 *  is for the people who didn't get it, until the page's "Include them" says otherwise. */
export const create = mutation({
  args: { subject: v.optional(v.string()), preview: v.optional(v.string()), body: v.optional(v.string()), articleId: v.optional(v.string()), copyOf: v.optional(v.string()) },
  handler: async (ctx, a): Promise<string> => {
    await marketing(ctx);
    const now = Date.now(), art = a.articleId ? await must(ctx, "mktArticles", a.articleId) : null, was = a.copyOf ? await must(ctx, "mktBlasts", a.copyOf) : null;
    const from = a.body ?? was?.body ?? (art ? (await ctx.db.query("mktArticleBodies").withIndex("by_article", (q) => q.eq("articleId", art._id)).unique())?.body : null) ?? EMPTY_BODY;
    const c = fits(cleanBody(from, new Set())), part = was?.status === "stopped" || was?.status === "sending", leaveOut = [...(was && was.status !== "sent" ? was.leaveOut ?? [] : []), ...(part ? [was!._id] : [])];
    if (leaveOut.length > COPIES) throw new ConvexError("This one has been stopped and copied too many times to keep track of who got it. Start a new email.");
    const button = was?.button ?? (art?.publishedUrl ? { label: "Read it on our site", url: art.publishedUrl } : undefined);
    return await ctx.db.insert("mktBlasts", { subject: oneLine(a.subject ?? was?.subject ?? art?.title ?? "", 200), preview: oneLine(a.preview ?? was?.preview ?? art?.summary ?? "", 200), body: c.body, snippet: snippetOf(c.text), ...(button ? { button } : {}), ...(was?.tags ? { tags: was.tags } : {}), ...(leaveOut.length ? { leaveOut } : {}), ...(was?.status === "draft" && was.everyone ? { everyone: true } : {}), status: "draft", counts: NONE, batch: 0, beat: 0, rev: 1, createdAt: now, updatedAt: now });
  },
});
const fits = <T extends { body: string }>(c: T): T => { if (size(c.body) > MAX_LETTER) throw new ConvexError("That's too long for one email: Gmail cuts off the end. Put the rest on a page and link to it."); return c; };

export const save = mutation({
  args: { blastId: v.string(), rev: v.number(), subject: v.string(), preview: v.string(), body: v.string(), button: v.union(v.null(), v.object({ label: v.string(), url: v.string() })), tags: v.array(v.string()), everyone: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    const { biz } = await marketing(ctx);
    const x = await must(ctx, "mktBlasts", a.blastId);
    if (x.status !== "draft") throw new ConvexError("This email has been sent. Copy it to change it.");
    if (x.rev !== a.rev) return { rev: x.rev, conflict: true };
    const c = fits(cleanBody(a.body, new Set((x.files ?? []).map((f) => f.id))));
    const label = oneLine(a.button?.label ?? "", 60), url = webLink(a.button?.url), tags = cleanTags(a.tags.slice(0, 50));
    await ctx.db.patch(x._id, {
      subject: oneLine(a.subject, 200), preview: oneLine(a.preview, 200), body: c.body, snippet: snippetOf(c.text), button: url ? { label: label || "Read more", url } : undefined, tags: tags.length ? tags : undefined, ...(a.everyone && x.leaveOut ? { everyone: true } : {}),
      files: await keepPictures(ctx, { table: "mktBlasts", id: x._id }, x.files, c.images, biz), rev: x.rev + 1, updatedAt: Date.now(),
    });
    return { rev: x.rev + 1, conflict: false };
  },
});

export const remove = mutation({
  args: { blastId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const x = await find(ctx, "mktBlasts", a.blastId);
    if (!x) return null;
    if (x.status !== "draft") throw new ConvexError("An email that was sent stays here as the record of who got it."); // and its pictures are still being looked at
    await dropFiles(ctx, x);
    await ctx.db.delete(x._id);
    await audit(ctx, { kind: "deleted", text: `deleted the draft email ${x.subject || "Untitled"}`, where: "Marketing › Threads" });
    return null;
  },
});

// ---------- sending ----------

/** Why this email can't go yet, or null. */
function problem(x: Blast, brand: MailBrand): string | null {
  if (!isDemoDeployment() && !sender()) return NOT_SET;
  if (!x.subject.trim()) return "Give it a subject first.";
  if (!x.snippet && !x.body.includes('"noteImage"')) return "It has no words yet.";
  if (!brand.address?.trim()) return "Add your business's postal address in Settings › Business first. The law asks for one in every marketing email.";
  return null;
}

/** Counts towards the business's day, all at once: a blast that wouldn't fit isn't started. */
const today = () => Math.floor(Date.now() / 86_400_000);
const blastKey = (biz: Id<"businesses">, day: number, limited: boolean) => (limited ? emailKey(biz, day * 86_400_000) : `blast:${biz}:d${day}`);
async function takeToday(ctx: MutationCtx, biz: Id<"businesses">, n: number) {
  const day = today(), limited = await onNewLimits(ctx, biz), key = blastKey(biz, day, limited);
  // MT4-D5: on a new business's starting limits, each person counts as one of its emails a day.
  const left = await emailsLeft(ctx, biz);
  if (n > left && (await countOf(ctx, emailKey(biz))) + n <= EMAILS_A_DAY) throw new ConvexError(OVER_ALL);
  if (n > left) throw new ConvexError(`A new business can send ${EMAILS_A_DAY} emails a day, and this one goes to ${n.toLocaleString("en-US")} people (${Math.max(0, left)} left today). Choose fewer people, or ask us to lift the limit.`);
  const r = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
  if ((r?.count ?? 0) + n > DAY_MAX) throw new ConvexError(`You can email up to ${DAY_MAX.toLocaleString("en-US")} people a day${r ? `, and ${r.count.toLocaleString("en-US")} got one today` : ""}. Choose fewer people, or send it tomorrow.`);
  if (r) await ctx.db.patch(r._id, { count: r.count + n }); else await ctx.db.insert("rateLimits", { key, count: n, hour: day * 24 });
  if (limited) await allNew(ctx, day, n);
  return limited;
}
/** MT4: new businesses share one sending account, so together they have a ceiling too. */
async function allNew(ctx: MutationCtx, day: number, n: number) {
  const key = allBlastsKey(day), r = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique(), to = Math.max(0, (r?.count ?? 0) + n);
  if (n > 0 && to > ALL_BLASTS_A_DAY) throw new ConvexError("New businesses have sent all the email blasts they can today. Try again tomorrow.");
  if (r) await ctx.db.patch(r._id, { count: to }); else await ctx.db.insert("rateLimits", { key, count: to, hour: day * 24 });
  if ((r?.count ?? 0) < ALL_BLASTS_A_DAY * 0.8 && to >= ALL_BLASTS_A_DAY * 0.8) await ctx.scheduler.runAfter(0, internal.siteWatch.jobFailed, { name: "new businesses' email", error: `All new businesses together have sent ${to} of today's ${ALL_BLASTS_A_DAY} blast emails.` });
}
const oneAtATime = async (ctx: MutationCtx, biz: Id<"businesses">) => { if (await ctx.db.query("mktBlasts").withIndex("by_status", (q) => q.eq("businessId", biz).eq("status", "sending")).first()) throw new ConvexError("Another email is still going out. Wait until it's done."); };
/** Stopped or not started again: the people still waiting don't count towards today (a group on its way might). Carrying
 *  on counts them again. */
async function giveBack(ctx: MutationCtx, x: Blast) {
  const n = x.counts.total - x.counts.sent - x.counts.failed - (x.pending ? GROUP : 0);
  if (x.status !== "sending" || x.day !== today() || n <= 0) return;
  const limited = !!x.limited, r = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", blastKey(x.businessId!, x.day!, limited))).unique();
  if (r) await ctx.db.patch(r._id, { count: Math.max(0, r.count - n) });
  if (limited) await allNew(ctx, x.day!, -n);
}
/** The service closes accounts over 4% bounces or 0.08% complaints, so a bad list stops itself early. Under 50 sent, it
 *  takes three bounces, so one wrong address doesn't stop a small list. */
const badList = (c: Blast["counts"]): string | null => c.bounced / Math.max(c.sent, 50) > 0.04 ? "Stopped by itself: too many of these addresses don't work." : c.complained >= 2 && c.complained / Math.max(c.sent, 50) > 0.004 ? "Stopped by itself: several people marked it as spam." : null;

/** Starts the next step, `after` a wait. `beat` numbers the steps: one that was replaced does nothing, and if a step
 *  dies without a word, watch() sees the number hasn't moved and starts it again. */
async function go(ctx: MutationCtx, x: Blast, after: number, also: Partial<Blast> = {}) {
  const beat = x.beat + 1;
  await ctx.db.patch(x._id, { ...also, beat, updatedAt: Date.now() });
  await ctx.scheduler.runAfter(after, internal.mktThreads.step, { blastId: x._id, beat });
  await ctx.scheduler.runAfter(after + 5 * MINUTE, internal.mktThreads.watch, { blastId: x._id, beat });
}

/** The owner's Send. `count` is the number of people their screen said, and `rev` the copy they were looking at: if
 *  either changed since, nothing goes. Who gets it is written down here, in groups, and nobody is added after. */
export const send = mutation({
  args: { blastId: v.string(), rev: v.number(), count: v.number() },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    await requireOwner(ctx);
    const x = await must(ctx, "mktBlasts", a.blastId);
    if (x.status !== "draft") throw new ConvexError("This email was already sent.");
    if (x.rev !== a.rev) throw new ConvexError("This email was changed somewhere else. Look at it again, then send.");
    const brand = await mailBrandOf(ctx, biz), no = problem(x, brand);
    if (no) throw new ConvexError(no);
    const { who, waiting } = await whoGets(ctx, biz, x), n = who.length;
    if (!n) throw new ConvexError("Nobody on your list would get this.");
    if (n !== a.count) throw new ConvexError(`Your list changed: this would now go to ${n.toLocaleString("en-US")} ${n === 1 ? "person" : "people"}. Check, then press Send again.`);
    const html = size(blastMail(brand, letterOf(x), { name: "x".repeat(40), stop: stopUrl("x".repeat(32), "x".repeat(32)) }, await picturesFor(ctx, x)).html);
    if (html > MAX_MAIL) throw new ConvexError("That's too long for one email: Gmail cuts off the end. Shorten it, or link to the rest.");
    await oneAtATime(ctx, biz);
    const limited = await takeToday(ctx, biz, n);
    const now = Date.now(), group = Math.min(GROUP, Math.floor(GROUP_BYTES / html)); // long emails go in smaller groups
    for (const [i, c] of who.entries()) await ctx.db.insert("mktBlastSends", { businessId: biz, blastId: x._id, contactId: c._id, email: c.email, batch: Math.floor(i / group) + 1, state: "queued", at: now });
    // Whoever was still waiting for one this is a copy of gets this one instead, so carrying that on can't reach them too.
    const mine = new Set<string>(who.map((c) => c._id)), taken = new Map<Id<"mktBlasts">, number>();
    for (const s of waiting) if (mine.has(s.contactId)) { await ctx.db.patch(s._id, { state: "skipped", at: now }); taken.set(s.blastId, (taken.get(s.blastId) ?? 0) + 1); }
    for (const [id, k] of taken) { const was = await ctx.db.get(id); if (was) await ctx.db.patch(id, { counts: { ...was.counts, total: was.counts.total - k }, note: was.halted ? was.note : "Stopped. The rest were sent a copy of it instead." }); }
    await go(ctx, x, 0, { status: "sending", note: undefined, counts: { ...NONE, total: n }, batch: 0, groups: Math.ceil(n / group), once: randomToken(12), brand: JSON.stringify(brand), day: today(), limited: limited || undefined, pending: undefined, nextAt: undefined, startedAt: now });
    await audit(ctx, { kind: "sent", text: `sent the email ${x.subject} to ${n.toLocaleString("en-US")} ${n === 1 ? "person" : "people"}`, where: "Marketing › Threads", link: `/marketing/threads/${x._id}` });
    return null;
  },
});

/** Stop: the group on its way still arrives; nobody after it gets one. Anyone with the switch may stop, only the owner
 *  carries on. */
export const stop = mutation({
  args: { blastId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const x = await must(ctx, "mktBlasts", a.blastId);
    if (x.status === "sending") await halt(ctx, x, "Stopped by hand.");
    return null;
  },
});
/** The rest of the people it was for when Send was pressed, with the same checks as Send. */
export const carryOn = mutation({
  args: { blastId: v.string() },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    await requireOwner(ctx);
    const x = await must(ctx, "mktBlasts", a.blastId);
    if (x.status !== "stopped") return null;
    if (x.halted || badList(x.counts)) throw new ConvexError("Too many people on this list didn't get it or didn't want it, so this one can't carry on. Clean the list first, then send a copy: it leaves out everyone who already got this one.");
    const brand = await mailBrandOf(ctx, biz), no = problem(x, brand);
    if (no) throw new ConvexError(no);
    await oneAtATime(ctx, biz);
    const left = x.counts.total - x.counts.sent - x.counts.failed, day = today();
    const limited = left > 0 ? await takeToday(ctx, biz, left) : !!x.limited;
    // New keys, unless a try is still unanswered: then only its own key can tell whether it arrived.
    const asked = x.pending?.open || x.pending?.lost;
    await go(ctx, x, Math.max(0, (x.nextAt ?? 0) - Date.now()), { status: "sending", note: undefined, brand: JSON.stringify(brand), day, limited: limited || undefined, ...(asked ? {} : { once: randomToken(12) }), ...(x.pending ? { pending: { ...x.pending, tries: 0 } } : {}) });
    await audit(ctx, { kind: "sent", text: `carried on sending the email ${x.subject} to the ${left.toLocaleString("en-US")} left`, where: "Marketing › Threads", link: `/marketing/threads/${x._id}` });
    return null;
  },
});

async function halt(ctx: MutationCtx, x: Blast, note: string, halted = false) {
  await giveBack(ctx, x);
  await ctx.db.patch(x._id, { status: "stopped", note, ...(halted ? { halted } : {}), updatedAt: Date.now() });
}

/** The group to send now: the one on its way (when it's being tried again), or the next one. null: nothing to do. */
export const nextBatch = internalMutation({
  args: { blastId: v.id("mktBlasts"), beat: v.number() },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.blastId);
    if (!x?.businessId || x.status !== "sending" || x.beat !== a.beat) return null;
    if (await pauseOf(ctx, x.businessId)) { await halt(ctx, x, "Stopped while your business was paused. Carry on when you're ready."); return null; } // MT4
    if (await isReadOnly(ctx, x.businessId)) { await halt(ctx, x, "Stopped while WP was read-only. Carry on when you're ready."); return null; } // MT5-D9
    const now = Date.now(), bad = badList(x.counts), counts = { ...x.counts };
    if (bad) { await halt(ctx, x, bad, true); return null; }
    const rowsOf = (n: number) => ctx.db.query("mktBlastSends").withIndex("by_blast", (q) => q.eq("blastId", a.blastId).eq("batch", n)).collect();
    let p = x.pending;
    if (p && (p.open || p.lost) && p.at < now - 20 * HOUR) {
      // A try nobody answered, and the service forgets a group's key after a day, so whether these arrived can't be asked
      // any more. Not sending is the safe side: nobody gets it twice.
      for (const s of await rowsOf(p.n)) if (s.state === "queued") { counts.failed++; await ctx.db.patch(s._id, { state: "failed", error: UNKNOWN, at: now }); }
      p = undefined;
    }
    if (p && p.tries >= TRIES) { await halt(ctx, x, "The email service didn't answer. Carry on in a while."); return null; }
    if (!p && x.batch >= (x.groups ?? 0)) { await ctx.db.patch(x._id, { status: "sent", note: undefined, pending: undefined, nextAt: undefined, counts, finishedAt: now, updatedAt: now }); return null; }
    const lost = !!p?.lost || !!p?.open;
    const pending = p ? { ...p, at: lost ? p.at : now, tries: p.tries + 1, open: true, lost } : { n: x.batch + 1, at: now, tries: 1, open: true, lost: false };
    const to: Array<{ sendId: Id<"mktBlastSends">; email: string; name: string | null; key: string; before: boolean }> = [];
    for (const s of (await rowsOf(pending.n)).sort((m, n) => Number(!!m.error) - Number(!!n.error))) { // one refused before goes last
      if (s.state !== "queued") continue;
      const c = await ctx.db.get(s.contactId);
      if (!c || !reaches(c, undefined)) { counts.total--; await ctx.db.patch(s._id, { state: "skipped", at: now }); continue; } // they left since
      to.push({ sendId: s._id, email: s.email, name: c.name ?? null, key: c.key, before: !!s.error });
    }
    await ctx.db.patch(x._id, { pending, batch: pending.n, counts, nextAt: undefined });
    return { n: pending.n, tries: pending.tries, single: !!p?.single, lost, any: counts.sent > 0, once: x.once ?? "", to, letter: letterOf(x), pictures: await picturesFor(ctx, x), brand: JSON.parse(x.brand!) as MailBrand };
  },
});

export const watch = internalMutation({
  args: { blastId: v.id("mktBlasts"), beat: v.number() },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.blastId);
    if (x?.status === "sending" && x.beat === a.beat) await go(ctx, x, 0);
    return null;
  },
});

/** Writes down what happened to a group and starts the next (`part`: to some of it, so the group stays). Said twice, it
 *  counts once. After the first group there's a wait, so bounces can show a bad list before the rest goes. */
export const record = internalMutation({
  args: { blastId: v.id("mktBlasts"), n: v.number(), part: v.optional(v.boolean()), results: v.array(v.object({ sendId: v.id("mktBlastSends"), ok: v.boolean(), resendId: v.optional(v.string()), error: v.optional(v.string()), waits: v.optional(v.boolean()) })) },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.blastId);
    if (!x) return null;
    let sent = 0, failed = 0;
    for (const r of a.results) {
      const s = await ctx.db.get(r.sendId);
      if (!s || s.blastId !== x._id || s.state !== "queued") continue;
      if (r.waits) { await ctx.db.patch(s._id, { error: r.error?.slice(0, 200) }); continue; } // refused, but not for good
      await ctx.db.patch(s._id, { state: r.ok ? "sent" : "failed", ...(r.resendId ? { resendId: r.resendId } : {}), error: r.error?.slice(0, 200), at: Date.now() });
      if (r.ok) sent++; else failed++;
    }
    const counts = { ...x.counts, sent: x.counts.sent + sent, failed: x.counts.failed + failed }, mine = x.pending?.n === a.n;
    if (a.part || !mine) { await ctx.db.patch(x._id, { counts, ...(mine && sent + failed ? { pending: { ...x.pending!, tries: 1 } } : {}), updatedAt: Date.now() }); return null; }
    const wait = a.n === 1 && (x.groups ?? 0) > 1 ? 10 * MINUTE : 5000, done = { counts, pending: undefined, nextAt: a.n === 1 ? Date.now() + wait : undefined };
    if (x.status === "sending") await go(ctx, x, a.n === x.groups ? 0 : wait, done);
    else await ctx.db.patch(x._id, { ...done, updatedAt: Date.now() });
    return null;
  },
});
/** A group that has to go one by one (one bad address makes the service refuse all of it), or a send that can't go on.
 *  `answered`: the service said no, so nothing of this try went out. */
export const trouble = internalMutation({
  args: { blastId: v.id("mktBlasts"), n: v.number(), single: v.optional(v.boolean()), note: v.optional(v.string()), again: v.optional(v.number()), answered: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.blastId);
    if (!x || x.pending?.n !== a.n) return null;
    const pending = { ...x.pending, ...(a.single ? { single: true } : {}), ...(a.answered ? { open: false } : {}) };
    if (x.status === "sending" && !a.note && a.again !== undefined) await go(ctx, x, a.again, { pending });
    else { await ctx.db.patch(x._id, { pending }); if (x.status === "sending" && a.note) await halt(ctx, { ...x, pending }, a.note); }
    return null;
  },
});

type Out = { status: number; ids: string[]; name: string; message: string };
type Mail = { from: string; to: string[]; reply_to: string; subject: string; html: string; text: string; headers?: Record<string, string>; tags?: Array<{ name: string; value: string }> };
async function post(key: string, once: string, mails: Mail[]): Promise<Out> {
  const r = await fetch("https://api.resend.com/emails/batch", { method: "POST", headers: { Authorization: `Bearer ${key}`, "content-type": "application/json", "Idempotency-Key": once }, body: JSON.stringify(mails), signal: AbortSignal.timeout(60_000) });
  const j = (await r.json().catch(() => ({}))) as { data?: Array<{ id?: string }>; name?: string; message?: string };
  return { status: r.status, ids: (j.data ?? []).map((d) => d.id ?? ""), name: j.name ?? "", message: (j.message ?? "").slice(0, 160) };
}
const refused = (o: Out) => o.status === 400 || o.status === 413 || o.status === 422;
/** This key was used before, with other words. Only when an earlier try was never answered does that mean it arrived. */
const usedKey = (o: Out) => o.status === 409 && o.name === "invalid_idempotent_request";
const SENDER_NO = "The email service refused the sending address or its key. Check how sending is set up, then carry on.";
/** The words for a send that can't carry on by itself, or null when trying again later is right. */
const dead = (o: Out): string | null => o.status === 401 || o.status === 403 || refused(o) && (/invalid_from|from_address/.test(o.name) || /\b(from|reply_?to)\b[`'"]*\s+(field|address|domain)/i.test(o.message)) ? SENDER_NO
  : o.status === 429 && /quota/.test(o.name) ? "The email service's limit for now is used up. Carry on tomorrow, or raise the plan." : null;

export const step = internalAction({
  args: { blastId: v.id("mktBlasts"), beat: v.number() },
  handler: async (ctx, { blastId, beat }): Promise<null> => {
    const d = await ctx.runMutation(internal.mktThreads.nextBatch, { blastId, beat });
    if (!d) return null;
    const demo = isDemoDeployment(), s = sender();
    const say = (o: { single?: boolean; note?: string; again?: number; answered?: boolean }) => ctx.runMutation(internal.mktThreads.trouble, { blastId, n: d.n, ...o });
    if (!demo && !s) { await say({ note: NOT_SET, answered: true }); return null; }
    type R = { sendId: Id<"mktBlastSends">; ok: boolean; resendId?: string; error?: string; waits?: boolean };
    // The demo emails nobody, and the preview only the addresses it's allowed to.
    const held: R[] = d.to.filter((p) => demo || previewHolds(p.email)).map((p) => ({ sendId: p.sendId, ok: true, resendId: "held" })), to = d.to.filter((p) => !demo && !previewHolds(p.email));
    const write = (results: R[], part = false) => ctx.runMutation(internal.mktThreads.record, { blastId, n: d.n, results, ...(part ? { part } : {}) });
    if (!to.length) { await write(held); return null; }
    const mail = (p: (typeof to)[number]): Mail => {
      const stop = stopUrl(p.key, p.sendId), m = blastMail(d.brand, d.letter, { name: p.name, stop }, d.pictures);
      return { from: fromAddress(d.brand, s!.address), to: [p.email], reply_to: d.brand.replyTo, subject: m.subject, html: m.html, text: m.text, headers: { "List-Unsubscribe": `<${stop}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }, tags: [{ name: "send", value: p.sendId }] };
    };
    const went = (o: Out) => o.status < 300 || usedKey(o) && d.lost, odd = "The email service gave an answer we didn't expect, so nothing more was sent. Carry on to try again.";
    const wait = Math.min(d.tries, 5) * 30_000;
    try {
      if (!d.single) {
        const o = await post(s!.key, `blast-${d.once}-${blastId}-${d.n}`, to.map(mail));
        if (went(o)) { await write([...held, ...to.map((p, i) => ({ sendId: p.sendId, ok: true, ...(o.ids[i] ? { resendId: o.ids[i] } : {}) }))]); return null; }
        const note = dead(o) ?? (usedKey(o) ? odd : null);
        if (note) await say({ note, answered: true });
        // Refused now, but an earlier try was never answered: it may have arrived, and one by one would send it again.
        else if (refused(o) && d.lost) await write([...held, ...to.map((p) => ({ sendId: p.sendId, ok: false, error: UNKNOWN }))]);
        else await say(refused(o) ? { single: true, again: 1000, answered: true } : { again: wait, answered: o.status === 429 });
        return null;
      }
      // One by one. Written down every 20, and after two minutes the rest is left to the next step.
      const till = Date.now() + 2 * MINUTE;
      let results: R[] = held, nos: R[] = [], any = false;
      const unsure = () => nos.map((r) => ({ ...r, waits: true }));
      for (const p of to) {
        const o = await post(s!.key, `blast-${d.once}-one-${p.sendId}`, [mail(p)]);
        if (went(o)) { any = true; results.push(...nos, { sendId: p.sendId, ok: true, ...(o.ids[0] ? { resendId: o.ids[0] } : {}) }); nos = []; }
        else {
          let note = dead(o) ?? (usedKey(o) ? odd : null);
          if (!note && refused(o)) {
            const no: R = { sendId: p.sendId, ok: false, error: o.message || "Refused" };
            if (any) results.push(no);
            else if (d.any && p.before) results.push(no); // refused twice, and others got it: it's this address
            else nos.push(no);
            // Ten refusals and not one yes isn't ten bad addresses: something about the email itself is wrong. They stay
            // unsent, so they get it once that's put right, and go last in case it was them after all.
            if (nos.length >= Math.min(10, to.length) && (to.length >= 10 || !d.any)) note = "The email service refused every address so far. Check how sending is set up, then carry on.";
          }
          if (note || !refused(o)) { await write([...results, ...unsure()], true); await say({ ...(note ? { note } : { again: wait }), answered: !!note || o.status === 429 }); return null; }
        }
        if (results.length >= 20) { await write(results, true); results = []; }
        if (Date.now() > till) { await write([...results, ...unsure()], true); await say({ again: 1000, answered: true }); return null; }
        await new Promise((r) => setTimeout(r, 200));
      }
      await write([...results, ...nos]);
    } catch (e) {
      console.warn("blast: a group didn't get an answer", String((e as Error)?.name ?? "error"));
      await say({ again: wait });
    }
    return null;
  },
});

// ---------- a test to yourself ----------

export const testData = internalMutation({
  args: { blastId: v.string() },
  handler: async (ctx, a) => {
    const { me, biz } = await marketing(ctx);
    const x = await must(ctx, "mktBlasts", a.blastId), brand = await mailBrandOf(ctx, biz), no = problem(x, brand);
    if (no) throw new ConvexError(no);
    await bump(ctx, "blastTest", me.userId);
    if (await onNewLimits(ctx, biz)) await takeToday(ctx, biz, 1); // MT4: a test is an email too
    return { to: me.email, name: me.name, letter: letterOf(x), pictures: await picturesFor(ctx, x), brand };
  },
});
/** Only ever to the signed-in person's own address. */
export const test = action({
  args: { blastId: v.string() },
  handler: async (ctx, a): Promise<{ to: string }> => {
    const d: { to: string; name: string; letter: Letter; pictures: Record<string, string>; brand: MailBrand } = await ctx.runMutation(internal.mktThreads.testData, { blastId: a.blastId as string });
    if (isDemoDeployment() || previewHolds(d.to)) return { to: d.to };
    const s = sender();
    if (!s) throw new ConvexError(NOT_SET);
    const m = blastMail(d.brand, d.letter, { name: d.name, stop: `${process.env.CONVEX_SITE_URL ?? ""}/blast/stop` }, d.pictures);
    const o = await post(s.key, `blast-test-${crypto.randomUUID()}`, [{ from: fromAddress(d.brand, s.address), to: [d.to], reply_to: d.brand.replyTo, subject: `Test: ${m.subject}`, html: m.html, text: m.text }]).catch(() => null);
    if (!o || o.status >= 300) throw new ConvexError((o && dead(o)) || "The test didn't send. Try again in a minute.");
    return { to: d.to };
  },
});

// ---------- what came back (the email service's webhook) ----------

const enc = new TextEncoder();
/** The service's signature (Svix): HMAC of "<id>.<time>.<body>", at most five minutes old. */
export async function signedOk(h: { id: string | null; at: string | null; sig: string | null }, body: string, secret: string, now = Date.now()): Promise<boolean> {
  if (!h.id || !h.at || !h.sig || !secret) return false;
  const t = Number(h.at) * 1000;
  if (!Number.isFinite(t) || Math.abs(now - t) > 5 * MINUTE) return false;
  let raw: Uint8Array<ArrayBuffer>;
  try { raw = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0)); } catch { return false; }
  if (raw.length < 16) return false;
  const k = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`${h.id}.${h.at}.${body}`)))));
  return h.sig.split(" ").some((s) => {
    const [ver, got] = [s.slice(0, s.indexOf(",")), s.slice(s.indexOf(",") + 1)];
    if (ver !== "v1" || got.length !== want.length) return false;
    let d = 0;
    for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ got.charCodeAt(i);
    return d === 0;
  });
}
export const events = httpAction(async (ctx, req) => {
  const secret = process.env.BLAST_WEBHOOK_SECRET ?? "", body = await req.text();
  if (body.length > 200_000 || !(await signedOk({ id: req.headers.get("svix-id"), at: req.headers.get("svix-timestamp"), sig: req.headers.get("svix-signature") }, body, secret))) return new Response("no", { status: 401 });
  let e: { type?: string; data?: { tags?: unknown; bounce?: { type?: string } } };
  try { e = JSON.parse(body); } catch { return new Response("no", { status: 400 }); }
  const t = e.data?.tags, sendId = Array.isArray(t) ? (t as Array<{ name?: string; value?: string }>).find((x) => x?.name === "send")?.value : (t as { send?: string } | undefined)?.send;
  // A mailbox that's full or a server that's down ("Temporary", "Transient") isn't an address that doesn't work.
  const kind = e.type === "email.complained" ? "complained" : e.type === "email.bounced" && !/^(temporary|transient)$/i.test(e.data?.bounce?.type ?? "") ? "bounced" : null;
  if (kind && typeof sendId === "string") await ctx.runMutation(internal.mktThreads.cameBack, { sendId: sendId.slice(0, 64), kind });
  return new Response("ok");
});
export const cameBack = internalMutation({
  args: { sendId: v.string(), kind: v.union(v.literal("bounced"), v.literal("complained")) },
  handler: async (ctx, a) => {
    const id = ctx.db.normalizeId("mktBlastSends", a.sendId), s = id ? await ctx.db.get(id) : null;
    if (!s || s.state === a.kind || s.state === "complained") return null;
    await ctx.db.patch(s._id, { state: a.kind, at: Date.now() });
    const c = await ctx.db.get(s.contactId);
    if (c && (c.status === "on" || c.status === "off")) await ctx.db.patch(c._id, { status: a.kind, offAt: Date.now() });
    const x = await ctx.db.get(s.blastId);
    if (!x) return null;
    // A result can arrive before the group is written down: then it's counted as sent here, and record() skips it.
    const counts = { ...x.counts, sent: x.counts.sent + (s.state === "queued" ? 1 : 0), [a.kind]: x.counts[a.kind] + 1 };
    await ctx.db.patch(x._id, { counts });
    const bad = badList(counts);
    if (bad && (x.status === "sending" || x.status === "stopped")) await halt(ctx, { ...x, counts }, bad, true);
    return null;
  },
});
