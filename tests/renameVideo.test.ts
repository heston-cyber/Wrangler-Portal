// Nov 30 (Heston, approved): rename a video from the site (its page, the library, the Register) and from the Claude
// connector, directly.
//   R1 a rename shows everywhere (library, video page, Register list) and writes an Activity line
//   R2 the title and short title save together or not at all; bad input is refused and nothing changes
//   R3 only this business's owner can: a client, a stranger and another business's owner can't
//   R4 the connector's rename_video: by number or id, own business only, Activity says Claude, clear errors
//   R5 renders already made keep their file names; the next one uses the new short title; Dropbox still matches by number
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { TOOLS } from "../convex/mcp";

const api = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
});
afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const w = await world();
  const ids = await w.t.run(async (ctx) => {
    const B = (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id;
    const pB = await ctx.db.insert("projects", { businessId: B, name: "Other Show", createdAt: 0 } as never);
    const numbered = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Launch cut", number: 1, shortTitle: "LaunchCut", createdAt: 0, updatedAt: 0 } as never);
    for (const n of [1, 2]) await ctx.db.insert("versions", { businessId: w.A, videoId: numbered, number: n, status: "ready", bunnyGuid: `g${n}`, fileName: `00001_LaunchCut_v${n}.mp4`, startTimecode: "01:00:00:00", createdAt: n } as never);
    const old = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Old film", createdAt: 0, updatedAt: 0 } as never);
    const theirs = await ctx.db.insert("videos", { businessId: B, projectId: pB, title: "Other cut", number: 7, shortTitle: "OtherCut", createdAt: 0, updatedAt: 0 } as never);
    return { numbered, old, theirs };
  });
  const keyA = (await w.heston.action(api.portalKeys.createKey, {})).key as string;
  const keyB = (await w.boss.action(api.portalKeys.createKey, {})).key as string;
  const callAs = (key: string) => async (name: string, args: Record<string, unknown> = {}) => {
    const r = await w.t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const j = await r.json();
    return { error: j.result.isError === true, text: j.result.content[0].text as string, data: j.result.structuredContent as Record<string, any> };
  };
  const video = (id: Id<"videos">) => w.t.run((ctx) => ctx.db.get(id));
  // (the Activity lines about renames; the connector keys made for the test are left out)
  const log = async () => (await w.t.run((ctx) => ctx.db.query("auditLog").collect())).filter((l) => !/connector key/.test(l.text)).map((l) => ({ who: l.who, text: l.text }));
  return { w, ...ids, a: callAs(keyA), b: callAs(keyB), video, log };
}

describe("renaming from the site", () => {
  test("R1 a rename shows in the library, on the video page and in the Register, and leaves an Activity line", async () => {
    const x = await setup();
    const r = await x.w.heston.mutation(api.library.renameVideo, { videoId: x.numbered, title: "Launch film — final", shortTitle: "LaunchFilm" });
    expect(r).toEqual({ changed: true });
    const lib = await x.w.heston.query(api.library.overview, {});
    expect(lib.videos.find((v: { _id: string }) => v._id === x.numbered)).toMatchObject({ title: "Launch film — final", shortTitle: "LaunchFilm", number: 1 });
    expect((await x.w.heston.query(api.library.video, { videoId: x.numbered })).title).toBe("Launch film — final");
    expect(JSON.stringify(await x.w.heston.query(api.register.list, {}))).toContain("Launch film — final");
    expect(await x.log()).toEqual(expect.arrayContaining([expect.objectContaining({ who: "Heston", text: "renamed the video Launch cut to Launch film — final (short title LaunchCut → LaunchFilm)" })]));
  });

  test("R1 a title alone still works, for a video with no number too; the same name again changes nothing and logs nothing", async () => {
    const x = await setup();
    expect(await x.w.heston.mutation(api.library.renameVideo, { videoId: x.old, title: "  Old   film, redone " })).toEqual({ changed: true });
    expect((await x.video(x.old))!.title).toBe("Old film, redone"); // spaces tidied
    const before = (await x.log()).length;
    expect(await x.w.heston.mutation(api.library.renameVideo, { videoId: x.old, title: "Old film, redone" })).toEqual({ changed: false });
    expect(await x.w.heston.mutation(api.library.renameVideo, { videoId: x.numbered, title: "Launch cut", shortTitle: "LaunchCut" })).toEqual({ changed: false });
    expect((await x.log()).length).toBe(before);
  });

  test("R2 title and short title save together or not at all; bad input is refused and nothing changes", async () => {
    const x = await setup();
    const rename = (a: Record<string, unknown>) => x.w.heston.mutation(api.library.renameVideo, { videoId: x.numbered, ...a });
    await expect(rename({ title: "Fine title", shortTitle: "has space" })).rejects.toThrow(/letters, digits and hyphens/);
    await expect(rename({ title: "Fine title", shortTitle: "" })).rejects.toThrow(/short title/);
    await expect(rename({ title: "Fine title", shortTitle: "x".repeat(41) })).rejects.toThrow(/40 characters/);
    await expect(rename({ title: "   " })).rejects.toThrow(/Give the video a title/);
    await expect(rename({ title: "t".repeat(161) })).rejects.toThrow(/160 characters/);
    expect(await video(x)).toMatchObject({ title: "Launch cut", shortTitle: "LaunchCut" }); // none of the above left a half-saved rename
    await expect(x.w.heston.mutation(api.library.renameVideo, { videoId: x.old, title: "New title", shortTitle: "NewTitle" })).rejects.toThrow(/register/);
    expect((await x.video(x.old))!.title).toBe("Old film");
    expect(await x.log()).toEqual([]);
    async function video(y: typeof x) { return y.video(y.numbered); }
  });

  test("R3 a client, a stranger and another business's owner can't rename it", async () => {
    const x = await setup();
    for (const who of [x.w.maya, x.w.boss, x.w.t]) {
      await expect(who.mutation(api.library.renameVideo, { videoId: x.numbered, title: "Hijacked", shortTitle: "Hijacked" })).rejects.toThrow();
    }
    // and the owner can't reach another business's video
    await expect(x.w.heston.mutation(api.library.renameVideo, { videoId: x.theirs, title: "Mine now" })).rejects.toThrow();
    expect((await x.video(x.numbered))!.title).toBe("Launch cut");
    expect((await x.video(x.theirs))!.title).toBe("Other cut");
  });
});

