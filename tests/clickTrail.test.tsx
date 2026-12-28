// @vitest-environment jsdom
// C-201 (Heston, Dec 28): "the breadcrumb should reflect the click path I actually took to get to the thing."
//   CT1 the path: grows with clicks, starts again from the menu, goes back when a page in it is opened again, and pages side by side replace each other
//   CT2 a page opened with no clicks shows its own place, by the menu's names
//   CT3 the top bar in the app: Review › All cuts › the cut, back and forward, a refresh, a crowded path
//   CT5 (Heston, Dec 28: "doubled up breadcrumbs") moving around inside a page never adds to the path, and no page is in it twice
//   CT4 it stays private: nothing on a share link, nothing after sign-out or in another business, never sent anywhere
import { readFileSync } from "node:fs";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("convex/react", async (orig) => ({
  ...(await orig<typeof import("convex/react")>()),
  useQuery: () => ({}), useQueries: () => ({ t: null }), useMutation: () => async () => null, useAction: () => async () => null,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
}));

import { ShellContext, TopBar, Sep, clickPath, ownerItems, readCrumbs, trailOf } from "../src/shell/Shell";
import { linkProps, navigate, useLocation } from "../src/lib/router";
import { cameFrom, clearTrail, clickedSteps, foldSteps, resolveSteps, stepsAfter, tidy, type Shown, type Step } from "../src/lib/trail";
import { setPlace } from "../src/lib/place";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const names = (s: Step[] | null | undefined) => (s ?? []).map((x) => x.label).join(" › ");
const REVIEW: Step = { to: "/review/overview", label: "Review" }, CUTS: Step = { to: "/review/library", label: "All cuts" };
const at = (url: string, label: string, steps: Step[] = [], up: Step | undefined = steps.at(-1)): Shown => ({ url, label, steps, up });

describe("CT1 the path you clicked", () => {
  it("adds the page you were on, with the view of it you had", () => {
    expect(stepsAfter(at("/review/library?sort=new", "All cuts", [REVIEW]), "/v/1")).toMatchObject([REVIEW, { to: "/review/library?sort=new", label: "All cuts" }]);
  });
  it("a page already in the path goes back to it; the same page keeps it; the Dashboard has none", () => {
    const cut = at("/v/1", "Cut", [REVIEW, CUTS]);
    expect(names(stepsAfter(cut, "/review/library"))).toBe("Review");
    expect(stepsAfter(cut, "/review/overview")).toBeNull();
    expect(names(stepsAfter(cut, "/v/1?version=2"))).toBe("Review › All cuts");
    expect(stepsAfter(cut, "/")).toBeNull();
  });
  it("going up to the page this one sits under leaves this one out (a deleted board)", () => {
    const utt: Step = { to: "/clients/u", label: "UTT" };
    expect(names(stepsAfter(at("/creative/canvas/1", "Board", [utt], { to: "/creative/canvas", label: "Canvas" }), "/creative/canvas"))).toBe("UTT");
  });
  it("a page with no name yet isn't a step, and a very long path keeps its start and its latest pages", () => {
    expect(names(stepsAfter(at("/v/1", "…", [REVIEW]), "/x"))).toBe("Review");
    let s: Step[] = [];
    for (let i = 0; i < 40; i++) s = stepsAfter(at(`/p/${i}`, `P${i}`, s), `/p/${i + 1}`)!;
    expect(s).toHaveLength(12);
    expect([s[0].label, s.at(-1)!.label]).toEqual(["P0", "P39"]);
  });
  it("pages side by side replace each other; pages from elsewhere don't", () => {
    const settings: Step = { to: "/settings", label: "Settings" };
    const steps = stepsAfter(at("/settings/account", "Account", [settings]), "/settings/security");
    expect(names(resolveSteps({ steps, own: [settings], here: "Security", url: "/settings/security" }).steps)).toBe("Settings");
    const inv = stepsAfter(at("/payments/invoices/1", "0004", [{ to: "/finances", label: "Finances" }, { to: "/payments/invoices", label: "Invoices" }]), "/clients/u");
    expect(names(resolveSteps({ steps: inv, own: [{ to: "/clients", label: "Companies" }], here: "UTT", url: "/clients/u" }).steps)).toBe("Finances › Invoices › 0004");
  });
  it("a client and its project with the same name are both kept", () => {
    const steps: Step[] = [{ to: "/clients", label: "Clients" }, { to: "/clients/u", label: "UTT", up: "Companies|/clients" }];
    expect(names(resolveSteps({ steps, own: [{ to: "/projects", label: "Projects" }], here: "UTT", url: "/projects/1" }).steps)).toBe("Clients › UTT");
  });
  it("Delivery keeps the client's folder it was opened from", () => {
    const own: Step[] = [{ to: "/delivery", label: "Delivery" }, { to: "/delivery?area=clients&client=u", label: "UTT" }];
    expect(names(resolveSteps({ steps: [{ to: "/delivery?client=u&area=clients", label: "Delivery" }], own, here: "Launch", url: "/delivery/1" }).steps)).toBe("Delivery › UTT");
  });
  it("through the menu's Clients list: Clients › the client", () => {
    const via: Step[] = [{ to: "/clients/overview", label: "Clients" }, { to: "/clients/u", label: "UTT" }];
    expect(names(stepsAfter(at("/clients", "Clients"), "/projects/1", via))).toBe("Clients › UTT");
  });
  it("a long path folds its middle", () => {
    const s = ["A", "B", "C", "D"].map((label) => ({ label }));
    expect(foldSteps(s.slice(0, 3)).middle).toEqual([]);
    expect([foldSteps(s).first, foldSteps(s).middle, foldSteps(s).last].map(names)).toEqual(["A", "B › C", "D"]);
  });
});

