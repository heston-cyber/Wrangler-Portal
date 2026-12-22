// Marketing › Threads (D242; Heston, Dec 22: email blasts first, texts later). Write an email, choose who it's for, look
// at it, send a test to yourself, and press Send. Only the owner's Send ever sends one: nothing here is scheduled, and
// the Claude connector can't reach it.
//
// Blasts go out through their own account and address (BLAST_* below), never the one that carries sign-in codes,
// contracts and invoices: a few spam complaints can close an email account, and those must keep arriving. Until all
// three are set, sending says it isn't set up.
//
// How a send runs: send() → step (an action) takes the next 100 people (nextBatch), emails them in one request, writes
// down each one (record) and starts the next. Each group has a fixed key at the email service, so trying a group again
// after a lost connection can't email anyone twice. People who unsubscribe while it runs are left out from then on.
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
import { heldBack } from "./lib/email";
import { fromAddress, mailBrandOf, type MailBrand } from "./lib/mail";
import { EMPTY_BODY, cleanBody, cleanTags, snippetOf } from "./lib/noteBody";
import { dropFiles, filesOut, find, keepPictures, marketing, must, oneLine, webLink, type Ctx } from "./lib/mkt";
import { bump } from "./lib/rate";
import { reachOf, reaches, stopUrl } from "./mktPeople";

type Blast = Doc<"mktBlasts">;
export const GROUP = 100, DAY_MAX = 2000, BLASTS_SHOWN = 100, MAX_LETTER = 60_000, MAX_MAIL = 100_000;
const MINUTE = 60_000, HOUR = 60 * MINUTE, TRIES = 6;
const NONE = { total: 0, sent: 0, failed: 0, bounced: 0, complained: 0, off: 0 };

/** The blast account, or null while any part is missing. Never the portal's own email key. */
function sender(): { key: string; address: string } | null {
  const key = process.env.BLAST_RESEND_API_KEY, domain = (process.env.BLAST_FROM_DOMAIN ?? "").trim().toLowerCase();
  if (!key || key === process.env.RESEND_API_KEY || !process.env.BLAST_WEBHOOK_SECRET || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)) return null;
  return { key, address: `hello@${domain}` };
}
const NOT_SET = "Sending isn't set up yet: email blasts need their own sending address first.";
const letterOf = (x: Blast): Letter => ({ subject: x.subject, preview: x.preview, body: x.body, ...(x.button ? { button: x.button } : {}) });
async function picturesFor(ctx: Ctx, x: Blast): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of x.files ?? []) if (!f.goneAt) { const u = await ctx.storage.getUrl(f.storageId); if (u) out[f.id] = u; }
  return out;
}
const row = (x: Blast) => ({ _id: x._id, subject: x.subject, snippet: x.preview || x.snippet, status: x.status, note: x.note ?? null, halted: !!x.halted, counts: x.counts, tags: x.tags ?? [], startedAt: x.startedAt ?? null, finishedAt: x.finishedAt ?? null, updatedAt: x.updatedAt });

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
    const brand = await mailBrandOf(ctx, biz), m = blastMail(brand, letterOf(x), { name: me.name, stop: "#" }, await picturesFor(ctx, x));
    return { from: fromAddress(brand, sender()?.address ?? "address not set up"), replyTo: brand.replyTo, subject: m.subject, html: m.html, heavy: size(m.html) > MAX_MAIL };
  },
});
const size = (s: string) => new TextEncoder().encode(s).length;

/** A new email; from an article it starts with its title, summary and words; a copy starts with everything but the
 *  pictures (they belong to the email they were put in). */
