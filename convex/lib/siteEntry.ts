// C-197: what an action the connector may run looks like, and the short ways of writing one down. The actions themselves are
// in siteActions.ts (the site as it was) and siteMore.ts (the rest of it).
import type { QueryCtx } from "../_generated/server";

export type Mode = "read" | "change" | "ask" | "delete" | "owner";
export type Area = "calendar" | "messages" | "notes" | "meetings" | "marketing" | "budget" | "looks" | "docs" | "projects" | "production" | "crew" | "work" | "creative" | "delivery" | "money" | "sales" | "clients" | "settings" | "home";
/** A registered Convex function, as the runtime keeps it. */
export type SiteFn = { _handler: (ctx: unknown, args: unknown) => Promise<unknown>; exportArgs: () => string; isQuery?: boolean; isMutation?: boolean; isAction?: boolean };
export type Args = Record<string, unknown>;
export type Entry = {
  mode: Mode; area: Area; does: string; fn: SiteFn;
  /** owner: the page on the site where Heston does it. */
  at?: string;
  /** When these arguments, or the record as it is now, make it something only Heston does (the reason). */
  ownerWhen?: (ctx: QueryCtx, a: Args) => Promise<string | null>;
  /** For a change: when these arguments make it reach someone, it's an ask (the reason, shown to Claude). */
  askWhen?: (a: Args) => string | null;
  /** For a change: when the record as it is now makes it reach someone (a shared board, a client's task), it's an ask. */
  outside?: (ctx: QueryCtx, a: Args) => Promise<string | null>;
  /** Worked out from the whole answer before its secrets are dropped (a page's own address, never a bare token). */
  adds?: (answer: Record<string, unknown>) => Record<string, unknown>;
  /** What a change answers with, when what the function returns is a bare link token: the page's address instead. */
  gives?: (result: unknown) => unknown;
  /** Fields of the answer that never leave (beyond the W-9, tax, bank and secret ones every answer drops). */
  hide?: string[];
  /** Dec 9: kinds of thing (the guard's own names, e.g. "Review link") this change may make directly, because the
   *  owner asked for that. Anything else it would send still stops it. */
  quiet?: string[];
  /** Never through the connector with these arguments (the reason). */
  refuse?: (a: Args) => string | null;
  /** C-197: arguments and answers that hold a page's text (lib/noteBody.ts). Claude writes and reads them as plain text with
   *  Markdown (lib/noteMarkdown.ts); the page's own form goes to the function. */
  page?: string[];
  /** C-197 review H1: for a change that stays with the team (or in a draft) until something else sends or shares it, which
   *  reads it then. Every other change is refused a money link or a paper, since people outside can see what it writes. */
  inner?: boolean;
  /** It saves the whole of something again: only what's new in it is checked, as it's written (lib/siteGuard.ts ON_SHOW). */
  whole?: boolean;
  /** It shows someone what's already there (a channel's past messages, a project's final files): that's read too. */
  opens?: boolean;
  /** What this does beyond what's listed as sent. */
  note?: string;
  /** What goes out, for a try first (site_do with dry_run) and, where an action sends its own emails, for Activity (its
   *  Sends lines). */
  shows?: (ctx: QueryCtx, a: Args) => Promise<Array<{ label: string; value: string }>>;
};

export const get = async (ctx: QueryCtx, table: string, id: unknown) => {
  if (typeof id !== "string") return null;
  const nid = ctx.db.normalizeId(table as never, id);
  return nid ? ((await ctx.db.get(nid)) as Record<string, any> | null) : null;
};
export const theirTask = async (ctx: QueryCtx, a: Args) => {
  const t = await get(ctx, "tasks", a.taskId);
  return t && (t.audience === "client" || t.audience === "vendor" || t.vendorId) ? "This task shows in the client's or a vendor's portal, so changing it reaches them." : null;
};

const fn = (x: unknown) => x as SiteFn;
export const r = (area: Area, f: unknown, does: string): Entry => ({ mode: "read", area, does, fn: fn(f) });
export const c = (area: Area, f: unknown, does: string, more: Partial<Entry> = {}): Entry => ({ mode: "change", area, does, fn: fn(f), ...more });
export const ask = (area: Area, f: unknown, does: string, note: string, more: Partial<Entry> = {}): Entry => ({ mode: "ask", area, does, fn: fn(f), note, ...more });
export const own = (area: Area, f: unknown, does: string, at: string): Entry => ({ mode: "owner", area, does, fn: fn(f), at });
export const del = (area: Area, f: unknown, does: string, note?: string): Entry => ({ mode: "delete", area, does, fn: fn(f), ...(note ? { note } : {}) });

export const AREAS: Record<Area, string> = {
  docs: "Documents: templates, clauses, looks and fonts, and tidying the Contracts list (contracts themselves: list_documents, create_draft, create_document and the other Sign tools). Approving, sending and signing are the owner's",
  projects: "Projects: the list, a project's page, stage, next step, dates, rounds, final files",
  production: "Production: shoots, call sheets, shot lists, releases (prepared; signed in person), gear, packing lists, locations",
  crew: "Crew: vendors, bookings, briefings",
  calendar: "Calendar: the events on every calendar the owner shows, new events, moving them, and the calendars themselves (connecting an account is the owner's)",
  messages: "Messages: project channels, team channels and direct messages. What's posted goes out under the owner's name",
  notes: "Notes: the owner's and the team's notes. Their text is Markdown (**bold**, _italic_, # headings, - lists, - [ ] checkboxes, > quotes, [links](https://…), ![pictures](file:ID))",
  meetings: "Meetings: what's coming and what's been, each with its page of notes (Markdown, as in Notes), its people and its calendar event",
  marketing: "Marketing: ideas, flows, creative kits, the Journal, packets, the Planner's posts and email blasts with their list. Signing in to Instagram or YouTube is the owner's",
  budget: "Budget: money in and out, sorting lines, receipts, budgets, bank files, mileage and taxes (amounts in whole cents: more than zero came in, less than zero went out). Bank connections are the owner's",
  looks: "Gallery, LUTs and recipes, and the Sun Planner's saved views. The camera tools themselves stay on the phone",
  work: "Work: tasks with their comments and files, project boards, to-do lists and their items, templates",
  creative: "Creative planning: creative docs and their text (pageText), canvases and mood boards, brand kits",
  delivery: "Delivery: folders, albums, files, publishing",
  money: "Money: invoices and quotes (made, with their links, never sent), plans and subscriptions (read), vendor invoices, reports, raw footage storage. Sending, reminding, voiding, marking paid, paying, charging, refunding, subscriptions and prices are the owner's own, on the site",
  sales: "Sales: the pipeline, follow-ups, estimates, the job ledger, proposals (written here; only the owner sends them)",
  clients: "Clients: their people and portal invites, messages, booking calls, testimonials, review links, kickoff briefs, file requests",
  settings: "Settings: the business, brand kit, pricing, Delivery and storage offers, notifications, menu and Dashboard, calendar, team and roles, help guides (never sign-in, passwords, connector keys, exports or deleting the business)",
  home: "Home: the Dashboard, Needs you, overviews, activity, the Activity log, notifications",
};
