// MT2 (Dec 22): what the scale tests (mt2Scale, mt2Changes, mt2Same) share: the matrix's world made into one busy
// business, each kind of login on it, and how to call every function there is.
import { vi } from "vitest";
import { argsFor, publicFunctions, setup } from "../matrix";
import type { Row } from "./bigWorld";
import schema from "../../convex/schema";
import { BUSINESS_TABLES } from "../../convex/lib/tenancy";

export type World = Awaited<ReturnType<typeof setup>>;
export let w: World;
/** The matrix's records by table, and the owner's business. */
export let seed: Record<string, Row[]>;
export let home = "";
export async function makeSeed() {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://review.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://handsome-hummingbird-11.convex.site";
  process.env.BUNNY_STREAM_LIBRARY_ID = "785477";
  process.env.BUNNY_STREAM_API_KEY = "bunny-test";
  process.env.DROPBOX_APP_KEY = "test-key";
  process.env.DROPBOX_APP_SECRET = "test-secret";
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); // nothing outside is ever reached
  w = await setup();
  seed = await w.t.run(async (ctx) => {
    const out: Record<string, Row[]> = {};
    for (const t of Object.keys((schema as any).tables)) out[t] = (await ctx.db.query(t as never).collect()) as unknown as Row[];
    return out;
  });
  const boss = String(w.ids.ownerSub).split("|")[0];
  home = String(seed.memberships.find((m) => m.userId === boss && m.role === "owner")!.businessId);
}

