// Delete my account (Dec 16; read-back approved Dec 16 11:13 PM CT). Tests AD-T1 to AD-T10 (AD-T11 pages:
// tests/accountDeletionPages.test.tsx; AD-T12 is Heston's own try on the preview).
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { adminOf, world } from "./payHarness";
import { ACCOUNT_MAP, SCAN_TABLES } from "../convex/lib/accountMap";

const api = anyApi;
const internal = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.RESEND_API_KEY = "re_test";
});
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
type W = Awaited<ReturnType<typeof world>>;
const mails: Array<{ to: string; subject: string; text: string }> = [];
const stub = () => {
  mails.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    if (String(url).includes("resend")) { const b = JSON.parse(init?.body ?? "{}"); mails.push({ to: [b.to].flat()[0], subject: b.subject, text: b.text }); }
    return new Response(JSON.stringify({ id: "em" }), { status: 200 });
  }));
};
/** Deleting a moment after the seed: rows the run may touch are those made before the deletion started (fake timers
 *  would otherwise give the seed and the deletion the same millisecond). */
const del = (who: { mutation: (f: unknown, a: unknown) => Promise<unknown> }) => { vi.advanceTimersByTime(1000); return who.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" }); };
const settle = (w: W) => w.t.finishAllScheduledFunctions(vi.runAllTimers, 500);
const B = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("businesses").collect()).find((b) => b.slug === "other")!._id);
const dump = (w: W, tables: string[]) => w.t.run(async (ctx) => {
  const out: Record<string, unknown[]> = {};
  for (const t of tables) out[t] = await ctx.db.query(t as "notes").collect();
  return JSON.parse(JSON.stringify(out));
});

/** Fields that point at a login or hold a person's email or name, read from the schema. Dec 17 (security review M6): any
 *  string field named who, whoKey, to, by, phone or name, or ending in By or Name, or with "email" in it. */
const PERSON = /^(who|whoKey|to|by|phone|name)$|By$|Name$|email/i;
type Val = { kind: string; tableName?: string; fields?: Record<string, Val>; element?: Val; members?: Val[]; value?: Val };
function personFields(val: Val | undefined, path: string[], out: string[]) {
  if (!val) return;
  const last = path[path.length - 1] ?? "";
  if (val.kind === "id" && val.tableName === "users") out.push(path.join("."));
  else if (val.kind === "string" && PERSON.test(last)) out.push(path.join("."));
  else if (val.kind === "object") for (const [k, f] of Object.entries(val.fields ?? {})) personFields(f, [...path, k], out);
  else if (val.kind === "array") personFields(val.element, [...path, "[]"], out);
  else if (val.kind === "record") personFields(val.value, [...path, "{}"], out);
  else if (val.kind === "union") for (const m of val.members ?? []) personFields(m, path, out);
}

async function seedMaya(w: W) {
  return w.t.run(async (ctx) => {
    const maya = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "maya@harbor.example")).first())!._id;
    await ctx.db.insert("authAccounts", { userId: maya, provider: "password", providerAccountId: "maya@harbor.example", secret: "hash" } as never);
    const videoId = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Cut", createdAt: 0, updatedAt: 0 } as never);
    const versionId = await ctx.db.insert("versions", { businessId: w.A, videoId, number: 1, status: "ready", bunnyGuid: "g1", fileName: "cut.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never);
    const note = await ctx.db.insert("notes", { businessId: w.A, versionId, videoId, kind: "general", text: "Tighten the intro", status: "open", authorName: "Maya Brooks", authorId: maya, authorKind: "client", createdAt: 0, updatedAt: 0, visibility: "shared" } as never);
    const hestonNote = await ctx.db.insert("notes", { businessId: w.A, versionId, videoId, kind: "general", text: "Mine", status: "open", authorName: "Heston", createdAt: 0, updatedAt: 0 } as never);
    await ctx.db.insert("replies", { businessId: w.A, noteId: note, text: "And the logo", authorName: "Maya Brooks", authorId: maya, authorKind: "client", createdAt: 1 } as never);
    const thread = await ctx.db.insert("msgThreads", { businessId: w.A, kind: "project", projectId: w.p, lastAt: 2, lastText: "Hi", createdAt: 0 } as never);
    await ctx.db.insert("messages", { businessId: w.A, threadId: thread, side: "client", name: "Maya Brooks", email: "maya@harbor.example", text: "Hi", files: [], createdAt: 2 });
    await ctx.db.insert("msgReads", { businessId: w.A, threadId: thread, who: "maya@harbor.example", name: "Maya Brooks", readAt: 3 });
    await ctx.db.insert("opens", { businessId: w.A, userId: maya, videoId, openedAt: 0 });
    await ctx.db.insert("emailPrefs", { businessId: w.A, email: "maya@harbor.example", key: "k-maya-prefs-0001", versionsOff: true, updatedAt: 0 });
    await ctx.db.insert("userPrefs", { userId: maya, key: "details", value: [], updatedAt: 0 } as never);
    await ctx.db.insert("clientApprovals", { businessId: w.A, videoId, versionId, versionNumber: 1, userId: maya, name: "Maya Brooks", email: "maya@harbor.example", shareId: await ctx.db.insert("shares", { businessId: w.A, token: "tok-maya-share-0001", kind: "video", videoId, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: false, createdBy: (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "heston@wranglerproductions.com")).first())!._id, createdAt: 0 } as never), at: 5 });
    await ctx.db.insert("invoices", { businessId: w.A, clientId: w.harbor, kind: "other", title: "Launch", lines: [], dueDate: "2026-12-01", status: "paid", billTo: { name: "Maya Brooks", email: "maya@harbor.example" }, totalCents: 1000, amountPaidCents: 1000, amountRemainingCents: 0, payToken: "PAYTOKENMAYA0001", history: [], createdAt: 0, updatedAt: 0 } as never);
    return { maya, note, hestonNote };
  });
}

