// MT1 (Heston, Dec 21): the test worlds written before MT1 set ALLOWED_EMAILS and inserted records with no business,
// relying on the default business (Wrangler) and the owner list. Live data was moved off both by migrations
// (migrations:tagAll tagged every record; migrations:mt1Wrangler gave Wrangler its own values, flags and owner
// memberships). This does the same to those test worlds, so they keep testing what they tested:
//   - after each t.run that writes records with no business, the ones it just wrote get the "wrangler" business
//     (made if missing, like the old bootstrap), and only those: anything the app itself left untagged stays untagged,
//     so a real gap still shows;
//   - each ALLOWED_EMAILS login gets its owner membership there, a client login with none gets its client membership
//     there (as the old bootstrap did), and Wrangler gets mt1Wrangler's values and flags.
// It runs only while a test file sets ALLOWED_EMAILS (the old style). MT1's own tests leave it unset and build their
// worlds explicitly; MT1_NO_SHIM turns it off for a file that wants untagged records on purpose.
import { BUSINESS_TABLES } from "../../convex/lib/tenancy";
import { DEFAULT_SETTINGS } from "../../convex/footage";
import { DEFAULT_DELIVERY } from "../../convex/delivery";
import { WRANGLER_RATES } from "../../convex/lib/estimate";
import { getFunctionName } from "convex/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type Db = { query: (t: string) => { collect: () => Promise<Array<Record<string, unknown> & { _id: string }>>; withIndex: (...a: unknown[]) => { unique: () => Promise<unknown>; first: () => Promise<unknown>; collect: () => Promise<unknown[]> } }; insert: (t: string, d: unknown) => Promise<string>; patch: (id: string, d: unknown) => Promise<void>; get: (id: string) => Promise<Record<string, unknown> | null> };
const on = () => !!process.env.ALLOWED_EMAILS && !process.env.MT1_NO_SHIM;
const owners = () => (process.env.ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

const TABLES = new Set(BUSINESS_TABLES);
/** The run's own db, noting each business record it inserts with no business (so only those get Wrangler's). */
function noting(db: Db, fresh: Array<[string, string]>): Db {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "insert") return async (t: string, d: Record<string, unknown>) => {
        const id = await target.insert(t, d);
        if (TABLES.has(t) && d?.businessId === undefined) fresh.push([t, id]);
        return id;
      };
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** What migrations:mt1Wrangler puts on Wrangler's record (each only where missing): the values and flags it had as
 *  the default business. Test worlds that make Wrangler's record use it too (tests/payHarness.ts). */
export function mt1Values(w: Record<string, unknown> = {}) {
  return {
    protected: true, legacy: { slack: true, leads: true, signStripe: true, payouts: true, starter: true, noPoweredBy: true },
    ...(w.setupDoneAt ? {} : { setupDoneAt: 1 }), ...(w.footage ? {} : { footage: DEFAULT_SETTINGS }), ...(w.delivery ? {} : { delivery: DEFAULT_DELIVERY }),
    ...(w.estimateRates ? {} : { estimateRates: WRANGLER_RATES }), ...(w.ownerName ? {} : { ownerName: "Heston Hill" }),
  };
}

// The record this makes is marked createdAt -1, so that a test that then makes its own "wrangler" record gets that one:
// what was put on the made one moves over (merge below).
const MADE = -1;
async function wrangler(db: Db): Promise<string> {
  const all = await db.query("businesses").collect();
  let b = all.find((x) => x.slug === "wrangler" && x.createdAt !== MADE) ?? all.find((x) => x.slug === "wrangler");
  if (!b) {
    const id = await db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", legalName: "Wrangler Productions, a DBA of Hill Creative LLC", createdAt: MADE });
    b = (await db.get(id)) as never;
  }
  const w = b as Record<string, unknown> & { _id: string };
  if (!w.legacy) await db.patch(w._id, mt1Values(w));
  return w._id;
}

async function merge(db: Db) {
  const ws = (await db.query("businesses").collect()).filter((b) => b.slug === "wrangler");
  const made = ws.find((b) => b.createdAt === MADE), real = ws.find((b) => b.createdAt !== MADE);
  if (!made || !real) return;
  const ms = await db.query("memberships").collect();
  for (const m of ms.filter((x) => x.businessId === made._id)) {
    const dup = ms.some((x) => x.businessId === real._id && x.email === m.email && x.role === m.role);
    if (dup) await (db as unknown as { delete: (id: string) => Promise<void> }).delete(m._id); else await db.patch(m._id, { businessId: real._id });
  }
  for (const t of BUSINESS_TABLES) for (const r of await db.query(t).collect()) if (r.businessId === made._id) await db.patch(r._id, { businessId: real._id });
  if (!real.legacy && made.legacy) await db.patch(real._id, { legacy: made.legacy, protected: true });
  await (db as unknown as { delete: (id: string) => Promise<void> }).delete(made._id);
}

async function fixup(db: Db, inserted: Array<[string, string]>) {
  const all = await db.query("users").collect();
  const users = all.filter((u) => owners().includes(String(u.email ?? "").toLowerCase()));
  const fresh: string[] = [];
  for (const [, id] of inserted) { const r = await db.get(id); if (r && r.businessId === undefined) fresh.push(id); }
  await merge(db);
  if (!fresh.length && !users.length) return;
  const biz = await wrangler(db);
  for (const id of fresh) await db.patch(id, { businessId: biz });
  const ms = await db.query("memberships").collect();
  for (const email of owners()) {
    if (ms.some((m) => m.email === email && m.role === "owner" && !m.revokedAt)) continue;
    const u = users.find((x) => String(x.email).toLowerCase() === email);
    if (!u) continue;
    await db.insert("memberships", { businessId: biz, email, role: "owner", createdAt: 0, userId: u._id });
  }
  // A client login with no client membership anywhere was Wrangler's client (the old bootstrap gave live clients theirs).
  for (const u of all) {
    const email = String(u.email ?? "").toLowerCase();
    if (u.role !== "client" || !email || ms.some((m) => m.email === email && m.role === "client")) continue;
    await db.insert("memberships", { businessId: biz, email, role: "client", createdAt: 0, userId: u._id });
  }
}

// The scheduled jobs (crons.ts) run with no business in the live app, so a test that calls one directly gets no business
// either: those keep testing the real thing (each job names its businesses itself).
let cronNames: Set<string> | null = null;
const crons = () => cronNames ??= new Set([...readFileSync(resolve(__dirname, "../../convex/crons.ts"), "utf8").matchAll(/internal\.([\w/]+)\.(\w+)/g)].map((m) => `${m[1]}:${m[2]}`));

type Modules = Record<string, () => Promise<Record<string, unknown>>>;
async function takesBusiness(modules: Modules | undefined, ref: unknown): Promise<boolean> {
  if (!modules) return false;
  let name: string;
  try { name = getFunctionName(ref as never); } catch { return false; }
  if (crons().has(name) || name.startsWith("migrations:")) return false; // migrations run across every business
  const [file, fn] = name.split(":");
  const key = Object.keys(modules).find((k) => k.endsWith(`/convex/${file}.ts`));
  if (!key) return false;
  const f = (await modules[key]())[fn ?? "default"] as { isInternal?: boolean; exportArgs?: () => string } | undefined;
  if (!f?.isInternal || !f.exportArgs) return false;
  try { return "asBusiness" in (JSON.parse(f.exportArgs()).value ?? {}); } catch { return false; }
}

/** Wraps a convex-test world so every t.run (and each withIdentity's) migrates what it wrote, as above. A direct call
 *  to an internal mutation or action with no login and no business, in a world of one business (the old tests' stand-in for the app's own
 *  server code, which before MT1 acted for Wrangler) acts for Wrangler, as that code now says so itself. */
export function legacyWorld<T extends object>(t: T, modules?: Modules, signedIn = false): T {
  return new Proxy(t, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown;
      if ((prop === "mutation" || prop === "action") && typeof v === "function" && !signedIn) {
        return async (ref: unknown, args?: Record<string, unknown>, ...rest: unknown[]) => {
          const call = (a: unknown) => (v as (...x: unknown[]) => Promise<unknown>).call(target, ref, a, ...rest);
          if (!on() || (args && "asBusiness" in args) || !(await takesBusiness(modules, ref))) return call(args);
          // Only in a one-business world: where a test made a second business, "whose is this?" is the question it asks.
          const biz = await (target as unknown as { run: (f: (c: { db: Db }) => Promise<string | null>) => Promise<string | null> })
            .run(async (c) => { await merge(c.db); return (await c.db.query("businesses").collect()).length > 1 ? null : wrangler(c.db); });
          return call(biz ? { ...(args ?? {}), asBusiness: biz } : args);
        };
      }
      if (prop === "run" && typeof v === "function") {
        return async (fn: (ctx: { db: Db }) => Promise<unknown>) => (v as (f: unknown) => Promise<unknown>).call(target, async (ctx: { db: Db }) => {
          if (!on()) return fn(ctx);
          const inserted: Array<[string, string]> = [];
          const r = await fn({ ...ctx, db: noting(ctx.db, inserted) } as never);
          await fixup(ctx.db, inserted);
          return r;
        });
      }
      if (prop === "withIdentity" && typeof v === "function") return (...a: unknown[]) => legacyWorld((v as (...x: unknown[]) => object).apply(target, a), modules, true);
      return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(target) : v;
    },
  });
}