/** An answer as text, whatever order its fields came in and whenever its records were made. */
// convex-test's file addresses and the big world's stand-in for one read the same (C-153: the first record here with a picture to show).
export const plain = (v: unknown) => JSON.stringify(v ?? null, (k, x) => (k === "_creationTime" ? undefined : typeof x === "string" && x.startsWith("https://some-deployment.convex.cloud/api/storage/") ? "https://files.example/x" : x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
export const said = (e: unknown) => `threw ${(e as Error).message}`.slice(0, 120);
/** Where two answers part. */
export const apart = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${a.slice(Math.max(0, i - 60), i + 80)} | ${b.slice(Math.max(0, i - 60), i + 80)}`; };
export const logins = () => ({ owner: w.ids.ownerSub, producer: w.ids.producerSub, editor: w.ids.editorSub, bookkeeper: w.ids.bookkeeperSub, client: w.ids.clientSub, vendor: w.ids.vendorSub, guest: w.ids.guestSub, stranger: w.ids.strangerSub, nobody: null }) as Record<string, string | null>;
const code = import.meta.glob("../../convex/*.ts");
/** Every public function, as "module:name", and what kind it is. */
export async function functions(): Promise<Array<{ name: string; key: string; ref: any; kind: "query" | "mutation" | "action" }>> {
  return await Promise.all(publicFunctions().map(async ({ key, ref }) => {
    const [mod, fn] = key.split(".");
    const def = ((await code[`../../convex/${mod}.ts`]()) as any)[fn];
    return { name: `${mod}:${fn}`, key, ref, kind: def.isQuery ? "query" as const : def.isMutation ? "mutation" as const : "action" as const };
  }));
}

type Kind = { type: string; tableName?: string; value?: any };
/** A record of a kind the matrix makes none of: what its schema asks for, tied to the records that are there. */
function made(s: Record<string, Row[]>, table: string, email: string): Row {
  const value = (k: Kind, field: string): unknown => {
    switch (k.type) {
      case "string": return /email/i.test(field) ? email : "x";
      case "number": return 1;
      case "boolean": return false;
      case "id": return k.tableName === "businesses" ? home : s[k.tableName!]?.[0]?._id ?? `auto;${k.tableName}`;
      case "literal": return k.value;
      case "union": return value(k.value[0], field);
      case "array": return [];
      case "object": return Object.fromEntries(Object.entries(k.value as Record<string, { fieldType: Kind; optional: boolean }>).filter(([, f]) => !f.optional || f.fieldType.type === "id").map(([f, x]) => [f, value(x.fieldType, f)]));
      default: return k.type === "record" ? {} : null;
    }
  };
  return { ...value(shape.get(table)!, table) as object, _id: `auto;${table}`, _creationTime: 1 };
}
const shape = new Map((JSON.parse((schema as any).export()).tables as Array<{ tableName: string; documentType: Kind }>).map((t) => [t.tableName, t.documentType]));

/** One business holding everything the matrix makes, with its client and its vendor really on the work. */
export function busySeed(): Record<string, Row[]> {
  const other = String(w.ids.businessId);
  const s = JSON.parse(JSON.stringify(seed), (_k, v) => (v === other ? home : v)) as Record<string, Row[]>;
  s.businesses = s.businesses.filter((b) => b.slug === "wrangler");
  const one = (t: string) => s[t][0];
  const vee = s.vendors.find((v) => String(v.email).startsWith("vee@"))!, client = s.clientPeople[0];
  Object.assign(one("vendorBookings"), { vendorId: vee._id, status: "accepted" });
  Object.assign(one("vendorInvoices"), { vendorId: vee._id, status: "sent" });
  Object.assign(one("briefings"), { status: "sent", sentAt: 1 });
  Object.assign(one("projects"), { clientId: one("clients")._id, client: one("clients").name });
  Object.assign(one("invoices"), { clientId: one("clients")._id, status: "open", sentAt: 1, totalCents: 100000, amountRemainingCents: 100000 });
  const blank = { name: "", company: "", email: "", phone: "", address: "", legalName: "", contact: "", title: "" };
  for (const b of s.wsBuilds) if (!Array.isArray(b.blocks)) b.fields = { business: blank, client: blank, project: "", custom: [] };
  const share = { ...one("shares"), _id: "shareproj;shares", token: "tokproj", kind: "project", videoId: undefined, projectId: one("projects")._id, who: "invited" } as Row;
  s.shares.push(share);
  s.shareMembers.push({ _id: "sm;shareMembers", _creationTime: 1, businessId: home, shareId: share._id, email: client.email, addedAt: 0 });
  s.shareActivity.push({ _id: "sa;shareActivity", _creationTime: 1, businessId: home, shareId: share._id, kind: "opened", who: "Client", at: 1 } as Row);
  s.views.push({ _id: "vw;views", _creationTime: 1, businessId: home, videoId: one("videos")._id, versionId: one("versions")._id, projectId: one("projects")._id, session: "s", kind: "client", who: "Client", whoKey: "k", startedAt: 1, lastAt: 1, watchedSec: 5, maxSec: 5, lengthSec: 9, completed: false } as unknown as Row);
  // Working links, for the pages people open without a login.
  const put = (t: string, field: string, v: unknown) => { if (s[t].length) Object.assign(one(t), { [field]: v }); };
  Object.assign(share, { who: "link", token: LINK.shares });
  put("subscriptions", "payToken", LINK.subscriptions); put("invoices", "payToken", LINK.invoicePay); put("briefings", "linkToken", LINK.briefings);
  put("creativeDocs", "share", { token: LINK.creative, at: 1 }); put("canvases", "link", { token: LINK.canvas, at: 1 });
  // And one of everything the matrix doesn't make, so no page is measured over an empty table.
  for (const t of [...BUSINESS_TABLES, "wsEvents"]) if (!s[t].length) s[t].push(made(s, t, client.email));
  put("wsCopies", "token", LINK.signCopies); put("deliveryLinks", "token", LINK.delivery);
  return s;
}
const BUSIEST = new Set(["projects", "clients", "shares", "versions", "videos"]);
const BUSY = new Set(["notes", "invoices", "tasks", "clientPeople", "shareMembers", "shareActivity", "views", "inboxItems", "wsDocuments", "wsVersions", "wsSignings", "msgThreads", "messages", "auditLog", "bellItems", "moneyEntries"]);
/** 2,000 of each of the busiest records in every business; business 0 also has 2,000 in the next busiest. */
export const big = (table: string, k: number) => (BUSIEST.has(table) || (k === 0 && BUSY.has(table)) ? 2000 : k === 0 ? 100 : 5);
/** Not every record in the same state: every other invoice paid (in the range the reports ask for), and so on. */
export const mixed = (table: string, i: number): object => ({ ...PAD[table] ?? PAD.rest, ...state(table, i) });
/** The matrix's records are bare; these bring each up to about what a filled-in one weighs, for the limit on bytes. */
const PAD: Record<string, object> = Object.fromEntries(Object.entries({ projects: 1000, versions: 800, videos: 400, clients: 500, shares: 300, notes: 500, invoices: 1500, wsDocuments: 1000, wsSignings: 700, wsVersions: 3000, proposals: 1000, quotes: 1500, tasks: 400, rest: 200 }).map(([t, n]) => [t, { filler: "x".repeat(n) }]));
const state = (table: string, i: number): object => {
  if (i === 0) return {};
  const paid = Date.UTC(2026, i % 3, 1 + (i % 28)), day = new Date(paid).toISOString().slice(0, 10);
  switch (table) {
    case "invoices": return i % 2 ? { status: "paid", paidAt: paid, amountPaidCents: 100000, amountRemainingCents: 0, issuedAt: paid } : { dueDate: day };
    case "projects": return { stage: ["discovery", "strategy", "production", "polish", "delivery"][i % 5] };
    case "tasks": return { due: day, status: ["todo", "doing", "waiting", "done"][i % 4], updatedAt: i };
    case "wsDocuments": return { status: ["draft", "sent", "completed"][i % 3], sentVersion: 1, sentAt: i, updatedAt: i };
    case "wsSignings": return { status: ["sent", "signed"][i % 2] };
    case "notes": return { authorKind: i % 2 ? "client" : "owner", status: i % 3 ? "open" : "done", createdAt: i * 1000 };
    case "deals": return { stage: ["lead", "quoted", "contract_sent", "signed", "in_production", "delivered", "paid"][i % 7] };
    case "vendorInvoices": return i % 2 ? { status: "paid", paidAt: paid, paidOn: day } : {};
    // Budget (D241, TB.8): 2,000 lines from January to March (the days the matrix asks Budget for), a third of it on projects and a tenth not sorted yet.
    case "moneyEntries": return { day, cents: i % 9 ? -1000 - i : 5000 + i, payee: `Payee ${i % 80}`, bankText: `CARD PURCHASE PAYEE ${i % 80} STORE ${i}`, category: i % 10 ? ["software", "meals", "travel", "gear", "other_income"][i % 5] : undefined, ...(i % 3 ? { projectId: undefined, tagged: undefined } : { tagged: "yes" }), pair: undefined, gone: undefined, files: undefined };
    case "moneyTrips": return { day };
    default: return {};
  }
};
/** Business 1's first client contact and vendor are the same people as the owner's: one login, two businesses. */
export const samePerson = (email: string, k: number, i: number) => k === 1 && i === 0 && /^(client|vee)@/.test(email);
/** The matrix's arguments, with real records where it names none. */
export function realArgs() {
  const i = w.ids as never as Record<string, string>;
  const real: Record<string, string> = { projectId: i.projectId, vendorId: i.vendorId, bookingId: i.bookingId, briefingId: i.briefingId, quoteId: i.quoteId, proposalId: i.proposalId, subscriptionId: i.subscriptionId, requestId: i.fileRequestId, briefId: i.briefId, dealId: i.dealId, gearId: i.gearId, shootId: i.shootId, clientId: i.clientRecId, personId: i.personId, estimateId: i.estimateId, noteId: i.inboxNoteId, invoiceId: i.invoiceId };
  const args = argsFor(w.ids as never) as Record<string, Record<string, unknown>>;
  for (const [key, a] of Object.entries(args)) for (const [f, v] of Object.entries(a)) if (typeof v === "string" && v.startsWith("nope") && real[f]) a[f] = /^vendor/.test(key) && f === "invoiceId" ? i.vendorInvoiceId : real[f];
  // The links people without a login open, and the vendor pages' own business (busySeed made the matrix's two into one).
  for (const [key, a] of Object.entries(args)) if (typeof a.token === "string" && a.token.startsWith("nope") && LINK[key.split(".")[0]]) a.token = LINK[key.split(".")[0]];
  return JSON.parse(JSON.stringify(args), (_k, v) => (v === String(w.ids.businessId) ? home : v)) as typeof args;
}
const LINK: Record<string, string> = Object.fromEntries(["shares", "guests", "subscriptions", "invoicePay", "briefings", "signCopies", "creative", "canvas", "delivery"].map((m) => [m, `${m}-link-token-0001`]));

