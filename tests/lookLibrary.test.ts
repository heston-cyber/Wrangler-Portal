// C-166 (Heston, Dec 23): "Keep on the Mac: editor and importer for luts and recipes". The server side: what's saved on
// the phone shows on the site and the other way round, the later change wins, and each business has only its own.
import { afterEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { PERMS, type Perm } from "../convex/lib/perms";
import { MAX_LUTS, MAX_LUT_BYTES, MAX_RECIPES, cleanRecipe, goodLookKey } from "../convex/lib/looks";
import { PLAIN, recipeOf } from "../src/lib/look/recipe";

const api = anyApi;
type W = Awaited<ReturnType<typeof world>>;
const KEY = "rx-mg2k4abcd1", LUT = "lut-mg2k4abcd1";
async function member(w: W, email: string, on: Perm[], teamRole = "producer") {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", createdAt: 1, teamRole, perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])) } as never);
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return Object.assign(w.t.withIdentity({ subject: sub }), { uid: sub.split("|")[0] as Id<"users"> });
}
const file = (w: W, type = "application/octet-stream", size?: number) => w.t.run(async (ctx) => {
  const id = await ctx.storage.store(new Blob(["LUT_3D_SIZE 2"], { type }));
  await ctx.db.patch(id as never, { contentType: type, ...(size ? { size } : {}) } as never); // the test storage doesn't keep a file's kind; Convex does
  return id;
});
const alive = (w: W, id: string) => w.t.run(async (ctx) => !!(await ctx.db.system.get(id as Id<"_storage">)));
const recipe = (more: Record<string, unknown> = {}) => JSON.stringify({ ...PLAIN, ...more });
const lut = async (w: W, who: any, more: Record<string, unknown> = {}) => who.mutation(api.looks.saveLut, { id: LUT, name: "Print film", made: "slog3-cine", points: 33, storageId: await file(w), at: 5, ...more });
const list = (who: any) => who.query(api.looks.list, {});

const activity = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((x) => x.link === "/production/looks").map((x) => `${x.who}: ${x.text}`));
afterEach(() => { vi.useRealTimers(); });

