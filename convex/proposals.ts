// Phase 3b (Oct 31) · Proposals (S5 · Phase 3b: 710:1588 All proposals, 710:2955 New proposal, 718:4840 Templates,
// 716:4980 / 718:4495 the builder, 717:4509 Send, 717:4588 Start the contract, 723:7952 / 723:8151 the client's page).
// A proposal is a builder draft marked "proposal" (no signature boxes) with its own row here: a number {prefix}-P-0001
// (D85), a status, and once sent the PDF, contact and totals as they were sent. The client needs no account (D73): the
// email's link opens /p/<token>, where they accept or decline (D86) with their typed name, recorded with the time, IP
// and device, the same way quotes and signing record it. Nothing moves or converts on its own (D84): the Send dialog's
// "Also move to Quoted" box is unticked by default, and an accepted proposal asks "Start the contract?" (D75).
import { dropLinksOf } from "./lib/links";
import { fileLink } from "./lib/fileLinks";
import { httpAction } from "./_generated/server";
import { audit } from "./lib/audit";
import { action, internalAction, internalMutation, internalQuery, mutation, query, focusBusiness } from "./lib/functions";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireMe, requireAll, seesValue, type Me } from "./lib/access";
import { businessContact, businessInScope } from "./lib/business";
import { invoicePrefix } from "./lib/invoiceNumber";
import { randomToken } from "./lib/hash";
import { SITE } from "./lib/site";
import { mailBrandOf } from "./lib/mail";
import { ownerProposalAnsweredMail, proposalMail } from "./lib/mails";
import { deliverOnce } from "./invoiceReminders";
import { didntGo } from "./lib/email";
import { callerIp } from "./lib/wsSigning";
import { corsHeaders } from "./signing";
import { fillAgreement, moveCardFor, newAgreementDraft } from "./crm";
import { defaultStyle, insertBuild } from "./builder";
import { nodesOf, pageOf, totals, type BuildDoc, type ExtraSigner, type Fields, type ItemRow, type Page, type Style } from "./lib/wsBuilder";
import { proposalProblems, proposalStarterPage, sectionCount, withoutPrices } from "./lib/wsProposal";
import { WRANGLER_QUESTIONNAIRE, answerList, bound, cleanQuestionnaire, linesTotal, namesSomeone, outlineFromAnswers, type Answers, type ClientAnswer, type FileAnswer, type PLine, type Questionnaire } from "./lib/questionnaire";
import { EMPTY_KIT, MAX_FILE_BYTES, MAX_FILES, linkLabel, type Kit } from "./brandKit";
import { pageToMarkdown } from "./lib/wsPageMd";
import { EXPIRED, expiryDays, expiryFrom, linkExpired } from "./lib/linkExpiry";
import { nameKey, shownName } from "./lib/names";
import { addPeople, adoptLegacy, answer, forWho, newCopiedLink, noteOpen, parseTo, peopleOf, resolve, rowsOf, signerOf, stateFor, stopPerson, whoToPick } from "./lib/offers";

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_PDF_BYTES = 25 * 1024 * 1024;
export const proposalLink = (token: string) => `${SITE()}/p/${token}`;
const when = (t: number) => new Date(t).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const OPEN = new Set(["draft", "waiting", "ready"]);
// Review fix: an upload must be new (made in the last 30 minutes) to be used, so a stored file's id can't be borrowed.
const fresh = (f: { _creationTime: number }) => Date.now() - f._creationTime < 30 * 60_000;

async function ownerBiz(ctx: QueryCtx | MutationCtx) {
  const me = await requireAll(ctx, "docs");
  const id = businessInScope(ctx);
  const b = id ? await ctx.db.get(id) : null;
  if (!b) throw new ConvexError("Not allowed.");
  return { me, b };
}
const by = (me: { name?: string | null; email: string }) => me.name ?? me.email;
const cents = (dollars: number) => Math.round(dollars * 100);

const docOf = (b: Doc<"wsBuilds">): BuildDoc => ({ title: b.title, page: pageOf(b.blocks), fields: b.fields as Fields, signers: (b.signers as ExtraSigner[]) ?? [], style: b.style as Style });
/** The proposal's money: as sent once it's out, else live from its line items and payment block. */
function money(p: Doc<"proposals">, build: Doc<"wsBuilds"> | null) {
  if (p.totalCents !== undefined && !OPEN.has(p.status)) return { totalCents: p.totalCents, depositCents: p.depositCents ?? 0, depositPct: p.depositPct ?? 0, lines: p.lineCount ?? 0 };
  const page = build ? pageOf(build.blocks) : null;
  const t = page ? totals(page) : { total: 0, deposit: 0, depositPct: 0 };
  return { totalCents: cents(t.total), depositCents: cents(t.deposit), depositPct: t.depositPct, lines: page ? itemRows(page).length : 0 };
}
const itemRows = (page: Page) => nodesOf(page, "items").flatMap((n) => (n.attrs?.rows as ItemRow[] | undefined) ?? []).filter((r) => r.description.trim() || r.rate);
const whoOf = (p: Doc<"proposals">, build: Doc<"wsBuilds"> | null) => {
  const c = p.contact ?? (build ? { name: (build.fields as Fields)?.client?.name ?? "", email: (build.fields as Fields)?.client?.email ?? "", company: (build.fields as Fields)?.client?.company || undefined } : { name: "", email: "" });
  return { name: c.name, email: c.email, company: c.company ?? "" };
};

// ---------- the owner: list, get ----------

export const list = query({
  args: {},
  handler: async (ctx) => {
    const { me } = await ownerBiz(ctx);
    const value = seesValue(me); // 5e review M5: totals only with "See what a project is worth"
    const out = [];
    for (const p of await ctx.db.query("proposals").withIndex("by_updated").order("desc").take(500)) {
      const build = await ctx.db.get(p.buildId);
      const who = whoOf(p, build);
      out.push({
        _id: p._id, number: p.number, title: build?.title ?? "Proposal", status: p.status, company: who.company, contact: who.name, lead: !p.clientId && !!p.dealId,
        filling: !!p.filling, totalCents: !value ? null : p.filling ? linesTotal((p.answers as Answers | undefined)?.__lines, undefined).total : money(p, build).totalCents, sentAt: p.sentAt ?? null, viewedAt: p.viewedAt ?? null, response: p.response ? { kind: p.response.kind, name: p.response.name, at: p.response.at } : null,
        createdAt: p.createdAt, updatedAt: Math.max(p.updatedAt, build?.updatedAt ?? 0),
      });
    }
    return out;
  },
});

/** One proposal for the builder: its state, money, prompts and what was made from it. */
export const get = query({
  args: { proposalId: v.string() },
  handler: async (ctx, { proposalId }) => {
    const { me } = await ownerBiz(ctx);
    const id = ctx.db.normalizeId("proposals", proposalId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p) return null;
    const build = await ctx.db.get(p.buildId);
    const contract = p.made?.buildId ? await ctx.db.get(p.made.buildId) : null;
    const deal = p.dealId ? await ctx.db.get(p.dealId) : null;
    const client = p.clientId ? await ctx.db.get(p.clientId) : null;
    return {
      _id: p._id, buildId: p.buildId, number: p.number, status: p.status, drafted: p.drafted ?? null, who: whoOf(p, build), money: seesValue(me) ? money(p, build) : { ...money(p, build), totalCents: null, depositCents: null }, // M5
      link: await (async () => { const rows = await rowsOf(ctx, "proposal", p._id); const own = rows.find((r) => r.email === p.contact?.email) ?? rows[0]; return own ? proposalLink(own.token) : p.token && p.status !== "draft" ? proposalLink(p.token) : null; })(),
      people: await peopleOf(ctx, "proposal", p), linkUrl: p.linkToken ? proposalLink(p.linkToken) : null, // D149: Opened and accepted
      sentAt: p.sentAt ?? null, viewedAt: p.viewedAt ?? null, message: p.message ?? null, linkExpiresAt: p.linkExpiresAt ?? null, // Nov 18
      response: p.response ? { kind: p.response.kind, name: p.response.name, email: p.response.email ?? null, company: p.response.company ?? null, at: p.response.at, reason: p.response.reason ?? null } : null, asked: p.asked ?? {}, voidedAt: p.voidedAt ?? null,
      deal: deal ? { _id: deal._id, stage: deal.stage, title: deal.title, quiet: !!deal.quiet } : null, client: client ? { _id: client._id, name: client.name } : null,
      contract: contract ? { _id: contract._id, title: contract.title } : null, history: p.history,
      source: p.source ?? null, filling: !!p.filling, answers: seesRates(me) ? (p.answers ?? null) as Answers | null : withoutRates(p.answers as Answers | undefined), qStep: p.qStep ?? 0, deck: p.deck ?? null, title: build?.title ?? "Proposal",
    };
  },
});

// ---------- the owner: make ----------

