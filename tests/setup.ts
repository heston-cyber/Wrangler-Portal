// MT1 (Dec 21): every convex-test world goes through tests/helpers/legacyWorld.ts (it does nothing unless the test file
// sets ALLOWED_EMAILS, the pre-MT1 style).
import { vi } from "vitest";

vi.mock("convex-test", async (importOriginal) => {
  const mod = await importOriginal<typeof import("convex-test")>();
  const { legacyWorld } = await import("./helpers/legacyWorld");
  return { ...mod, convexTest: (...a: Parameters<typeof mod.convexTest>) => legacyWorld(mod.convexTest(...a), a[1] as never) };
});
