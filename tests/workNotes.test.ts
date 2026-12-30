// WP Notes (M1, Dec 22; plan "WP - Notes and Meetings Plan", brief M1-T1..M1-T7). The server side: what a note keeps, who
// sees it, search, tasks from a note, files, and that a private note is its author's alone everywhere.
import { describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { internal } from "../convex/_generated/api";
import { world as base } from "./payHarness";
import { PERMS, SUGGESTED, LOCKED_OFF, type Perm } from "../convex/lib/perms";
import { cleanBody, cleanTags, safeHref, snippetOf, tidyName, whole } from "../convex/lib/noteBody";
import { canOpen } from "../src/lib/teamAccess";

const api = anyApi;
const world = async () => { const w = await base(); return { ...w, B: await w.t.run(async (ctx) => (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id) }; };
type W = Awaited<ReturnType<typeof world>>;
const p = (text: string, marks?: unknown[]) => ({ type: "paragraph", content: [{ type: "text", text, ...(marks ? { marks } : {}) }] });
const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });
const list = async (who: any) => (await who.query(api.workNotes.list, {})).notes as any[];
const titles = async (who: any) => (await list(who)).map((n) => n.title).sort();

async function teamUser(w: W, email: string, on: Perm[], role: "producer" | "editor" | "bookkeeper" = "producer", biz?: Id<"businesses">) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: biz ?? w.A, email, userId: u, role: "team", teamRole: role, perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])), createdAt: 1 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return Object.assign(w.t.withIdentity({ subject: sub }), { uid: sub.split("|")[0] as Id<"users"> });
}
/** A note with a name and words, team or private. */
async function note(who: any, title: string, text: string, o: { team?: boolean; clientId?: string; projectId?: string } = {}) {
  const id = await who.mutation(api.workNotes.create, { title, ...(o.clientId ? { clientId: o.clientId } : {}), ...(o.projectId ? { projectId: o.projectId } : {}) });
  await who.mutation(api.workNotes.save, { noteId: id, rev: 1, title, body: doc(p(text)) });
  if (o.team) await who.mutation(api.workNotes.update, { noteId: id, private: false });
  return id as string;
}
const upload = (w: W, type = "image/png", bytes = "x") => w.t.run(async (ctx) => {
  const id = await ctx.storage.store(new Blob([bytes], { type }));
  await ctx.db.patch(id as never, { contentType: type } as never); // the test storage doesn't keep a file's kind; Convex does
  return id;
});
const alive = (w: W, id: string) => w.t.run(async (ctx) => !!(await ctx.db.system.get(id as Id<"_storage">)));