/** Fill the client details from a company (its signer first) or a website lead. */
async function clientFields(ctx: MutationCtx, clientId?: Id<"clients"> | null, dealId?: Id<"deals"> | null): Promise<Partial<Fields["client"]>> {
  if (clientId) {
    const c = await ctx.db.get(clientId);
    if (!c) throw new ConvexError("That company isn't here.");
    const people = (await ctx.db.query("clientPeople").withIndex("by_client", (q) => q.eq("clientId", clientId)).collect()).filter((x) => !x.removedAt).sort((a, b) => (a.role === "signer" ? -1 : 1) - (b.role === "signer" ? -1 : 1));
    return { company: shownName(c.name), name: people[0]?.name ?? "", email: people[0]?.email ?? "" };
  }
  if (dealId) {
    const d = await ctx.db.get(dealId);
    if (!d) throw new ConvexError("That lead isn't here.");
    if (d.clientId) return clientFields(ctx, d.clientId, null);
    return { company: d.lead?.company ?? "", name: d.lead?.name ?? "", email: d.lead?.email ?? "" };
  }
  return {};
}

async function nextNumber(ctx: MutationCtx, b: Doc<"businesses">) {
  const seq = (b.proposalSeq ?? 0) + 1; // D85: one running count per business; numbers never repeat
  await ctx.db.patch(b._id, { proposalSeq: seq });
  return { seq, number: `${invoicePrefix(b.name)}-P-${String(seq).padStart(4, "0")}` };
}

/** New proposal: from a proposal template, or blank (the standard sections). */
export const create = mutation({
  args: { templateId: v.optional(v.id("wsTemplates")), clientId: v.optional(v.id("clients")), dealId: v.optional(v.id("deals")) },
  handler: async (ctx, a) => {
    const { me, b } = await ownerBiz(ctx);
    return makeProposal(ctx, me, b, a);
  },
});
async function makeProposal(ctx: MutationCtx, me: { name?: string | null; email: string }, b: Doc<"businesses">, a: { templateId?: Id<"wsTemplates">; clientId?: Id<"clients">; dealId?: Id<"deals">; questionnaire?: boolean }) {
  {
    if (a.clientId || a.dealId) await requireAll(ctx, "clients"); // Dec 22: for a client or a lead: the switch Move asks for (it reads their details too)
    const t = a.templateId ? await ctx.db.get(a.templateId) : null;
    if (a.templateId && (!t || t.kind !== "proposal")) throw new ConvexError("That proposal template isn't here.");
    const client = await clientFields(ctx, a.clientId, a.dealId);
    const deal = a.dealId ? await ctx.db.get(a.dealId) : null;
    const clientId = a.clientId ?? deal?.clientId ?? undefined;
    const tf = (t?.fields as Partial<Fields> | undefined) ?? {};
    const project = deal?.title || tf.project || "";
    const buildId = await insertBuild(ctx, {
      title: project || client.company || (t ? t.name : "New proposal"), page: t ? withoutPrices(pageOf(t.blocks)) : proposalStarterPage(),
      fields: { project, custom: tf.custom ?? [], client: { name: "", company: "", email: "", phone: "", address: "", ...client } },
      ...(t ? { style: t.style as Style, templateId: t._id } : {}),
    });
    await ctx.db.patch(buildId, { kind: "proposal" });
    const { seq, number } = await nextNumber(ctx, b);
    const now = Date.now();
    const answers: Answers | undefined = a.questionnaire ? { client: client.email || client.company ? {
      mode: "existing", ...(clientId ? { clientId } : {}), ...(a.dealId ? { dealId: a.dealId } : {}), company: client.company ?? "", name: client.name ?? "", email: client.email ?? "",
    } satisfies ClientAnswer : undefined, ...(deal?.title ? { title: deal.title } : {}) } : undefined;
    return ctx.db.insert("proposals", {
      buildId, number, seq, status: "draft", source: a.questionnaire ? "questionnaire" : t ? "template" : "blank", ...(t ? { templateId: t._id } : {}), ...(clientId ? { clientId } : {}), ...(a.dealId ? { dealId: a.dealId } : {}),
      ...(a.questionnaire ? { filling: true, answers: JSON.parse(JSON.stringify(answers ?? {})), qStep: 0 } : {}),
      history: [{ kind: "created", at: now, by: by(me), ...(t ? { detail: `from the template "${t.name}"` } : a.questionnaire ? { detail: "from the questionnaire" } : {}) }], createdBy: by(me), createdAt: now, updatedAt: now,
    });
  }
}

/** A copy of a sent, declined or withdrawn proposal as a new draft (new number) to change and send again. */
export const copy = mutation({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const { me, b } = await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    const src = p ? await ctx.db.get(p.buildId) : null;
    if (!p || !src) throw new ConvexError("That proposal isn't here.");
    const now = Date.now();
    const buildId = await ctx.db.insert("wsBuilds", { title: src.title, blocks: src.blocks, fields: src.fields, signers: [], style: src.style, kind: "proposal", ...(src.templateId ? { templateId: src.templateId } : {}), createdAt: now, updatedAt: now });
    const { seq, number } = await nextNumber(ctx, b);
    return ctx.db.insert("proposals", {
      buildId, number, seq, status: "draft", ...(p.templateId ? { templateId: p.templateId } : {}), ...(p.clientId ? { clientId: p.clientId } : {}), ...(p.dealId ? { dealId: p.dealId } : {}),
      history: [{ kind: "created", at: now, by: by(me), detail: `a copy of ${p.number}` }], createdBy: by(me), createdAt: now, updatedAt: now,
    });
  },
});

export const deleteDraft = mutation({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    if (!OPEN.has(p.status)) throw new ConvexError("Only drafts can be deleted. Withdraw a sent proposal instead.");
    if (await ctx.db.get(p.buildId)) await ctx.db.delete(p.buildId);
    await dropLinksOf(ctx, "proposal", proposalId); // D248: its links go with it
    await ctx.db.delete(proposalId);
    return null;
  },
});

// ---------- templates (kept apart from contract templates) ----------

export const templates = query({
  args: {},
  handler: async (ctx) => {
    await ownerBiz(ctx);
    const used = new Map<string, number>();
    for (const p of await ctx.db.query("proposals").collect()) if (p.templateId) used.set(p.templateId, (used.get(p.templateId) ?? 0) + 1);
    return (await ctx.db.query("wsTemplates").withIndex("by_updated").order("desc").collect()).filter((t) => t.kind === "proposal").map((t) => ({
      _id: t._id, name: t.name, description: t.description ?? "", sections: sectionCount(pageOf(t.blocks)), used: used.get(t._id) ?? 0, createdAt: t.createdAt, updatedAt: t.updatedAt,
    }));
  },
});

/** New template: the standard sections, opened in the builder to word as you like. */
export const newTemplate = mutation({
  args: {},
  handler: async (ctx) => {
    await ownerBiz(ctx);
    const now = Date.now();
    return ctx.db.insert("wsTemplates", { name: "New proposal template", kind: "proposal", blocks: proposalStarterPage(), fields: { project: "", custom: [] }, style: await defaultStyle(ctx), createdAt: now, updatedAt: now });
  },
});

// ---------- send, withdraw ----------

/** Send (or resend): checks the proposal, keeps the PDF the page rendered, freezes the contact and totals, gives it its
 *  link, and moves the card to Quoted only when the owner ticked the box (D84). Then email 19 goes out. */
/** Send (D149): each address in To gets their own link and email 19; Copy link makes the one copied link. The PDF is
 *  frozen the first time. With no To, the client in Details. A proposal sent before D149 resends on its one link. */