describe("CT2 with no clicks, the page's own place", () => {
  const nav = ownerItems(true).main;
  const menu = (path: string, q = "") => trailOf(nav.find((it) => (it.tab ?? it.match)(path))!, nav, path, "owner", q);
  const place = (url: string, own: Step[], here: string) => { const [p, q] = url.split("?"); return names(resolveSteps({ steps: null, own, here, url, menu: menu(p, q ? `?${q}` : "") }).steps); };
  it("a cut sits under Review › All cuts", () => expect(place("/v/1", [REVIEW, CUTS], "Cut")).toBe("Review › All cuts"));
  it("Quotes and Pipeline sit under Sales, where the menu has them", () => {
    expect(place("/payments/quotes", [{ to: "/finances", label: "Finances" }], "Quotes")).toBe("Sales");
    expect(place("/payments/quotes/1", [{ to: "/finances", label: "Finances" }, { to: "/payments/quotes", label: "Quotes" }], "Q-1")).toBe("Sales › Quotes");
    expect(place("/clients/deals/1", [{ to: "/clients/overview", label: "Clients" }, { to: "/clients/pipeline", label: "Pipeline" }], "Acme")).toBe("Sales › Pipeline");
  });
  it("a section's own page has nothing before it", () => {
    expect(place("/review/overview", [], "Review")).toBe("");
    expect(place("/delivery?area=projects", [], "Delivery")).toBe("");
  });
  it("on a phone: the pages you came through, and the dropdown for a menu page", () => {
    const p = clickPath([REVIEW, { to: "/clients/u", label: "UTT" }], menu("/review/library"), "/review/library");
    expect(p.map((c) => [c.label, !!c.options])).toEqual([["Review", true], ["UTT", false], ["All cuts", true]]);
  });
});

const PAGES: Record<string, { own: React.ReactNode; links: string[] }> = {
  "/review/overview": { own: <span className="here">Review</span>, links: ["/review/library", "/v/1"] },
  "/review/library": { own: <><a href="/review/overview">Review</a><Sep /><span className="here">All cuts</span></>, links: ["/v/1", "/v/2"] },
  "/v/1": { own: <><a href="/" aria-label="Home">logo</a><Sep /><a href="/review/overview">Review</a><Sep /><a href="/review/library">All cuts</a><Sep /><span className="here">First cut</span><span className="chip">v2</span></>, links: ["/v/2", "/projects/1"] },
  "/v/2": { own: <><a href="/review/overview">Review</a><Sep /><a href="/review/library">All cuts</a><Sep /><span className="here">Second cut</span></>, links: [] },
  "/projects/1": { own: <><a href="/projects">Projects</a><Sep /><span className="here">Launch</span></>, links: ["/projects/1?cuts", "/clients/u"] },
  "/delivery": { own: <span className="here">Delivery</span>, links: ["/delivery/p"] },
  "/delivery/p": { own: <><a href="/delivery">Delivery</a><Sep /><a href="/delivery?area=clients&client=u">united turf</a><Sep /><span className="here">UTT</span></>, links: ["/delivery/p?folder=a", "/delivery/p?folder=b", "/delivery/p", "/v/1"] },
  "/clients/u": { own: <><a href="/clients">Companies</a><Sep /><span className="here">UTT</span></>, links: [] },
};
const TAB = <><a href="/projects">Projects</a><Sep /><a href="/projects/1">Launch</a><Sep /><span className="here">Cuts</span></>;
const base = { openSidebar: () => {}, peekSidebar: () => {}, openSearch: () => {}, overlay: false, trail: [], canSearch: false, bell: false, side: "owner" as const };

