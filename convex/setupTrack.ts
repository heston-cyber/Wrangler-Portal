// The setup tracker (Heston, Dec 23: "Approve it all"; plan "WP setup tracker", Figma "SU2 · Setup tracker"). One list of
// setup steps per person and business, the same on the website and in the Mac app: the tracker at the top right counts it,
// and the walk-through after sign-in opens the first step that isn't done.
//
// A step is done when the thing itself is there (Stripe connected, a rate saved, a W-9 on file), read from the business's
// own records each time, so doing it anywhere in WP ticks it. Only what can't be read is kept: a skipped step, the
// moment it was all done (then the tracker is gone for good, whatever steps are added later), and the Mac's own two steps.
//
// Who may call: the signed-in person, about their own steps, in the business they're in (a vendor may name another they
// work for, checked by asVendor). Never another person's. A share or signing link's visitor has none.
import { v, ConvexError } from "convex/values";
import { getAuthSessionId } from "@convex-dev/auth/server";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { viewerOf } from "./lib/access";
import { ratesOf } from "./crm";
import { connectionsOf } from "./setup";
import { mine as clientMine, wasHere } from "./clientOnboard";
import { me as vendorMe } from "./vendorOnboard";
import { familyOf } from "./lib/sessionLock";
import { appsOf, macSetupOf, noteMacSetup } from "./lib/myApps";
import { mayDownload } from "./macDownload";

type Ctx = QueryCtx | MutationCtx;
/** `to`: where the tracker's link goes. `page`: the walk-through's page for it (none: only the tracker shows it). */
type Step = { key: string; title: string; sub?: string; done: boolean; skipped: boolean; canSkip: boolean; to: string; page: string | null };
type Raw = Omit<Step, "skipped" | "canSkip"> & { must?: boolean; skipped?: boolean };
type Track = { businessId: Id<"businesses">; userId: Id<"users">; as: string; row: Doc<"setupTracks"> | null; steps: Step[] };
const bizArg = { businessId: v.optional(v.id("businesses")) };
const EMAIL: Raw = { key: "email", title: "Confirm your email", done: true, to: "/settings", page: null }; // the sign-up code proved it

async function ownerSteps(ctx: Ctx, b: Doc<"businesses">): Promise<Raw[]> {
  const c = await connectionsOf(ctx, b), r = await ratesOf(ctx, b), s = b.setup;
  const rates = !!r.defaults && (r.defaults.hourlyCents > 0 || r.defaults.dailyCents > 0) || r.kinds.some((k) => (k.clientCents ?? 0) > 0);
  return [
    EMAIL,
    { key: "business", title: "Add your business and logo", sub: "Clients see it on every page", done: !!s?.business || !!b.logoFileId || !!b.logoLightFileId, must: true, to: "/setup?step=2", page: "/setup?step=2" },
    { key: "emails", title: "Set how your emails look", sub: "The name and address they come from", done: !!s?.email || !!b.emailFromName || !!b.replyTo, to: "/setup?step=3", page: "/setup?step=3" },
    { key: "rates", title: "Set your rates", sub: "Quotes and proposals start from these", done: rates, to: "/setup?step=4", page: "/setup?step=4" },
    { key: "stripe", title: "Connect Stripe", sub: "Send invoices and get paid", done: c.stripe, to: "/settings/payments", page: "/setup?step=5" },
    { key: "calendar", title: "Connect Google Calendar", sub: "Put shoots on your calendar", done: c.calendar, to: "/settings/calendar", page: "/setup?step=5" },
    { key: "dropbox", title: "Connect Dropbox", sub: "Final files, uploads and file requests", done: c.dropbox, to: "/settings/dropbox", page: "/setup?step=5" },
    { key: "claude", title: "Connect Claude", sub: "Draft proposals and notes from Claude", done: c.claude, to: "/settings/connectors", page: "/setup?step=5" },
    { key: "client", title: "Invite your first client", sub: "They get a welcome email in your look", done: !!s?.client || !!(await ctx.db.query("clients").first()), to: "/setup?step=6", page: "/setup?step=6" },
  ];
}