export const markSent = internalMutation({
  args: { proposalId: v.id("proposals"), storageId: v.optional(v.id("_storage")), message: v.optional(v.string()), move: v.optional(v.boolean()), resend: v.boolean(),
    to: v.optional(v.string()), name: v.optional(v.string()), copyLink: v.optional(v.boolean()), expiresInDays: v.optional(expiryDays) },
  handler: async (ctx, a): Promise<{ error?: string; at?: number; legacy?: string | null; sends?: Array<{ rowId: Id<"offerRecipients">; email: string; name: string | null; token: string }>; link?: string | null }> => {
    const { me } = await ownerBiz(ctx);
    let p = await ctx.db.get(a.proposalId);
    const build = p ? await ctx.db.get(p.buildId) : null;
    if (!p || !build) throw new ConvexError("That proposal isn't here.");
    if (a.move) await requireAll(ctx, "clients"); // Dec 22: "Also move to Quoted" makes or moves a lead
    const now = Date.now();
    // Nov 18: sending more people a link that has already expired would hand them a dead link (review L2: refused before
    // Activity records a send). Once it's out, the expiry changes on its page, not here.
    if (p.status === "sent" && linkExpired(p, now)) return { error: "The links have expired. Change when they expire first, then send." };
    if (p.status === "sent" && a.expiresInDays !== undefined) return { error: "It's already been sent. Change when the links expire on its page." };
    await audit(ctx, { kind: "sent", text: `${a.resend ? "sent again" : "sent"} proposal ${p.number ?? ""}`.trim(), where: "Docs › Proposals", link: `/proposals/${p._id}` });
    if (a.resend && p.token && a.to === undefined && !a.copyLink) {
      if (p.status !== "sent") throw new ConvexError("Only an open proposal can be sent again.");
      await ctx.db.patch(p._id, { updatedAt: now, history: [...p.history, { kind: "resent", at: now, by: by(me), detail: p.contact?.email }].slice(-60) });
      return { at: now, legacy: `proposal-sent:${p._id}:${now}`, sends: [], link: null };
    }
    const d = docOf(build);
    const anyone = a.to !== undefined || !!a.copyLink;
    const list = a.to !== undefined ? parseTo(a.to, a.name) : a.copyLink ? [] : [{ email: d.fields.client.email.trim().toLowerCase(), name: d.fields.client.name.trim() || undefined }];
    if (!list.length && !a.copyLink) throw new ConvexError("Add who it goes to.");
    if (p.status === "sent") { // already out: more people, or the copied link
      if (a.storageId) return { error: "It's already been sent." }; // review M2 (D147): a file handed to a sent one is never touched
      p = await adoptLegacy(ctx, "proposal", p); // D149 review M1/M2: its contact becomes a person row
      const sends = await addPeople(ctx, "proposal", p, list, now);
      const linkToken = a.copyLink ? p.linkToken ?? randomToken(18) : p.linkToken;
      await ctx.db.patch(p._id, { updatedAt: now, ...(linkToken ? { linkToken } : {}), history: [...p.history, ...(sends.length ? [{ kind: "resent", at: now, by: by(me), detail: sends.map((x) => x.email).join(", ").slice(0, 400) }] : []), ...(a.copyLink && !p.linkToken ? [{ kind: "link_copied", at: now, by: by(me) }] : [])].slice(-60) });
      return { at: now, legacy: null, sends, link: a.copyLink && linkToken ? proposalLink(linkToken) : null };
    }
    // Refusals return an error rather than throw. D149 review L2: a refused file is never deleted here (a storage id
    // proves nothing about who uploaded it); an unused upload is only a stray file.
    if (!a.storageId) return { error: "The PDF didn't upload. Try again." };
    const file = await ctx.db.system.get(a.storageId);
    if (!file || !fresh(file) || (file.contentType && file.contentType !== "application/pdf") || file.size > MAX_PDF_BYTES) return { error: "The PDF didn't upload. Try again." };
    if (await ctx.db.query("proposals").filter((q) => q.eq(q.field("pdfId"), a.storageId)).first()) return { error: "The PDF didn't upload. Try again." };
    if (!(await claimUpload(ctx, a.storageId, p.businessId ?? null, "proposal")).fresh) return { error: "The PDF didn't upload. Try again." }; // 5e review (Nov 6): across businesses
    const refuse = async (error: string) => ({ error });
    if (p.filling) return refuse("Finish the questionnaire first.");
    if (p.status === "waiting") return refuse("Claude is still drafting this one.");
    if (!OPEN.has(p.status)) return refuse("This proposal has already been sent.");
    const problems = proposalProblems(d, { anyone });
    if (problems.length) return refuse(problems[0]);
    const t = totals(d.page);
    const hasClient = !!d.fields.client.email.trim() && !!d.fields.client.name.trim();
    const contact = hasClient ? { name: d.fields.client.name.trim().slice(0, 120), email: d.fields.client.email.trim().toLowerCase().slice(0, 254), ...(d.fields.client.company.trim() ? { company: d.fields.client.company.trim().slice(0, 120) } : {}) } : undefined;
    let dealId = p.dealId ?? null;
    if (a.move && (p.clientId || p.dealId)) dealId = await moveCardFor(ctx, { dealId, clientId: p.clientId ?? null, title: d.fields.project || d.title, contactEmail: contact?.email ?? null, valueCents: cents(t.total), stage: "quoted", detail: `proposal ${p.number} sent`, by: by(me) });
    const sends = await addPeople(ctx, "proposal", p, list, now);
    const linkToken = a.copyLink ? randomToken(18) : undefined;
    await ctx.db.patch(p._id, {
      status: "sent", pdfId: a.storageId, contact, fromName: d.fields.business.contact?.trim().slice(0, 120) || undefined,
      totalCents: cents(t.total), depositCents: cents(t.deposit), depositPct: t.depositPct, lineCount: itemRows(d.page).length,
      message: a.message?.trim().slice(0, 2000) || undefined, sentAt: now, updatedAt: now, ...(dealId ? { dealId } : {}), ...(linkToken ? { linkToken } : {}),
      ...(a.expiresInDays !== undefined ? { linkExpiresAt: expiryFrom(a.expiresInDays, now) } : {}), // Nov 18: "Make this link expire"
      asked: { ...(p.asked ?? {}), move: a.move ? "yes" : "no" },
      history: [...p.history, { kind: "sent", at: now, by: by(me), detail: sends.length ? sends.map((x) => x.email).join(", ").slice(0, 400) : "anyone with the link" }, ...(a.move && dealId ? [{ kind: "moved", at: now, by: by(me), detail: "Quoted" }] : [])].slice(-60),
    });
    await ctx.db.patch(build._id, { renderedAt: now });
    if (a.expiresInDays !== undefined) await ctx.scheduler.runAt(expiryFrom(a.expiresInDays, now), internal.proposals.expiryTick, { proposalId: p._id, at: expiryFrom(a.expiresInDays, now) });
    return { at: now, legacy: null, sends, link: linkToken ? proposalLink(linkToken) : null };
  },
});

export const mailData = internalQuery({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const p = await ctx.db.get(proposalId);
    const build = p ? await ctx.db.get(p.buildId) : null;
    if (!p || !build) return null;
    const c = await businessContact(ctx, p.businessId ?? null);
    return { p, contact: p.contact ?? null, title: build.title, brand: await mailBrandOf(ctx, p.businessId ?? null), owner: c.ownerEmail, link: p.token ? proposalLink(p.token) : null };
  },
});

export const send = action({
  args: { proposalId: v.id("proposals"), storageId: v.optional(v.id("_storage")), message: v.optional(v.string()), move: v.optional(v.boolean()), resend: v.optional(v.boolean()),
    to: v.optional(v.string()), name: v.optional(v.string()), copyLink: v.optional(v.boolean()), expiresInDays: v.optional(expiryDays) },
  handler: async (ctx, a): Promise<{ held: boolean; sent: number; failed: string[]; link: string | null }> => {
    const m = await ctx.runMutation(internal.proposals.markSent, { proposalId: a.proposalId, storageId: a.storageId, message: a.message, move: a.move, resend: !!a.resend, to: a.to, name: a.name, copyLink: a.copyLink, expiresInDays: a.expiresInDays });
    if (m.error !== undefined || !m.at) throw new ConvexError(m.error ?? "That didn't send. Try again.");
    const d = (await ctx.runQuery(internal.proposals.mailData, { proposalId: a.proposalId }))!;
    const mail = (name: string | null, link: string) => proposalMail(d.brand, { name: name ?? "", number: d.p.number, title: d.title, totalCents: d.p.totalCents ?? 0, sentAt: d.p.sentAt ?? Date.now(), message: d.p.message ?? null, link });
    const out = { held: false, sent: 0, failed: [] as string[], link: m.link ?? null };
    const jobs = m.legacy && d.contact && d.link ? [{ key: m.legacy, email: d.contact.email, name: d.contact.name, link: d.link }]
      : (m.sends ?? []).map((x) => ({ key: `proposal-sent:${a.proposalId}:${x.rowId}:${m.at}`, email: x.email, name: x.name, link: proposalLink(x.token) }));
    for (const j of jobs) {
      try {
        const r = await deliverOnce(ctx, j.key, "proposal", j.email, mail(j.name, j.link), d.brand.replyTo, d.p.businessId ?? null);
        if (r === "held") { out.held = true; await ctx.runMutation(internal.proposals.note, { proposalId: a.proposalId, kind: "email_held", detail: j.email }); } else if (didntGo(r)) out.failed.push(j.email); else out.sent++;
      } catch { out.failed.push(j.email); }
    }
    return out;
  },
});

/** "Stop this person's link" (Nov 4). */
export const stopLink = mutation({ whenReadOnly: true,
  args: { proposalId: v.id("proposals"), personId: v.id("offerRecipients") },
  handler: async (ctx, a) => {
    const { me } = await ownerBiz(ctx);
    const p = await ctx.db.get(a.proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    await stopPerson(ctx, "proposal", p, a.personId, by(me));
    return null;
  },
});

/** "New copied link" (Nov 4): the old copied link stops working. */
export const newLink = mutation({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const { me } = await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    if (linkExpired(p)) throw new ConvexError("The links have expired. Change when they expire first, then make a new link."); // review L1
    return proposalLink(await newCopiedLink(ctx, p, by(me)));
  },
});