describe("CT5 a page is in the path once", () => {
  const D: Step = { to: "/delivery", label: "Delivery" }, UTT: Step = { to: "/delivery?area=clients&client=u", label: "united turf & track" };
  const show = (steps: Step[] | null) => names(resolveSteps({ steps, own: [D, UTT], here: "United Turf and Track", url: "/delivery/p?folder=f" }).steps);
  it("a path that was kept with repeats comes out clean", () => {
    expect(show([D, D, D, D, D, D, D, UTT])).toBe("Delivery › united turf & track");
    expect(show([{ to: UTT.to, label: "Delivery" }])).toBe("Delivery › united turf & track");
    expect(show([CUTS, D, D, UTT])).toBe("All cuts › Delivery › united turf & track");
    expect(names(resolveSteps({ steps: [D, D, UTT, { to: "/delivery/p", label: "Launch" }], own: [], here: "Cut", url: "/v/1" }).steps)).toBe("Delivery › united turf & track › Launch");
  });
  it("a page's tabs with its name are the page; a client and its project with one name are two", () => {
    const work: Step = { to: "/work", label: "Tasks" }, all: Step = { to: "/work/all", label: "Tasks" };
    expect(names(resolveSteps({ steps: [work, all], own: [], here: "To-do lists", url: "/work/lists" }).steps)).toBe("Tasks");
    expect(names(resolveSteps({ steps: [work], own: [], here: "Tasks", url: "/work/all" }).steps)).toBe("");
    expect(names(tidy([{ to: "/clients/u", label: "UTT" }, { to: "/projects/1", label: "UTT" }]))).toBe("UTT › UTT");
  });
  it("on a phone, a long path stays on one line", () => {
    const p = clickPath([REVIEW, CUTS, { to: "/v/1", label: "Cut" }, { to: "/projects/1", label: "Launch" }], [], "/clients/u");
    expect(p.map((c) => c.label)).toEqual(["Review", "…", "Launch"]);
    expect(p[1].options!.map((o) => o.to)).toEqual(["/review/library", "/v/1"]);
  });
});

