// MT1 (Dec 21): every convex-test world goes through tests/helpers/legacyWorld.ts (it does nothing unless the test file
// sets ALLOWED_EMAILS, the pre-MT1 style).
import { vi } from "vitest";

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
import { afterAll } from "vitest";
afterAll(async () => {
  const { wideReads } = await import("./helpers/readWatch");
  const { appendFileSync } = await import("node:fs");
  if (process.env.WIDE_LOG) for (const r of wideReads()) appendFileSync(process.env.WIDE_LOG, `${r.at}\t${r.table}\t${r.how}\t${(globalThis as never as {__vitest_worker__:{filepath:string}}).__vitest_worker__.filepath.split("/").pop()}\n`);
});
