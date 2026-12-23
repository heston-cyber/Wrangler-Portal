// @vitest-environment jsdom
// MT5 step 4: Settings › Plan, choosing one, the notices and "This wasn't saved." (Figma "MT5 · Plans, seats and devices").
//   PP1 the menu has Plan only for an owner whose business has one to see
//   PP2 the page says what they pay and what it includes, as in the frame
//   PP3 choosing opens Stripe's page for the plan and the period picked; a plan they have can't be bought twice
//   PP4 back from Stripe, what happened there is read, once
//   PP5 asking about Agency sends how many people and the words, and says so
//   PP6 the iPhone app shows the plan and sells nothing
//   PP7 each notice: a failed card, read-only, the trial over, a teammate; nothing when all is well
//   PP8 a save refused because WP is read-only opens "This wasn't saved."; any other failure doesn't, and the page still gets its error
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
const h = vi.hoisted(() => ({ mine: undefined as unknown, notice: null as unknown, asked: [] as Array<[string, unknown]> }));
vi.mock("convex/react", async (orig) => {
  const call = (f: never) => async (args: unknown) => { const n = getFunctionName(f); h.asked.push([n, args]); return n === "wpBilling:refresh" || n === "wpBilling:askAgency" ? null : { url: "#stripe" }; };
  return { ...(await orig<typeof import("convex/react")>()), useMutation: call, useAction: call,
    useQuery: (f: never, args: unknown) => (args === "skip" ? undefined : getFunctionName(f) === "wpBilling:mine" ? h.mine : getFunctionName(f) === "wpBilling:notice" ? h.notice : undefined) };
});

import { READ_ONLY } from "../convex/lib/readOnlyText";
import { carryPlace } from "../src/lib/place";
import { PlanSection } from "../src/modules/plan/Plan";
import { PlanNotice } from "../src/modules/plan/ReadOnly";
import { dayOf } from "../src/modules/plan/words";
import { menuFor } from "../src/modules/settings/groups";

const DAY = 86_400_000, now = Date.now();
const multi = { kind: "multi", name: "Multi-user", seats: 3, mobile: 1, desktop: 1, web: 1, cents: 9900, bytes: 1500e9, seconds: 60 * 3600 };
const paid = { stage: "paid", why: null, readOnlyAt: null, pausedAt: null, trialEndsAt: null, plan: multi, sub: { kind: "multi", every: "month", cents: 9900, periodEnd: now + 30 * DAY, cancelAt: null, status: "active" },
  offer: null, card: { brand: "visa", last4: "4242" }, customer: true, email: "sam@juniper.test", asked: null, seats: { used: 3, waiting: 1 }, used: { bytes: 412e9, seconds: 12 * 3600 }, limits: true, test: false };
const trial = { ...paid, stage: "trial", why: "trial", trialEndsAt: now + 8.5 * DAY, readOnlyAt: now + 8.5 * DAY, plan: null, sub: null, card: null, customer: false, seats: { used: 1, waiting: 0 } };