/** WP's own apps. The Mac's steps only for someone who may have it (or already does); the iPhone's once it's open to them. */
async function appSteps(ctx: Ctx, who: { userId: Id<"users">; email: string }, o: { alerts: boolean; to: string; page: string | null }): Promise<Raw[]> {
  const { mac, iphone } = await appsOf(ctx, { _id: who.userId, email: who.email });
  const set = await macSetupOf(ctx, who.userId);
  const hasMac = !!mac.openedAt || (await mayDownload(ctx, who.email)) === "yes";
  return [
    ...(hasMac ? [
      { key: "mac", title: "Get WP for Mac", sub: "The same WP, in its own window", done: !!mac.downloadedAt || !!mac.openedAt, to: o.to, page: o.page },
      ...(o.alerts ? [{ key: "macAlerts", title: "Turn on alerts on your Mac", sub: "Done in the Mac app", done: set.alerts, to: o.to, page: o.page }] : []),
      { key: "macLogin", title: "Open WP when your Mac starts", sub: "Done in the Mac app", done: set.login, to: o.to, page: o.page },
    ] : []),
    ...(iphone.url ? [{ key: "iphone", title: "Get WP for iPhone", sub: "WP in your pocket", done: !!iphone.openedAt, to: o.to, page: o.page }] : []),
  ];
}

/** `as`: what they are there, since a finished client's list says nothing about their W-9 once they're a vendor too. */
const rowOf = async (ctx: Ctx, userId: Id<"users">, businessId: Id<"businesses">, as: string) =>
  await ctx.db.query("setupTracks").withIndex("by_user", (q) => q.eq("userId", userId).eq("businessId", businessId).eq("as", as)).first();

/** The caller's own steps, or null: nobody, a demo copy, or a person from before setup existed (D114). Once they've
 *  finished, nothing more is read. */
async function trackOf(ctx: Ctx, asked: Id<"businesses"> | undefined): Promise<Track | null> {
  const who = await viewerOf(ctx);
  if (who.kind === "nobody" || !who.businessId) return null;
  let businessId = who.businessId, as: string = who.kind, raw: Raw[];
  const finished = (row: Doc<"setupTracks"> | null): Track | null => (row?.finishedAt ? { businessId, userId: who.userId, as, row, steps: [] } : null);
  let row: Doc<"setupTracks"> | null;
  if (who.kind === "vendor") {
    const m = await vendorMe(ctx, asked).catch((e) => { if (e instanceof ConvexError) return null; throw e; }); // not (any more) that business's vendor
    if (!m || m.vendor.inviteExpiresAt === undefined || // from before setup, in this business (D114)
       (await ctx.db.get(m.biz))?.demo) return null;
    businessId = m.biz; as = m.vendor._id; row = await rowOf(ctx, who.userId, businessId, as);
    const over = finished(row); if (over) return over;
    const x = m.vendor, o = x.onboard, full = m.kind === "full";
    raw = [
      ...(full ? [EMAIL, { key: "profile", title: "Fill in your profile", sub: "Roles, rate, gear and portfolio", done: !!o?.profile, to: "/welcome?step=0", page: "/welcome?step=0" }] : []),
      { key: "w9", title: "Add your W-9", sub: "Needed before your first payment", done: !!x.w9, must: true, to: `/welcome?step=${full ? 1 : 0}`, page: `/welcome?step=${full ? 1 : 0}` },
      { key: "pay", title: "Say how you like to be paid", sub: "The method and a note", done: !!x.payMethod, must: true, to: `/welcome?step=${full ? 2 : 1}`, page: `/welcome?step=${full ? 2 : 1}` },
      ...(full ? [{ key: "tour", title: "Take the tour", sub: "A minute around your portal", done: !!o?.tour, skipped: !!o?.tourSkipped, to: "/?tour=1", page: "/?tour=1" }] : []),
      ...await appSteps(ctx, who, { alerts: false, to: "/settings", page: null }),
    ];
  } else {
    if (asked && asked !== businessId) return null;
    const b = await ctx.db.get(businessId);
    if (!b || b.demo) return null;
    row = await rowOf(ctx, who.userId, businessId, as);
    const over = finished(row); if (over) return over;
    if (who.kind === "client") {
      const m = await clientMine(ctx);
      if (!m || await wasHere(ctx, m.v.email.toLowerCase())) return null;
      const o = m.p.onboard;
      raw = [
        EMAIL,
        { key: "about", title: "Tell us about you", sub: "Your name, title and phone", done: !!o?.about, to: "/welcome?step=2", page: "/welcome?step=2" },
        { key: "company", title: "Check your company details", sub: "Billing details and your brand", done: !!o?.company, to: "/welcome?step=3", page: "/welcome?step=3" },
        { key: "prefs", title: "Choose your emails", sub: "And who else has access", done: !!o?.prefs, to: "/welcome?step=4", page: "/welcome?step=4" },
        { key: "tour", title: "Take the tour", sub: "A minute around your portal", done: !!o?.tour, skipped: !!o?.tourSkipped, to: "/?tour=1", page: "/?tour=1" },
        ...await appSteps(ctx, who, { alerts: true, to: "/settings", page: null }),
      ];
    } else {
      const apps = await appSteps(ctx, who, { alerts: true, to: who.kind === "team" ? "/settings/account" : "/settings/downloads", page: "/setup?step=7" });
      if (who.kind === "team" && !apps.length) return null; // nothing for them to set up (yet)
      raw = [...(who.kind === "owner" ? await ownerSteps(ctx, b) : [EMAIL]), ...apps];
    }
  }
  const skipped = new Set(row?.skipped ?? []);
  return {
    businessId, userId: who.userId, as, row,
    steps: raw.map(({ must, skipped: s, ...x }) => ({ ...x, canSkip: !must && !x.done, skipped: !x.done && !must && (!!s || skipped.has(x.key)) })),
  };
}
const over = (s: Step) => s.done || s.skipped;
/** This sign-in: an app and the pages it opens are one. */
async function signIn(ctx: Ctx) { const s = await getAuthSessionId(ctx); return s ? (await familyOf(ctx, s)).root : null; }
const WALKS = 10; // someone on more devices than this may be walked through twice on one