export const create = mutation({
  args: { subject: v.optional(v.string()), preview: v.optional(v.string()), body: v.optional(v.string()), articleId: v.optional(v.string()), copyOf: v.optional(v.string()) },
  handler: async (ctx, a): Promise<string> => {
    await marketing(ctx);
    const now = Date.now(), art = a.articleId ? await must(ctx, "mktArticles", a.articleId) : null, was = a.copyOf ? await must(ctx, "mktBlasts", a.copyOf) : null;
    const from = was?.body ?? (art ? (await ctx.db.query("mktArticleBodies").withIndex("by_article", (q) => q.eq("articleId", art._id)).unique())?.body : a.body) ?? EMPTY_BODY;
    const c = fits(cleanBody(from, new Set()));
    const button = was?.button ?? (art?.publishedUrl ? { label: "Read it on our site", url: art.publishedUrl } : undefined);
    return await ctx.db.insert("mktBlasts", { subject: was?.subject ?? oneLine(art?.title ?? a.subject ?? "", 200), preview: was?.preview ?? oneLine(art?.summary ?? a.preview ?? "", 200), body: c.body, snippet: snippetOf(c.text), ...(button ? { button } : {}), ...(was?.tags ? { tags: was.tags } : {}), status: "draft", counts: NONE, batch: 0, cursor: 0, rev: 1, createdAt: now, updatedAt: now });
  },
});
const fits = <T extends { body: string }>(c: T): T => { if (size(c.body) > MAX_LETTER) throw new ConvexError("That's too long for one email: Gmail cuts off the end. Put the rest on a page and link to it."); return c; };