/** Nov 18: change when every link to a sent proposal stops working: 1, 2, 3, 7 or 30 days from now, or never (null). */
export const setLinkExpiry = mutation({
  args: { proposalId: v.id("proposals"), days: v.union(expiryDays, v.null()) },
  handler: async (ctx, a) => {
    const { me } = await ownerBiz(ctx);
    const p = await ctx.db.get(a.proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    if (OPEN.has(p.status)) throw new ConvexError("It hasn't been sent yet. Choose this when you send it.");
    const now = Date.now();
    const linkExpiresAt = a.days === null ? undefined : expiryFrom(a.days, now);
    await ctx.db.patch(p._id, { linkExpiresAt, updatedAt: now, history: [...p.history, { kind: "expiry_changed", at: now, by: by(me), detail: linkExpiresAt ? new Date(linkExpiresAt).toISOString() : "never" }].slice(-60) });
    if (linkExpiresAt) await ctx.scheduler.runAt(linkExpiresAt, internal.proposals.expiryTick, { proposalId: p._id, at: linkExpiresAt });
    return { linkExpiresAt: linkExpiresAt ?? null };
  },
});

/** Review L3: at the expiry time, touch the proposal so pages already open re-run and show "expired". Nothing else
 *  changes; a tick whose time was since changed does nothing. */
export const expiryTick = internalMutation({
  args: { proposalId: v.id("proposals"), at: v.number() },
  handler: async (ctx, { proposalId, at }) => {
    const p = await ctx.db.get(proposalId);
    if (p && p.linkExpiresAt === at) await ctx.db.patch(p._id, { linkExpiresAt: at });
    return null;
  },
});

export const note = internalMutation({
  args: { proposalId: v.id("proposals"), kind: v.string(), detail: v.optional(v.string()) },
  handler: async (ctx, { proposalId, kind, detail }) => {
    const p = await ctx.db.get(proposalId);
    if (p) await ctx.db.patch(proposalId, { history: [...p.history, { kind, at: Date.now(), ...(detail ? { detail } : {}) }].slice(-60) });
  },
});

export const withdraw = mutation({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const { me } = await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    if (p.status !== "sent") throw new ConvexError(OPEN.has(p.status) ? "It hasn't been sent; delete the draft instead." : "Only an open proposal can be withdrawn.");
    const now = Date.now();
    await ctx.db.patch(proposalId, { status: "void", voidedAt: now, updatedAt: now, history: [...p.history, { kind: "withdrawn", at: now, by: by(me) }].slice(-60) });
    return null;
  },
});

// ---------- the owner's prompts (D84) ----------

/** "Not now" on Start the contract (accepted), or "Seen" on a decline: off Home, nothing else changes. */
export const later = mutation({
  args: { proposalId: v.id("proposals"), what: v.union(v.literal("contract"), v.literal("seen")) },
  handler: async (ctx, { proposalId, what }) => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    await ctx.db.patch(proposalId, { asked: { ...(p.asked ?? {}), ...(what === "contract" ? { contract: "later" as const } : { seen: true }) } });
    return null;
  },
});

export const contractTarget = internalQuery({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    const build = p ? await ctx.db.get(p.buildId) : null;
    if (!p || !build) throw new ConvexError("That proposal isn't here.");
    if (p.status !== "accepted") throw new ConvexError("The contract starts from an accepted proposal.");
    const existing = p.made?.buildId ? await ctx.db.get(p.made.buildId) : null;
    const d = docOf(build);
    // Review M1 (Nov 19): a client's proposal is signed by the client's own person, never by whoever accepted its copied link.
    const clientSigner = p.clientId && !p.contact ? await signerOf(ctx, p.clientId, p.businessId ?? null) : null;
    const clientName = p.clientId ? (await ctx.db.get(p.clientId))?.name ?? null : null;
    return { p, existing: existing?._id ?? null, project: d.fields.project || d.title, rows: itemRows(d.page), depositPct: p.depositPct ?? totals(d.page).depositPct, clientSigner, clientName };
  },
});
export const linkContract = internalMutation({
  args: { proposalId: v.id("proposals"), buildId: v.id("wsBuilds") },
  handler: async (ctx, { proposalId, buildId }) => {
    const { me } = await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    if (!p) return buildId;
    // Review fix: two clicks at once both make a draft; the first one linked wins and the other is dropped.
    if (p.made?.buildId && p.made.buildId !== buildId && (await ctx.db.get(p.made.buildId))) { if (await ctx.db.get(buildId)) await ctx.db.delete(buildId); return p.made.buildId; }
    const now = Date.now();
    await ctx.db.patch(proposalId, { made: { buildId }, asked: { ...(p.asked ?? {}), contract: "done" }, updatedAt: now, history: [...p.history, { kind: "contract_drafted", at: now, by: by(me) }].slice(-60) });
    return buildId;
  },
});

/** "Start the contract" (D75): a Service Agreement draft in Docs with the client, project, line items and deposit
 *  from the proposal. Nothing is sent; asking twice opens the same draft. */
export const startContract = action({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }): Promise<Id<"wsBuilds">> => {
    const t = await ctx.runQuery(internal.proposals.contractTarget, { proposalId });
    if (t.existing) return t.existing;
    if (t.p.clientId && !t.p.contact && !t.clientSigner) throw new ConvexError(`Add a person to ${t.clientName ?? "the client"} first: they sign the contract.`);
    const who = t.p.contact ?? (t.p.clientId ? t.clientSigner! : { name: t.p.response?.name ?? "", email: t.p.response?.email ?? "", company: t.p.response?.company }); // Q100: whoever accepted (a client's own person for a client's proposal)
    const buildId = await newAgreementDraft(ctx, who.company || who.name);
    await fillAgreement(ctx, buildId, {
      company: who.company ?? "", signer: { name: who.name, email: who.email }, project: t.project, depositPercent: t.depositPct,
      lines: t.rows.map((r) => ({ description: r.description, qty: Number(r.qty) || 0, rateCents: cents(Number(r.rate) || 0) })),
    });
    return (await ctx.runMutation(internal.proposals.linkContract, { proposalId, buildId })) as Id<"wsBuilds">;
  },
});

// ---------- the client's page: /p/<token> (no account, D73) ----------

/** Nov 18 (Heston: "Yes", 09:42): an expiry stops every link except the one someone accepted on: their own emailed link
 *  (or a proposal's one link from before D149) keeps showing what they accepted. A copied link, which anyone can hold,
 *  stops with the rest. */
const acceptedHere = (f: NonNullable<Awaited<ReturnType<typeof resolve>>>) =>
  f.doc.status === "accepted" && ((f.via === "email" && f.r?.response?.kind === "accepted") || f.via === "legacy");
const expiredFor = (f: NonNullable<Awaited<ReturnType<typeof resolve>>>) => linkExpired(f.doc) && !acceptedHere(f);

export const page = query({
  args: { token: v.string(), at: v.optional(v.number()) /* Phase 6 review M2: the page's link window, so fresh file links come each 10 minutes */ },
  handler: async (ctx, { token }) => {
    const f = await resolve(ctx, "proposal", token);
    if (!f) return null;
    const p = f.doc as Doc<"proposals">;
    focusBusiness(ctx, p.businessId);
    const b = p.businessId ? await ctx.db.get(p.businessId) : null;
    const build = await ctx.db.get(p.buildId);
    const business = { name: b?.name ?? "", logoUrl: b?.logoFileId ? await ctx.storage.getUrl(b.logoFileId) : null, email: b?.replyTo ?? null };
    // Nov 18: an expired link shows only that it expired, with the business (no price, PDF, people or answer).
    if (expiredFor(f)) return { expired: true as const, number: p.number, title: build?.title ?? "Proposal", business };
    return {
      expired: false as const,
      number: p.number, title: build?.title ?? "Proposal", status: p.status as "sent" | "accepted" | "declined" | "void", for: forWho(f), via: f.via === "link" ? "link" as const : "email" as const,
      // Phase 6 (Heston, Nov 17): a withdrawn proposal shows its banner only, so its price and PDF aren't sent either
      totalCents: p.status === "void" ? 0 : p.totalCents ?? 0, depositCents: p.status === "void" ? 0 : p.depositCents ?? 0, depositPct: p.status === "void" ? 0 : p.depositPct ?? 0, sentAt: p.sentAt ?? p.createdAt, fromName: p.fromName ?? null,
      pdfUrl: p.status === "void" ? null : await fileLink(p.pdfId, `${p.number} ${build?.title ?? "Proposal"}.pdf`, Date.now(), acceptedHere(f) ? undefined : p.linkExpiresAt), answer: stateFor(f), // Phase 6 M1: a 10-20 minute link (review L3, Nov 18: never past the link's expiry); a withdrawn one shows only its banner
      business,
    };
  },
});