describe("Delete my account", () => {
  test("AD-T1 the map covers every table that points at a login or holds an email, and the run only touches tables it may", () => {
    const tables = (schema as unknown as { tables: Record<string, { validator: Val }> }).tables;
    const found: Record<string, string[]> = {};
    for (const [t, d] of Object.entries(tables)) { const out: string[] = []; personFields(d.validator, [], out); if (out.length) found[t] = out; }
    const missing = Object.keys(found).filter((t) => !(t in ACCOUNT_MAP));
    expect(missing).toEqual([]);
    expect(Object.keys(ACCOUNT_MAP).filter((t) => !(t in tables))).toEqual([]); // nothing on the map that isn't a table
    for (const t of SCAN_TABLES) expect(ACCOUNT_MAP[t].action).not.toBe("keep");
  });

  test("AD-T2, T3, T9 a client deletes: locked out everywhere, what they wrote shows Former client, records unchanged, one email to them", async () => {
    const w = await world();
    stub();
    const { maya, note, hestonNote } = await seedMaya(w);
    await w.t.run(async (ctx) => { await ctx.db.insert("myApps", { userId: maya, app: "mac", downloadedAt: 1, version: "0.1.19" }); });
    const keepTables = Object.entries(ACCOUNT_MAP).filter(([t, m]) => m.action === "keep" && t !== "accountDeletions").map(([t]) => t);
    const before = await dump(w, keepTables);
    expect(await w.maya.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client", label: "Former client", businesses: ["Wrangler Productions"], blocked: null });

    expect(await del(w.maya)).toEqual({ ok: true });
    // Locked out in that same call, before any step runs.
    expect(await w.maya.query(api.accountDeletion.preview, {})).toBeNull();
    await expect(w.maya.query(api.clients.account, {})).rejects.toThrow(/Not allowed|Sign in/);
    await settle(w);

    const left = await w.t.run(async (ctx) => ({
      user: await ctx.db.get(maya),
      sessions: (await ctx.db.query("authSessions").collect()).filter((s) => s.userId === maya).length,
      accounts: (await ctx.db.query("authAccounts").collect()).filter((a) => a.userId === maya).length,
      ms: await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", "maya@harbor.example")).collect(),
      invites: await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", "maya@harbor.example")).collect(),
      prefs: await ctx.db.query("userPrefs").collect(),
      opens: await ctx.db.query("opens").collect(),
      reads: await ctx.db.query("msgReads").collect(),
      note: await ctx.db.get(note), mine: await ctx.db.get(hestonNote),
      reply: (await ctx.db.query("replies").collect())[0],
      msg: (await ctx.db.query("messages").collect())[0],
      opt: await ctx.db.query("emailPrefs").withIndex("by_email", (q) => q.eq("email", "maya@harbor.example")).collect(),
      activity: await ctx.db.query("auditLog").collect(),
      bell: await ctx.db.query("bellItems").collect(),
      run: (await ctx.db.query("accountDeletions").collect())[0],
    }));
    expect(left.user).toBeNull();
    expect(await w.t.run((ctx) => ctx.db.query("myApps").collect())).toEqual([]);
    expect([left.sessions, left.accounts, left.ms.length, left.invites.length, left.prefs.length, left.opens.length, left.reads.length]).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(left.note).toMatchObject({ authorName: "Former client", text: "Tighten the intro" });
    expect(left.note!.authorId).toBeUndefined();
    expect(left.mine).toMatchObject({ authorName: "Heston" }); // nobody else's
    expect(left.reply).toMatchObject({ authorName: "Former client" });
    expect(left.msg).toMatchObject({ name: "Former client", text: "Hi" });
    expect(left.msg.email).toBeUndefined();
    expect(left.opt).toHaveLength(1); // AD-T9: their opt-outs are still honoured
    expect(left.activity.map((a) => [a.who, a.text, a.businessId])).toEqual([["Maya Brooks", "deleted their portal account", w.A]]);
    expect(left.bell.map((b) => b.title)).toEqual(["Maya Brooks (client) deleted their portal account."]);
    expect(left.run).toMatchObject({ status: "done", kind: "client", businesses: [w.A] });
    expect([left.run.email, left.run.emails, left.run.name]).toEqual([undefined, undefined, undefined]); // H1: no name or email left
    expect(left.run.userId).toBe(maya); // an opaque id, kept for replay after a restore
    // AD-T3: every kept table is byte for byte what it was (signed documents, invoices, approvals, contact records).
    expect(await dump(w, keepTables)).toEqual(before);
    // AD-T9: one email, to them only.
    expect(mails.map((m) => [m.to, m.subject])).toEqual([["maya@harbor.example", "Your WranglerPortal account is deleted"]]);
    expect(mails[0].text).toContain("doesn't cancel a contract or a bill");
  });

  test("AD-T2 signing up again needs a new invite, and a new invite works", async () => {
    const w = await world();
    stub();
    await del(w.maya);
    await settle(w);
    const signUp = () => w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: "maya@harbor.example", password: "longenoughpassword" } });
    await expect(signUp()).rejects.toThrow(/hasn't been invited/);
    await w.heston.mutation(api.clients.invite, { email: "maya@harbor.example", name: "Maya Brooks" });
    await expect(signUp()).resolves.toBeTruthy();
  });

  test("AD-T4 a vendor of two businesses: both memberships go, both vendor records (W-9) stay, each business hears only of itself", async () => {
    const w = await world();
    stub();
    const b = await B(w);
    const { sub, rows } = await w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "jordan@crew.example", name: "Jordan Ellis", role: "vendor" });
      const rows = [];
      for (const biz of [w.A, b]) {
        await ctx.db.insert("memberships", { businessId: biz, email: "jordan@crew.example", userId: u, role: "vendor", createdAt: 0 });
        const w9 = await ctx.storage.store(new Blob(["%PDF"]));
        rows.push(await ctx.db.insert("vendors", { businessId: biz, name: "Jordan Ellis", email: "jordan@crew.example", roles: ["Shooter"], rates: [], invitedAt: 1, joinedAt: 2, w9: { fileId: w9, name: "w9.pdf", uploadedAt: 3 }, createdAt: 0, updatedAt: 0 } as never));
      }
      return { sub: `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`, rows };
    });
    const jordan = w.t.withIdentity({ subject: sub });
    expect(await jordan.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "vendor", label: "Former vendor", businesses: ["Wrangler Productions", "Other Films"] });
    await del(jordan);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({
      ms: await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", "jordan@crew.example")).collect(),
      vendors: await Promise.all(rows.map((r) => ctx.db.get(r))),
      bell: await ctx.db.query("bellItems").collect(),
      activity: await ctx.db.query("auditLog").collect(),
    }));
    expect(after.ms).toEqual([]);
    for (const x of after.vendors) { expect(x?.w9).toBeTruthy(); expect([x?.invitedAt, x?.joinedAt]).toEqual([undefined, undefined]); }
    expect(after.bell.map((x) => [x.businessId, x.kind, x.title]).sort()).toEqual([[w.A, "vendors", "Jordan Ellis (vendor) deleted their portal account."], [b, "vendors", "Jordan Ellis (vendor) deleted their portal account."]].sort());
    expect(after.activity.map((a) => a.businessId).sort()).toEqual([w.A, b].sort());
  });

  test("AD-T5 a team member: access ends at once, their work stays, the owner gets the bell item", async () => {
    const w = await world();
    stub();
    const { sub, u, task } = await w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "ed@wrangler.example", name: "Ed Editor", role: "team" });
      await ctx.db.insert("memberships", { businessId: w.A, email: "ed@wrangler.example", userId: u, role: "team", teamRole: "editor", createdAt: 0 });
      await ctx.db.insert("projectTeam", { businessId: w.A, projectId: w.p, userId: u, createdAt: 0 });
      await ctx.db.insert("auditLog", { businessId: w.A, at: 1, kind: "sent", who: "Ed Editor", role: "Editor", userId: u, text: "sent a review link" });
      const task = await ctx.db.insert("tasks", { businessId: w.A, title: "Colour pass", status: "todo", priority: "none", audience: "team", order: 1, assignee: { email: "ed@wrangler.example", name: "Ed Editor" }, assigneeEmail: "ed@wrangler.example", createdAt: 0, updatedAt: 0 } as never);
      await ctx.db.insert("bellItems", { businessId: w.A, userId: u, kind: "notes", title: "A note", key: "n1", at: 0 });
      return { sub: `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`, u, task };
    });
    const ed = w.t.withIdentity({ subject: sub });
    expect(await ed.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "team", label: "Former team member" });
    await del(ed);
    await expect(ed.query(api.library.overview, {})).rejects.toThrow(/Not allowed|Sign in/);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({
      team: await ctx.db.query("projectTeam").collect(),
      activity: (await ctx.db.query("auditLog").collect()).sort((a, b) => a.at - b.at),
      task: await ctx.db.get(task),
      bell: await ctx.db.query("bellItems").collect(),
    }));
    expect(after.team).toEqual([]);
    // Heston, Dec 17: a team member's Activity lines keep their name (the business's own record); the login goes.
    expect(after.activity[0]).toMatchObject({ who: "Ed Editor", text: "sent a review link" });
    expect(after.activity[0].userId).toBeUndefined();
    expect(after.task).toMatchObject({ title: "Colour pass" });
    expect(after.task?.assigneeEmail).toBeUndefined();
    expect(after.bell.map((b) => [b.userId === u, b.title])).toEqual([[false, "Ed Editor (team member) deleted their portal account."]]);
  });

  test("AD-T13 (C-057) a team member leaves every People cell on a board; the board's Activity keeps names, never their email", async () => {
    const w = await world();
    stub();
    const { sub, task, ev } = await w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "ed@wrangler.example", role: "team" } as never); // no name of their own
      await ctx.db.insert("memberships", { businessId: w.A, email: "ed@wrangler.example", userId: u, role: "team", teamRole: "editor", createdAt: 0 });
      const task = await ctx.db.insert("tasks", { businessId: w.A, projectId: w.p, title: "Grade", status: "todo", priority: "none", audience: "team", order: 1, createdAt: 0, updatedAt: 0,
        cells: { crew: [{ email: "ed@wrangler.example" }, { email: "heston@wranglerproductions.com", name: "Heston" }], notes: "keep" } } as never);
      const ev = await ctx.db.insert("boardEvents", { businessId: w.A, projectId: w.p, taskId: task, by: "ed@wrangler.example", byEmail: "ed@wrangler.example", text: "Grade: Crew set to ed@wrangler.example", at: 1 } as never);
      return { sub: `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`, task, ev };
    });
    // the cell is filled after the task was made (review M2): it still goes
    await del(w.t.withIdentity({ subject: sub }));
    await settle(w);
    const after = await w.t.run(async (ctx) => ({ task: await ctx.db.get(task), ev: await ctx.db.get(ev) })) as any;
    expect(after.task.cells).toEqual({ crew: [{ email: "heston@wranglerproductions.com", name: "Heston" }], notes: "keep" });
    expect(after.ev.byEmail).toBeUndefined();
    expect(JSON.stringify(after.ev)).not.toContain("@wrangler.example");
    expect(after.ev).toMatchObject({ by: "Former team member", text: "Grade: Crew set to Former team member" });
  });

  test("AD-T6 the only owner is sent to delete the business, and the admin login can't be deleted; nothing changes", async () => {
    const w = await world();
    stub();
    expect(await w.boss.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "owner", blocked: "onlyOwner", ownerOf: ["Other Films"] });
    await expect(del(w.boss)).rejects.toThrow(/only owner of Other Films.*Your data/);
    // MT1: Heston is Wrangler's only owner (by membership), so he's sent to Your data too; the platform admin is its own login.
    expect(await w.heston.query(api.accountDeletion.preview, {})).toMatchObject({ blocked: "onlyOwner", ownerOf: ["Wrangler Productions"] });
    await expect(del(w.heston)).rejects.toThrow(/only owner of Wrangler Productions/);
    const admin = await adminOf(w);
    expect((await admin.query(api.accountDeletion.preview, {}))?.blocked).toBe("admin");
    await expect(del(admin)).rejects.toThrow(/admin login/);
    const n = await w.t.run(async (ctx) => ({ users: (await ctx.db.query("users").collect()).length, ms: (await ctx.db.query("memberships").collect()).length, runs: (await ctx.db.query("accountDeletions").collect()).length }));
    expect(n).toEqual({ users: 6, ms: 5, runs: 0 }); // (the sixth: the platform admin's login)
  });

  test("AD-T7 self only: nobody, a guest and an ended session are refused; a login deletes only itself", async () => {
    const w = await world();
    stub();
    await expect(del(w.t)).rejects.toThrow(/Sign in first/);
    expect(await w.t.query(api.accountDeletion.preview, {})).toBeNull();
    const { guestSub, endedSub } = await w.t.run(async (ctx) => {
      const g = await ctx.db.insert("users", { email: "guest@x.example", role: "guest" });
      const s = await ctx.db.insert("authSessions", { userId: g, expirationTime: Date.now() + 3_600_000 });
      const maya = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "maya@harbor.example")).first())!._id;
      const gone = await ctx.db.insert("authSessions", { userId: maya, expirationTime: Date.now() + 3_600_000 });
      await ctx.db.delete(gone); // a session ended on the server
      return { guestSub: `${g}|${s}`, endedSub: `${maya}|${gone}` };
    });
    for (const sub of [guestSub, endedSub]) {
      expect(await w.t.withIdentity({ subject: sub }).query(api.accountDeletion.preview, {})).toBeNull();
      await expect(w.t.withIdentity({ subject: sub }).mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).rejects.toThrow(/Not allowed/);
    }
    await del(w.jo);
    await settle(w);
    expect(await w.maya.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client", email: "maya@harbor.example" });
    expect(await w.maya.query(api.clients.account, {})).toMatchObject({ email: "maya@harbor.example" });
  });

  test("AD-T8 without DELETE typed exactly nothing happens, and tries are rate limited", async () => {
    const w = await world();
    stub();
    for (const typed of ["delete", "DELETE it", ""]) expect(await w.maya.mutation(api.accountDeletion.deleteMine, { typed })).toEqual({ error: "typed" });
    expect(await w.maya.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client" });
    for (let i = 0; i < 7; i++) await w.maya.mutation(api.accountDeletion.deleteMine, { typed: "nope" });
    await expect(del(w.maya)).rejects.toThrow(/a lot in one hour/);
    expect(await w.maya.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client" });
  });

  test("AD-T10 a run that stops part way: already locked out, and the hourly sweep finishes it", async () => {
    const w = await world();
    stub();
    const { note } = await seedMaya(w);
    await del(w.maya);
    // The run's first step never happens (as if it failed).
    await w.t.run(async (ctx) => {
      for (const j of await ctx.db.system.query("_scheduled_functions").collect()) if (j.name.includes("accountDeletion") && j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
    });
    expect(await w.maya.query(api.accountDeletion.preview, {})).toBeNull();
    expect((await w.t.run((ctx) => ctx.db.get(note)))?.authorName).toBe("Maya Brooks");
    expect(await w.t.mutation(internal.accountDeletion.sweep, {})).toBe(0); // not stale yet
    vi.advanceTimersByTime(31 * 60_000);
    expect(await w.t.mutation(internal.accountDeletion.sweep, {})).toBe(1);
    await settle(w);
    const run = await w.t.run(async (ctx) => (await ctx.db.query("accountDeletions").collect())[0]);
    expect(run).toMatchObject({ status: "done", attempts: 1 }); // progress since the restart resets the count
    expect((await w.t.run((ctx) => ctx.db.get(note)))?.authorName).toBe("Former client");
  });

  // ---------- Dec 17: the reviews' findings (independent review H1, M1-M3, L1-L8; Fable H1-H2, M1-M8) ----------

  /** A login with a live session. */
  const login = (w: W, email: string, name: string, role: "client" | "vendor" | "team" | "owner" | undefined, ms: Array<{ b: Id<"businesses">; role: "client" | "vendor" | "team" | "owner"; revoked?: boolean }>) =>
    w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email, name, ...(role ? { role } : {}) });
      for (const m of ms) await ctx.db.insert("memberships", { businessId: m.b, email, userId: u, role: m.role, ...(m.role === "team" ? { teamRole: "editor" as const } : {}), createdAt: 0, ...(m.revoked ? { revokedAt: 1 } : {}) });
      return { u, sub: `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}` };
    }).then(({ u, sub }) => ({ u, as: w.t.withIdentity({ subject: sub }) }));
  const thread = (ctx: { db: { insert: (t: "msgThreads", d: never) => Promise<Id<"msgThreads">> } }, b: Id<"businesses">, p?: Id<"projects">) =>
    ctx.db.insert("msgThreads", { businessId: b, kind: p ? "project" : "lead", ...(p ? { projectId: p } : {}), lastAt: 2, lastText: "Hi", createdAt: 0 } as never);

  test("AD-T13 a business the person was never in is left exactly as it was, and isn't told (review H1)", async () => {
    const w = await world();
    stub();
    await seedMaya(w);
    const b = await B(w);
    await w.t.run(async (ctx) => {
      // Other Films has its own rows for the same address: a vendor record with a live invite, a client invite, a task,
      // a board link, a lead conversation and its read marker. Maya was never in Other Films.
      await ctx.db.insert("vendors", { businessId: b, name: "Maya", email: "maya@harbor.example", roles: ["Stylist"], rates: [], invitedAt: 1, inviteExpiresAt: Date.now() + 86_400_000, createdAt: 0, updatedAt: 0 } as never);
      await ctx.db.insert("invites", { businessId: b, email: "maya@harbor.example", createdAt: 0 });
      await ctx.db.insert("tasks", { businessId: b, title: "Moodboard", status: "todo", priority: "none", audience: "vendor", order: 1, assignee: { email: "maya@harbor.example", name: "Maya" }, assigneeEmail: "maya@harbor.example", createdAt: 0, updatedAt: 0 } as never);
      const c = await ctx.db.insert("canvases", { businessId: b, name: "Looks", kind: "mood", items: [], rev: 1, files: [], createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("canvasPeople", { businessId: b, canvasId: c, email: "maya@harbor.example", role: "edit", token: "board-token-other-0001", createdAt: 0 });
      const t = await thread(ctx as never, b);
      await ctx.db.insert("messages", { businessId: b, threadId: t, side: "client", name: "Maya", email: "maya@harbor.example", text: "Hello", files: [], createdAt: 2 });
      await ctx.db.insert("msgReads", { businessId: b, threadId: t, who: "maya@harbor.example", name: "Maya", readAt: 3 });
    });
    const tables = ["vendors", "invites", "tasks", "canvasPeople", "messages", "msgReads", "msgThreads", "auditLog"];
    const otherRows = async () => Object.fromEntries(Object.entries(await dump(w, tables)).map(([t, rows]) => [t, (rows as Array<{ businessId?: string }>).filter((r) => r.businessId === b)]));
    const before = await otherRows();
    await del(w.maya);
    await settle(w);
    expect(await otherRows()).toEqual(before);
    expect((await w.t.run((ctx) => ctx.db.query("bellItems").collect())).filter((x) => x.businessId === b)).toEqual([]);
  });

  test("AD-T14 a new invite and sign-up while the run is still going: the new login keeps its own rows (review M2)", async () => {
    const w = await world();
    stub();
    const t = await w.t.run((ctx) => thread(ctx as never, w.A, w.p));
    await del(w.maya); // locked out; the run hasn't started yet
    vi.advanceTimersByTime(1000);
    await w.heston.mutation(api.clients.invite, { email: "maya@harbor.example", name: "Maya Brooks" });
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: "maya@harbor.example", password: "longenoughpassword" } });
    const fresh = await w.t.run(async (ctx) => {
      const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "maya@harbor.example")).first())!;
      await ctx.db.insert("messages", { businessId: w.A, threadId: t, side: "client", name: "Maya Brooks", email: "maya@harbor.example", text: "I'm back", files: [], createdAt: Date.now() });
      await ctx.db.insert("msgReads", { businessId: w.A, threadId: t, who: "maya@harbor.example", name: "Maya Brooks", readAt: Date.now() });
      const task = await ctx.db.insert("tasks", { businessId: w.A, title: "Approve logo", status: "todo", priority: "none", audience: "client", order: 1, assignee: { email: "maya@harbor.example" }, assigneeEmail: "maya@harbor.example", createdAt: Date.now(), updatedAt: Date.now() } as never);
      return { u: u._id, task };
    });
    await settle(w);
    const after = await w.t.run(async (ctx) => ({
      msg: (await ctx.db.query("messages").collect()).find((m) => m.text === "I'm back"),
      reads: await ctx.db.query("msgReads").collect(),
      task: await ctx.db.get(fresh.task),
      ms: await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", fresh.u)).collect(),
    }));
    expect(after.msg).toMatchObject({ name: "Maya Brooks", email: "maya@harbor.example" });
    expect(after.reads).toHaveLength(1);
    expect(after.task?.assigneeEmail).toBe("maya@harbor.example");
    expect(after.ms).toHaveLength(1);
  });

  test("AD-T15 rows still under an address the login had before, then delete: they go too, and nothing lets them back (review M1, L1)", async () => {
    const w = await world();
    stub();
    const t = await w.t.run(async (ctx) => {
      const t = await thread(ctx as never, w.A, w.p);
      await ctx.db.insert("messages", { businessId: w.A, threadId: t, side: "client", name: "Maya Brooks", email: "maya@harbor.example", text: "Before the change", files: [], createdAt: 2 });
      // A change made while the contact rows moved in a job of their own (before Dec 22): the login and memberships moved,
      // the invite etc. stayed.
      vi.advanceTimersByTime(1000);
      const maya = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "maya@harbor.example")).first())!;
      await ctx.db.patch(maya._id, { email: "maya@new.example", pastEmails: [{ email: "maya@harbor.example", until: Date.now() }] });
      for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", "maya@harbor.example")).collect()) await ctx.db.patch(m._id, { email: "maya@new.example" });
      return t;
    });
    await del(w.maya);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({
      invites: [...await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", "maya@harbor.example")).collect(), ...await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", "maya@new.example")).collect()],
      msg: (await ctx.db.query("messages").withIndex("by_thread", (q) => q.eq("threadId", t)).collect())[0],
    }));
    expect(after.invites).toEqual([]);
    expect(after.msg).toMatchObject({ name: "Former client" });
    expect(after.msg.email).toBeUndefined();
    for (const email of ["maya@new.example", "maya@harbor.example"])
      await expect(w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email, password: "longenoughpassword" } })).rejects.toThrow(/hasn't been invited/);
  });

  test("AD-T16 a client of one business and a vendor of another: each business hears its own role and sees its own word (review M3)", async () => {
    const w = await world();
    stub();
    const b = await B(w);
    const { u, as } = await login(w, "pat@both.example", "Pat Lee", "client", [{ b: w.A, role: "client" }, { b, role: "vendor" }]);
    await w.t.run(async (ctx) => {
      for (const [biz, text] of [[w.A, "client note"], [b, "vendor note"]] as const) {
        const projectId = biz === w.A ? w.p : await ctx.db.insert("projects", { businessId: biz, name: "Spot", jobNumber: "1", client: "X", createdAt: 0 } as never);
        const videoId = await ctx.db.insert("videos", { businessId: biz, projectId, title: "Cut", createdAt: 0, updatedAt: 0 } as never);
        const versionId = await ctx.db.insert("versions", { businessId: biz, videoId, number: 1, status: "ready", bunnyGuid: `g-${text}`, fileName: "cut.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never);
        await ctx.db.insert("notes", { businessId: biz, versionId, videoId, kind: "general", text, status: "open", authorName: "Pat Lee", authorId: u, authorKind: "client", createdAt: 0, updatedAt: 0, visibility: "shared" } as never);
      }
    });
    expect(await as.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client" });
    await del(as);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({ notes: await ctx.db.query("notes").collect(), bell: await ctx.db.query("bellItems").collect(), activity: await ctx.db.query("auditLog").collect() }));
    expect(after.notes.map((n) => [n.text, n.authorName]).sort()).toEqual([["client note", "Former client"], ["vendor note", "Former vendor"]]);
    expect(after.bell.map((x) => [x.businessId, x.kind, x.title]).sort()).toEqual([[w.A, "messages", "Pat Lee (client) deleted their portal account."], [b, "vendors", "Pat Lee (vendor) deleted their portal account."]].sort());
    expect(after.activity.map((a) => [a.businessId, a.role]).sort()).toEqual([[w.A, "Client"], [b, "Vendor"]].sort());
  });

  test("AD-T17 a team member's messages, read marker and the conversation's last name are relabelled (Fable H2)", async () => {
    const w = await world();
    stub();
    const { as } = await login(w, "ed@wrangler.example", "Ed Editor", "team", [{ b: w.A, role: "team" }]);
    const t = await w.t.run(async (ctx) => {
      const t = await ctx.db.insert("msgThreads", { businessId: w.A, kind: "project", projectId: w.p, lastAt: 5, lastText: "On it", lastSide: "owner", lastName: "Ed Editor", createdAt: 0 });
      await ctx.db.insert("messages", { businessId: w.A, threadId: t, side: "owner", name: "Wrangler Productions", email: "ed@wrangler.example", text: "Sent as the business", files: [], createdAt: 4 });
      await ctx.db.insert("messages", { businessId: w.A, threadId: t, side: "owner", name: "Ed Editor", email: "ed@wrangler.example", text: "On it", files: [], createdAt: 5 });
      await ctx.db.insert("messages", { businessId: w.A, threadId: t, side: "owner", name: "Heston", email: "heston@wranglerproductions.com", text: "Thanks", files: [], createdAt: 3 });
      await ctx.db.insert("msgReads", { businessId: w.A, threadId: t, who: "owner", name: "Ed Editor", readAt: 5 });
      return t;
    });
    await del(as);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({ msgs: await ctx.db.query("messages").withIndex("by_thread", (q) => q.eq("threadId", t)).collect(), thread: await ctx.db.get(t), reads: await ctx.db.query("msgReads").collect() }));
    expect(after.msgs.map((m) => [m.text, m.name, m.email ?? null])).toEqual([
      ["Thanks", "Heston", "heston@wranglerproductions.com"],
      ["Sent as the business", "Wrangler Productions", null],
      ["On it", "Former team member", null],
    ]);
    expect(after.thread?.lastName).toBe("Former team member");
    expect(after.reads.map((r) => r.name)).toEqual(["Former team member"]);
  });

  test("AD-T18 viewing, download and link history, and the email log, keep no name or address (Fable M4, H1)", async () => {
    const w = await world();
    stub();
    const { maya } = await seedMaya(w);
    const ids = await w.t.run(async (ctx) => {
      const share = (await ctx.db.query("shares").collect())[0];
      const versionId = (await ctx.db.query("versions").collect())[0]._id;
      const videoId = (await ctx.db.query("videos").collect())[0]._id;
      return {
        dl: await ctx.db.insert("downloads", { businessId: w.A, what: "cut", videoId, versionId, shareId: share._id, name: "cut.mp4", viewer: "client", counts: true, who: "Maya Brooks · maya@harbor.example", whoKey: `u:${maya}`, at: 1 }),
        act: await ctx.db.insert("shareActivity", { businessId: w.A, shareId: share._id, kind: "opened", who: "Maya Brooks · maya@harbor.example", whoKey: `u:${maya}`, at: 1 }),
        view: await ctx.db.insert("views", { businessId: w.A, videoId, versionId, shareId: share._id, session: "s1", kind: "client", who: "Maya Brooks", whoKey: `${share._id}:u:${maya}`, startedAt: 1, lastAt: 2, watchedSec: 3, maxSec: 3, lengthSec: 30, completed: false }),
        log: await ctx.db.insert("emailLog", { key: "invoice-sent:1", kind: "invoice", to: "maya@harbor.example", at: 1 }),
        joLog: await ctx.db.insert("emailLog", { key: "invoice-sent:2", kind: "invoice", to: "jo@harbor.example", at: 1 }),
        keyLog: await ctx.db.insert("emailLog", { key: "msg44:t1:maya@harbor.example:5", kind: "msg", to: "maya@harbor.example", at: 1 }),
        noteLine: await (async () => {
          const n = (await ctx.db.query("notes").collect()).find((x) => x.authorId === maya)!;
          await ctx.db.patch(n._id, { shareId: share._id }); // left through the link (an older line has no whoKey)
          return ctx.db.insert("shareActivity", { businessId: w.A, shareId: share._id, kind: "note", who: "Maya Brooks · maya@harbor.example", videoId, noteId: n._id, at: 2 });
        })(),
        brief: await ctx.db.insert("briefs", { businessId: w.A, projectId: w.p, questions: [], answers: {}, step: 1, status: "submitted", submittedBy: "maya@harbor.example", updatedBy: "maya@harbor.example", submits: 1, history: [{ at: 1, text: "Sent back by maya@harbor.example" }, { at: 2, text: "Sent to the client" }], createdAt: 0, updatedAt: 1 }),
      };
    });
    await del(w.maya);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({
      dl: await ctx.db.get(ids.dl), act: await ctx.db.get(ids.act), view: await ctx.db.get(ids.view),
      logs: await ctx.db.query("emailLog").collect(),
      noteLine: await ctx.db.get(ids.noteLine), brief: await ctx.db.get(ids.brief),
    }));
    expect(after.noteLine?.who).toBe("Former client"); // re-check M1: the link's "left a note" line
    expect(after.logs.find((l) => l._id === ids.keyLog)).toMatchObject({ to: "", key: "msg44:t1:former:5" }); // re-check M4
    expect(after.brief).toMatchObject({ history: [{ at: 1, text: "Sent back by Former client" }, { at: 2, text: "Sent to the client" }] }); // re-check M5
    expect([after.brief?.submittedBy, after.brief?.updatedBy]).toEqual([undefined, undefined]);
    for (const r of [after.dl, after.act, after.view]) { expect(r?.who).toBe("Former client"); expect(JSON.stringify(r)).not.toContain(String(maya)); }
    expect(after.logs.filter((l) => l.to === "maya@harbor.example")).toEqual([]);
    expect(after.logs.find((l) => l._id === ids.joLog)?.to).toBe("jo@harbor.example");
    expect(after.logs.find((l) => l.key.startsWith("account-deleted:"))?.to).toBe(""); // the confirmation went, then its address was blanked
    expect(mails.map((m) => m.to)).toEqual(["maya@harbor.example"]);
  });

  test("AD-T19 a booked editor's Review link goes off, and notes left through it become Former vendor (Fable M3)", async () => {
    const w = await world();
    stub();
    const { as } = await login(w, "jordan@crew.example", "Jordan Ellis", "vendor", [{ b: w.A, role: "vendor" }]);
    const ids = await w.t.run(async (ctx) => {
      const vendorId = await ctx.db.insert("vendors", { businessId: w.A, name: "Jordan Ellis", email: "jordan@crew.example", roles: ["Editor"], rates: [], invitedAt: 1, joinedAt: 2, createdAt: 0, updatedAt: 0 } as never);
      const heston = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "heston@wranglerproductions.com")).first())!._id;
      const share = await ctx.db.insert("shares", { businessId: w.A, token: "tok-editor-share-0001", kind: "project", projectId: w.p, access: "comment", who: "link", allVersions: true, downloads: false, emailNewVersions: false, createdBy: heston, createdAt: 0 } as never);
      await ctx.db.insert("vendorBookings", { businessId: w.A, vendorId, projectId: w.p, role: "Editor", start: "2026-12-01", end: "2026-12-05", rate: { cents: 50000, unit: "day" }, status: "accepted", offeredAt: 0, reviewShareId: share, createdAt: 0, updatedAt: 0 });
      const videoId = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Cut", createdAt: 0, updatedAt: 0 } as never);
      const versionId = await ctx.db.insert("versions", { businessId: w.A, videoId, number: 1, status: "ready", bunnyGuid: "g-ed", fileName: "cut.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never);
      await ctx.db.insert("shareActivity", { businessId: w.A, shareId: share, kind: "opened", who: "Jordan Ellis (guest)", whoKey: "g:gk1", at: 0 });
      const view = await ctx.db.insert("views", { businessId: w.A, videoId, versionId, shareId: share, session: "s1", kind: "guest", who: "Jordan Ellis (guest)", whoKey: `${share}:g:gk1`, startedAt: 1, lastAt: 2, watchedSec: 3, maxSec: 3, lengthSec: 30, completed: false });
      const note = await ctx.db.insert("notes", { businessId: w.A, versionId, videoId, kind: "general", text: "Fixed the fade", status: "open", authorName: "Jordan Ellis (guest)", guestKey: "gk1", shareId: share, authorKind: "guest", createdAt: 0, updatedAt: 0, visibility: "shared" } as never);
      const reply = await ctx.db.insert("replies", { businessId: w.A, noteId: note, text: "And the title", authorName: "Jordan Ellis (guest)", guestKey: "gk1", authorKind: "guest", createdAt: 1 });
      // Re-check M3: the editor's reply on the owner's note is theirs; someone else's reply on the editor's note isn't.
      const hestonNote = await ctx.db.insert("notes", { businessId: w.A, versionId, videoId, kind: "general", text: "Trim 2s", status: "open", authorName: "Heston", authorKind: "owner", createdAt: 0, updatedAt: 0, visibility: "shared" } as never);
      const onOwner = await ctx.db.insert("replies", { businessId: w.A, noteId: hestonNote, text: "Done", authorName: "Jordan Ellis (guest)", guestKey: "gk1", authorKind: "guest", createdAt: 2 });
      const other = await ctx.db.insert("replies", { businessId: w.A, noteId: note, text: "Looks good", authorName: "Pat (guest)", guestKey: "gk2", authorKind: "guest", createdAt: 3 });
      return { share, note, reply, onOwner, other, view };
    });
    await del(as);
    const sh = await w.t.run((ctx) => ctx.db.get(ids.share));
    expect(sh?.offAt).toBeTruthy(); // off in the same call
    expect(sh?.token).not.toBe("tok-editor-share-0001"); // and a new token: switching it back on doesn't revive the bookmark
    await settle(w);
    const after = await w.t.run(async (ctx) => ({ note: await ctx.db.get(ids.note), reply: await ctx.db.get(ids.reply), onOwner: await ctx.db.get(ids.onOwner), other: await ctx.db.get(ids.other), view: await ctx.db.get(ids.view) }));
    expect([after.onOwner?.authorName, after.other?.authorName, after.view?.who]).toEqual(["Former vendor", "Pat (guest)", "Former vendor"]);
    expect(after.other?.guestKey).toBe("gk2");
    expect([after.note?.authorName, after.reply?.authorName]).toEqual(["Former vendor", "Former vendor"]);
    expect([after.note?.guestKey, after.reply?.guestKey]).toEqual([undefined, undefined]);
  });

  test("AD-T20 a login with no access left can still delete itself, and a client taken off stays a client (Fable M1, M7)", async () => {
    const w = await world();
    stub();
    const ed = await login(w, "ed@wrangler.example", "Ed Editor", "team", [{ b: w.A, role: "team", revoked: true }]);
    expect(await ed.as.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "team", businesses: [], blocked: null });
    expect(await del(ed.as)).toEqual({ ok: true });
    const cara = await login(w, "cara@harbor.example", "Cara", "client", [{ b: w.A, role: "client", revoked: true }]);
    expect(await cara.as.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client", label: "Former client" });
    await settle(w);
    expect(await w.t.run((ctx) => ctx.db.get(ed.u))).toBeNull();
    expect(await w.t.run((ctx) => ctx.db.query("bellItems").collect())).toEqual([]); // no business to tell
  });

  test("AD-T21 a co-owner with a business deletion waiting, and the demo, are refused (review L8, Fable L9)", async () => {
    const w = await world();
    stub();
    const b = await B(w);
    const co = await login(w, "co@other.example", "Co Owner", "owner", [{ b, role: "owner" }]);
    expect(await co.as.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "owner", blocked: null });
    await w.t.run((ctx) => ctx.db.insert("businessDeletions", { businessId: b, name: "Other Films", ownerEmail: "co@other.example", requestedBy: "Co Owner", requestedAt: 0, deleteAt: Date.now() + 86_400_000, status: "scheduled" }));
    expect(await co.as.query(api.accountDeletion.preview, {})).toMatchObject({ blocked: "scheduled", ownerOf: ["Other Films"] });
    await expect(del(co.as)).rejects.toThrow(/asked to delete Other Films/);
    vi.stubEnv("DEMO_MODE", "1"); vi.stubEnv("ALLOWED_EMAILS", ""); vi.stubEnv("PLATFORM_ADMINS", ""); vi.stubEnv("RESEND_API_KEY", "");
    try {
      expect((await w.maya.query(api.accountDeletion.preview, {}))?.blocked).toBe("demo");
      await expect(del(w.maya)).rejects.toThrow(/demo/);
    } finally { vi.unstubAllEnvs(); }
    expect(await w.t.run((ctx) => ctx.db.query("accountDeletions").collect())).toEqual([]);
  });

  test("AD-T22 the old password no longer signs in; pending invites to start a business are revoked (review L2)", async () => {
    const w = await world();
    stub();
    await w.heston.mutation(api.clients.invite, { email: "kim@harbor.example", name: "Kim" });
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: "kim@harbor.example", password: "longenoughpassword" } });
    const kim = await w.t.run(async (ctx) => {
      const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "kim@harbor.example")).first())!;
      await ctx.db.insert("businessInvites", { email: "kim@harbor.example", business: "Kim's Studio", createdAt: Date.now(), sentAt: Date.now(), expiresAt: Date.now() + 86_400_000 });
      return `${u._id}|${await ctx.db.insert("authSessions", { userId: u._id, expirationTime: Date.now() + 3_600_000 })}`;
    }).then((sub) => w.t.withIdentity({ subject: sub }));
    expect(await del(kim)).toEqual({ ok: true });
    await settle(w);
    await expect(w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email: "kim@harbor.example", password: "longenoughpassword" } })).rejects.toThrow();
    expect((await w.t.run((ctx) => ctx.db.query("businessInvites").collect()))[0].revokedAt).toBeTruthy();
  });

  test("AD-T23 the run: a step from an older run stops; a stopped run can be restarted; the mail is tried again; replay (review L7, Fable M2, M8)", async () => {
    const w = await world();
    stub();
    const { note } = await seedMaya(w);
    // The confirmation fails once, then goes.
    let fail = 1;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      if (String(url).includes("resend")) { if (fail-- > 0) return new Response("{}", { status: 500 }); const b = JSON.parse(init?.body ?? "{}"); mails.push({ to: [b.to].flat()[0], subject: b.subject, text: b.text }); }
      return new Response(JSON.stringify({ id: "em" }), { status: 200 });
    }));
    await del(w.maya);
    const id = await w.t.run(async (ctx) => {
      for (const j of await ctx.db.system.query("_scheduled_functions").collect()) if (j.name.includes("accountDeletion") && j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
      return (await ctx.db.query("accountDeletions").collect())[0]._id;
    });
    await w.t.mutation(internal.accountDeletion.step, { deletionId: id, run: "an-older-run" }); // ignored
    expect((await w.t.run((ctx) => ctx.db.get(id)))?.tableIndex).toBe(0);
    // Five sweeps without progress: stopped, Site watch told; then restarted by hand and finished.
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(31 * 60_000);
      await w.t.mutation(internal.accountDeletion.sweep, {});
      await w.t.run(async (ctx) => { for (const j of await ctx.db.system.query("_scheduled_functions").collect()) if (j.name.includes("accountDeletion:step") && j.state.kind === "pending") await ctx.scheduler.cancel(j._id); });
    }
    expect(await w.t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "failed", email: "maya@harbor.example" });
    expect(await w.t.mutation(internal.accountDeletion.restart, { deletionId: id })).toBe(true);
    await settle(w);
    expect(await w.t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "done" });
    expect((await w.t.run((ctx) => ctx.db.get(note)))?.authorName).toBe("Former client");
    expect(mails.map((m) => m.to)).toEqual(["maya@harbor.example"]); // the second try went
    expect((await w.t.run((ctx) => ctx.db.get(id)))?.email).toBeUndefined();
    // Replay (after a restore): Jo's login is deleted again without telling the business twice.
    const jo = await w.t.run(async (ctx) => (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "jo@harbor.example")).first())!._id);
    expect(Object.values(await w.t.mutation(internal.accountDeletion.replay, { userIds: [jo] }))).toEqual(["would delete: client login in 1 business(es)"]); // dry run by default
    expect(await w.jo.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client" });
    expect(Object.values(await w.t.mutation(internal.accountDeletion.replay, { userIds: [jo], dryRun: false }))).toEqual(["deleted again"]);
    await settle(w);
    expect(await w.jo.query(api.accountDeletion.preview, {})).toBeNull();
    expect((await w.t.run((ctx) => ctx.db.query("auditLog").collect())).filter((a) => a.who === "Jo")).toEqual([]);
  });

  test("AD-T24 an address another login used before or holds now: that login's rows stay (re-check M2)", async () => {
    const w = await world();
    stub();
    // Jo used maya@harbor.example before Maya: Jo changed away from it at T1, and Maya signed up with it later.
    const { joTask, joMsg, mayaMsg } = await w.t.run(async (ctx) => {
      const t = await thread(ctx as never, w.A, w.p);
      const joMsg = await ctx.db.insert("messages", { businessId: w.A, threadId: t, side: "client", name: "Jo", email: "maya@harbor.example", text: "Jo, long ago", files: [], createdAt: 1 });
      const joTask = await ctx.db.insert("tasks", { businessId: w.A, title: "Jo's task", status: "todo", priority: "none", audience: "client", order: 1, assignee: { email: "maya@harbor.example" }, assigneeEmail: "maya@harbor.example", createdAt: 0, updatedAt: 0 } as never);
      vi.advanceTimersByTime(1000);
      const jo = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "jo@harbor.example")).first())!;
      await ctx.db.patch(jo._id, { pastEmails: [{ email: "maya@harbor.example", from: 0, until: Date.now() }] });
      vi.advanceTimersByTime(1000);
      const mayaMsg = await ctx.db.insert("messages", { businessId: w.A, threadId: t, side: "client", name: "Maya Brooks", email: "maya@harbor.example", text: "Maya", files: [], createdAt: 2 });
      return { joTask, joMsg, mayaMsg };
    });
    // And Sam holds Maya's old address now (Maya changed away from it; Sam took it): Sam's invite and link place stay.
    await w.t.run(async (ctx) => {
      const maya = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "maya@harbor.example")).first())!;
      await ctx.db.patch(maya._id, { pastEmails: [{ email: "sam@elsewhere.example", from: 0, until: Date.now() - 500 }] });
    });
    const samBefore = await w.t.run((ctx) => ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", "sam@elsewhere.example")).collect());
    await del(w.maya);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({
      joMsg: await ctx.db.get(joMsg), mayaMsg: await ctx.db.get(mayaMsg), joTask: await ctx.db.get(joTask),
      sam: await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", "sam@elsewhere.example")).collect(),
    }));
    expect([after.joMsg?.name, after.mayaMsg?.name]).toEqual(["Jo", "Former client"]);
    expect(after.joTask?.assigneeEmail).toBe("maya@harbor.example");
    expect(after.sam).toEqual(samBefore);
    expect(await w.sam.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client" });
  });
});
