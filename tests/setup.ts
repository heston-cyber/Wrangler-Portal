// MT1 (Dec 21): every convex-test world goes through tests/helpers/legacyWorld.ts (it does nothing unless the test file
// sets ALLOWED_EMAILS, the pre-MT1 style).
import { afterAll, vi } from "vitest";

vi.mock("convex-test", async (importOriginal) => {
  const mod = await importOriginal<typeof import("convex-test")>();
  const { legacyWorld } = await import("./helpers/legacyWorld");
  return { ...mod, convexTest: (...a: Parameters<typeof mod.convexTest>) => legacyWorld(mod.convexTest(...a), a[1] as never) };
});

// MT2 (Dec 22): every query and mutation the tests run is watched for reads that span every business (helpers/readWatch.ts).
vi.mock("../convex/_generated/server", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../convex/_generated/server")>();
  const { watching } = await import("./helpers/readWatch");
  return { ...mod, query: watching(mod.query), mutation: watching(mod.mutation), internalQuery: watching(mod.internalQuery), internalMutation: watching(mod.internalMutation) };
});
// T2.6: and one that isn't on the list of allowed ones (helpers/wideReads.ts) fails the file that ran it.
afterAll(async () => {
  const [{ wideReads }, { notAllowed }, { readFileSync }] = await Promise.all([import("./helpers/readWatch"), import("./helpers/wideReads"), import("node:fs")]);
  const wide = notAllowed(wideReads(), (file, line) => { try { return readFileSync(`convex/${file}`, "utf8").split("\n")[line - 1] ?? ""; } catch { return ""; } });
  if (wide.length) throw new Error(`Reads across every business (see tests/helpers/wideReads.ts):\n${wide.join("\n")}`);
});