/** The tracker's list, or null when there's nothing (left) to show. `walk`: the page to open after this sign-in, once.
 *  `seen`: they've had the tracker before, so its last step gets a moment ("All set up"); someone who was already set up
 *  when it arrived sees nothing. */
export const progress = query({
  args: bizArg,
  handler: async (ctx, { businessId }) => {
    const t = await trackOf(ctx, businessId);
    if (!t || t.row?.finishedAt) return null;
    const session = await signIn(ctx), left = t.steps.filter((s) => !over(s));
    return {
      businessId: t.businessId, seen: !!t.row, total: t.steps.length, done: t.steps.length - left.length,
      steps: t.steps.map(({ page: _, ...s }) => s),
      walk: session && !t.row?.walked?.includes(session) ? left.find((s) => s.page)?.page ?? null : null,
    };
  },
});

async function signedIn(ctx: Ctx) {
  const who = await viewerOf(ctx);
  if (who.kind === "nobody") throw new ConvexError("Not allowed.");
  return who;
}
async function mustTrack(ctx: MutationCtx, businessId: Id<"businesses"> | undefined): Promise<Track> {
  const t = await trackOf(ctx, businessId);
  if (!t) throw new ConvexError("Not allowed.");
  return t;
}
async function save(ctx: MutationCtx, t: Track, set: Partial<Pick<Doc<"setupTracks">, "skipped" | "finishedAt" | "walked">>) {
  if (t.row) await ctx.db.patch(t.row._id, set);
  else await ctx.db.insert("setupTracks", { businessId: t.businessId, userId: t.userId, as: t.as, skipped: [], ...set });
}

/** Skip: an optional step counts as finished. It can still be done later. */
export const skip = mutation({ whenReadOnly: true,
  args: { ...bizArg, key: v.string() },
  handler: async (ctx, { businessId, key }): Promise<null> => {
    const t = await mustTrack(ctx, businessId), s = t.steps.find((x) => x.key === key);
    if (t.row?.finishedAt || !s || over(s)) return null; // done meanwhile, or not one of theirs
    if (!s.canSkip) throw new ConvexError("This step can't be skipped.");
    await save(ctx, t, { skipped: [...(t.row?.skipped ?? []), key] });
    return null;
  },
});

/** The walk-through opened by itself, or they landed on another page: not again until the next sign-in. */
export const walked = mutation({ whenReadOnly: true,
  args: bizArg,
  handler: async (ctx, { businessId }): Promise<null> => {
    await signedIn(ctx);
    const t = await trackOf(ctx, businessId), session = await signIn(ctx), had = t?.row?.walked ?? [];
    if (t && session && !t.row?.finishedAt && !had.includes(session)) await save(ctx, t, { walked: [...had, session].slice(-WALKS) });
    return null;
  },
});

/** Every step is done or skipped: the tracker goes away for good. Checked here, not taken from the page. */
export const finish = mutation({ whenReadOnly: true,
  args: bizArg,
  handler: async (ctx, { businessId }): Promise<null> => {
    await signedIn(ctx);
    const t = await trackOf(ctx, businessId);
    if (t && !t.row?.finishedAt && t.steps.every(over)) await save(ctx, t, { finishedAt: Date.now() });
    return null;
  },
});

/** The Mac app: alerts are on, or WP opens at login. The person's own, in every business. */
export const macDone = mutation({ whenReadOnly: true,
  args: { step: v.union(v.literal("alerts"), v.literal("login")) },
  handler: async (ctx, { step }): Promise<null> => {
    await noteMacSetup(ctx, (await signedIn(ctx)).userId, step);
    return null;
  },
});
