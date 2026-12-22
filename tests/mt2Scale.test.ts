// MT2 (Dec 22): the portal at 50 businesses, with 2,000 records in the busiest tables.
//   T2.1  every page and every action, for each kind of login, stays inside Convex's limits for one call
//   T2.2  each reads the same number of records with 49 other businesses there as with none
//   T2.3  the reads that start from the business give the same answers as the old ones (every business's records, then
//         the guard drops the others'), for the owner, the team, a client, a vendor, a guest and a stranger
//   T2.5  every timed job finishes inside the limits
// The world is tests/helpers/bigWorld.ts; the first test checks that it answers as convex-test does.
import { beforeAll, describe, expect, test, vi } from "vitest";
import { argsFor, call, publicFunctions, setup } from "./matrix";
import { bigWorld, BigDb, caller, over, type CallNote, type Row } from "./helpers/bigWorld";
import { forgetWideReads } from "./helpers/readWatch";
import schema from "../convex/schema";

// The same code with the narrowing switched off, for T2.3.
const old = vi.hoisted(() => ({ on: false }));
vi.mock("../convex/lib/narrow", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../convex/lib/narrow")>();
  return { ...mod, narrowDb: (db: never, scope: never) => (old.on ? db : mod.narrowDb(db, scope)) };
});

type World = Awaited<ReturnType<typeof setup>>;
let w: World;
let seed: Record<string, Row[]>;
let home = "";
beforeAll(async () => {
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
});

