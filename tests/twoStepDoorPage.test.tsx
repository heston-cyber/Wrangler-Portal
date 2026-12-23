// @vitest-environment jsdom
// Two-step sign-in, set up at the door, through the whole site (App.tsx), with a stand-in server that opens the door as the
// real one does: in the same moment the authenticator's first code is right, before the recovery codes are made.
//   DP1 the page stays up until the recovery codes are kept, on the site
//   DP2 and on a copy run as the demo site (how the iPhone app is tested: Dec 23, it went to the Dashboard and the codes were never seen)
//   DP3 signing out half-way leaves nothing held for the next sign-in
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const s = vi.hoisted(() => ({ auth: { isLoading: false, isAuthenticated: true }, demo: false, open: false, calls: [] as string[], subs: new Set<() => void>(), n: 0 }));
const CODES = vi.hoisted(() => Array.from({ length: 10 }, (_, i) => `ABCD-EFGH-JKM${i + 2}`));
const change = () => { s.n++; for (const f of s.subs) f(); };
vi.mock("convex/react", async (orig) => {
  const { useSyncExternalStore } = await import("react");
  const live = () => useSyncExternalStore((f) => { s.subs.add(f); return () => { s.subs.delete(f); }; }, () => s.n); // eslint-disable-line react-hooks/rules-of-hooks
  const ANSWERS: Record<string, () => unknown> = {
    "users:me": () => (!s.auth.isAuthenticated ? null : { id: "u1", email: "sam@x.example", name: "Sam", allowed: s.open, role: s.open ? "owner" : null, sides: [], team: null, locked: null, ...(s.open ? {} : { step: "setup" }) }),
    "secondStep:state": () => ({ passed: s.open, until: null, proved: true, passkey: false, app: s.open, codes: false, email: "sam@x.example" }),
    "switcher:mine": () => ({ here: null, places: [], invites: [], canStart: false }),
  };
  const CALLS: Record<string, (a: { code?: string }) => unknown> = {
    "twoStep:startApp": () => ({ key: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", link: "otpauth://totp/WP:sam?secret=ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", until: 0 }),
    "twoStep:confirmApp": (a) => { if (a.code !== "123456") return { error: "wrong" }; s.open = true; change(); return { ok: true }; },
    "twoStep:newCodes": () => ({ codes: CODES }),
  };
  const useSave = (f: never) => async (a: { code?: string }) => { const n = getFunctionName(f); s.calls.push(n); await Promise.resolve(); return CALLS[n]?.(a) ?? null; };
  return { ...(await orig<typeof import("convex/react")>()), useConvexAuth: () => { live(); return s.auth; }, useQuery: (f: never) => { live(); return ANSWERS[getFunctionName(f)]?.(); }, useQueries: () => ({}), useMutation: useSave, useAction: useSave };
});
vi.mock("@convex-dev/auth/react", async (orig) => ({ ...(await orig<typeof import("@convex-dev/auth/react")>()), useAuthActions: () => ({ signIn: async () => ({}), signOut: async () => { s.auth = { isLoading: false, isAuthenticated: false }; change(); } }) }));
vi.mock("../src/modules/demo/Demo", async (orig) => ({ ...(await orig<typeof import("../src/modules/demo/Demo")>()), isDemoSite: () => s.demo, DemoBar: () => <div data-x="demo-bar" />, DemoSignedOut: () => <p>Signed out</p> }));

import App from "../src/App";

let root: Root, el: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const press = async (text: string) => { const b = [...el.querySelectorAll("button")].find((x) => x.textContent === text); expect(b, text).toBeTruthy(); await act(async () => { b!.click(); }); await settle(); };
const type = async (code: string) => { const i = el.querySelector<HTMLInputElement>('input[name="code"]')!; await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, code); i.dispatchEvent(new Event("input", { bubbles: true })); }); };
const begin = async () => { await act(async () => { root.render(<App />); }); await settle(); };
beforeEach(() => { Object.assign(s, { auth: { isLoading: false, isAuthenticated: true }, demo: false, open: false, calls: [] }); history.replaceState(null, "", "/"); el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el); });
afterEach(async () => { await act(async () => { root.unmount(); }); el.remove(); });

describe("set up at the door", () => {
  for (const demo of [false, true]) it(`${demo ? "DP2 on a copy run as the demo site" : "DP1 on the site"}: the recovery codes are shown, and stay until they're kept`, async () => {
    s.demo = demo;
    await begin();
    expect(el.textContent).toContain("One more step, from now on.");
    await press("Show me the square");
    await type("123456");
    await press("Continue");
    expect(s.open).toBe(true); // the server has let them in already
    expect(el.textContent).toContain("Keep these codes.");
    for (const c of CODES) expect(el.textContent).toContain(c);
    await act(async () => { el.querySelector<HTMLInputElement>('.kept input')!.click(); });
    await press("Done");
    expect(s.calls).toContain("twoStep:keptCodes");
    expect(el.textContent).not.toContain("Keep these codes.");
  });
  it("DP3 signing out half-way holds nothing", async () => {
    await begin();
    await press("Sign out");
    expect(el.textContent).not.toContain("One more step");
    s.open = true; s.auth = { isLoading: false, isAuthenticated: true };
    await act(async () => change()); await settle();
    expect(el.textContent).not.toContain("One more step");
    expect(el.textContent).not.toContain("Keep these codes.");
  });
});