export const markViewed = mutation({ whenReadOnly: true,
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const f = await resolve(ctx, "proposal", token);
    if (!f || f.doc.status !== "sent" || expiredFor(f)) return null;
    focusBusiness(ctx, f.doc.businessId);
    await noteOpen(ctx, f);
    return null;
  },
});

/** Accept or decline, from the HTTP endpoint below (so the IP is known). */
export const respondInternal = internalMutation({
  args: { token: v.string(), kind: v.union(v.literal("accepted"), v.literal("declined")), name: v.string(), email: v.optional(v.string()), company: v.optional(v.string()), reason: v.optional(v.string()), ip: v.optional(v.string()), userAgent: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const f = await resolve(ctx, "proposal", a.token);
    if (!f) return { error: "This proposal isn't here." };
    if (expiredFor(f)) return { error: EXPIRED }; // Nov 18 (the accepter's own link answers "already accepted" instead)
    focusBusiness(ctx, f.doc.businessId);
    const r = await answer(ctx, "proposal", f, a, f.doc.status === "void" ? "This proposal was withdrawn." : null);
    if ("error" in r) return r;
    await ctx.scheduler.runAfter(0, internal.proposals.tellOwner, { proposalId: f.doc._id as Id<"proposals">, ...r.tell, company: r.tell.company ?? undefined, reason: r.tell.reason ?? undefined });
    return { ok: true, status: r.status };
  },
});

/** Emails 22 and 23 to the owner. */
export const tellOwner = internalAction({
  args: { proposalId: v.id("proposals"), key: v.string(), kind: v.union(v.literal("accepted"), v.literal("declined")), who: v.string(), company: v.optional(v.string()), reason: v.optional(v.string()), at: v.number() },
  handler: async (ctx, { proposalId, ...r }) => {
    const d = await ctx.runQuery(internal.proposals.mailData, { proposalId });
    if (!d) return;
    await deliverOnce(ctx, r.key, `proposal-${r.kind}`, d.owner, ownerProposalAnsweredMail(d.brand, {
      kind: r.kind, who: r.who, number: d.p.number, company: r.company || d.contact?.company || d.contact?.name || r.who, title: d.title, totalCents: d.p.totalCents ?? 0,
      at: when(r.at), reason: r.reason ?? null, link: `${SITE()}/proposals/${proposalId}`,
    }), d.brand.replyTo, d.p.businessId ?? null); // the proposal's business decides its owner's switches
  },
});

/** POST /p-respond { token, action: "accept" | "decline", name, reason }: CORS like the signing endpoints. */
export const respond = httpAction(async (ctx, req) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...corsHeaders(req) } });
  let b: { token?: unknown; action?: unknown; name?: unknown; email?: unknown; company?: unknown; reason?: unknown };
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  if (typeof b.token !== "string" || (b.action !== "accept" && b.action !== "decline")) return json({ error: "Bad request." }, 400);
  let r: { error?: string; ok?: boolean; status?: string };
  try {
    r = await ctx.runMutation(internal.proposals.respondInternal, {
      token: b.token, kind: b.action === "accept" ? "accepted" : "declined", name: typeof b.name === "string" ? b.name.slice(0, 200) : "",
      email: typeof b.email === "string" ? b.email.slice(0, 254) : undefined, company: typeof b.company === "string" ? b.company.slice(0, 200) : undefined,
      reason: typeof b.reason === "string" ? b.reason.slice(0, 1200) : undefined, ip: callerIp(req.headers), userAgent: req.headers.get("user-agent") ?? undefined,
    });
  } catch (e) { // D149 review M3: too many tries an hour
    return json({ error: e instanceof ConvexError ? String(e.data) : "Something went wrong. Try again." }, 429);
  }
  return json(r, "error" in r && r.error ? 409 : 200);
});

/** Owner Home: answered proposals still waiting on the owner (accepted: until the contract starts or "Not now";
 *  declined: until seen). */
export async function proposalNeeds(ctx: QueryCtx) {
  const out: Array<{ kind: "proposal"; at: number; proposalId: Id<"proposals">; number: string; company: string; title: string; what: "accepted" | "declined"; who: string }> = [];
  for (const p of await ctx.db.query("proposals").withIndex("by_updated").order("desc").take(200)) {
    if (!p.response) continue;
    if (p.response.kind === "accepted" && p.asked?.contract) continue;
    if (p.response.kind === "declined" && p.asked?.seen) continue;
    const build = await ctx.db.get(p.buildId);
    out.push({ kind: "proposal", at: p.response.at, proposalId: p._id, number: p.number, company: p.contact?.company || p.contact?.name || "", title: build?.title ?? "Proposal", what: p.response.kind, who: p.response.name });
  }
  return out;
}

// ---------- the questionnaire (D70, D82, D90): its editor, answering it, and finishing ----------

const questionnaireOf = (b: Doc<"businesses"> | null): Questionnaire => (b?.questionnaire as Questionnaire | undefined) ?? WRANGLER_QUESTIONNAIRE;

export const questionnaire = query({
  args: { picker: v.optional(v.boolean()) }, // the page that's answering it also needs who it can be for
  handler: async (ctx, { picker }) => {
    const { me, b } = await ownerBiz(ctx);
    // Dec 22: the page took this list from the quotes, which asks for Payments, so a teammate without it couldn't open it.
    const who = picker && (!me.team || me.team.perms.clients) ? await whoToPick(ctx) : null;
    return { questionnaire: questionnaireOf(b), custom: !!b.questionnaire, wrangler: WRANGLER_QUESTIONNAIRE, who };
  },
});
export const saveQuestionnaire = mutation({
  args: { questionnaire: v.any() },
  handler: async (ctx, a) => {
    const { b } = await ownerBiz(ctx);
    if (JSON.stringify(a.questionnaire ?? null).length > 60_000) throw new ConvexError("That questionnaire is too long.");
    let q: Questionnaire;
    try { q = cleanQuestionnaire(a.questionnaire); } catch (e) { throw new ConvexError((e as Error).message); }
    await ctx.db.patch(b._id, { questionnaire: q });
    return null;
  },
});
export const resetQuestionnaire = mutation({
  args: {},
  handler: async (ctx) => {
    const { b } = await ownerBiz(ctx);
    await ctx.db.patch(b._id, { questionnaire: undefined });
    return null;
  },
});

/** New proposal › Questionnaire: the proposal (and its number) is made now, so the answers save as you go. */
export const startQuestionnaire = mutation({
  args: { clientId: v.optional(v.id("clients")), dealId: v.optional(v.id("deals")) },
  handler: async (ctx, a) => {
    const { me, b } = await ownerBiz(ctx);
    return makeProposal(ctx, me, b, { ...a, questionnaire: true });
  },
});

const MAX_ANSWERS = 100_000;
const cleanLines = (x: unknown): PLine[] => (Array.isArray(x) ? x : []).slice(0, 40).map((l) => ({
  id: String(l?.id ?? newIdLite()).slice(0, 40), description: String(l?.description ?? "").trim().slice(0, 300), qty: Math.min(10_000, Math.max(0, Number(l?.qty) || 0)),
  unitCents: Math.max(-100_000_000, Math.min(100_000_000, Math.round(Number(l?.unitCents) || 0))),
  ...(typeof l?.suggestedCents === "number" ? { suggestedCents: Math.round(l.suggestedCents) } : {}), ...(l?.note ? { note: String(l.note).slice(0, 200) } : {}), ...(l?.auto ? { auto: String(l.auto).slice(0, 80) } : {}),
}));
/** Dec 22: whoever may read Settings › Pricing (crm.rates asks the same). A line's suggestion and its note are worked out
 *  from the rates, so anyone else gets the line with only its price, and can't change them by saving. */
const seesRates = (me: Me) => !me.team || (me.team.perms.clients && seesValue(me));
const bare = ({ suggestedCents: _s, note: _n, ...l }: PLine): PLine => l;
const linesKey = (x: PLine[]) => JSON.stringify(x.map((l) => [l.auto ?? l.id, l.description, l.qty, l.unitCents]));
const withoutRates = (a: Answers | undefined): Answers | null => (!a ? null : a.__lines ? { ...a, __lines: a.__lines.map(bare) } : a);
function keepRates(lines: PLine[], was: PLine[] | undefined): PLine[] {
  const key = (l: PLine) => l.auto ?? l.id, old = new Map((was ?? []).map((l) => [key(l), l]));
  return lines.map((l) => { const o = old.get(key(l)); return { ...bare(l), ...(o?.suggestedCents !== undefined ? { suggestedCents: o.suggestedCents } : {}), ...(o?.note ? { note: o.note } : {}) }; });
}
/** Someone at the company it's already for, or at the one its lead has since become: the lead it came from stays. */
async function sameLead(ctx: QueryCtx, p: Doc<"proposals">, clientId: Id<"clients"> | undefined) {
  if (!clientId || !p.dealId) return undefined;
  return clientId === p.clientId || (await ctx.db.get(p.dealId))?.clientId === clientId ? p.dealId : undefined;
}
const clientQuestion = (qn: Questionnaire) => qn.steps.flatMap((s) => s.questions).find((x) => x.bind === "client");
const newIdLite = () => Math.random().toString(36).slice(2, 10);