/** Where two answers part. */
const apart = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${a.slice(Math.max(0, i - 60), i + 80)} | ${b.slice(Math.max(0, i - 60), i + 80)}`; };
const small = () => bigWorld(seed, home, 1, () => 1).db;
/** An answer as text, whatever order its fields came in. */
const plain = (v: unknown) => JSON.stringify(v ?? null, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const said = (e: unknown) => `threw ${(e as Error).message}`.slice(0, 80);
const kindOf = async (key: string) => {
  const [mod, fn] = key.split(".");
  const def = ((await import.meta.glob("../convex/*.ts")[`../convex/${mod}.ts`]()) as any)[fn];
  return def.isQuery ? "query" : def.isMutation ? "mutation" : "action";
};
const logins = () => ({ owner: w.ids.ownerSub, producer: w.ids.producerSub, editor: w.ids.editorSub, bookkeeper: w.ids.bookkeeperSub, client: w.ids.clientSub, vendor: w.ids.vendorSub, guest: w.ids.guestSub, stranger: w.ids.strangerSub, nobody: null }) as Record<string, string | null>;

describe("the big world", () => {
  test("it answers every page exactly as convex-test does", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const db = small();
    const args = argsFor(w.ids as never) as Record<string, Record<string, unknown>>;
    const wrong: string[] = [];
    let same = 0;
    for (const { key, ref } of publicFunctions()) {
      if ((await kindOf(key)) !== "query") continue;
      for (const [who, sub] of Object.entries(logins())) {
        const t = sub ? w.t.withIdentity({ subject: sub }) : w.t;
        const theirs = await call(t as never, ref, args[key] ?? {}, "query").then(plain, said);
        const ours = await caller(db, sub).run(key.replace(".", ":"), args[key] ?? {}).then(plain, said);
        if (theirs === ours) same++;
        else wrong.push(`${key} as ${who}: ${apart(theirs, ours)}`);
      }
    }
    vi.useRealTimers();
    expect(wrong).toEqual([]);
    expect(same).toBeGreaterThan(1000);
  }, 120_000);
});

// ---------- the seed: one busy business ----------
/** One business holding everything the matrix makes, with its client and its vendor really on the work. */
function busySeed(): Record<string, Row[]> {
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
  const share = { ...one("shares"), _id: "shareproj;shares", token: "tokproj", kind: "project", videoId: undefined, projectId: one("projects")._id, who: "invited" } as Row;
  s.shares.push(share);
  s.shareMembers.push({ _id: "sm;shareMembers", _creationTime: 1, businessId: home, shareId: share._id, email: client.email, addedAt: 0 });
  s.shareActivity.push({ _id: "sa;shareActivity", _creationTime: 1, businessId: home, shareId: share._id, kind: "opened", who: "Client", at: 1 } as Row);
  s.views.push({ _id: "vw;views", _creationTime: 1, businessId: home, videoId: one("videos")._id, versionId: one("versions")._id, projectId: one("projects")._id, session: "s", kind: "client", who: "Client", whoKey: "k", startedAt: 1, lastAt: 1, watchedSec: 5, maxSec: 5, lengthSec: 9, completed: false } as unknown as Row);
  return s;
}
const BUSIEST = new Set(["projects", "clients", "shares", "versions", "videos"]);
const BUSY = new Set(["notes", "invoices", "tasks", "clientPeople", "shareMembers", "shareActivity", "views", "inboxItems", "wsDocuments", "wsVersions", "wsSignings", "msgThreads", "messages", "auditLog", "bellItems"]);
/** 2,000 of each of the busiest records in every business; business 0 also has 2,000 in the next busiest. */
const big = (table: string, k: number) => (BUSIEST.has(table) || (k === 0 && BUSY.has(table)) ? 2000 : k === 0 ? 100 : 5);
/** Not every record in the same state: every other invoice paid (in the range the reports ask for), and so on. */
const mixed = (table: string, i: number): object => ({ ...PAD[table] ?? PAD.rest, ...state(table, i) });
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
    default: return {};
  }
};
/** The matrix's arguments, with real records where it names none. */
function realArgs() {
  const i = w.ids as never as Record<string, string>;
  const real: Record<string, string> = { projectId: i.projectId, vendorId: i.vendorId, bookingId: i.bookingId, briefingId: i.briefingId, quoteId: i.quoteId, proposalId: i.proposalId, subscriptionId: i.subscriptionId, requestId: i.fileRequestId, briefId: i.briefId, dealId: i.dealId, gearId: i.gearId, shootId: i.shootId, clientId: i.clientRecId, personId: i.personId, estimateId: i.estimateId, noteId: i.inboxNoteId, invoiceId: i.invoiceId };
  const args = argsFor(w.ids as never) as Record<string, Record<string, unknown>>;
  for (const [key, a] of Object.entries(args)) for (const [f, v] of Object.entries(a)) if (typeof v === "string" && v.startsWith("nope") && real[f]) a[f] = /^vendor/.test(key) && f === "invoiceId" ? i.vendorInvoiceId : real[f];
  return args;
}

describe("50 businesses, 2,000 records each", () => {
  test("explore", async () => {
    const { appendFileSync } = await import("node:fs");
    const log = (x: string) => appendFileSync(process.env.SCALE_LOG!, x + "\n");
    let t0 = Date.now();
    const { db } = bigWorld(busySeed(), home, 50, big, mixed);
    log(`made ${db.docs.size} in ${Date.now() - t0} ms, heap ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB`);
    const args = realArgs();
    const [part, parts] = (process.env.PART ?? "0/1").split("/").map(Number);
    for (const [n, { key }] of publicFunctions().entries()) {
      if (n % parts !== part) continue;
      const kind = await kindOf(key);
      for (const [who, sub] of Object.entries(logins())) {
        if (kind !== "query" && !["owner", "client", "vendor"].includes(who)) continue;
        t0 = Date.now();
        const c = caller(db, sub);
        const res = await db.trying(() => c.run(key.replace(".", ":"), args[key] ?? {})).then(() => "ok", said);
        const worst = c.notes.map((n) => [n.name, over(n.reads)] as const).filter(([, o]) => o.length);
        const top = c.notes.reduce((m, n) => Math.max(m, n.reads.documentsRead), 0), mb = c.notes.reduce((m, n) => Math.max(m, n.reads.bytesRead), 0) / 2 ** 20, rng = c.notes.reduce((m, n) => Math.max(m, n.reads.ranges), 0);
        log(`${worst.length ? "OVER " : ""}${key} ${who} ${kind} docs=${top} ranges=${rng} mb=${mb.toFixed(1)} ms=${Date.now() - t0} ${res} ${worst.length ? JSON.stringify(worst) : ""}`);
      }
    }
  }, 3_000_000);
});
void BigDb; void forgetWideReads; type _N = CallNote;
