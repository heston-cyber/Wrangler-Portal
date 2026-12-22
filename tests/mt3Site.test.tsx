// @vitest-environment jsdom
// MT3 (Heston, Dec 22): the website's side of one login, many businesses (plan tests T3.2 to T3.5 and T3.8).
//   S1 every save and action names the business its page shows; the person's own (their login, the switcher) don't; someone
//      in one business sends exactly what they sent before
//   S2 what a browser keeps (recent pages, "opened once" marks) is kept per business
//   S3 a tab left on another business keeps its page, under a cover, instead of filling with the other one's records
//   S4 a link to another of their businesses (?in=, or an older invite's ?side=) moves there first, then opens the page;
//      a business they're not in changes nothing
//   S5 someone in one business sees no switcher; an invite shows as a card, and in the menu
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ mine: undefined as unknown, calls: [] as [string, unknown][], moves: [] as string[], failing: false }));
vi.mock("convex/react", () => ({
  useQuery: () => state.mine,
  useMutation: (f: never) => async (args: unknown) => { state.calls.push([getFunctionName(f), args]); if (state.failing) throw new Error("no"); },
}));
// Loading the site again isn't something jsdom does: note where it would go.
vi.mock("../src/lib/place", async (real) => ({ ...(await real<typeof import("../src/lib/place")>()), moveTo: async (run: () => Promise<unknown>, to = "/") => { await run(); state.moves.push(to); } }));

import { api } from "../convex/_generated/api";
import { carryPlace, onThisSite, placeKey, setPlace, withPlace } from "../src/lib/place";
import { InviteCards, PlaceSwitch, UnderCover, usePlaceGate } from "../src/shell/Places";
import { useRecentPages } from "../src/shell/Shell";

const place = (id: string, name: string, kind: string, here = false, fresh = 0) => ({ id, businessId: `biz-${id}`, name, kind, role: kind, here, fresh, canLeave: kind !== "owner", logo: { dark: null, light: null } });
const two = (here: "a" | "b") => ({ here, places: [place("a", "Alpha Films", "owner", here === "a", 2), place("b", "Beta Studio", "client", here === "b", 3)], invites: [] as unknown[] });
const one = { here: "a", places: [place("a", "Alpha Films", "owner", true)], invites: [] as unknown[] };
const invite = { id: "inv", kind: "client", name: "Gamma Co", role: "Client", by: null };

let host: HTMLElement, root: Root;
beforeEach(() => { host = document.createElement("div"); host.id = "root"; document.body.append(host); root = createRoot(host); Object.assign(state, { mine: undefined, calls: [], moves: [], failing: false }); setPlace(null); window.history.replaceState(null, "", "/"); });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; setPlace(null); });
const draw = async (el: React.ReactNode) => { await act(async () => { root.render(el); }); };
const press = async (text: string) => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes(text)); expect(b, text).toBeTruthy(); await act(async () => { b!.click(); }); };

function Page({ me }: { me: { name: string } | undefined }) {
  const gate = usePlaceGate(me);
  return <>{gate.cover}<UnderCover moved={gate.moved}>{gate.wait ? <p>Loading</p> : <Inside me={gate.me} />}</UnderCover></>;
}
let boom = false;
function Inside({ me }: { me: { name: string } | undefined }) { if (boom) throw new Error("Missing."); return <main>{me?.name}</main>; }

describe("S1 saves name their business", () => {
  it("adds the place to a business's saves and actions only, and nothing for someone in one business", () => {
    expect(withPlace(api.tasks.add, { title: "x" })).toEqual({ title: "x" });
    setPlace("a");
    expect(withPlace(api.tasks.add, { title: "x" })).toEqual({ title: "x", place: "a" });
    expect(withPlace(api.tasks.add, undefined)).toEqual({ place: "a" });
    expect(withPlace(api.switcher.go, { to: "b" })).toEqual({ to: "b" });
    expect(withPlace(api.security.startEmailChange, { email: "x" })).toEqual({ email: "x" });
    expect(withPlace(api.security.signInLocked, { email: "x" })).toEqual({ email: "x" }); // a wrong password after signing out of a business still counts
    expect(withPlace("auth:signOut", {})).toEqual({});
  });
  it("covers every save and action through the client itself", async () => {
    const sent: unknown[] = [];
    const client = { mutation: async (_f: unknown, a: unknown, o: unknown) => { sent.push(["m", a, o]); }, action: async (_f: unknown, a: unknown) => { sent.push(["a", a]); } };
    carryPlace(client as never);
    setPlace("b");
    await client.mutation(api.tasks.add, { title: "x" }, { optimisticUpdate: 1 });
    await client.action("push:test", {});
    setPlace("b", false); // someone in one business: a save still names it, an action goes as it always did
    await client.mutation(api.tasks.add, {}, undefined); await client.action("push:test", {});
    expect(sent.splice(2)).toEqual([["m", { place: "b" }, undefined], ["a", {}]]);
    expect(placeKey("wp.recent")).toBe("wp.recent");
    expect(sent).toEqual([["m", { title: "x", place: "b" }, { optimisticUpdate: 1 }], ["a", { place: "b" }]]);
  });
});

describe("S2 what the browser keeps", () => {
  it("is per business, and stays under the old name for someone in one", () => {
    expect(placeKey("wp.recent")).toBe("wp.recent");
    setPlace("a"); expect(placeKey("wp.recent")).toBe("wp.recent.a");
    setPlace("b"); expect(placeKey("wp.recent")).toBe("wp.recent.b");
  });
});