/** Answers save as they're typed (and "Save and finish later" keeps the step). Sent proposals don't change. */
export const saveAnswers = mutation({
  args: { proposalId: v.id("proposals"), answers: v.any(), step: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { me, b } = await ownerBiz(ctx);
    const p = await ctx.db.get(a.proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    if (!OPEN.has(p.status)) throw new ConvexError("This proposal has been sent; its answers can't change.");
    if (!a.answers || typeof a.answers !== "object" || Array.isArray(a.answers) || JSON.stringify(a.answers).length > MAX_ANSWERS) throw new ConvexError("Those answers are too long.");
    const was = (p.answers ?? {}) as Answers, lines = cleanLines((a.answers as Answers).__lines);
    const { __hand: hand, ...answers }: Answers = { ...keepOwn(a.answers as Answers, await ownFiles(ctx, p._id)), __lines: seesRates(me) ? lines : keepRates(lines, was.__lines) };
    // Dec 22: who it's for is picked with Clients and leads. Without it the answer stays as it was; an empty one can become
    // "No client yet". While it's first being filled in, a new pick goes on the proposal right away, so a teammate can finish
    // it for them (only what the proposal is on counts there, never the answer, which a Move leaves behind). Once it's been
    // finished, a new pick waits for the next finish, so the proposal and what it says never name two clients.
    const q = clientQuestion(questionnaireOf(b))?.id, c0 = (q ? was[q] : undefined) as ClientAnswer | undefined, c = (q ? answers[q] : undefined) as ClientAnswer | undefined;
    let on: { clientId?: Id<"clients">; dealId?: Id<"deals"> } | null = null;
    if (q && me.team && !me.team.perms.clients) { if (namesSomeone(c0) || c?.mode !== "none") { if (c0 === undefined) delete answers[q]; else answers[q] = c0; } }
    else if (p.filling && c && !(c.mode === "existing" && !c.clientId && !c.dealId) /* nobody picked yet */ && (c.mode !== c0?.mode || c.clientId !== c0?.clientId || c.dealId !== c0?.dealId)) {
      const cid = c.mode === "existing" && c.clientId ? ctx.db.normalizeId("clients", c.clientId) : null, did = c.mode === "existing" && c.dealId ? ctx.db.normalizeId("deals", c.dealId) : null;
      const clientId = cid && (await ctx.db.get(cid)) ? cid : undefined, dealId = did && (await ctx.db.get(did)) ? did : undefined;
      on = { clientId, dealId: dealId ?? (await sameLead(ctx, p, clientId)) };
    }
    const byHand = seesRates(me) ? hand !== false && was.__hand : was.__hand || linesKey(lines) !== linesKey(was.__lines ?? []);
    if (byHand && lines.length) answers.__hand = true;
    await ctx.db.patch(p._id, { answers, ...(on ?? {}), ...(a.step !== undefined ? { qStep: Math.max(0, Math.min(20, Math.round(a.step))) } : {}), updatedAt: Date.now() });
    return null;
  },
});

export const answerUploadUrl = mutation({ args: {}, handler: async (ctx) => { await ownerBiz(ctx); return ctx.storage.generateUploadUrl(); } });

/** A file for a questionnaire answer (logo, references): 25 MB a file and 20 files a proposal (D90). A refused file is
 *  deleted and the reason returned (a throw would roll the delete back). */
export const addAnswerFile = mutation({
  args: { proposalId: v.id("proposals"), storageId: v.id("_storage"), name: v.string() },
  handler: async (ctx, a): Promise<FileAnswer | { error: string }> => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(a.proposalId);
    if (!p) return { error: "That proposal isn't here." }; // nothing deleted: the caller may not own the file
    const meta = await ctx.db.system.get(a.storageId);
    if (!meta || !fresh(meta)) return { error: "The file didn't upload. Try again." };
    if (await ctx.db.query("proposalFiles").withIndex("by_storage", (q) => q.eq("storageId", a.storageId)).first()) return { error: "That file is already in use." };
    // 5e review (Nov 6): proposalFiles only sees this business's rows, so the claim is what stops another business's fresh upload.
    if (!(await claimUpload(ctx, a.storageId, p.businessId ?? null, "proposalFile")).fresh) return { error: "That file is already in use." };
    const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, p.businessId ?? null); return { error }; };
    if (!OPEN.has(p.status)) return refuse("This proposal can't take files now.");
    if (meta.size > MAX_FILE_BYTES) return refuse("That file is over 25 MB. Link to it instead (videos especially).");
    const had = await ctx.db.query("proposalFiles").withIndex("by_proposal", (q) => q.eq("proposalId", p._id)).collect();
    if (had.length >= MAX_FILES) return refuse(`Up to ${MAX_FILES} files a proposal. Link to the rest instead.`);
    const f = { fileId: a.storageId, name: a.name.trim().slice(0, 160) || "File", size: meta.size, type: meta.contentType ?? "" };
    await ctx.db.insert("proposalFiles", { proposalId: p._id, storageId: a.storageId, name: f.name, size: f.size, type: f.type, createdAt: Date.now() });
    return f;
  },
});
const filesIn = (a: Answers | undefined): FileAnswer[] => Object.values(a ?? {}).flatMap((x) => (Array.isArray(x) ? x.filter((f) => f && typeof f === "object" && "fileId" in f) as FileAnswer[] : []));
/** Review fix: only files uploaded for this proposal count; a file id typed into the answers by hand is dropped. */
async function ownFiles(ctx: QueryCtx, proposalId: Id<"proposals">) {
  return new Set((await ctx.db.query("proposalFiles").withIndex("by_proposal", (q) => q.eq("proposalId", proposalId)).collect()).map((f) => f.storageId as string));
}
function keepOwn(a: Answers, own: Set<string>): Answers {
  const out: Answers = {};
  for (const [k, x] of Object.entries(a)) out[k] = Array.isArray(x) ? x.filter((f) => !(f && typeof f === "object" && "fileId" in f) || own.has(String((f as FileAnswer).fileId))) : x;
  return out;
}
export const fileUrls = query({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    const out: Record<string, string | null> = {};
    if (!p) return out;
    const own = await ownFiles(ctx, p._id);
    for (const f of filesIn(p.answers as Answers | undefined)) if (own.has(f.fileId)) out[f.fileId] = await ctx.storage.getUrl(f.fileId as Id<"_storage">);
    return out;
  },
});

/** The client the answers name: an existing company or lead, or a new one saved as the owner chose in step 1
 *  (a new lead card, or a new company with its person). Dec 22: making one, or picking one the proposal isn't already for,
 *  needs the Clients switch; with Docs alone a proposal can be for "No client yet", or for whoever it's already on. */
async function resolveClient(ctx: MutationCtx, me: Me, c: ClientAnswer | undefined, title: string, p: Doc<"proposals">): Promise<{ clientId?: Id<"clients">; dealId?: Id<"deals">; name: string; email: string; company: string }> {
  if (!c) throw new ConvexError("Answer Client first: who it's for.");
  if (c.mode === "none") return { name: "", email: "", company: "" }; // D149: no client yet; who it goes to is picked in the Send dialog
  const picks = !me.team || me.team.perms.clients;
  const email = (c.email ?? "").trim().toLowerCase();
  if (!picks && !(email && (c.name ?? "").trim())) throw new ConvexError("The client isn't filled in. Someone with Clients and leads has to do that first.");
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email) || email.length > 254) throw new ConvexError("Add the client's email (step 1).");
  if (!(c.name ?? "").trim()) throw new ConvexError("Add the client's name (step 1).");
  const out = { name: c.name.trim().slice(0, 120), email, company: (c.company ?? "").trim().slice(0, 120) };
  if (c.mode === "existing") {
    const clientId = c.clientId ? ctx.db.normalizeId("clients", c.clientId) : null;
    const dealId = c.dealId ? ctx.db.normalizeId("deals", c.dealId) : null;
    if (clientId && !(await ctx.db.get(clientId))) throw new ConvexError("That company isn't here.");
    if (dealId && !(await ctx.db.get(dealId))) throw new ConvexError("That lead isn't here.");
    if (!picks && ((clientId && clientId !== p.clientId) || (dealId && dealId !== p.dealId))) throw new ConvexError("Not allowed. Someone with Clients and leads has to pick who it's for.");
    return { ...out, ...(clientId ? { clientId } : {}), ...(dealId ? { dealId } : {}) };
  }
  if (!picks) throw new ConvexError("Not allowed. This adds a new client or lead, so someone with Clients and leads has to finish it.");
  const now = Date.now();
  if (c.saveAs === "company") {
    if (!out.company) throw new ConvexError("Add the company name (step 1).");
    // Review N1: never a second company with a name another one has (several parts of the site pick a company by name).
    if ((await ctx.db.query("clients").collect()).some((x) => nameKey(x.name) === nameKey(out.company!))) throw new ConvexError(`There's already a client called ${out.company}. Pick them from Clients instead.`);
    const clientId = await ctx.db.insert("clients", { name: out.company, createdAt: now });
    await ctx.db.insert("clientPeople", { clientId, email, name: out.name, role: "signer", createdAt: now });
    return { ...out, clientId };
  }
  const dealId = await ctx.db.insert("deals", {
    title: (title || out.company || out.name).slice(0, 160), contactEmail: email, stage: "lead", source: "hand",
    lead: { name: out.name, email, ...(out.company ? { company: out.company } : {}), ...(c.phone?.trim() ? { phone: c.phone.trim().slice(0, 40) } : {}), fields: c.website?.trim() ? [{ label: "Website", value: c.website.trim().slice(0, 200) }] : [], at: now },
    history: [{ kind: "created", at: now, by: by(me), detail: "from the proposal questionnaire" }], createdAt: now, updatedAt: now,
  });
  return { ...out, dealId };
}