describe("renaming through the connector", () => {
  test("R4 the tool is listed as a change (not a read); Claude renames by number, Activity says Claude, only this business's", async () => {
    const x = await setup();
    const t = TOOLS.find((y) => y.name === "rename_video")!;
    expect(t.annotations?.readOnlyHint).toBe(false);
    expect(Object.keys((t.inputSchema as { properties: object }).properties)).toEqual(["video_id", "video", "title", "short_title"]);
    const r = await x.a("rename_video", { video: "00001", title: "Launch film", short_title: "LaunchFilm" });
    expect(r.error, r.text).toBe(false);
    expect(r.data).toMatchObject({ number: "00001", changed: true, title: "Launch film", was: "Launch cut", short_title: "LaunchFilm", next_file_name: "00001_LaunchFilm_v3.mp4" });
    expect(r.data.note).toMatch(/already made keep their file names/);
    expect(await x.log()).toEqual(expect.arrayContaining([expect.objectContaining({ who: "Claude", text: expect.stringMatching(/^Rename a video: Launch film/) })]));
    // by id; title only; the same name again reports nothing changed
    const byId = await x.a("rename_video", { video_id: x.numbered, title: "Launch film" });
    expect(byId.data).toMatchObject({ changed: false, note: expect.stringMatching(/Nothing changed/) });
    // another business's key finds nothing of ours, by id or by number, and changes nothing
    for (const args of [{ video_id: x.numbered, title: "Taken" }, { video: "00001", title: "Taken" }]) {
      const o = await x.b("rename_video", args);
      expect(o.error).toBe(true);
    }
    expect((await x.video(x.numbered))!.title).toBe("Launch film");
    // and ours can't reach theirs
    expect((await x.a("rename_video", { video_id: x.theirs, title: "Taken" })).error).toBe(true);
    expect((await x.video(x.theirs))!.title).toBe("Other cut");
  });

  test("R4 clear errors: nothing to change, a short title for an unnumbered video, a bad short title (and the title isn't half-saved)", async () => {
    const x = await setup();
    expect((await x.a("rename_video", { video: "00001" })).text).toMatch(/Pass title and\/or short_title/);
    const un = await x.a("rename_video", { video_id: x.old, title: "Old film 2", short_title: "OldFilm" });
    expect(un.error).toBe(true);
    expect(un.text).toMatch(/Add it to the register first/);
    const bad = await x.a("rename_video", { video: "00001", title: "Brand new", short_title: "no good" });
    expect(bad.error).toBe(true);
    expect(bad.text).toMatch(/letters, digits and hyphens/);
    expect((await x.video(x.old))!.title).toBe("Old film");
    expect((await x.video(x.numbered))!.title).toBe("Launch cut");
    const title = await x.a("rename_video", { video_id: x.old, title: "Old film 2" });
    expect(title.error, title.text).toBe(false);
    expect(title.data).toMatchObject({ number: null, next_file_name: null, title: "Old film 2" });
  });

  test("R4 the connector's rules mention it", async () => {
    const { INSTRUCTIONS } = await import("../convex/mcp");
    // Dec 9: the register is paused; the rules now say a renamed video's Dropbox folder follows.
    expect(INSTRUCTIONS).toContain("rename_video renames a video (its folder follows)");
  });
});

describe("file names after a rename", () => {
  test("R5 renders already made keep their names; the next one uses the new short title; a Dropbox render still finds it by number", async () => {
    const x = await setup();
    await x.w.heston.mutation(api.library.renameVideo, { videoId: x.numbered, title: "Launch film", shortTitle: "LaunchFilm" });
    const files = await x.w.t.run(async (ctx) => (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", x.numbered)).collect()).map((v) => v.fileName).sort());
    expect(files).toEqual(["00001_LaunchCut_v1.mp4", "00001_LaunchCut_v2.mp4"]);
    expect(await x.w.heston.query(api.register.nextName, { videoId: x.numbered })).toMatchObject({ number: "00001", shortTitle: "LaunchFilm", fileName: "00001_LaunchFilm_v3" });
    // a render still saved under the OLD short title lands on the same video (the number decides) and is offered v3
    const hit = await x.w.t.query((await import("../convex/_generated/api")).internal.dropbox.registerTarget, { number: 1, version: 3 });
    expect(hit).toMatchObject({ found: true, videoId: x.numbered, shortTitle: "LaunchFilm", next: 3, taken: false });
  });
});
