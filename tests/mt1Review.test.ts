// MT1 independent review (Dec 21) fixes: the sign-up check says the same for every login that may be made, and the
// platform admin's login has its own Security (devices, password) though it reaches no business.
import { beforeAll, describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { adminOf, world } from "./payHarness";

const api = anyApi as any;
beforeAll(() => { process.env.SITE_URL = "https://app.wranglerportal.com"; });

describe("MT1 review fixes", () => {
  test("canSignUp: a business's owner and an invited client get the same answer", async () => {
    const w = await world();
    expect(await w.t.query(api.clients.canSignUp, { email: "boss@other.example" })).toEqual({ ok: true, reason: "invited" });
    expect(await w.t.query(api.clients.canSignUp, { email: "maya@harbor.example" })).toEqual({ ok: true, reason: "invited" });
    expect(await w.t.query(api.clients.canSignUp, { email: "nobody@else.example" })).toMatchObject({ ok: false });
  });
  test("the admin login: its own Security page, no business's records, no email change away from PLATFORM_ADMINS", async () => {
    const w = await world();
    const admin = await adminOf(w);
    const st = await admin.query(api.security.state, {});
    expect(st).toBeTruthy();
    await expect(admin.query(api.library.overview, {})).rejects.toThrow(/Not allowed|Sign in/);
    // (past the password check: the step that would start the change)
    await expect(admin.mutation(api.security.startEmailChangeCore, { newEmail: "new@platform.example" })).rejects.toThrow(/PLATFORM_ADMINS/);
  });
});