describe("WP Notes (M1)", () => {
  test("M1-T1 a note is made private, written, renamed, pinned, put in a folder, tagged and deleted; all of it holds", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.workNotes.create, {});
    expect(await list(w.heston)).toMatchObject([{ _id: id, title: "", private: true, mine: true, pinned: false, folder: null }]);
    const body = doc({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Plan" }] }, p("Bring the dome light", [{ type: "bold" }]),
      { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [p("Book van")] }] }, { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p("three")] }] });
    expect(await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 1, title: "  Lighting   plan ", body })).toEqual({ rev: 2, conflict: false });
    await w.heston.mutation(api.workNotes.update, { noteId: id, pinned: true, folder: " Gear ", tags: ["#light", "Light", "dome"] });
    const n = await w.heston.query(api.workNotes.get, { noteId: id });
    expect(n).toMatchObject({ title: "Lighting plan", pinned: true, folder: "Gear", tags: ["light", "dome"], rev: 2, snippet: "Plan Bring the dome light Book van three" });
    expect(JSON.parse(n.body)).toEqual(JSON.parse(body));
    await w.heston.mutation(api.workNotes.update, { noteId: id, pinned: false, folder: null, tags: [] });
    expect((await list(w.heston))[0]).toMatchObject({ pinned: false, folder: null, tags: [] });
    // An older copy never overwrites a newer one: it's told, and nothing is written.
    expect(await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 1, title: "Old", body: doc(p("old")) })).toEqual({ rev: 2, conflict: true });
    expect((await w.heston.query(api.workNotes.get, { noteId: id })).title).toBe("Lighting plan");
    await w.heston.mutation(api.workNotes.remove, { noteId: id });
    expect(await list(w.heston)).toEqual([]);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("workNoteBodies").collect()).length)).toBe(0);
  });

  test("M1-T2 a note on a client and a project shows on both; the names show only to someone who may open those", async () => {
    const w = await world();
    const id = await note(w.heston, "Kickoff", "tone", { team: true, clientId: w.harbor, projectId: w.p });
    expect((await w.heston.query(api.workNotes.linked, { clientId: w.harbor })).map((n: any) => n._id)).toEqual([id]);
    expect((await w.heston.query(api.workNotes.linked, { projectId: w.p })).map((n: any) => n._id)).toEqual([id]);
    const only = await teamUser(w, "only@x.example", ["notes"]);
    expect(await list(only)).toMatchObject([{ title: "Kickoff", client: null, project: null }]);
    await expect(only.query(api.workNotes.linked, { projectId: w.p })).rejects.toThrow(/Not allowed/);
    await expect(only.mutation(api.workNotes.update, { noteId: id, clientId: null })).rejects.toThrow(/Not allowed/);
    await expect(only.mutation(api.workNotes.create, { projectId: w.p })).rejects.toThrow(/Not allowed/);
    expect(await only.query(api.workNotes.choices, {})).toEqual({ clients: null, projects: null });
    await w.heston.mutation(api.workNotes.update, { noteId: id, clientId: null, projectId: null });
    expect(await w.heston.query(api.workNotes.linked, { projectId: w.p })).toEqual([]);
    // A project that's gone just leaves the note without one.
    await w.heston.mutation(api.workNotes.update, { noteId: id, projectId: w.p });
    await w.t.run(async (ctx) => { await ctx.db.delete(w.p); });
    expect(await w.heston.query(api.workNotes.get, { noteId: id })).toMatchObject({ project: null });
  });

  test("M1-T3 search finds a word only in the body, with 80 matching notes in another business and 80 private ones", async () => {
    const w = await world();
    const mate = await teamUser(w, "mate@x.example", ["notes"]);
    await w.t.run(async (ctx) => {
      const boss = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "boss@other.example")).first())!._id;
      for (let i = 0; i < 80; i++) for (const [businessId, authorId, priv] of [[w.B, boss, false], [w.A, mate.uid, true]] as const) {
        const noteId = await ctx.db.insert("workNotes", { businessId, authorId, authorName: "x", title: `Hidden ${i}`, snippet: "", private: priv, rev: 1, createdAt: 0, updatedAt: 9e12 });
        await ctx.db.insert("workNoteBodies", { businessId, noteId, authorId, private: priv, body: "{}", text: "zoetrope" });
      }
    });
    const id = await note(w.heston, "Ideas", "Try the zoetrope rig", { team: true });
    const mine = await note(w.heston, "Mine", "zoetrope too");
    expect((await w.heston.query(api.workNotes.search, { text: "zoetrope" })).map((n: any) => n._id).sort()).toEqual([id, mine].sort());
    expect((await w.boss.query(api.workNotes.search, { text: "zoetrope" })).every((n: any) => n.title.startsWith("Hidden"))).toBe(true);
    expect((await w.heston.query(api.workNotes.search, { text: "Ideas" })).map((n: any) => n._id)).toEqual([id]); // its name too
    expect(await w.heston.query(api.workNotes.search, { text: "  " })).toEqual([]);
  });

  test("M1-T4 a line becomes a task that links back; the client's and vendor's tasks carry no trace of the note", async () => {
    const w = await world();
    const id = await note(w.heston, "Secret plan title", "x", { team: true, projectId: w.p });
    const taskId = await w.heston.mutation(api.workNotes.makeTask, { noteId: id, text: " Rent  a dome " });
    expect(await w.heston.query(api.work.get, { taskId })).toMatchObject({ title: "Rent a dome", audience: "team", fromNote: { _id: id, title: "Secret plan title" } });
    expect((await w.heston.query(api.workNotes.get, { noteId: id })).tasks).toEqual([{ _id: taskId, title: "Rent a dome", done: false }]);
    // Shown to the client on purpose, and to a vendor.
    await w.t.run(async (ctx) => {
      const boss = (await ctx.db.query("users").first())!._id;
      const s = await ctx.db.insert("shares", { businessId: w.A, token: "tok-notes-1", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: boss });
      await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 } as never);
      await ctx.db.patch(taskId, { audience: "client" });
    });
    const forMaya = JSON.stringify(await w.maya.query(api.work.forClient, {}));
    expect(forMaya).toContain("Rent a dome");
    expect(forMaya).not.toContain(id); expect(forMaya).not.toContain("Secret plan"); expect(forMaya).not.toMatch(/note(Id)?"/);
    const vee = await w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "vee@x.example", name: "Vee", role: "vendor" });
      await ctx.db.insert("memberships", { businessId: w.A, email: "vee@x.example", userId: u, role: "vendor", createdAt: 0 });
      const v = await ctx.db.insert("vendors", { businessId: w.A, name: "Vee", email: "vee@x.example", roles: [], rates: [], createdAt: 0, updatedAt: 0 });
      await ctx.db.patch(taskId, { audience: "vendor", vendorId: v });
      return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
    });
    const forVee = JSON.stringify(await w.t.withIdentity({ subject: vee }).query(api.work.forVendor, {}));
    expect(forVee).toContain("Rent a dome");
    expect(forVee).not.toContain(id); expect(forVee).not.toContain("Secret plan"); expect(forVee).not.toMatch(/note(Id)?"/);
    // A teammate with Projects but not Notes, or facing someone's private note, isn't told there's a note at all.
    const noNotes = await teamUser(w, "pj@x.example", ["projects"]), both = await teamUser(w, "both@x.example", ["projects", "notes"]);
    expect((await noNotes.query(api.work.get, { taskId })).fromNote).toBeNull();
    expect((await both.query(api.work.get, { taskId })).fromNote).toEqual({ _id: id, title: "Secret plan title" });
    await w.heston.mutation(api.workNotes.update, { noteId: id, private: true });
    expect((await both.query(api.work.get, { taskId })).fromNote).toBeNull();
    // No other team read of the task names it either (lists, the project's page, the board).
    for (const [fn, args] of [[api.work.all, {}], [api.work.forProject, { projectId: w.p }], [api.boards.get, { projectId: w.p }], [api.boards.item, { taskId }], [api.boards.exportRows, { projectId: w.p }], [api.projectItems.forProject, { projectId: w.p }]] as const)
      expect(JSON.stringify(await both.query(fn, args))).not.toContain(id);
    // Making a task needs Projects; deleting the note leaves the task without its link.
    const onlyNotes = await teamUser(w, "nn@x.example", ["notes"]);
    const own = await note(onlyNotes, "o", "o");
    await expect(onlyNotes.mutation(api.workNotes.makeTask, { noteId: own, text: "x" })).rejects.toThrow(/Not allowed/);
    await w.heston.mutation(api.workNotes.remove, { noteId: id });
    expect(await w.t.run(async (ctx) => (await ctx.db.get(taskId as Id<"tasks">))!.noteId ?? null)).toBeNull();
  });

  test("M1-T5 a private note is its author's alone: not the owner, the team, another business, a client or anyone else, by any door", async () => {
    const w = await world();
    const pat = await teamUser(w, "pat@x.example", ["notes", "projects", "clients"]), sue = await teamUser(w, "sue@x.example", ["notes", "projects", "clients"]);
    const without = await teamUser(w, "without@x.example", PERMS.filter((x) => x !== "notes"));
    const editor = await teamUser(w, "ed@x.example", [...PERMS], "editor");
    const other = await teamUser(w, "ot@x.example", [...PERMS], "bookkeeper", w.B);
    const id = await note(pat, "Raise talk", "kumquat", { clientId: w.harbor, projectId: w.p });
    const team = await note(pat, "Shared", "kumquat", { team: true, projectId: w.p });
    const file = await upload(w, "text/plain");
    await pat.mutation(api.workNotes.attach, { noteId: id, storageId: file, name: "pay.txt", inline: false });
    const taskId = await pat.mutation(api.workNotes.makeTask, { noteId: id, text: "Ask" });
    expect(await titles(pat)).toEqual(["Raise talk", "Shared"]);

    for (const who of [w.heston, sue]) { // Notes on, but not the author
      expect(await titles(who)).toEqual(["Shared"]);
      expect((await who.query(api.workNotes.search, { text: "kumquat" })).map((n: any) => n._id)).toEqual([team]);
      expect((await who.query(api.workNotes.linked, { projectId: w.p })).map((n: any) => n._id)).toEqual([team]);
      expect(await who.query(api.workNotes.linked, { clientId: w.harbor })).toEqual([]);
      expect(await who.query(api.workNotes.get, { noteId: id })).toBeNull();
      expect((await who.query(api.work.get, { taskId })).fromNote).toBeNull();
      // The same answer as a note that never was, so asking doesn't even show it exists.
      for (const [fn, args] of [[api.workNotes.save, { rev: 2, title: "x", body: doc(p("x")) }], [api.workNotes.update, { private: false }], [api.workNotes.makeTask, { text: "x" }], [api.workNotes.attachUrl, {}], [api.workNotes.detach, { fileId: String(file) }]] as const)
        await expect(who.mutation(fn, { noteId: id, ...args })).rejects.toThrow(/isn't here any more/);
      await who.mutation(api.workNotes.remove, { noteId: id });
      // The team's one can be read and written, but only its author says who sees it.
      await expect(who.mutation(api.workNotes.update, { noteId: team, private: true })).rejects.toThrow(/Only the person who wrote it/);
    }
    await expect(sue.mutation(api.workNotes.remove, { noteId: team })).rejects.toThrow(/or the owner/);
    for (const who of [without, editor, w.maya, w.sam, w.t]) for (const [fn, args] of [[api.workNotes.list, {}], [api.workNotes.search, { text: "kumquat" }], [api.workNotes.get, { noteId: team }], [api.workNotes.linked, { projectId: w.p }]] as const)
      await expect((who as any).query(fn, args)).rejects.toThrow(/Not allowed|Sign in/);
    for (const who of [w.boss, other]) {
      expect(await list(who)).toEqual([]);
      expect(await who.query(api.workNotes.search, { text: "kumquat" })).toEqual([]);
      expect(await who.query(api.workNotes.get, { noteId: team })).toBeNull();
      expect(await who.query(api.workNotes.linked, { projectId: w.p })).toEqual([]);
    }
    expect((await pat.query(api.workNotes.get, { noteId: id })).fileList).toHaveLength(1); // still there, untouched

    // The business's export: the team's note, and nothing of the private one (its words, its file, its task's pointer).
    let out = "";
    for (const table of ["workNotes", "workNoteBodies", "tasks", "fileOwners"]) if (table !== "fileOwners") out += JSON.stringify(await w.t.query(internal.yourData.exportPage, { table, cursor: null, asBusiness: w.A }));
    expect(out).toContain("Shared");
    for (const x of [id, "Raise talk", "pay.txt", String(file)]) expect(out).not.toContain(x);
    // Activity: the team note's deletion is a line; a private one's leaves none.
    await pat.mutation(api.workNotes.remove, { noteId: id });
    await pat.mutation(api.workNotes.remove, { noteId: team });
    const lines = await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).map((a) => a.text));
    expect(lines).toEqual(["deleted the note Shared"]);
    expect(await alive(w, file)).toBe(false);
  });

  test("M1-T5b the Claude connector opens what its owner may (C-197): their own notes and the team's, never someone else's private one", async () => {
    const w = await world();
    const id = await note(w.heston, "Owner only", "x");
    const taskId = await w.heston.mutation(api.workNotes.makeTask, { noteId: id, text: "Do it" });
    expect((await w.heston.query(api.work.get, { taskId })).fromNote).toMatchObject({ _id: id });
    const said = JSON.stringify(await w.t.query(internal.siteRun.read, { asBusiness: w.A, action: "work.get", args: { taskId } } as never));
    expect(said).toContain("Do it");
    expect(said).toContain("Owner only"); expect(said).toContain(id);
    const read = (action: string, args: object) => w.t.query(internal.siteRun.read, { asBusiness: w.A, action, args } as never);
    const hers = await note(await teamUser(w, "pat@x.example", ["notes", "projects"]), "Raise talk", "kumquat");
    expect(await read("workNotes.get", { noteId: id })).toMatchObject({ title: "Owner only" });
    expect(await read("workNotes.get", { noteId: hers })).toBeNull();
    expect(JSON.stringify([await read("workNotes.list", {}), await read("workNotes.search", { text: "kumquat" })])).not.toMatch(/Raise talk|kumquat/);
    for (const [action, args] of [["workNotes.save", { rev: 1, title: "x", body: "x" }], ["workNotes.update", { private: false }], ["workNotes.makeTask", { text: "x" }]] as const)
      await expect(w.t.mutation(internal.siteRun.change, { asBusiness: w.A, action, args: { noteId: hers, ...args } } as never), action).rejects.toThrow(/isn't here any more/);
  });

  test("M1-T5c the Notes switch: off for every role until the owner turns it on, never an Editor's; the page follows it", () => {
    for (const r of ["producer", "editor", "bookkeeper"] as const) expect(SUGGESTED[r].notes).toBe(false);
    expect(LOCKED_OFF.editor).toContain("notes");
    const sw = (on: Perm[]) => Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])) as Record<Perm, boolean>;
    expect(canOpen("/work/notes", sw(["notes"]), true, "producer")).toBe(true);
    expect(canOpen("/work/notes", sw(["projects"]), true, "producer")).toBe(false);
    expect(canOpen("/work/tasks", sw(["notes"]), true, "producer")).toBe(false);
  });

  test("M1-T7 scripts, bad links and an oversized body are cleaned or refused; another business's file is refused", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.workNotes.create, {});
    const link = (href: string) => p("go", [{ type: "link", attrs: { href, onclick: "x()", target: "_self" } }]);
    await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 1, title: "<script>1</script>", body: doc(
      { type: "script", content: [{ type: "text", text: "alert(1)" }] }, { type: "iframe", attrs: { src: "https://bad.example" } }, { ...p("ok"), attrs: { onclick: "x()", style: "x" } },
      link("javascript:alert(1)"), link("https://good.example/a"), link("mailto:a@b.co"), { type: "noteImage", attrs: { fileId: "someone-elses", src: "https://bad.example/x.png" } }) });
    const n = await w.heston.query(api.workNotes.get, { noteId: id });
    expect(n.body).not.toMatch(/script|iframe|onclick|bad\.example|noteImage|_self|style/);
    expect(JSON.parse(n.body).content.map((x: any) => x.content?.[0]?.marks?.[0]?.attrs?.href ?? null)).toEqual([null, null, "https://good.example/a", "mailto:a@b.co"]);
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:x", " javascript:x", "java\tscript:x", "data:text/html,x", "vbscript:x", "file:///etc", "//x.example", "/settings", "blob:https://x"]) expect(safeHref(bad)).toBeNull();
    await expect(w.heston.mutation(api.workNotes.save, { noteId: id, rev: 2, title: "x", body: doc(p("é".repeat(250_000))) })).rejects.toThrow(/too long/);
    for (const bad of ["not json", "[]", "null", JSON.stringify({ type: "paragraph" })]) await expect(w.heston.mutation(api.workNotes.save, { noteId: id, rev: 2, title: "x", body: bad })).rejects.toThrow(/can't be saved/);
    let deep: any = p("x"); for (let i = 0; i < 60; i++) deep = { type: "blockquote", content: [deep] };
    expect(() => cleanBody(doc(deep), new Set())).toThrow(/too deep/);
    // Files: only this business's own fresh upload.
    const theirs = await upload(w);
    await w.t.run(async (ctx) => { await ctx.db.insert("fileOwners", { storageId: theirs, businessId: w.B, purpose: "note", at: 0 }); });
    await expect(w.heston.mutation(api.workNotes.attach, { noteId: id, storageId: theirs, name: "x.png", inline: true })).rejects.toThrow(/isn't one of yours/);
    expect(await alive(w, theirs)).toBe(true);
    const pdf = await upload(w, "application/pdf"), heic = await upload(w, "image/heic");
    for (const f of [pdf, heic]) { expect(await w.heston.mutation(api.workNotes.attach, { noteId: id, storageId: f, name: "x", inline: true })).toMatchObject({ error: expect.stringMatching(/isn't a picture/) }); expect(await alive(w, f)).toBe(false); }
  });

  test("M1-T1b a picture in the words keeps its file for a day after it's taken out, then it's deleted; files come off by hand", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    try {
      const w = await world();
      const id = await w.heston.mutation(api.workNotes.create, {});
      const f = await upload(w);
      const r = await w.heston.mutation(api.workNotes.attach, { noteId: id, storageId: f, name: "a.png", inline: true });
      expect(r).toMatchObject({ id: String(f) });
      const pic = doc({ type: "noteImage", attrs: { fileId: String(f), alt: "Set" } });
      const save = async (body: string) => { const rev = (await w.heston.query(api.workNotes.get, { noteId: id })).rev; return w.heston.mutation(api.workNotes.save, { noteId: id, rev, title: "Pic", body }); };
      await save(pic);
      expect((await list(w.heston))[0].files).toBe(0); // it's in the words, not an attachment
      await save(doc(p("gone"))); expect(await alive(w, f)).toBe(true);
      await save(pic); // undo
      vi.setSystemTime(Date.now() + 2 * 86_400_000);
      await save(pic); expect(await alive(w, f)).toBe(true);
      await save(doc(p("gone")));
      vi.setSystemTime(Date.now() + 2 * 86_400_000);
      await save(doc(p("still gone"))); expect(await alive(w, f)).toBe(false);
      const pdf = await upload(w, "application/pdf");
      await w.heston.mutation(api.workNotes.attach, { noteId: id, storageId: pdf, name: "a/b.pdf", inline: false });
      expect((await w.heston.query(api.workNotes.get, { noteId: id })).fileList).toMatchObject([{ name: "a-b.pdf", inline: false }]);
      await w.heston.mutation(api.workNotes.detach, { noteId: id, fileId: String(pdf) });
      expect(await alive(w, pdf)).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  test("M1-T5d a teammate deletes their account: their private notes and files go; the team's stay, without their name", async () => {
    const w = await world();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
    const pat = await teamUser(w, "pat@x.example", ["notes"]);
    const priv = await note(pat, "Private", "x"), team = await note(pat, "Team", "x", { team: true });
    const hers = await note(w.heston, "Hers", "x", { team: true });
    const f = await upload(w, "text/plain"), g = await upload(w, "text/plain");
    await pat.mutation(api.workNotes.attach, { noteId: priv, storageId: f, name: "a.txt", inline: false });
    await pat.mutation(api.workNotes.attach, { noteId: hers, storageId: g, name: "b.txt", inline: false });
    await pat.mutation(api.workNotes.save, { noteId: hers, rev: 2, title: "Hers", body: doc(p("edited")) });
    vi.useFakeTimers();
    try { await pat.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
    const rows = await w.t.run(async (ctx) => ({ notes: await ctx.db.query("workNotes").collect(), bodies: await ctx.db.query("workNoteBodies").collect() }));
    expect(rows.notes.map((n) => String(n._id)).sort()).toEqual([team, hers].sort());
    expect(JSON.stringify(rows)).not.toContain(pat.uid);
    expect(rows.notes.find((n) => n._id === team)!.authorName).toMatch(/^Former/);
    expect(rows.notes.find((n) => n._id === hers)).toMatchObject({ authorName: "Heston", editedBy: expect.stringMatching(/^Former/), files: [{ by: expect.stringMatching(/^Former/) }] });
    expect(await alive(w, f)).toBe(false); expect(await alive(w, g)).toBe(true);
    // Nobody can lock it away: with its author gone, it stays the team's.
    await expect(w.heston.mutation(api.workNotes.update, { noteId: team, private: true })).rejects.toThrow(/Only the person who wrote it/);
  });

  // ---- what the independent review found (Dec 22) ----
  test("M1-R1 a private note's id in some other text never brings out its name, in a try-out, an answer or Activity", async () => {
    const w = await world();
    const pat = await teamUser(w, "pat@wranglerproductions.com", ["notes", "projects"]);
    const id = await note(pat, "Raise talk: asking for 90k", "x");
    const taskId = await w.heston.mutation(api.work.create, { title: "Plain task" });
    const act = (dry: boolean) => w.t.mutation(internal.siteRun.act, { asBusiness: w.A, action: "work.update", said: "yes go ahead", dry, args: { taskId, title: id } } as never);
    const tried = await act(true).then(JSON.stringify, (e) => JSON.stringify(e.data ?? e.message));
    const done = await act(false).then(JSON.stringify, (e) => JSON.stringify(e.data ?? e.message));
    const kept = await w.t.run(async (ctx) => await ctx.db.query("auditLog").collect());
    expect(JSON.stringify(kept)).toMatch(/The owner said/);
    expect(JSON.stringify([tried, done, kept])).not.toContain("Raise talk");
  });

  test("M1-R2 nothing kept is ever cut inside an emoji", async () => {
    const whole1 = (s: string) => (s as unknown as { isWellFormed(): boolean }).isWellFormed();
    expect(snippetOf(`${"a".repeat(159)}🎬 more`)).toBe("a".repeat(159));
    expect(whole("ab🎬", 4)).toBe("ab🎬"); expect(whole("ab🎬", 3)).toBe("ab"); expect(whole("a\uDC00b\uD83D", 9)).toBe("ab");
    for (const n of [159, 160, 161]) expect(whole1(snippetOf(`${"a".repeat(n)}🎬🎬`))).toBe(true);
    expect(whole1(tidyName(`${"a".repeat(199)}🎬`, 200))).toBe(true); expect(whole1(cleanTags([`${"a".repeat(39)}🎬`])[0]!)).toBe(true);
    const w = await world(), id = await w.heston.mutation(api.workNotes.create, {});
    await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 1, title: `${"t".repeat(199)}🎬`, body: doc(p(`${"a".repeat(159)}🎬`)) });
    const n = await w.heston.query(api.workNotes.get, { noteId: id });
    expect(whole1(n.title) && whole1(n.snippet)).toBe(true); expect(n.body).toContain("🎬");
  });

  test("M1-R3 a copy is made with its words in one step; words that can't be kept leave no empty note", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.workNotes.create, { title: "Mine (my version)", body: doc(p("kept words")) });
    expect(await w.heston.query(api.workNotes.get, { noteId: id })).toMatchObject({ private: true, snippet: "kept words", rev: 1 });
    expect((await w.heston.query(api.workNotes.search, { text: "kept" })).length).toBe(1);
    await expect(w.heston.mutation(api.workNotes.create, { title: "Big", body: doc(p("x".repeat(450_000))) })).rejects.toThrow(/too long/);
    expect(await titles(w.heston)).toEqual(["Mine (my version)"]);
  });

  test("M1-R4 a picture taken out goes a day later by itself; one put back stays; web pages and SVG aren't taken", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    try {
      const w = await world(), id = await w.heston.mutation(api.workNotes.create, {});
      const f = await upload(w), pic = doc({ type: "noteImage", attrs: { fileId: String(f), alt: "" } });
      await w.heston.mutation(api.workNotes.attach, { noteId: id, storageId: f, name: "a.png", inline: true });
      await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 1, title: "", body: pic });
      await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 2, title: "", body: doc(p("out")) });
      const job = await w.t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => /dropGone/.test(j.name)));
      expect(job.length).toBe(1);
      const drop = () => w.t.mutation(internal.workNotes.dropGone, { asBusiness: w.A, noteId: id, fileId: String(f) } as never);
      await drop(); expect(await alive(w, f)).toBe(true); // too soon
      await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 3, title: "", body: pic });
      vi.setSystemTime(Date.now() + 2 * 86_400_000);
      await drop(); expect(await alive(w, f)).toBe(true); // put back
      await w.heston.mutation(api.workNotes.save, { noteId: id, rev: 4, title: "", body: doc(p("out")) });
      vi.setSystemTime(Date.now() + 2 * 86_400_000);
      await drop(); expect(await alive(w, f)).toBe(false);
      expect((await w.heston.query(api.workNotes.get, { noteId: id })).fileList).toEqual([]);
      for (const [type, name] of [["text/html", "a.txt"], ["image/svg+xml", "a.png"], ["application/octet-stream", "page.html"]] as const) {
        const bad = await upload(w, type);
        expect(await w.heston.mutation(api.workNotes.attach, { noteId: id, storageId: bad, name, inline: false }), name).toHaveProperty("error");
        expect(await alive(w, bad)).toBe(false);
      }
    } finally { vi.useRealTimers(); }
  });

  test("M1-R5 asking twice for one line's task gives the same task, until it's done", async () => {
    const w = await world(), id = await note(w.heston, "N", "x");
    const make = () => w.heston.mutation(api.workNotes.makeTask, { noteId: id, text: "Call  Maya" });
    const a = await make(); expect(await make()).toBe(a);
    await w.heston.mutation(api.work.done, { taskId: a, done: true });
    expect(await make()).not.toBe(a);
  });

  test("M1-R6 past 200 notes on a project, the newest are the ones shown", async () => {
    const w = await world();
    const projectId = await w.t.run(async (ctx) => {
      const pid = await ctx.db.insert("projects", { businessId: w.A, name: "Big one", createdAt: 1, updatedAt: 1 } as never);
      const u = w.heston ? (await ctx.db.query("users").collect())[0]!._id : null;
      for (let i = 0; i < 205; i++) await ctx.db.insert("workNotes", { businessId: w.A, authorId: u!, authorName: "H", title: `n${i}`, snippet: "", private: false, projectId: pid as never, rev: 1, createdAt: i, updatedAt: i });
      return pid;
    });
    const got = await w.heston.query(api.workNotes.linked, { projectId });
    expect(got.length).toBe(200); expect(got[0].title).toBe("n204");
  });

  test("M1-R7 a long run of odd spaces costs no more than its length", () => {
    const at = Date.now();
    expect(cleanBody(doc(p(`a${"\u00a0".repeat(120_000)}b`)), new Set()).text).toBe("a b");
    expect(Date.now() - at).toBeLessThan(500);
  });
});
