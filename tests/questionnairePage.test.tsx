// @vitest-environment jsdom
// The proposal questionnaire's page (Dec 22) asks only for what this person may see, so it never lands on "no access".
//   QP-1 Docs alone: opens without the rates or the quotes, goes on with "No client yet", and shows no suggested prices
//   QP-2 Docs alone leaves the owner's client and priced lines as they are
//   QP-3 the owner still gets the client list and the suggestions; a typed-over price survives the rates arriving late
//   QP-4 lines a teammate priced by hand stay as they are when the owner opens it, until the owner asks for suggested prices
//   QP-5 the rates switched off while the page is open leaves the lines alone
//   QP-6 a required Editing level doesn't stop someone who can't see the levels
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WRANGLER_QUESTIONNAIRE, type Answers, type PLine } from "../convex/lib/questionnaire";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => {};
let answer: Record<string, unknown> = {};
let asked = new Set<string>();
const saved: Array<{ answers: Answers }> = [];
vi.mock("convex/react", () => ({
  useQuery: (f: never, a: unknown) => { if (a === "skip") return undefined; const n = getFunctionName(f); asked.add(n); return answer[n]; },
  useMutation: (f: never) => async (a: { answers: Answers }) => { if (getFunctionName(f) === "proposals:saveAnswers") saved.push(a); },
}));
import { QuestionnaireRunner } from "../src/modules/proposals/Questionnaire";

const team = (...on: string[]) => ({ role: "team", team: { role: "producer", perms: Object.fromEntries(on.map((p) => [p, true])) } });
const RATES = { rates: { fullDayHours: 10, kinds: [{ id: "shoot", name: "Shooting", unit: "hour", clientCents: 16_000 }], costs: [], links: [], travel: { on: false, thresholdHours: 2 }, discounts: [] } };
const line: PLine = { id: "auto-shoot", description: "Shooting · 4 days", qty: 1, unitCents: 600_000, suggestedCents: 640_000, note: "4 shoot days × 10 h × your Shooting rate", auto: "shoot" };
const setup = (me: unknown, answers: Answers, qStep: number, who: unknown) => {
  answer = { "users:me": me, "proposals:get": { _id: "p1", number: "P-1", status: "draft", filling: true, answers, qStep }, "proposals:questionnaire": { questionnaire: WRANGLER_QUESTIONNAIRE, custom: false, who }, "proposals:fileUrls": {} };
};
let root: Root, box: HTMLDivElement;
const draw = () => act(() => root.render(<QuestionnaireRunner proposalId="p1" />));
const press = (w: string) => act(async () => { [...box.querySelectorAll("button")].find((b) => b.textContent!.trim().endsWith(w))!.click(); });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
beforeEach(() => { vi.useFakeTimers(); asked = new Set(); saved.length = 0; box = document.body.appendChild(document.createElement("div")); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); box.remove(); vi.useRealTimers(); });

test("QP-1 Docs alone", async () => {
  setup(team("docs"), {}, 0, null);
  draw();
  expect(box.textContent).toContain("Who is it for?");
  expect(box.textContent).toContain("No client yet");
  expect([...asked]).not.toEqual(expect.arrayContaining(["crm:rates"]));
  expect([...asked].filter((n) => n.startsWith("quotes:"))).toEqual([]);
  await settle();
  expect(saved).toEqual([]); // opening it answers nothing
  await press("Next");
  await settle();
  expect(saved.at(-1)!.answers.client).toMatchObject({ mode: "none" });
  expect(box.textContent).toContain("What's the project?");
  await press("Pricing");
  expect(box.textContent).toContain("Prices aren't suggested here");
  expect(box.textContent).not.toMatch(/Suggested|Settings › Pricing/);
  await press("Add a line");
  expect(box.querySelector('[aria-label="Line description"]')).toBeTruthy();
});

test("QP-2 the owner's client and lines", async () => {
  const { suggestedCents: _s, note: _n, ...plain } = line; // as the server gives it to them
  setup(team("docs"), { client: { mode: "existing", clientId: "c1", company: "Harbor Coffee", name: "Maya", email: "m@x.example" }, days: 4, __lines: [plain] }, 0, null);
  draw();
  expect(box.textContent).toContain("Harbor Coffee · Maya");
  expect(box.querySelector("select")).toBeNull();
  await settle();
  expect(saved).toEqual([]);
  await press("Review");
  expect(box.textContent).toContain("$6,000");
  expect(box.textContent).not.toContain("(changed)");
  await settle();
  expect(saved.at(-1)!.answers.__lines).toEqual([plain]);
});

test("QP-3 the owner", async () => {
  setup({ role: "owner" }, { days: 4, __lines: [line] }, 3, [{ key: "p:1", clientId: "c1", dealId: null, name: "Maya", email: "m@x.example", company: "Harbor Coffee" }]);
  draw();
  expect(box.textContent).not.toContain("Price it."); // still loading: the rates aren't here
  await settle();
  expect(saved).toEqual([]);
  answer["crm:rates"] = RATES;
  draw();
  await settle();
  expect(box.textContent).toContain("Suggested $6,400");
  expect(box.querySelector<HTMLInputElement>('[aria-label^="Price of Shooting"]')!.value).toMatch(/6,?000/);
  await press("Client");
  expect(box.querySelector("select")!.textContent).toContain("Harbor Coffee · Maya");
});

test("QP-4 priced by hand", async () => {
  const hand: PLine = { id: "h", description: "Filming", qty: 1, unitCents: 500_000 };
  setup({ role: "owner" }, { days: 4, __lines: [hand], __hand: true }, 3, []);
  answer["crm:rates"] = RATES;
  draw();
  await settle();
  expect(saved).toEqual([]);
  expect(box.textContent).toContain("A teammate priced these by hand");
  await press("Replace them with suggested prices");
  await settle();
  expect(saved.at(-1)!.answers.__hand).toBeUndefined();
  expect(saved.at(-1)!.answers.__lines).toEqual([expect.objectContaining({ auto: "shoot", unitCents: 640_000 })]);
});

test("QP-5 the switch goes off", async () => {
  setup(team("docs", "clients", "value"), { days: 4, __lines: [line] }, 3, []);
  answer["crm:rates"] = RATES;
  draw();
  await settle();
  saved.length = 0;
  answer["users:me"] = team("docs");
  draw();
  await settle();
  expect(box.textContent).toContain("Shoot days");
  expect(saved).toEqual([]);
});

test("QP-6 a required level", async () => {
  const qn = JSON.parse(JSON.stringify(WRANGLER_QUESTIONNAIRE)) as typeof WRANGLER_QUESTIONNAIRE;
  qn.steps[3].questions.find((q) => q.id === "level")!.required = true;
  setup(team("docs"), { days: 1 }, 3, null);
  answer["proposals:questionnaire"] = { questionnaire: qn, custom: true, who: null };
  draw();
  await press("Next");
  expect(box.textContent).toContain("When?");
});
