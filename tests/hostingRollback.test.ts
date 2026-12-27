// @vitest-environment node
// H4 part B (Dec 26, 2026): the way back on Cloudflare (scripts/hosting-rollback.mjs). A stand-in for Cloudflare's API holds
// two or three Workers with their versions; the real thing is tried on the preview Worker (docs/HOSTING.md).
import { describe, expect, test } from "vitest";
// @ts-expect-error plain JS script
import { WORKERS, apply, choose, cloudflare, read } from "../scripts/hosting-rollback.mjs";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tag = (c: string) => c.repeat(12);
type V = { id: string; tag?: string; at: string };
/** `list`: oldest first, as made. The newest is up unless `up` says otherwise. */
function world(list: Record<string, V[]>, up: Record<string, Array<{ version_id: string; percentage: number }>> = {}) {
  const now: Record<string, Array<{ version_id: string; percentage: number }>> = Object.fromEntries(Object.entries(list).map(([w, vs]) => [w, up[w] ?? [{ version_id: vs.at(-1)!.id, percentage: 100 }]]));
  const posts: Array<{ worker: string; versions: unknown; message: string }> = [], fail = new Set<number>();
  const call = async (method: string, path: string, body?: { strategy: string; versions: never; annotations: Record<string, string> }) => {
    const [, worker, what] = /^\/workers\/scripts\/([^/]+)\/(.+)$/.exec(path)!;
    if (method === "GET" && what === "deployments") return { deployments: [{ versions: now[worker], author_email: "someone@wrangler.example" }, { versions: [] }] };
    if (method === "GET" && what === "versions?deployable=true") return { items: list[worker].map((v) => ({ id: v.id, metadata: { created_on: v.at, author_email: "someone@wrangler.example" }, ...(v.tag ? { annotations: { "workers/tag": v.tag } } : {}) })) };
    if (method === "POST" && what === "deployments") {
      posts.push({ worker, versions: body!.versions, message: body!.annotations["workers/message"] });
      if (fail.has(posts.length)) throw new Error("Cloudflare answered 500: busy (10000).");
      expect(body!.strategy).toBe("percentage");
      now[worker] = body!.versions; return {};
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { call, posts, now, fail, states: (target: "live" | "preview") => Promise.all(WORKERS[target].map((w: string) => read(call, w))) };
}
const at = (n: number) => `2026-12-26T10:${String(n).padStart(2, "0")}:00Z`;
const live = () => world({
  "wrangler-app": [{ id: id(1), at: at(1) }, { id: id(2), tag: tag("a"), at: at(2) }, { id: id(3), tag: tag("b"), at: at(3) }, { id: id(4), tag: tag("c"), at: at(4) }, { id: id(5), tag: tag("d"), at: at(5) }],
  // "c" reached the portal's Worker only: that Deploy failed half way.
  "wrangler-sign": [{ id: id(11), at: at(1) }, { id: id(12), tag: tag("a"), at: at(2) }, { id: id(13), tag: tag("b"), at: at(3) }, { id: id(15), tag: tag("d"), at: at(5) }],
});
const quiet = () => {};

describe("which build the way back goes to", () => {
  test("live, blank: the newest earlier Deploy that is on both Workers, never one that reached only one", async () => {
    const moves = choose(await live().states("live"));
    expect(moves.map((m: any) => [m.worker, m.from.id, m.to.id])).toEqual([["wrangler-app", id(5), id(3)], ["wrangler-sign", id(15), id(13)]]);
  });
  test("live, blank again after going back: one further back, not forward", async () => {
    const w = live(), s = await w.states("live");
    await apply(w.call, s, choose(s), "x", quiet);
    expect(choose(await w.states("live")).map((m: any) => m.to.id)).toEqual([id(2), id(12)]);
  });
  test("live, by commit (short or full) or by either Worker's version id: both go to that Deploy", async () => {
    const s = await live().states("live");
    for (const v of ["aaaaaaa", "a".repeat(40), "AAAAAAAAAAAA", id(2), id(12)]) expect(choose(s, v).map((m: any) => m.to.id), v).toEqual([id(2), id(12)]);
  });
  test("a commit deployed twice: its newest version on each Worker", async () => {
    const w = world({ "wrangler-app": [{ id: id(1), tag: tag("a"), at: at(1) }, { id: id(2), tag: tag("a"), at: at(2) }, { id: id(3), tag: tag("b"), at: at(3) }], "wrangler-sign": [{ id: id(11), tag: tag("a"), at: at(1) }, { id: id(12), tag: tag("a"), at: at(2) }, { id: id(13), tag: tag("b"), at: at(3) }] });
    expect(choose(await w.states("live")).map((m: any) => m.to.id)).toEqual([id(2), id(12)]);
  });
  test("refused, with a plain reason: half a Deploy, an unrecorded version, an unknown one, one that's already up, nothing earlier", async () => {
    const s = await live().states("live");
    expect(() => choose(s, "ccccccc")).toThrow(/isn't on both Workers/);
    expect(() => choose(s, id(1))).toThrow(/no commit recorded/);
    expect(() => choose(s, "fffffff")).toThrow(/No build of that commit/);
    expect(() => choose(s, id(99))).toThrow(/isn't among the newest 100/);
    expect(() => choose(s, "ddddddd")).toThrow(/already up/);
    for (const bad of ["main", "abc", "../x", "aaaaaaa; rm", "a".repeat(41)]) expect(() => choose(s, bad), bad).toThrow(/version must be/);
    const first = world({ "wrangler-app": [{ id: id(1), at: at(1) }, { id: id(2), tag: tag("a"), at: at(2) }], "wrangler-sign": [{ id: id(11), at: at(1) }, { id: id(12), tag: tag("a"), at: at(2) }] });
    await expect(first.states("live").then((x) => choose(x))).rejects.toThrow(/no earlier Deploy/); // the ones from before Dec 26 carry no commit
  });
  test("two builds that start with the same characters are never guessed between", async () => {
    const w = world({ "wrangler-preview": [{ id: id(1), tag: "abcdef011111", at: at(1) }, { id: id(2), tag: "abcdef022222", at: at(2) }, { id: id(3), tag: tag("9"), at: at(3) }] });
    const s = await w.states("preview");
    expect(() => choose(s, "abcdef0")).toThrow(/More than one build/);
    expect(choose(s, "abcdef01").map((m: any) => m.to.id)).toEqual([id(1)]);
  });
  test("the preview: one version back, also one with no commit, and forward again by its id", async () => {
    const w = world({ "wrangler-preview": [{ id: id(1), at: at(1) }, { id: id(2), at: at(2) }, { id: id(3), tag: tag("a"), at: at(3) }] });
    const s = await w.states("preview"), back = choose(s);
    expect(back.map((m: any) => [m.from.id, m.to.id])).toEqual([[id(3), id(2)]]);
    await apply(w.call, s, back, "x", quiet);
    expect(w.now["wrangler-preview"]).toEqual([{ version_id: id(2), percentage: 100 }]);
    expect(choose(await w.states("preview"), id(3)).map((m: any) => m.to.id)).toEqual([id(3)]);
  });
});

describe("making the change", () => {
  test("both Workers go to 100% of the chosen version, and the log names versions, never who deployed", async () => {
    const w = live(), s = await w.states("live"), said: string[] = [];
    await apply(w.call, s, choose(s), "Rollback, run 7", (l: string) => said.push(l));
    expect(w.posts).toEqual([
      { worker: "wrangler-app", versions: [{ version_id: id(3), percentage: 100 }], message: "Rollback, run 7" },
      { worker: "wrangler-sign", versions: [{ version_id: id(13), percentage: 100 }], message: "Rollback, run 7" },
    ]);
    expect(said.join("\n")).toContain(`leaving ${id(5)} (commit ${tag("d")}`);
    expect(said.join("\n")).toContain(`now on ${id(3)} (commit ${tag("b")}`);
    expect(said.join("\n")).not.toContain("@");
  });
  test("the second Worker refusing puts both back exactly as they were, a split included", async () => {
    const split = [{ version_id: id(5), percentage: 90 }, { version_id: id(3), percentage: 10 }];
    const w = world({ "wrangler-app": [{ id: id(3), tag: tag("b"), at: at(3) }, { id: id(5), tag: tag("d"), at: at(5) }], "wrangler-sign": [{ id: id(13), tag: tag("b"), at: at(3) }, { id: id(15), tag: tag("d"), at: at(5) }] }, { "wrangler-app": split });
    const s = await w.states("live"); w.fail.add(2);
    await expect(apply(w.call, s, choose(s), "x", quiet)).rejects.toThrow(/wrangler-sign refused the change: .*500.*The site is as it was/);
    expect(w.now).toEqual({ "wrangler-app": split, "wrangler-sign": [{ version_id: id(15), percentage: 100 }] });
  });
  test("when even that fails, it says so and says where to look", async () => {
    const w = live(), s = await w.states("live"), said: string[] = []; for (const n of [2, 3, 4]) w.fail.add(n);
    await expect(apply(w.call, s, choose(s), "x", (l: string) => said.push(l))).rejects.toThrow(/Check both Workers in the Cloudflare dashboard now/);
    expect(said.join("\n")).toMatch(/wrangler-app: COULDN'T be put back/);
  });
  test("Cloudflare's own reason comes through, never the token", async () => {
    const asked: string[] = [];
    const call = cloudflare("acc", "SECRETTOKEN", (async (u: string) => { asked.push(u); return new Response(JSON.stringify({ success: false, errors: [{ code: 10220, message: "The following secrets have changed" }] }), { status: 400 }); }) as never);
    const err = await call("POST", "/workers/scripts/wrangler-app/deployments", {}).catch((e: Error) => e.message);
    expect(asked).toEqual(["https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts/wrangler-app/deployments"]);
    expect(err).toBe("Cloudflare answered 400: The following secrets have changed (10220).");
  });
});