/** The brand answers go into the company's brand kit (D71), added to what's there; a lead keeps them on the proposal. */
async function fillKit(ctx: MutationCtx, clientId: Id<"clients">, qn: Questionnaire, a: Answers, own: Set<string>) {
  const c = await ctx.db.get(clientId);
  if (!c) return;
  const had: Kit = { ...EMPTY_KIT, ...((c.brandKit as Partial<Kit> | undefined) ?? {}) };
  const kit: Kit = { ...had, colors: [...had.colors], links: [...had.links], tone: [...had.tone], files: [...had.files] }; // its own lists: adding to EMPTY_KIT's would put them in every empty kit
  const colors = (bound(qn, a, "brand.colors") as string[] | undefined) ?? [];
  for (const hex of colors) if (/^#[0-9a-f]{6}$/i.test(hex) && !kit.colors.some((x) => x.hex.toLowerCase() === hex.toLowerCase())) kit.colors.push({ hex: hex.toUpperCase() });
  const font = (b: string) => { const f = bound(qn, a, b); return typeof f === "string" && f.trim() && f !== "Not sure" ? f.trim().slice(0, 80) : undefined; };
  kit.fonts = { ...kit.fonts, ...(font("brand.heading") ? { heading: font("brand.heading") } : {}), ...(font("brand.body") ? { body: font("brand.body") } : {}) };
  const links = (bound(qn, a, "brand.links") as string[] | string | undefined) ?? [];
  for (const u of (Array.isArray(links) ? links : [links]).map((x) => String(x).trim()).filter((x) => /^https?:\/\//i.test(x))) if (!kit.links.some((l) => l.url === u)) kit.links.push({ url: u.slice(0, 500), label: linkLabel(u) });
  for (const w of ((bound(qn, a, "brand.tone") as string[] | undefined) ?? [])) if (w && !kit.tone.includes(w)) kit.tone.push(String(w).slice(0, 40));
  const logo = ((bound(qn, a, "brand.logo") as FileAnswer[] | undefined) ?? []).filter((f) => own.has(f.fileId));
  const now = Date.now();
  logo.forEach((f, i) => {
    if (i === 0 && !kit.logoFileId && /image\//.test(f.type)) kit.logoFileId = f.fileId as Id<"_storage">;
    else if (!kit.files.some((x) => x.fileId === f.fileId) && kit.files.length < MAX_FILES) kit.files.push({ fileId: f.fileId as Id<"_storage">, name: f.name, size: f.size, type: f.type, addedAt: now, source: "questionnaire" });
  });
  kit.colors = kit.colors.slice(0, 24); kit.links = kit.links.slice(0, 40); kit.tone = kit.tone.slice(0, 30);
  await ctx.db.patch(clientId, { brandKit: kit });
}

/** Review's choice: "Draft with Claude" (waits for Claude through the connector) or "Fill in myself" (the answers in a
 *  plain outline). Either way the builder gets the outline, the client, title and project; nothing is sent. */
export const finish = mutation({
  args: { proposalId: v.id("proposals"), how: v.union(v.literal("claude"), v.literal("self")) },
  handler: async (ctx, a) => {
    const { me, b } = await ownerBiz(ctx);
    const p = await ctx.db.get(a.proposalId);
    const build = p ? await ctx.db.get(p.buildId) : null;
    if (!p || !build) throw new ConvexError("That proposal isn't here.");
    if (!OPEN.has(p.status)) throw new ConvexError("This proposal has been sent.");
    const qn = questionnaireOf(b);
    const ans = (p.answers ?? {}) as Answers;
    for (const s of qn.steps) for (const qq of s.questions) {
      const v0 = ans[qq.id];
      if (qq.bind === "pricing.level" && !seesRates(me)) continue; // the levels come with the rates: not theirs to pick
      if (qq.required && (v0 === undefined || v0 === null || v0 === "" || (Array.isArray(v0) && !v0.length))) throw new ConvexError(`Answer "${qq.label}" (${s.title}).`);
    }
    const title = String(bound(qn, ans, "project.title") ?? "").trim().slice(0, 120);
    let cAns = bound(qn, ans, "client") as ClientAnswer | undefined;
    // Review fix: finishing again (Edit answers) reuses the lead or company the first finish made.
    if (cAns?.mode === "new" && (p.dealId || p.clientId)) cAns = { ...cAns, mode: "existing", ...(p.clientId ? { clientId: p.clientId } : {}), ...(p.dealId ? { dealId: p.dealId } : {}) };
    const who = await resolveClient(ctx, me, cAns, title, p);
    const clientQ = clientQuestion(qn);
    const newAnswers = clientQ && cAns && cAns.mode !== "none" ? { ...ans, [clientQ.id]: { ...cAns, mode: "existing", ...(who.clientId ? { clientId: who.clientId } : {}), ...(who.dealId ? { dealId: who.dealId } : {}) } } : ans;
    // A different client or lead replaces both; "No client yet" leaves what the proposal is on (a Move may have put it there).
    const moved = !!(who.clientId || who.dealId);
    const clientId = who.clientId ?? (!moved || who.dealId === p.dealId ? p.clientId : undefined), dealId = who.dealId ?? (moved ? await sameLead(ctx, p, who.clientId) : p.dealId);
    // Without the Clients switch the brand answers stay on the proposal, as they do for a lead.
    if (clientId && (!me.team || me.team.perms.clients)) await fillKit(ctx, clientId, qn, ans, await ownFiles(ctx, p._id));
    const f = build.fields as Fields;
    const fields: Fields = { ...f, project: title || f.project, client: { ...f.client, name: who.name, email: who.email, company: who.company } };
    const fresh = !!p.filling || p.status === "waiting"; // never overwrite a page Claude or the owner already wrote
    await ctx.db.patch(build._id, { title: title || build.title, fields, ...(fresh ? { blocks: outlineFromAnswers(qn, ans) } : {}), updatedAt: Date.now() });
    const now = Date.now();
    await ctx.db.patch(p._id, {
      filling: false, answers: newAnswers, status: a.how === "claude" ? "waiting" : p.status === "waiting" ? "draft" : p.status, clientId, dealId, updatedAt: now,
      history: [...p.history, { kind: a.how === "claude" ? "asked_claude" : "filled_in", at: now, by: by(me) }].slice(-60),
    });
    return null;
  },
});

/** "Fill in myself instead" on the waiting page: the outline is already in the builder. */
export const fillInstead = mutation({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    if (p.status === "waiting") await ctx.db.patch(proposalId, { status: "draft", updatedAt: Date.now() });
    return null;
  },
});
export const dismissDrafted = mutation({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(proposalId);
    if (p?.drafted) await ctx.db.patch(proposalId, { drafted: undefined });
    return null;
  },
});

/** "Make a pitch deck" (D72): which brand kit and the owner's note, kept for Claude to read through the connector. */
export const setDeck = mutation({
  args: { proposalId: v.id("proposals"), kit: v.union(v.literal("business"), v.literal("client")), note: v.optional(v.string()), asked: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    await ownerBiz(ctx);
    const p = await ctx.db.get(a.proposalId);
    if (!p) throw new ConvexError("That proposal isn't here.");
    const note = a.note !== undefined ? a.note.trim().slice(0, 1000) : p.deck?.note;
    await ctx.db.patch(p._id, { deck: { kit: a.kit, ...(note ? { note } : {}), ...(a.asked ? { askedAt: Date.now() } : p.deck?.askedAt ? { askedAt: p.deck.askedAt } : {}) } });
    return null;
  },
});

// ---------- the proposal tools (D89; on the Wrangler Portal connector since Phase 8f): Claude reads the answers, writes the draft, makes the deck ----------

export const connectorFind = internalQuery({
  args: { ref: v.string() },
  handler: async (ctx, { ref }): Promise<{ ok: true; proposalId: Id<"proposals"> } | { ok: false; error: string }> => {
    const r = ref.trim();
    if (!r) return { ok: false, error: "Pass the proposal: its number (e.g. WRNGLR-P-0007), its proposal_id, or words from its title." };
    const id = ctx.db.normalizeId("proposals", r);
    if (id && (await ctx.db.get(id))) return { ok: true, proposalId: id };
    const rows = await ctx.db.query("proposals").withIndex("by_updated").order("desc").take(300);
    const byNum = rows.find((p) => p.number.toLowerCase() === r.toLowerCase());
    if (byNum) return { ok: true, proposalId: byNum._id };
    const words = r.toLowerCase().split(/\s+/);
    const hits = [];
    for (const p of rows) { const b = await ctx.db.get(p.buildId); if (b && words.every((w) => b.title.toLowerCase().includes(w))) hits.push(p); }
    if (hits.length === 1) return { ok: true, proposalId: hits[0]._id };
    return { ok: false, error: hits.length ? `${hits.length} proposals match "${r}"; pass its number.` : `No proposal matches "${r}". list_proposals shows them.` };
  },
});

export const connectorList = internalQuery({
  args: { status: v.optional(v.string()) },
  handler: async (ctx, { status }) => {
    const out = [];
    for (const p of await ctx.db.query("proposals").withIndex("by_updated").order("desc").take(100)) {
      if (status && status !== "all" && p.status !== status) continue;
      const b = await ctx.db.get(p.buildId);
      const c = p.contact ?? { name: (b?.fields as Fields)?.client?.name ?? "", company: (b?.fields as Fields)?.client?.company ?? "" };
      out.push({ proposal: p.number, proposal_id: p._id, title: b?.title ?? "", status: p.filling ? "questionnaire" : p.status, client: [c.company, c.name].filter(Boolean).join(" · ") || null, link: `${SITE()}/proposals/${p._id}`, updated: new Date(p.updatedAt).toISOString() });
    }
    return out;
  },
});

async function kitOut(ctx: QueryCtx, row: { name: string; brandKit?: unknown; logoFileId?: Id<"_storage">; accent?: string; background?: string } | null) {
  if (!row) return null;
  const k: Kit = { ...EMPTY_KIT, ...((row.brandKit as Partial<Kit> | undefined) ?? {}) };
  const url = async (id?: Id<"_storage">, name = "file") => fileLink(id, name); // Phase 6 M1: the connector gets 10-20 minute links
  return {
    name: row.name, logo_url: (await url(k.logoFileId)) ?? (await url(row.logoFileId)), colors: [...[row.accent, row.background].filter(Boolean).map((hex) => ({ hex: hex! })), ...k.colors],
    fonts: k.fonts, links: k.links, tone_words: k.tone, files: await Promise.all(k.files.map(async (f) => ({ name: f.name, type: f.type, url: await url(f.fileId, f.name) }))),
  };
}

/** Everything Claude needs for the draft and the deck. */
export const connectorGet = internalQuery({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const p = await ctx.db.get(proposalId);
    const build = p ? await ctx.db.get(p.buildId) : null;
    if (!p || !build) return null;
    const biz = p.businessId ? await ctx.db.get(p.businessId) : null;
    const qn = questionnaireOf(biz);
    const ans = (p.answers ?? {}) as Answers;
    const client = p.clientId ? await ctx.db.get(p.clientId) : null;
    const d = docOf(build);
    const t = totals(d.page);
    const brandAnswers = { colors: bound(qn, ans, "brand.colors") ?? [], fonts: { heading: bound(qn, ans, "brand.heading") ?? null, body: bound(qn, ans, "brand.body") ?? null }, links: bound(qn, ans, "brand.links") ?? [], tone_words: bound(qn, ans, "brand.tone") ?? [] };
    const files = [];
    const own = await ownFiles(ctx, p._id);
    for (const f of filesIn(ans)) if (own.has(f.fileId)) files.push({ name: f.name, type: f.type, url: await fileLink(f.fileId, f.name) });
    return {
      number: p.number, status: p.status, filling: !!p.filling, title: build.title, link: `${SITE()}/proposals/${p._id}`,
      client: { name: d.fields.client.name, email: d.fields.client.email, company: d.fields.client.company }, project: d.fields.project,
      business: { name: d.fields.business.name, contact: d.fields.business.contact },
      answers: answerList(qn, ans), lines: (ans.__lines ?? []).map((l) => ({ description: l.description, qty: l.qty, rate: l.unitCents / 100, ...(l.suggestedCents !== undefined && l.suggestedCents !== l.unitCents ? { suggested_rate: l.suggestedCents / 100, overridden: true } : {}) })),
      investment: { total: t.total, deposit_percent: t.depositPct, deposit: t.deposit }, markdown: pageToMarkdown(d.page),
      deck: { kit: p.deck?.kit ?? (client ? "client" : "business"), note: p.deck?.note ?? null },
      kits: { business: await kitOut(ctx, biz), client: client ? await kitOut(ctx, client) : null, from_answers: { ...brandAnswers, files } },
    };
  },
});

/** write_proposal_draft: Claude's page replaces the outline; the owner sees "Drafted by Claude: review before sending". */
export const connectorWrite = internalMutation({
  args: { proposalId: v.id("proposals"), page: v.any(), title: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const p = await ctx.db.get(a.proposalId);
    const build = p ? await ctx.db.get(p.buildId) : null;
    if (!p || !build) throw new ConvexError("That proposal isn't here.");
    if (!OPEN.has(p.status)) throw new ConvexError(`Proposal ${p.number} has been sent, so it can't change.`);
    if (p.filling) throw new ConvexError(`The owner hasn't finished the questionnaire for ${p.number} yet.`);
    // Review fix: a draft Heston is writing himself isn't replaced under him (his open builder would save over it).
    if (p.status === "draft") throw new ConvexError(`The owner is writing ${p.number} themselves in the builder. Ask them to press Draft with Claude first, or tell them what to change.`);
    const page = pageOf(a.page);
    if (nodesOf(page, "signatures").length) throw new ConvexError("Proposals aren't signed: leave out the signature block.");
    if (JSON.stringify(page).length > 400_000) throw new ConvexError("That's too much content for one proposal.");
    const now = Date.now();
    await ctx.db.patch(build._id, { blocks: page, ...(a.title?.trim() ? { title: a.title.trim().slice(0, 120) } : {}), updatedAt: now });
    await ctx.db.patch(p._id, { status: "ready", drafted: "claude", updatedAt: now, history: [...p.history, { kind: "drafted", at: now, by: "Claude" }].slice(-60) });
    return null;
  },
});

/** The company page's "Proposals and quotes" card (718:7002): both, newest first. */
export const forCompany = query({
  args: { clientId: v.id("clients") },
  handler: async (ctx, { clientId }) => {
    const { me } = await ownerBiz(ctx);
    if (!(await ctx.db.get(clientId))) return [];
    const value = seesValue(me), quotes = !me.team || me.team.perms.payments; // M5; quotes are Payments' (5e review)
    const out: Array<{ kind: "proposal" | "quote"; _id: string; title: string; number: string; status: string; totalCents: number | null; at: number; sentAt: number | null; response: { kind: string; name: string; at: number } | null; validUntil: string | null }> = [];
    for (const p of await ctx.db.query("proposals").withIndex("by_client", (q) => q.eq("clientId", clientId)).collect()) {
      const b = await ctx.db.get(p.buildId);
      out.push({ kind: "proposal", _id: p._id, title: b?.title ?? "Proposal", number: p.number, status: p.status, totalCents: value ? money(p, b).totalCents : null, at: p.updatedAt, sentAt: p.sentAt ?? null, response: p.response ? { kind: p.response.kind, name: p.response.name, at: p.response.at } : null, validUntil: null });
    }
    if (quotes) for (const q of await ctx.db.query("quotes").withIndex("by_client", (x) => x.eq("clientId", clientId)).collect()) {
      out.push({ kind: "quote", _id: q._id, title: q.title, number: q.number, status: q.status, totalCents: value ? q.totalCents : null, at: q.updatedAt, sentAt: q.sentAt ?? null, response: q.response ? { kind: q.response.kind, name: q.response.name, at: q.response.at } : null, validUntil: q.validUntil });
    }
    return out.sort((a, b) => b.at - a.at).slice(0, 20);
  },
});