describe("PP Settings › Plan", () => {
  let root: Root, el: HTMLElement, said: string[];
  const draw = (node: React.ReactNode) => act(async () => { root.render(node); });
  const page = (path = "/settings/plan") => draw(<PlanSection path={path} show={(m) => said.push(m)} />);
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name);
  const press = (name: string) => act(async () => { button(name)!.click(); });
  const type = (field: HTMLInputElement | HTMLTextAreaElement, v: string) => act(async () => {
    Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(field, v); field.dispatchEvent(new Event("input", { bubbles: true })); });
  beforeEach(() => { h.mine = paid; h.notice = null; h.asked = []; said = []; history.replaceState(null, "", "/settings/plan"); el = document.body.appendChild(document.createElement("div")); root = createRoot(el); });
  afterEach(() => { act(() => root.unmount()); el.remove(); delete (window as { wranglerApp?: unknown }).wranglerApp; vi.restoreAllMocks(); });

  it("PP1 the menu has it only for an owner with a plan to see", () => {
    const has = (who: Parameters<typeof menuFor>[0]) => menuFor(who).some((g) => g.items.some((s) => s.key === "plan"));
    expect([has({ team: false, settings: true, admin: false, plan: true }), has({ team: false, settings: true, admin: false }), has({ team: true, settings: true, admin: false, plan: false })]).toEqual([true, false, false]);
  });
  it("PP2 what they pay and what it includes", async () => {
    await page();
    for (const s of ["Multi-user", `$99 a month. Next payment ${dayOf(now + 30 * DAY)}.`, " ending 4242", "Kept by Stripe. WP never sees the number.", "3 of 3 seats", "You, 1 team member and 1 invite still waiting. Remove someone or cancel an invite to free a seat.",
      "412 GB of 1.5 TB", "12 of 60 hours", "1 mobile app, 1 desktop app and 1 browser at a time.", "No limit. They never take a seat."]) expect(el.textContent).toContain(s);
    for (const [name, what] of [["Update card", "card"], ["See receipts", "receipts"], ["Cancel your plan", "cancel"]]) { h.asked = []; await press(name); expect(h.asked).toEqual([["wpBilling:manage", { what }]]); }
    h.mine = { ...paid, sub: { ...paid.sub, cancelAt: now + 30 * DAY } }; await page();
    expect(el.textContent).toContain(`It ends ${dayOf(now + 30 * DAY)}, and WP is read-only after that.`); expect(button("Cancel your plan")).toBeUndefined();
    h.mine = null; await page(); expect(el.textContent).toContain("The plan is the owner's to see and change.");
  });
  it("PP3 choosing opens Stripe's page for what was picked", async () => {
    h.mine = trial; await page();
    expect(el.textContent).toContain("Your free trial has 9 days left. No card needed until you choose.");
    await press("Yearly, two months free"); expect(el.textContent).toContain("$990 a year");
    await press("Choose Multi-user"); expect(h.asked).toEqual([["wpBilling:choose", { kind: "multi", every: "year" }]]);
    h.mine = paid; await page("/settings/plan/choose"); await press("Monthly");
    expect(button("Your plan")!.disabled).toBe(true); expect(button("Choose Freelancer")!.disabled).toBe(false);
  });
  it("PP4 back from Stripe it reads what happened, once", async () => {
    history.replaceState(null, "", "/settings/plan?back=1"); await page(); await page();
    expect(h.asked).toEqual([["wpBilling:refresh", {}]]); expect(location.search).toBe(""); expect(el.textContent).toContain("3 of 3 seats");
  });
  it("PP5 asking about Agency", async () => {
    h.mine = trial; await page(); await press("Contact us");
    expect(document.body.textContent).toContain("We'll reply to sam@juniper.test.");
    await type(document.querySelector<HTMLInputElement>(".crm-dialog input")!, "12"); await type(document.querySelector<HTMLTextAreaElement>(".crm-dialog textarea")!, "Two offices."); await press("Send");
    expect(h.asked).toEqual([["wpBilling:askAgency", { people: 12, about: "Two offices." }]]); expect(said).toEqual(["Sent. We'll email you a price."]);
  });
  it("PP6 nothing is sold in the iPhone app", async () => {
    (window as { wranglerApp?: unknown }).wranglerApp = { v: 1 };
    h.mine = trial; await page("/settings/plan/choose"); expect(el.querySelectorAll("button").length).toBe(0); expect(el.textContent).not.toContain("$");
    h.mine = paid; await page(); expect(el.textContent).toContain("3 of 3 seats"); expect(el.querySelectorAll("button").length).toBe(0);
    h.notice = { stage: "readonly", why: "card", owner: true, failedAt: now, readOnlyAt: now, ownerName: "Sam" }; await draw(<PlanNotice />);
    expect(el.textContent).toContain("WP is read-only."); expect(el.querySelectorAll("button").length).toBe(0);
  });
  it("PP7 the notices", async () => {
    history.replaceState(null, "", "/");
    const said = async (x: object) => { h.notice = { stage: "readonly", why: "card", owner: true, failedAt: now - 14 * DAY, readOnlyAt: now + 14 * DAY, ownerName: "Sam", ...x }; await draw(<PlanNotice />); return el.textContent!.trim(); };
    expect(await said({ stage: "grace" })).toBe(`Your card didn't go through.Everything still works. Update your card by ${dayOf(now + 14 * DAY)} to keep it that way.Update card`);
    expect(await said({})).toContain(`Your card hasn't gone through since ${dayOf(now - 14 * DAY)}. You can look and export, but not add or send.`);
    expect(await said({ why: "trial" })).toBe("Your free trial is over.Nothing was deleted. WP is read-only until you choose a plan.Choose a plan");
    expect(await said({ why: "ended" })).toContain("Your plan has ended.");
    expect(await said({ owner: false })).toBe("WP is read-only for now.You can look and export, but not add or send. Sam can turn it back on.");
    h.notice = null; await draw(<PlanNotice />); expect(el.textContent).toBe("");
  });
  it("PP8 a save refused for being read-only says it wasn't saved", async () => {
    const fail = { with: "Something else." };
    const client = { mutation: async () => { throw new Error(fail.with); }, action: async () => null } as unknown as Parameters<typeof carryPlace>[0];
    carryPlace(client);
    const save = () => act(async () => { await expect(client.mutation("tasks:add" as never, {} as never)).rejects.toThrow(fail.with); });
    h.notice = { stage: "readonly", why: "card", owner: true, failedAt: now, readOnlyAt: now, ownerName: "Sam" }; await draw(<PlanNotice />);
    await save(); expect(document.querySelector('[role="dialog"]')).toBeNull();
    fail.with = READ_ONLY; await save();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("WP is read-only until your card goes through. Copy what you typed if you need it, then update your card.");
    await press("Close"); await save(); expect(document.querySelector('[role="dialog"]')).toBeNull(); // (a page that saves by itself doesn't bring it straight back)
  });
});
