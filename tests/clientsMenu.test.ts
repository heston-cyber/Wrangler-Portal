// D247 (Heston, Dec 6): the side menu's Clients tree, client › project. `clients.menu` answers the owner and a team
// member with Clients on; the projects come along only with Projects on; nobody else gets anything, and one business
// never sees another's clients or projects.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { canAskClientsMenu, projectTabsFor, treeKindHere, treeKindsFor, type Perms } from "../src/lib/teamAccess";
import { PERMS } from "../convex/lib/perms";

const api = anyApi;
beforeAll(async () => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) }] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type W = Awaited<ReturnType<typeof world>>;
type Sent = { to: string; subject: string; text: string };
type Row = { _id: string; name: string; projects: { _id: string; label: string }[] };
const stub = (mails: Sent[]) => vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, text: b.text }); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }
  return new Response("{}", { status: 500 });
}));
const settle = async (w: W) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
const PW = "longenoughpassword";
const codeIn = (m: Sent) => /\b(\d{6})\b/.exec(m.text)![1];

/** Someone joins the team as `role` (the same steps as team.test.ts). Returns their session and membership. */
async function join(w: W, mails: Sent[], email: string, role: "producer" | "editor" | "bookkeeper") {
  expect(await w.heston.mutation(api.team.invite, { email, name: "Riley Chen", role })).toMatchObject({ ok: true });
  await settle(w);
  await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email, password: PW, name: "Riley Chen" } });
  const code = codeIn(mails.filter((m) => m.to === email).pop()!);
  await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "email-verification", email, code } });
  const sub = await w.t.run(async (ctx) => {
    const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).unique())!;
    return `${u._id}|${await ctx.db.insert("authSessions", { userId: u._id, expirationTime: Date.now() + 3_600_000 })}`;
  });
  const membershipId = (await w.heston.query(api.team.page, {})).members.find((m: { email: string }) => m.email === email).membershipId as Id<"memberships">;
  return { as: w.t.withIdentity({ subject: sub }), membershipId };
}

/** More of Heston's world, and a client and project of the other business. */
async function more(w: W) {
  return w.t.run(async (ctx) => {
    const B = (await ctx.db.query("businesses").collect()).find((b) => b.slug === "other")!._id;
    const acme = await ctx.db.insert("clients", { businessId: w.A, name: "Acme Trails", createdAt: 1 });
    const zed = await ctx.db.insert("clients", { businessId: w.A, name: "Zed Outfitters", createdAt: 2 }); // no projects
    const older = await ctx.db.insert("projects", { businessId: w.A, name: "Holiday", jobNumber: "26131", client: "Harbor Coffee", clientId: w.harbor, createdAt: 5, updatedAt: 50 });
    const newer = await ctx.db.insert("projects", { businessId: w.A, name: "Spring", client: "Harbor Coffee", clientId: w.harbor, createdAt: 6, updatedAt: 90 });
    const trail = await ctx.db.insert("projects", { businessId: w.A, name: "Trail film", client: "Acme Trails", clientId: acme, createdAt: 7 });
    const loose = await ctx.db.insert("projects", { businessId: w.A, name: "Renewals admin", createdAt: 8 }); // no client: not in the tree
    const juniper = await ctx.db.insert("clients", { businessId: B, name: "Juniper", createdAt: 3 });
    const theirs = await ctx.db.insert("projects", { businessId: B, name: "Juniper spot", client: "Juniper", clientId: juniper, createdAt: 9 });
    return { acme, zed, older, newer, trail, loose, juniper, theirs };
  });
}