export const save = mutation({
  args: { blastId: v.string(), rev: v.number(), subject: v.string(), preview: v.string(), body: v.string(), button: v.union(v.null(), v.object({ label: v.string(), url: v.string() })), tags: v.array(v.string()) },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    const { biz } = await marketing(ctx);
    const x = await must(ctx, "mktBlasts", a.blastId);
    if (x.status !== "draft") throw new ConvexError("This email has been sent. Copy it to change it.");
    if (x.rev !== a.rev) return { rev: x.rev, conflict: true };
    const c = fits(cleanBody(a.body, new Set((x.files ?? []).map((f) => f.id))));
    const label = oneLine(a.button?.label ?? "", 60), url = webLink(a.button?.url), tags = cleanTags(a.tags.slice(0, 50));
    await ctx.db.patch(x._id, {
      subject: oneLine(a.subject, 200), preview: oneLine(a.preview, 200), body: c.body, snippet: snippetOf(c.text), button: url ? { label: label || "Read more", url } : undefined, tags: tags.length ? tags : undefined,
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
async function takeToday(ctx: MutationCtx, biz: string, n: number) {
  const day = Math.floor(Date.now() / 86_400_000), key = `blast:${biz}:d${day}`;
  const r = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
  if ((r?.count ?? 0) + n > DAY_MAX) throw new ConvexError(`You can email up to ${DAY_MAX.toLocaleString("en-US")} people a day${r ? `, and ${r.count.toLocaleString("en-US")} got one today` : ""}. Choose fewer people, or send it tomorrow.`);
  if (r) await ctx.db.patch(r._id, { count: r.count + n }); else await ctx.db.insert("rateLimits", { key, count: n, hour: day * 24 });
}

/** The owner's Send. `count` is the number of people their screen said, and `rev` the copy they were looking at: if
 *  either changed since, nothing goes. */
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
    const n = await reachOf(ctx, biz, x.tags);
    if (!n) throw new ConvexError("Nobody on your list would get this.");
    if (n !== a.count) throw new ConvexError(`Your list changed: this would now go to ${n.toLocaleString("en-US")} ${n === 1 ? "person" : "people"}. Check, then press Send again.`);
    if (size(blastMail(brand, letterOf(x), { name: "x".repeat(40), stop: stopUrl("x".repeat(32), "x".repeat(32)) }, await picturesFor(ctx, x)).html) > MAX_MAIL) throw new ConvexError("That's too long for one email: Gmail cuts off the end. Shorten it, or link to the rest.");
    if (await ctx.db.query("mktBlasts").withIndex("by_status", (q) => q.eq("businessId", biz).eq("status", "sending")).first()) throw new ConvexError("Another email is still going out. Wait until it's done.");
    await takeToday(ctx, biz, n);
    const now = Date.now();
    await ctx.db.patch(x._id, { status: "sending", note: undefined, counts: { ...NONE, total: n }, batch: 0, cursor: 0, pending: undefined, startedAt: now, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.mktThreads.step, { blastId: x._id });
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
    if (x.status === "sending") await ctx.db.patch(x._id, { status: "stopped", note: "Stopped by hand.", updatedAt: Date.now() });
    return null;
  },
});
export const carryOn = mutation({
  args: { blastId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    await requireOwner(ctx);
    const x = await must(ctx, "mktBlasts", a.blastId);
    if (x.status !== "stopped") return null;
    if (x.halted) throw new ConvexError("Too many addresses on this list don't work, so this one can't carry on. Clean the list first, then send a copy.");
    if (!isDemoDeployment() && !sender()) throw new ConvexError(NOT_SET);
    await ctx.db.patch(x._id, { status: "sending", note: undefined, ...(x.pending ? { pending: { ...x.pending, tries: 0 } } : {}), updatedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.mktThreads.step, { blastId: x._id });
    return null;
  },
});

const halt = (ctx: MutationCtx, x: Blast, note: string, halted = false) => ctx.db.patch(x._id, { status: "stopped", note, ...(halted ? { halted } : {}), updatedAt: Date.now() });

/** The group to send now: the one on its way (when it's being tried again), or the next 100. null: nothing to do. */
export const nextBatch = internalMutation({
  args: { blastId: v.id("mktBlasts") },
  handler: async (ctx, a) => {
    let x = await ctx.db.get(a.blastId);
    if (!x?.businessId || x.status !== "sending") return null;
    const biz = x.businessId, now = Date.now();
    const rowsOf = (n: number) => ctx.db.query("mktBlastSends").withIndex("by_blast", (q) => q.eq("blastId", a.blastId).eq("batch", n)).collect();
    if (x.pending && (x.pending.open || x.pending.lost) && x.pending.at < now - 20 * HOUR) {
      // A try nobody answered, and the service forgets a group's key after a day, so whether these arrived can't be asked
      // any more. Not sending is the safe side: nobody gets it twice.
      let failed = 0;
      for (const s of await rowsOf(x.pending.n)) if (s.state === "queued") { failed++; await ctx.db.patch(s._id, { state: "failed", error: "Not known if it arrived", at: now }); }
      await ctx.db.patch(x._id, { pending: undefined, counts: { ...x.counts, failed: x.counts.failed + failed } });
      x = (await ctx.db.get(a.blastId))!;
    }
    if (x.pending && x.pending.tries >= TRIES) { await halt(ctx, x, "The email service didn't answer. Carry on in a while."); return null; }
    if (!x.pending) {
      // Only people who had said yes when Send was pressed. The list is walked once, oldest first.
      const got: Doc<"mktContacts">[] = [];
      let cursor = x.cursor, end = false;
      while (got.length < GROUP && !end) {
        const some = await ctx.db.query("mktContacts").withIndex("by_business", (q) => q.eq("businessId", biz).gt("_creationTime", cursor)).take(500);
        end = some.length < 500;
        for (const c of some) { if (got.length === GROUP) { end = false; break; } cursor = c._creationTime; if (reaches(c, x.tags) && c.consentAt <= x.startedAt!) got.push(c); }
      }
      if (!got.length) { await ctx.db.patch(x._id, { status: "sent", note: undefined, finishedAt: now, updatedAt: now }); return null; }
      const n = x.batch + 1;
      for (const c of got) await ctx.db.insert("mktBlastSends", { businessId: biz, blastId: x._id, contactId: c._id, email: c.email, batch: n, state: "queued", at: now });
      await ctx.db.patch(x._id, { batch: n, cursor, pending: { n, at: now, tries: 0 } });
      x = (await ctx.db.get(a.blastId))!;
    }
    const pending = { ...x.pending!, tries: x.pending!.tries + 1, open: true, lost: !!x.pending!.lost || !!x.pending!.open };
    await ctx.db.patch(x._id, { pending });
    // If this try dies without a word, the next one starts by itself.
    await ctx.scheduler.runAfter(4 * MINUTE, internal.mktThreads.watch, { blastId: x._id, n: pending.n, tries: pending.tries });
    const to: Array<{ sendId: Id<"mktBlastSends">; email: string; name: string | null; key: string }> = [];
    let skipped = 0;
    for (const s of await rowsOf(pending.n)) {
      if (s.state !== "queued") continue;
      const c = await ctx.db.get(s.contactId);
      if (!c || !reaches(c, undefined)) { skipped++; await ctx.db.patch(s._id, { state: "skipped", at: now }); continue; }
      to.push({ sendId: s._id, email: s.email, name: c.name ?? null, key: c.key });
    }
    if (skipped) await ctx.db.patch(x._id, { counts: { ...x.counts, total: Math.max(0, x.counts.total - skipped) } });
    return { n: pending.n, tries: pending.tries, single: !!pending.single, to, letter: letterOf(x), pictures: await picturesFor(ctx, x), brand: await mailBrandOf(ctx, biz) };
  },
});

export const watch = internalMutation({
  args: { blastId: v.id("mktBlasts"), n: v.number(), tries: v.number() },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.blastId);
    if (x?.status === "sending" && x.pending?.n === a.n && x.pending.tries === a.tries) await ctx.scheduler.runAfter(0, internal.mktThreads.step, { blastId: a.blastId });
    return null;
  },
});

/** Writes down what happened to a group and starts the next (`part`: to some of it, so the group stays). Said twice, it
 *  counts once. */
export const record = internalMutation({
  args: { blastId: v.id("mktBlasts"), n: v.number(), part: v.optional(v.boolean()), results: v.array(v.object({ sendId: v.id("mktBlastSends"), ok: v.boolean(), resendId: v.optional(v.string()), error: v.optional(v.string()) })) },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.blastId);
    if (!x) return null;
    let sent = 0, failed = 0;
    for (const r of a.results) {
      const s = await ctx.db.get(r.sendId);
      if (!s || s.blastId !== x._id || s.state !== "queued") continue;
      await ctx.db.patch(s._id, { state: r.ok ? "sent" : "failed", ...(r.resendId ? { resendId: r.resendId } : {}), ...(r.error ? { error: r.error.slice(0, 200) } : {}), at: Date.now() });
      if (r.ok) sent++; else failed++;
    }
    const counts = { ...x.counts, sent: x.counts.sent + sent, failed: x.counts.failed + failed }, mine = x.pending?.n === a.n && !a.part;
    await ctx.db.patch(x._id, { counts, ...(mine ? { pending: undefined } : {}), updatedAt: Date.now() });
    if (!mine || x.status !== "sending") return null;
    if (!counts.sent && counts.failed >= 20) { await halt(ctx, { ...x, counts }, "The email service refused every address so far."); return null; }
    await ctx.scheduler.runAfter(1000, internal.mktThreads.step, { blastId: x._id }); // a breath between groups: the service allows 10 requests a second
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
    if (a.single || a.answered) await ctx.db.patch(x._id, { pending: { ...x.pending, ...(a.single ? { single: true } : {}), ...(a.answered ? { open: false } : {}) } });
    if (x.status !== "sending") return null;
    if (a.note) await halt(ctx, x, a.note);
    else if (a.again !== undefined) await ctx.scheduler.runAfter(a.again, internal.mktThreads.step, { blastId: x._id });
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
/** Sent before with this key: it went, and only the answer was lost. */
const wentBefore = (o: Out) => o.status === 409 && o.name === "invalid_idempotent_request";
/** The words for a send that can't carry on by itself, or null when trying again later is right. */
const dead = (o: Out): string | null => o.status === 401 || o.status === 403 ? "The email service refused the sending address or its key. Check how sending is set up, then carry on."
  : o.status === 429 && /quota/.test(o.name) ? "The email service's limit for now is used up. Carry on tomorrow, or raise the plan." : null;

export const step = internalAction({
  args: { blastId: v.id("mktBlasts") },
  handler: async (ctx, { blastId }): Promise<null> => {
    const d = await ctx.runMutation(internal.mktThreads.nextBatch, { blastId });
    if (!d) return null;
    const demo = isDemoDeployment(), s = sender();
    const say = (o: { single?: boolean; note?: string; again?: number; answered?: boolean }) => ctx.runMutation(internal.mktThreads.trouble, { blastId, n: d.n, ...o });
    if (!demo && !s) { await say({ note: NOT_SET, answered: true }); return null; }
    type R = { sendId: Id<"mktBlastSends">; ok: boolean; resendId?: string; error?: string };
    // The demo emails nobody, and the preview only the addresses it's allowed to.
    const held: R[] = d.to.filter((p) => demo || heldBack(p.email)).map((p) => ({ sendId: p.sendId, ok: true, resendId: "held" })), go = d.to.filter((p) => !demo && !heldBack(p.email));
    const done = (results: R[]) => ctx.runMutation(internal.mktThreads.record, { blastId, n: d.n, results: [...held, ...results] });
    if (!go.length) { await done([]); return null; }
    const mail = (p: (typeof go)[number]): Mail => {
      const stop = stopUrl(p.key, p.sendId), m = blastMail(d.brand, d.letter, { name: p.name, stop }, d.pictures);
      return { from: fromAddress(d.brand, s!.address), to: [p.email], reply_to: d.brand.replyTo, subject: m.subject, html: m.html, text: m.text, headers: { "List-Unsubscribe": `<${stop}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }, tags: [{ name: "send", value: p.sendId }] };
    };
    const wait = Math.min(d.tries, 5) * 30_000;
    try {
      if (!d.single) {
        const o = await post(s!.key, `blast-${blastId}-${d.n}`, go.map(mail));
        if (o.status < 300 || wentBefore(o)) { await done(go.map((p, i) => ({ sendId: p.sendId, ok: true, ...(o.ids[i] ? { resendId: o.ids[i] } : {}) }))); return null; }
        const note = dead(o);
        if (note) await say({ note, answered: true });
        else await say(refused(o) ? { single: true, again: 1000, answered: true } : { again: wait, answered: o.status === 429 });
        return null;
      }
      const results: R[] = [];
      for (const p of go) {
        const o = await post(s!.key, `blast-one-${p.sendId}`, [mail(p)]);
        if (o.status < 300 || wentBefore(o)) results.push({ sendId: p.sendId, ok: true, ...(o.ids[0] ? { resendId: o.ids[0] } : {}) });
        else if (refused(o)) results.push({ sendId: p.sendId, ok: false, error: o.message || "Refused" });
        else {
          const note = dead(o);
          await ctx.runMutation(internal.mktThreads.record, { blastId, n: d.n, part: true, results });
          await say({ ...(note ? { note } : { again: wait }), answered: !!note || o.status === 429 });
          return null;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      await done(results);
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
    return { to: me.email, name: me.name, letter: letterOf(x), pictures: await picturesFor(ctx, x), brand };
  },
});
/** Only ever to the signed-in person's own address. */
export const test = action({
  args: { blastId: v.string() },
  handler: async (ctx, a): Promise<{ to: string }> => {
    const d: { to: string; name: string; letter: Letter; pictures: Record<string, string>; brand: MailBrand } = await ctx.runMutation(internal.mktThreads.testData, { blastId: a.blastId as string });
    if (isDemoDeployment() || heldBack(d.to)) return { to: d.to };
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
    // The service closes accounts over 4% bounces or 0.08% complaints, so a bad list stops itself early.
    if (x.status === "sending" && counts.sent >= 50 && (counts.bounced / counts.sent > 0.04 || counts.complained >= 2 && counts.complained / counts.sent > 0.004)) await halt(ctx, { ...x, counts }, counts.bounced / counts.sent > 0.04 ? "Stopped by itself: too many of these addresses don't work." : "Stopped by itself: several people marked it as spam.", true);
    return null;
  },
});