describe("S2 on a link page", () => {
  it("a client's menu never lists the pages the same person opened as an owner", async () => {
    localStorage.setItem("wp.recent", JSON.stringify([{ to: "/finances", label: "Finances" }]));
    const Recent = ({ on }: { on: boolean }) => <p>{useRecentPages([], "/s/x", on).map((r) => r.label).join(",")}</p>;
    await draw(<Recent on={false} />); expect(host.textContent).toBe("");
    await draw(<Recent on />); expect(host.textContent).toBe("Finances");
    localStorage.clear();
  });
});

describe("S3 a tab left on another business", () => {
  it("keeps its page and its saves' place under the cover; going back takes it off", async () => {
    state.mine = two("a");
    await draw(<Page me={{ name: "Alpha page" }} />);
    expect(host.textContent).toBe("Alpha page");
    state.mine = two("b"); // another tab moved this browser
    await draw(<Page me={{ name: "Beta page" }} />);
    expect(host.textContent).toBe("Alpha page");
    expect(document.querySelector(".wp-moved")?.textContent).toContain("You're in Beta Studio now.");
    expect(host.hasAttribute("inert")).toBe(true);
    expect(withPlace(api.tasks.add, {})).toEqual({ place: "a" }); // so the server refuses anything still on its way
    await press("Go back to Alpha Films");
    expect(state.calls).toEqual([["switcher:go", { to: "a" }]]);
    state.mine = two("a");
    await draw(<Page me={{ name: "Alpha page" }} />);
    expect(document.querySelector(".wp-moved")).toBeNull();
    expect(host.hasAttribute("inert")).toBe(false);
  });
  it("shows no error page when the page under the cover can't load any more, and opens again on the way back", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const caught = (e: ErrorEvent) => e.preventDefault(); // React's development build also reports an error that was caught
    window.addEventListener("error", caught);
    state.mine = two("a");
    await draw(<Page me={{ name: "Alpha page" }} />);
    state.mine = two("b"); boom = true;
    await draw(<Page me={{ name: "Beta page" }} />);
    expect(document.querySelector(".wp-moved")).toBeTruthy();
    expect(host.textContent).toBe("");
    state.mine = two("a"); boom = false;
    await draw(<Page me={{ name: "Alpha page" }} />);
    expect(host.textContent).toBe("Alpha page");
    window.removeEventListener("error", caught);
    quiet.mockRestore();
  });
  it("offers no way back to a business that took them off", async () => {
    state.mine = two("a");
    await draw(<Page me={{ name: "Alpha page" }} />);
    state.mine = { here: "b", places: [place("b", "Beta Studio", "client", true)], invites: [] };
    await draw(<Page me={{ name: "Beta page" }} />);
    expect(document.querySelector(".wp-moved")?.textContent).toContain("Alpha Films isn't on your login any more.");
    expect(document.querySelector(".wp-moved")?.textContent).not.toContain("Go back");
  });
});

describe("S4 links to another business", () => {
  it("never leaves this site, however the address starts (security check M1)", async () => {
    for (const p of ["//evil.example/x?side=client", "/\\evil.example/x", "\\/evil.example", "///evil.example"]) {
      const to = onThisSite(p);
      expect(new URL(to, "https://app.wranglerportal.com").origin, p).toBe("https://app.wranglerportal.com");
    }
    expect(onThisSite("/projects/1?tab=notes#n")).toBe("/projects/1?tab=notes#n");
    expect(onThisSite("/")).toBe("/");
  });
  const at = async (url: string, mine: unknown) => { window.history.replaceState(null, "", url); state.mine = mine; await draw(<Page me={{ name: "Page" }} />); };
  it("moves there first, then opens the page the link names", async () => {
    await at("/invoice/12?in=biz-b&x=1#pay", two("a"));
    expect(state.calls).toEqual([["switcher:go", { to: "b" }]]);
    expect(state.moves).toEqual(["/invoice/12?x=1#pay"]);
    expect(host.textContent).toBe("Loading"); // never the page of the business they were in
  });
  it("opens in place when they're already there, and when it's a business they're not in", async () => {
    await at("/invoice/12?in=biz-a", two("a"));
    expect(state.calls).toEqual([]); expect(host.textContent).toBe("Page"); expect(window.location.search).toBe("");
    act(() => root.unmount()); root = createRoot(host);
    await at("/invoice/12?in=biz-zzz", two("a"));
    expect(state.calls).toEqual([]); expect(host.textContent).toBe("Page"); expect(window.location.search).toBe("");
  });
  it("follows an older invite link's side; a move that fails still opens the page", async () => {
    state.failing = true;
    await at("/?side=client", two("a"));
    expect(state.calls).toEqual([["switcher:go", { to: "b" }]]);
    expect(host.textContent).toBe("Page");
  });
});

describe("S5 the switcher and the invites", () => {
  it("isn't there for someone in one business with no invite", async () => {
    state.mine = one;
    await draw(<><PlaceSwitch /><InviteCards /></>);
    expect(host.textContent).toBe("");
  });
  it("lists the others with what's new, and moves", async () => {
    state.mine = two("a");
    await draw(<PlaceSwitch />);
    expect(host.querySelector(".vp-switch")?.textContent).toContain("Alpha Films");
    await press("Alpha Films");
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("3 new");
    await press("Beta Studio");
    expect(state.calls).toEqual([["switcher:go", { to: "b" }]]);
    expect(state.moves).toEqual(["/"]);
  });
  it("shows an invite to someone in one business, as a card and in the menu; Accept takes it", async () => {
    state.mine = { ...one, invites: [invite] };
    await draw(<><PlaceSwitch /><InviteCards /></>);
    expect(host.querySelector(".wp-invite")?.textContent).toContain("Gamma Co invited you");
    expect(host.querySelector(".vp-switch")).toBeTruthy();
    await press("Accept");
    expect(state.calls).toEqual([["switcher:accept", { invite: "inv" }]]);
  });
});
