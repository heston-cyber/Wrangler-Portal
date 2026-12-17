// Delete my account (Dec 16; read-back approved Dec 16 11:13 PM CT). Tests AD-T1 to AD-T10 (AD-T11 pages:
// tests/accountDeletionPages.test.tsx; AD-T12 is Heston's own try on the preview).
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { world } from "./payHarness";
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
const settle = (w: W) => w.t.finishAllScheduledFunctions(vi.runAllTimers, 500);
const B = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("businesses").collect()).find((b) => b.slug === "other")!._id);
const dump = (w: W, tables: string[]) => w.t.run(async (ctx) => {
  const out: Record<string, unknown[]> = {};
  for (const t of tables) out[t] = await ctx.db.query(t as "notes").collect();
  return JSON.parse(JSON.stringify(out));
});

/** Fields that point at a login or hold an email, read from the schema (the same walk the map test uses). */
type Val = { kind: string; tableName?: string; fields?: Record<string, Val>; element?: Val; members?: Val[]; value?: Val };
function personFields(val: Val | undefined, path: string[], out: string[]) {
  if (!val) return;
  const last = path[path.length - 1] ?? "";
  if (val.kind === "id" && val.tableName === "users") out.push(path.join("."));
  else if (val.kind === "string" && /email/i.test(last)) out.push(path.join("."));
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
    const keepTables = Object.entries(ACCOUNT_MAP).filter(([t, m]) => m.action === "keep" && t !== "accountDeletions").map(([t]) => t);
    const before = await dump(w, keepTables);
    expect(await w.maya.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client", label: "Former client", businesses: ["Wrangler Productions"], blocked: null });

    expect(await w.maya.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).toEqual({ ok: true });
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
    expect(left.run.email).toBeUndefined();
    expect(left.run.userId).toBeUndefined();
    // AD-T3: every kept table is byte for byte what it was (signed documents, invoices, approvals, contact records).
    expect(await dump(w, keepTables)).toEqual(before);
    // AD-T9: one email, to them only.
    expect(mails.map((m) => [m.to, m.subject])).toEqual([["maya@harbor.example", "Your WranglerPortal account is deleted"]]);
    expect(mails[0].text).toContain("doesn't cancel a contract or a bill");
  });

  test("AD-T2 signing up again needs a new invite, and a new invite works", async () => {
    const w = await world();
    stub();
    await w.maya.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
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
    await jordan.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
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
    await ed.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
    await expect(ed.query(api.library.overview, {})).rejects.toThrow(/Not allowed|Sign in/);
    await settle(w);
    const after = await w.t.run(async (ctx) => ({
      team: await ctx.db.query("projectTeam").collect(),
      activity: (await ctx.db.query("auditLog").collect()).sort((a, b) => a.at - b.at),
      task: await ctx.db.get(task),
      bell: await ctx.db.query("bellItems").collect(),
    }));
    expect(after.team).toEqual([]);
    expect(after.activity[0]).toMatchObject({ who: "Former team member", text: "sent a review link" });
    expect(after.activity[0].userId).toBeUndefined();
    expect(after.task).toMatchObject({ title: "Colour pass" });
    expect(after.task?.assigneeEmail).toBeUndefined();
    expect(after.bell.map((b) => [b.userId === u, b.title])).toEqual([[false, "Ed Editor (team member) deleted their portal account."]]);
  });

  test("AD-T6 the only owner is sent to delete the business, and the admin login can't be deleted; nothing changes", async () => {
    const w = await world();
    stub();
    expect(await w.boss.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "owner", blocked: "onlyOwner", ownerOf: ["Other Films"] });
    await expect(w.boss.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).rejects.toThrow(/only owner of Other Films.*Your data/);
    expect((await w.heston.query(api.accountDeletion.preview, {}))?.blocked).toBe("admin");
    await expect(w.heston.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).rejects.toThrow(/admin login/);
    const n = await w.t.run(async (ctx) => ({ users: (await ctx.db.query("users").collect()).length, ms: (await ctx.db.query("memberships").collect()).length, runs: (await ctx.db.query("accountDeletions").collect()).length }));
    expect(n).toEqual({ users: 5, ms: 5, runs: 0 });
  });

  test("AD-T7 self only: nobody and a login with no side are refused; one client deleting leaves the others", async () => {
    const w = await world();
    stub();
    await expect(w.t.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).rejects.toThrow(/Sign in first/);
    const strangerSub = await w.t.run(async (ctx) => { const u = await ctx.db.insert("users", { email: "nobody@x.example" }); return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`; });
    await expect(w.t.withIdentity({ subject: strangerSub }).mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).rejects.toThrow(/Not allowed/);
    expect(await w.t.query(api.accountDeletion.preview, {})).toBeNull();
    await w.jo.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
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
    await expect(w.maya.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).rejects.toThrow(/a lot in one hour/);
    expect(await w.maya.query(api.accountDeletion.preview, {})).toMatchObject({ kind: "client" });
  });

  test("AD-T10 a run that stops part way: already locked out, and the hourly sweep finishes it", async () => {
    const w = await world();
    stub();
    const { note } = await seedMaya(w);
    await w.maya.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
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
    expect(run).toMatchObject({ status: "done", attempts: 2 });
    expect((await w.t.run((ctx) => ctx.db.get(note)))?.authorName).toBe("Former client");
  });
});