describe("D247 · the Clients menu tree", () => {
  test("T-CM.1 the owner gets every client A–Z, each with its own projects, the most recently worked on first", async () => {
    const w = await world();
    const ids = await more(w);
    const menu = await w.heston.query(api.clients.menu, {}) as Row[];
    expect(menu.map((c) => c.name)).toEqual(["Acme Trails", "Harbor Coffee", "Zed Outfitters"]);
    expect(menu[0].projects).toEqual([{ _id: ids.trail, label: "Trail film" }]);
    expect(menu[1].projects.map((p) => p.label)).toEqual(["Spring", "26131 Holiday", "26127 Launch"]); // updated 90, 50, then made at 0
    expect(menu[2].projects).toEqual([]);
    // only names and ids: nothing about people, money or what's waiting
    expect(Object.keys(menu[1]).sort()).toEqual(["_id", "name", "picture", "projects"]);
    expect(Object.keys(menu[1].projects[0]).sort()).toEqual(["_id", "label"]);
    expect(JSON.stringify(menu)).not.toContain("Renewals admin"); // a project with no client isn't under any client
  });

  test("T-CM.2 two businesses never cross: each owner's tree holds only their own clients and projects", async () => {
    const w = await world();
    await more(w);
    const mine = JSON.stringify(await w.heston.query(api.clients.menu, {}));
    expect(mine).not.toMatch(/Juniper/);
    const theirs = await w.boss.query(api.clients.menu, {}) as Row[];
    expect(theirs.map((c) => c.name)).toEqual(["Juniper"]);
    expect(theirs[0].projects.map((p) => p.label)).toEqual(["Juniper spot"]);
    expect(JSON.stringify(theirs)).not.toMatch(/Harbor|Acme|Zed|Launch|Holiday|Spring|Trail/);
  });

  test("T-CM.3 nobody signed out, no client and no stranger to the business gets the tree", async () => {
    const w = await world();
    await more(w);
    await expect(w.t.query(api.clients.menu, {})).rejects.toThrow(/Sign in/);
    for (const client of [w.maya, w.jo, w.sam]) await expect(client.query(api.clients.menu, {})).rejects.toThrow(/Not allowed/);
  });

  test("T-CM.4 team: Clients on opens the tree; the projects in it need Projects too; an Editor and a Bookkeeper get nothing", async () => {
    const w = await world();
    await more(w);
    const mails: Sent[] = [];
    stub(mails);
    // A Producer has Clients and Projects by default: the whole tree.
    const pr = await join(w, mails, "riley@chen.example", "producer");
    const full = await pr.as.query(api.clients.menu, {}) as Row[];
    expect(full.map((c) => c.name)).toEqual(["Acme Trails", "Harbor Coffee", "Zed Outfitters"]);
    expect(full[1].projects).toHaveLength(3);
    // Projects off for her: the clients stay, with no project under any of them.
    await w.heston.mutation(api.team.setPerm, { membershipId: pr.membershipId, perm: "projects", on: false });
    const namesOnly = await pr.as.query(api.clients.menu, {}) as Row[];
    expect(namesOnly.map((c) => c.name)).toEqual(["Acme Trails", "Harbor Coffee", "Zed Outfitters"]);
    expect(namesOnly.every((c) => c.projects.length === 0)).toBe(true);
    expect(JSON.stringify(namesOnly)).not.toMatch(/Launch|Holiday|Spring|Trail film/);
    // Clients off for her: refused.
    await w.heston.mutation(api.team.setPerm, { membershipId: pr.membershipId, perm: "clients", on: false });
    await expect(pr.as.query(api.clients.menu, {})).rejects.toThrow(/Not allowed/);
    // …and Projects on its own doesn't open it: the tree is Clients'.
    await w.heston.mutation(api.team.setPerm, { membershipId: pr.membershipId, perm: "projects", on: true });
    await expect(pr.as.query(api.clients.menu, {})).rejects.toThrow(/Not allowed/);
    // A Bookkeeper (Clients off by default) is refused; with Clients on she gets the clients, and no projects (Projects is off).
    const bk = await join(w, mails, "bea@books.example", "bookkeeper");
    await expect(bk.as.query(api.clients.menu, {})).rejects.toThrow(/Not allowed/);
    await w.heston.mutation(api.team.setPerm, { membershipId: bk.membershipId, perm: "clients", on: true });
    const bkMenu = await bk.as.query(api.clients.menu, {}) as Row[];
    expect(bkMenu).toHaveLength(3);
    expect(bkMenu.every((c) => c.projects.length === 0)).toBe(true);
    // An Editor works on assigned projects only: never the whole client list (Clients can't be switched on for an Editor at all).
    const ed = await join(w, mails, "eddie@cuts.example", "editor");
    await expect(ed.as.query(api.clients.menu, {})).rejects.toThrow(/Not allowed/);
    await expect(w.heston.mutation(api.team.setPerm, { membershipId: ed.membershipId, perm: "clients", on: true })).rejects.toThrow(/assigned projects only/);
    await expect(ed.as.query(api.clients.menu, {})).rejects.toThrow(/Not allowed/);
  }, 60_000);

  test("T-CM.5 a project pointing at another business's client shows in neither tree, and no name crosses", async () => {
    const w = await world();
    const ids = await more(w);
    await w.t.run(async (ctx) => {
      const B = (await ctx.db.query("businesses").collect()).find((b) => b.slug === "other")!._id;
      await ctx.db.insert("projects", { businessId: w.A, name: "Stray of ours", clientId: ids.juniper, createdAt: 10 }); // ours, pointing at their client
      await ctx.db.insert("projects", { businessId: B, name: "Stray of theirs", clientId: w.harbor, createdAt: 11 }); // theirs, pointing at our client
    });
    const mine = await w.heston.query(api.clients.menu, {}) as Row[];
    expect(JSON.stringify(mine)).not.toMatch(/Juniper|Stray/);
    expect(mine.find((c) => c.name === "Harbor Coffee")!.projects.map((p) => p.label)).toEqual(["Spring", "26131 Holiday", "26127 Launch"]);
    const theirs = await w.boss.query(api.clients.menu, {}) as Row[];
    expect(theirs.map((c) => c.name)).toEqual(["Juniper"]);
    expect(theirs[0].projects.map((p) => p.label)).toEqual(["Juniper spot"]);
    expect(JSON.stringify(theirs)).not.toMatch(/Harbor|Stray/);
  });

  test("T-CM.6 the menu asks only when the backend answers: the Shell's rule agrees with clients.menu for every role and switch", async () => {
    const w = await world();
    await more(w);
    const mails: Sent[] = [];
    stub(mails);
    // the Shell's rule, fed the way usePerms feeds it (src/lib/teamAccess.ts)
    const ALL = Object.fromEntries(PERMS.map((p) => [p, true])) as Perms;
    const asks = async (as: W["heston"]) => {
      const me = await as.query(api.users.me, {});
      const a = me?.role === "team" && me.team ? { perms: me.team.perms as Perms, team: true, role: me.team.role as string, loading: false } : { perms: ALL, team: false, role: null, loading: false };
      return canAskClientsMenu(a);
    };
    const answers = async (as: W["heston"]) => as.query(api.clients.menu, {}).then(() => true, (e: Error) => { if (/Not allowed/.test(e.message)) return false; throw e; });
    const agree = async (as: W["heston"], expected: boolean) => { expect(await asks(as)).toBe(expected); expect(await answers(as)).toBe(expected); };
    await agree(w.heston, true);
    const pr = await join(w, mails, "riley@chen.example", "producer");
    await agree(pr.as, true);
    await w.heston.mutation(api.team.setPerm, { membershipId: pr.membershipId, perm: "clients", on: false });
    await agree(pr.as, false);
    const bk = await join(w, mails, "bea@books.example", "bookkeeper");
    await agree(bk.as, false);
    await w.heston.mutation(api.team.setPerm, { membershipId: bk.membershipId, perm: "clients", on: true });
    await agree(bk.as, true);
    const ed = await join(w, mails, "eddie@cuts.example", "editor");
    await agree(ed.as, false);
    // never while it's still unknown who is asking
    expect(canAskClientsMenu({ perms: ALL, team: false, role: null, loading: true })).toBe(false);
    // and an Editor is never asked for, even if a Clients switch were somehow on
    expect(canAskClientsMenu({ perms: ALL, team: true, role: "editor", loading: false })).toBe(false);
  }, 60_000);

  test("T-CM.7 what the tree lists inside a project is the project page's own tabs, by the same switches", () => {
    const ALL = Object.fromEntries(PERMS.map((p) => [p, true])) as Perms;
    const keys = (perms: Perms, stripe: boolean) => projectTabsFor(perms, stripe).map((t) => t.key);
    expect(keys(ALL, true)).toEqual(["overview", "tasks", "cuts", "documents", "invoices", "delivery", "ledger"]);
    expect(keys(ALL, false)).toEqual(["overview", "tasks", "cuts", "documents", "delivery", "ledger"]); // no Stripe: no Invoices
    expect(keys({ ...ALL, payments: false }, true)).not.toContain("invoices");
    expect(keys({ ...ALL, projects: false }, true)).not.toContain("tasks");
    expect(keys({ ...ALL, value: false }, true)).not.toContain("ledger");
    expect(keys({ ...ALL, clients: false }, true)).not.toContain("ledger");
  });

  test("D248 step 9: the tree lists the project page's kinds, each opening its tab, by the page's own switches", () => {
    const ALL = Object.fromEntries(PERMS.map((p) => [p, true])) as Perms;
    const labels = (perms: Perms, stripe: boolean) => treeKindsFor(perms, stripe).map((t) => t.label);
    expect(labels(ALL, true)).toEqual(["Tasks", "Cuts", "Documents", "Invoices", "Shoots", "To-do lists", "Canvas", "Delivery"]); // S9 1253:169341
    expect(labels(ALL, false)).not.toContain("Invoices");
    expect(labels({ ...ALL, payments: false }, true)).not.toContain("Invoices");
    expect(labels({ ...ALL, shoots: false }, true)).not.toContain("Shoots");
    expect(labels({ ...ALL, projects: false }, true)).toEqual(["Cuts", "Documents", "Invoices", "Shoots", "Delivery"]);
    // every key is one the project page answers, and the page knows which one it's on
    const tabs = new Set(["tasks", "cuts", "documents", "invoices", "shoots", "delivery"]);
    for (const t of treeKindsFor(ALL, true)) {
      const [k, v] = t.key.split("=");
      expect(k === "tab" ? tabs.has(v!) : ["todo", "canvas"].includes(v!)).toBe(true);
      expect(treeKindHere(`?${t.key}`)).toBe(t.key);
    }
    expect(treeKindHere("")).toBe("");
  });
});