describe("CT3 the top bar", () => {
  let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
  function App({ inApp = true }: { inApp?: boolean }) {
    const { path, search } = useLocation(), page = PAGES[path];
    const [, again] = useState(0);
    return (
      <ShellContext.Provider value={{ ...base, inApp }}>
        <nav data-trail-start><a id="menu-review" {...linkProps("/review/overview")}>Review</a><a id="menu-cuts" {...linkProps("/review/library")}>All cuts</a></nav>
        <TopBar>{search === "?cuts" ? TAB : page?.own}</TopBar>
        {page?.links.map((l) => <a key={l} data-to={l} {...linkProps(l)}>go</a>)}
        <button id="again" onClick={() => again((n) => n + 1)} />
      </ShellContext.Provider>
    );
  }
  const draw = (inApp = true) => act(() => root.render(<App inApp={inApp} />));
  const tap = (sel: string) => act(() => { (host.querySelector(sel) as HTMLElement).click(); });
  const go = (to: string) => tap(`[data-to="${to}"]`);
  const crumbs = () => [...host.querySelectorAll(".crumbs > :not(.sep):not(.crumb-more.all)")].map((x) => x.textContent).join(" › ");
  const back = () => act(async () => { const done = new Promise((r) => addEventListener("popstate", r, { once: true })); history.back(); await done; });
  beforeEach(() => { clearTrail(); setPlace(null, false); history.pushState(null, "", "/review/overview"); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it("Review, All cuts, a cut: the crumbs say so, and each goes back to its page", async () => {
    draw(); go("/review/library"); go("/v/1");
    expect(crumbs()).toBe("logo › Review › All cuts › First cut › v2");
    tap('.crumbs a.cstep[href="/review/library"]');
    expect(location.pathname).toBe("/review/library");
    expect(crumbs()).toBe("Review › All cuts");
    await back(); expect(crumbs()).toBe("logo › Review › All cuts › First cut › v2");
    await back(); await back(); expect(crumbs()).toBe("Review");
  });
  it("straight from Review: All cuts isn't in it; the next cut takes this one's place only when they share a list", () => {
    draw(); go("/v/1");
    expect(crumbs()).toBe("logo › Review › First cut › v2");
    go("/v/2");
    expect(crumbs()).toBe("Review › Second cut");
  });
  it("on to a project, its tab and its client; then the menu starts again", () => {
    draw(); go("/v/1"); go("/projects/1");
    expect(crumbs()).toBe("Review › First cut › Launch");
    go("/projects/1?cuts");
    expect(crumbs()).toBe("Review › First cut › Launch › Cuts");
    act(() => navigate("/clients/u"));
    expect(crumbs()).toBe("Review › … › Cuts › UTT");
    tap("#menu-cuts");
    expect(clickedSteps()).toBeNull();
    expect(crumbs()).toBe("Review › All cuts");
  });
  it("CT5 opening folders in a delivery adds nothing, opened by its address or from its client", async () => {
    draw();
    for (const from of ["/delivery/p", "/delivery?area=clients&client=u"]) {
      act(() => navigate(from, { start: true }));
      if (from !== "/delivery/p") go("/delivery/p");
      for (let i = 0; i < 4; i++) for (const to of ["/delivery/p?folder=a", "/delivery/p?folder=b", "/delivery/p"]) { go(to); expect(crumbs()).toBe("Delivery › united turf › UTT"); }
      await back(); expect(crumbs()).toBe("Delivery › united turf › UTT");
      go("/v/1"); expect(crumbs()).toBe("logo › Delivery › united turf › UTT › First cut › v2");
    }
  });
  it("the menu's link to the page that is open starts it again there", () => {
    draw(); go("/v/1"); act(() => navigate("/projects/1")); act(() => navigate("/review/library"));
    expect(crumbs()).toBe("Review › First cut › Launch › All cuts");
    tap("#menu-cuts");
    expect(crumbs()).toBe("Review › All cuts");
  });
  it("a refresh keeps it, and so does a page that tidies its own address", () => {
    draw(); go("/v/1");
    history.replaceState(null, "", "/v/1?note=3");
    tap("#again");
    expect((history.state as { wpTrail: { steps: Step[] } }).wpTrail.steps.map((s) => s.label)).toEqual(["Review"]);
    expect(cameFrom()).toBe("/review/overview");
  });

  it("CT4 a share link shows the page's own crumbs; sign-out and another business drop the path", () => {
    draw(); go("/v/1"); go("/projects/1");
    expect(crumbs()).toBe("Review › First cut › Launch");
    draw(false); expect(crumbs()).toBe("Projects › Launch");
    draw();
    setPlace("other-business"); tap("#again");
    expect(crumbs()).toBe("Projects › Launch");
    setPlace(null, false); tap("#again");
    expect(crumbs()).toBe("Review › First cut › Launch");
    act(() => clearTrail()); tap("#again");
    expect(crumbs()).toBe("Projects › Launch");
  });
});

describe("CT4 wiring", () => {
  const src = (p: string) => readFileSync(p, "utf8");
  it("nothing is sent anywhere, and signing out clears it", () => {
    expect(src("src/lib/trail.ts")).not.toMatch(/fetch\(|useMutation|api\.|localStorage/);
    expect(src("src/App.tsx")).toContain("clearFinished(); clearTrail();");
  });
  it("the menu, the tab bar, alerts, search, Create and the Mac app's own menu start the path", () => {
    const shell = src("src/shell/Shell.tsx");
    for (const c of ["wp-side", "wp-tabbar", "wp-stagepanel", "wp-morelist"]) expect(shell).toMatch(new RegExp(`${c}[^\\n]*data-trail-start`));
    expect(shell).toContain("onClose(); jump(r.to);");
    expect(src("src/modules/bell/BellButton.tsx")).toContain("useOpenRow(true)");
    expect(src("src/modules/home/CreateMenu.tsx")).toContain("navigate(i.to, { start: true })");
    expect(src("src/lib/desktop.ts")).toContain("navigate(to, { start: true })");
  });
  it("a cut's own place is Review › All cuts, not Projects", () => {
    const v = src("src/modules/review/VideoPage.tsx");
    expect(v).toContain('const CUT_PLACE = <><a {...linkProps("/review/overview")}>Review</a><Sep /><a {...linkProps("/review/library")}>All cuts</a><Sep /></>;');
    expect(v).not.toContain('<a {...linkProps("/projects")}');
  });
  it("reads a page's crumbs: what sits before them, its parents, and its own tabs", () => {
    const r = readCrumbs(TAB, "/projects/1");
    expect([names(r.steps), names(r.self), r.here, r.rest.length]).toEqual(["Projects", "Launch", "Cuts", 3]);
  });
});