describe("Recipes and LUTs shared by the phone and the site (C-166)", () => {
  test("L1 a recipe saved on one side reads the same on the other, and saving it again changes that one", async () => {
    const w = await world(), one = recipe({ ev: 0.5, lut: LUT, log: "slog3-cine", curve: [0, 20, 55, 80, 100], bend: -12 });
    expect(await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Warm  film", recipe: one, at: 10, star: true })).toEqual({ id: KEY, kept: true });
    const got = (await list(w.heston)).recipes;
    expect(got).toMatchObject([{ id: KEY, name: "Warm film", star: true, at: 10, mine: true }]);
    expect(recipeOf(JSON.parse(got[0].recipe), null)).toEqual(recipeOf(JSON.parse(one), null));
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Cold film", recipe: recipe({ warm: -30 }), at: 20 });
    const again = (await list(w.heston)).recipes;
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ name: "Cold film", star: true, at: 20 });
  });
  test("L2 the later change wins, whichever arrives last, and a fast clock can't win for good", async () => {
    const w = await world(), put = (name: string, at: number) => w.heston.mutation(api.looks.saveRecipe, { id: KEY, name, recipe: recipe(), at });
    await put("Later", 200);
    expect(await put("Earlier", 100)).toEqual({ id: KEY, kept: false });
    expect((await list(w.heston)).recipes[0].name).toBe("Later");
    await put("From next year", Date.now() + 400 * 86_400_000);
    expect((await list(w.heston)).recipes[0].at).toBeLessThanOrEqual(Date.now());
    await lut(w, w.heston);
    expect(await w.heston.mutation(api.looks.changeLut, { id: LUT, name: "Old name", at: 1 })).toEqual({ id: LUT, kept: false });
    expect(await w.heston.mutation(api.looks.changeLut, { id: LUT, made: null, at: 9 })).toEqual({ id: LUT, kept: true });
    expect((await list(w.heston)).luts[0]).toMatchObject({ name: "Print film", made: null });
  });
  test("L3 a LUT is kept once with its file, and goes with its file", async () => {
    const w = await world();
    expect(await lut(w, w.heston)).toEqual({ id: LUT, again: false });
    const spare = await file(w);
    expect(await lut(w, w.heston, { storageId: spare })).toEqual({ id: LUT, again: true });
    expect(await alive(w, spare)).toBe(false);
    const row = await w.t.run(async (ctx) => (await ctx.db.query("luts").first())!);
    expect((await list(w.heston)).luts).toMatchObject([{ id: LUT, name: "Print film", made: "slog3-cine", points: 33, url: expect.any(String) }]);
    // The same call twice (the answer was lost on the way) keeps the file.
    expect(await lut(w, w.heston, { storageId: row.storageId })).toEqual({ id: LUT, again: true });
    expect(await alive(w, row.storageId)).toBe(true);
    await w.heston.mutation(api.looks.removeLut, { id: LUT });
    expect([await alive(w, row.storageId), (await list(w.heston)).luts.length]).toEqual([false, 0]);
  });
  test("L4 what isn't a LUT or a recipe is refused in plain words, and its file goes", async () => {
    const w = await world();
    const page = await file(w, "text/html"), big = await file(w, "text/plain", MAX_LUT_BYTES + 1), odd = await file(w);
    expect(await lut(w, w.heston, { storageId: page })).toEqual({ error: "Only .cube LUTs can be saved." });
    expect(await lut(w, w.heston, { storageId: big })).toEqual({ error: "This LUT is too large. WP keeps LUTs up to 60 MB." });
    expect(await lut(w, w.heston, { storageId: odd, id: "no" })).toEqual({ error: "That LUT can't be saved." });
    expect(await Promise.all([page, big, odd].map((f) => alive(w, f)))).toEqual([false, false, false]);
    for (const bad of ["", "[]", "nope", "{}", `{"a":{"b":1}}`, `{"a":"${"x".repeat(61)}"}`, `{"a":[["x"]]}`, `{"a b":1}`, JSON.stringify({ a: "x".repeat(5000) })]) await expect(w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "N", recipe: bad, at: 1 })).rejects.toThrow("can't be saved");
    expect(goodLookKey("rx-../../secret")).toBe(false);
    // A field a newer phone adds comes through as it was.
    expect(JSON.parse(cleanRecipe(recipe({ halation: 12 }))!)).toMatchObject({ halation: 12, mix: 100 });
  });
  test("L5 the team with Shoots shares them; anyone else reaches nothing, and another business has its own", async () => {
    const w = await world();
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Ours", recipe: recipe(), at: 5, star: true }); await lut(w, w.heston);
    const kai = await member(w, "kai@x.example", ["shoots"]), ed = await member(w, "ed@x.example", ["shoots", "review"], "editor"), no = await member(w, "no@x.example", ["projects", "review"]);
    const seen = await list(kai);
    expect(seen.recipes).toMatchObject([{ name: "Ours", star: false, mine: false }]);
    await kai.mutation(api.looks.starRecipe, { id: KEY, on: true }); await w.heston.mutation(api.looks.starRecipe, { id: KEY, on: false });
    expect([(await list(kai)).recipes[0].star, (await list(w.heston)).recipes[0].star]).toEqual([true, false]);
    await kai.mutation(api.looks.saveRecipe, { id: KEY, name: "Kai's change", recipe: recipe({ warm: 5 }), at: 6 });
    expect((await list(w.heston)).recipes[0]).toMatchObject({ name: "Kai's change", mine: true });
    await expect(kai.mutation(api.looks.removeRecipe, { id: KEY })).rejects.toThrow("You can delete the recipes you saved");
    await expect(kai.mutation(api.looks.removeLut, { id: LUT })).rejects.toThrow("You can delete the LUTs you added");
    for (const who of [ed, no]) { await expect(list(who)).rejects.toThrow("Not allowed"); await expect(who.mutation(api.looks.uploadUrl, {})).rejects.toThrow("Not allowed"); }
    // The same phone, signed in to another business: the same key is another recipe there.
    const boss = await w.t.run(async (ctx) => { const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "boss@other.example")).first())!; return `${u._id}|${await ctx.db.insert("authSessions", { userId: u._id, expirationTime: Date.now() + 3_600_000 })}`; });
    const other = w.t.withIdentity({ subject: boss });
    expect(await list(other)).toMatchObject({ recipes: [], luts: [] });
    await other.mutation(api.looks.saveRecipe, { id: KEY, name: "Theirs", recipe: recipe(), at: 99 }); await other.mutation(api.looks.removeLut, { id: LUT });
    expect((await list(w.heston)).recipes[0].name).toBe("Kai's change"); expect((await list(w.heston)).luts).toHaveLength(1);
  });
  test("L6 up to 200 recipes; the ones there can still be changed", async () => {
    const w = await world();
    await w.t.run(async (ctx) => { for (let i = 0; i < MAX_RECIPES; i++) await ctx.db.insert("recipes", { businessId: w.A, key: `rx-full-${i}`, name: `R${i}`, recipe: "{\"ev\":0}", starBy: [], by: "H", at: 1, createdAt: 0 }); });
    await expect(w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "One more", recipe: recipe(), at: 5 })).rejects.toThrow("Up to 200 recipes");
    expect(await w.heston.mutation(api.looks.saveRecipe, { id: "rx-full-7", name: "Changed", recipe: recipe(), at: 5 })).toEqual({ id: "rx-full-7", kept: true });
  });
  // The independent review's points (Dec 23).
  test("L7 what was deleted stays deleted, whatever an offline phone still sends; its file goes too", async () => {
    const w = await world(), kai = await member(w, "kai@x.example", ["shoots"]);
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Ours", recipe: recipe(), at: 5 }); await lut(w, w.heston);
    await w.heston.mutation(api.looks.removeRecipe, { id: KEY }); await w.heston.mutation(api.looks.removeLut, { id: LUT });
    for (const at of [6, Date.now(), undefined]) expect(await kai.mutation(api.looks.saveRecipe, { id: KEY, name: "Back", recipe: recipe(), ...(at ? { at } : {}) })).toEqual({ id: KEY, kept: false, gone: true });
    const f = await file(w);
    expect(await lut(w, kai, { storageId: f })).toEqual({ error: "This LUT was deleted. Import it again to have it back.", gone: true });
    expect(await alive(w, f)).toBe(false);
    expect(await list(w.heston)).toMatchObject({ recipes: [], luts: [] });
    expect(await kai.mutation(api.looks.saveRecipe, { id: `${KEY}-2`, name: "A copy", recipe: recipe() })).toMatchObject({ kept: true });
  });
  test("L8 a record without a real time never beats a change, and my star counts even when my change doesn't", async () => {
    const w = await world(), kai = await member(w, "kai@x.example", ["shoots"]);
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Ours", recipe: recipe(), at: 50 });
    for (const at of [0, -5, NaN]) expect(await kai.mutation(api.looks.saveRecipe, { id: KEY, name: "Old", recipe: recipe({ ev: 1 }), at, star: true })).toEqual({ id: KEY, kept: false });
    expect((await list(kai)).recipes[0]).toMatchObject({ name: "Ours", star: true, at: 50 });
    // A star on its own isn't a change: the time and whose it is stay.
    await kai.mutation(api.looks.saveRecipe, { id: KEY, star: false });
    expect((await list(kai)).recipes[0]).toMatchObject({ star: false, at: 50, changedBy: "Heston" });
  });
  test("L9 a new name alone leaves the settings, and settings alone leave the name", async () => {
    const w = await world();
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "One", recipe: recipe({ ev: 1 }), at: 5 });
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Two" });
    let r = (await list(w.heston)).recipes[0]; expect(r.name).toBe("Two"); expect(JSON.parse(r.recipe).ev).toBe(1);
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, recipe: recipe({ ev: 2 }) });
    r = (await list(w.heston)).recipes[0]; expect(r.name).toBe("Two"); expect(JSON.parse(r.recipe).ev).toBe(2);
    await expect(w.heston.mutation(api.looks.saveRecipe, { id: "rx-never-there", name: "Nothing" })).rejects.toThrow("isn't here any more");
  });
  test("L10 changing someone else's says who did it, on the recipe and in Activity; deleting is there too", async () => {
    const w = await world(), kai = await member(w, "kai@x.example", ["shoots"]);
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Ours", recipe: recipe() }); await lut(w, w.heston);
    await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Mine still" });
    expect(await activity(w)).toEqual([]);
    await kai.mutation(api.looks.saveRecipe, { id: KEY, recipe: recipe({ ev: 1 }) }); await kai.mutation(api.looks.changeLut, { id: LUT, name: "Print two" });
    expect(await list(w.heston)).toMatchObject({ recipes: [{ by: "Heston", changedBy: "kai", mine: true }], luts: [{ by: "Heston", changedBy: "kai" }] });
    await w.heston.mutation(api.looks.removeRecipe, { id: KEY }); await w.heston.mutation(api.looks.removeLut, { id: LUT });
    expect(await activity(w)).toEqual(["kai: Changed Heston's recipe \"Mine still\"", "kai: Changed Heston's LUT \"Print film\"", "Heston: Deleted the recipe \"Mine still\"", "Heston: Deleted the LUT \"Print two\""]);
  });
  test("L11 a team member deletes their own, the owner anyone's", async () => {
    const w = await world(), kai = await member(w, "kai@x.example", ["shoots"]);
    for (const n of [1, 2]) { await kai.mutation(api.looks.saveRecipe, { id: `${KEY}-${n}`, name: `Kai ${n}`, recipe: recipe() }); expect(await lut(w, kai, { id: `${LUT}-${n}` })).toMatchObject({ again: false }); }
    await kai.mutation(api.looks.removeRecipe, { id: `${KEY}-1` }); await kai.mutation(api.looks.removeLut, { id: `${LUT}-1` });
    await w.heston.mutation(api.looks.removeRecipe, { id: `${KEY}-2` }); await w.heston.mutation(api.looks.removeLut, { id: `${LUT}-2` });
    expect(await list(w.heston)).toMatchObject({ recipes: [], luts: [] });
  });
  test("L12 up to 100 LUTs, one file behind one LUT, and never another business's file", async () => {
    const w = await world(), one = await file(w);
    await lut(w, w.heston, { storageId: one });
    expect(await lut(w, w.heston, { id: `${LUT}-2`, storageId: one })).toHaveProperty("error"); expect(await alive(w, one)).toBe(true);
    const theirs = await file(w);
    await w.t.run(async (ctx) => { const b = (await ctx.db.query("businesses").collect()).find((x) => x._id !== w.A)!; await ctx.db.insert("fileOwners", { storageId: theirs, businessId: b._id, purpose: "lut", at: 1 }); });
    expect(await lut(w, w.heston, { id: `${LUT}-3`, storageId: theirs }).catch(() => ({ error: "refused" }))).toHaveProperty("error"); expect(await alive(w, theirs)).toBe(true);
    await w.t.run(async (ctx) => { for (let i = 1; i < MAX_LUTS; i++) await ctx.db.insert("luts", { businessId: w.A, key: `lut-full-${i}`, name: `L${i}`, points: 2, storageId: one, size: 9, by: "H", at: 1, createdAt: 0 }); });
    const more = await file(w);
    expect(await lut(w, w.heston, { id: `${LUT}-4`, storageId: more })).toEqual({ error: "Up to 100 LUTs. Delete one you don't use." }); expect(await alive(w, more)).toBe(false);
  });
  test("L13 a recipe that would grow past the limit when written out is refused, and a double file type too", async () => {
    const w = await world();
    expect(cleanRecipe(`{"a":[${Array(32).fill("1e20").join()}],${Array.from({ length: 30 }, (_, i) => `"b${i}":[${Array(20).fill("1e20").join()}]`).join()}}`)).toBeNull();
    for (const type of ["text/plain, text/html", "text/plainhtml"]) expect(await lut(w, w.heston, { storageId: await file(w, type) })).toEqual({ error: "Only .cube LUTs can be saved." });
    expect(await lut(w, w.heston, { storageId: await file(w, "text/plain;charset=utf-8") })).toEqual({ id: LUT, again: false });
  });
  test("L14 a save names its business: the list says which one it is, and a save for another is refused", async () => {
    const w = await world(), { place } = await list(w.heston);
    expect(place).toBeTruthy();
    expect(await w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "Here", recipe: recipe(), place })).toMatchObject({ kept: true });
    await expect(w.heston.mutation(api.looks.saveRecipe, { id: KEY, name: "There", recipe: recipe(), place: "another" })).rejects.toThrow("another business now");
  });
  test("L15 someone who deletes their account leaves what they made, without their name or star", async () => {
    const w = await world(), mate = await member(w, "mate@x.example", ["shoots"]);
    await mate.mutation(api.looks.saveRecipe, { id: KEY, name: "Warm", recipe: recipe(), star: true }); await lut(w, mate);
    await w.heston.mutation(api.looks.saveRecipe, { id: `${KEY}-2`, name: "Ours", recipe: recipe() }); await mate.mutation(api.looks.saveRecipe, { id: `${KEY}-2`, name: "Changed" });
    vi.useFakeTimers({ now: Date.now() + 1000 });
    await mate.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
    await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await w.t.run(async (ctx) => [...await ctx.db.query("recipes").collect(), ...await ctx.db.query("luts").collect()]);
    expect(left).toHaveLength(3); expect(JSON.stringify(left)).not.toMatch(/mate/i); expect(JSON.stringify(left)).not.toContain(mate.uid);
    expect((await list(w.heston)).recipes).toHaveLength(2);
  });
});
