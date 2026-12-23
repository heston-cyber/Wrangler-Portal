// Nov 2 (Heston): Settings › Tools. The owner's own side menu: its order, which tools are on it, and which widgets the
// Dashboard (was Home) shows. Kept per login (users.tools); only that owner's menu changes, never a client's or a
// vendor's, and a tool taken off the menu still works by its address. New tools join at their default place.
// Nov 16 (How everything connects, D204–D206, Q133): ten tools in three groups. People splits into Clients and crew
// (Production); Docs and Payments merge into Sales and money; Sent folds into Messages; Calendar moves up; the stages
// become Creative planning, Production and Post. Every old address keeps working.
// Nov 17 (Heston, approved 09:00): Production is the hub of the pipeline: Creative planning and Post live inside it
// (Creative planning, Pre-pro, Prin-pro, Post-pro, Delivery), so they leave the menu's own list.
// Dec 5 (Phase 9, D240): the new sidebar. Fourteen tools in three groups; Marketing is last. Tasks is Work, renamed (D238).
// Production is gone as a tool: its stages are tools of their own (Creative planning, Pre pro, Shoots, Review, Delivery),
// and Sales and money is Sales and Finances. Menus saved before keep their order and what was hidden.
// Dec 8 (D248, Heston Dec 6): Tasks is Manager and holds To-do lists, Tasks and Projects, so Projects leaves the menu's
// own list (thirteen tools). A saved menu's "projects" folds into Manager; Projects having been off a menu hides nothing now.
// Dec 23 (Heston): Scout tools (first called Production tools, so its key is prodtools) is a tool of its own, below Shoots (fourteen again). Menus saved before get it there.
export const TOOLS = ["dashboard", "messages", "work", "calendar", "creative", "prepro", "shoots", "prodtools", "review", "delivery", "clients", "sales", "finances", "marketing"] as const;
export type ToolKey = (typeof TOOLS)[number];
export const TOOL_LABEL: Record<ToolKey, string> = {
  dashboard: "Dashboard", messages: "Messages", work: "Manager", calendar: "Calendar",
  creative: "Creative planning", prepro: "Pre pro", shoots: "Shoots", prodtools: "Scout tools", review: "Review", delivery: "Delivery",
  clients: "Clients", sales: "Sales", finances: "Finances", marketing: "Marketing",
};
export const TOOL_GROUPS = [
  { label: "Every day", tools: ["dashboard", "messages", "work", "calendar"] },
  { label: "Making the work", tools: ["creative", "prepro", "shoots", "prodtools", "review", "delivery"] },
  { label: "Running the business", tools: ["clients", "sales", "finances", "marketing"] },
] as const satisfies ReadonlyArray<{ label: string; tools: readonly ToolKey[] }>;
export const groupOf = (k: ToolKey) => TOOL_GROUPS.findIndex((g) => (g.tools as readonly string[]).includes(k));
export const REQUIRED_TOOLS: ToolKey[] = ["dashboard"]; // always on the menu
// Tools from earlier menus, and where they are now (the first of them in a saved menu keeps the place).
const FOLDED: Record<string, ToolKey> = { projects: "work", post: "review", vendors: "prepro", proposals: "sales", people: "clients", docs: "sales", payments: "finances", sent: "messages", production: "prepro", money: "sales" };
// What an old tool being off the menu turns off now.
const HIDES: Record<string, ToolKey[]> = { production: ["creative", "prepro", "shoots", "prodtools", "review", "delivery"], money: ["sales", "finances"] }; // only the two tools of the Nov 17 menu; older hiding is dropped
// "creative" and "review" were tools in menus before Nov 17 (then folded into Production) and are tools again now. A saved menu
// that has none of the Phase 9 tools is an old one: its creative and review entries are the old ones, so they start at their default place.
const PHASE9 = new Set(["prepro", "shoots", "delivery", "sales", "finances", "marketing"]);

export const WIDGETS = ["coming_up", "needs", "followups", "clients", "live_edits", "money", "activity", "recurring", "revenue_year", "outstanding"] as const; // Phase 5b: Coming up, Live edits, Money this month; Phase 5e step 5: the Reports widgets
export type WidgetKey = (typeof WIDGETS)[number];
export const WIDGET_LABEL: Record<WidgetKey, { label: string; sub: string }> = {
  coming_up: { label: "Coming up", sub: "The next shoots, from Production" },
  live_edits: { label: "Live edits", sub: "Projects in Production or Polish" },
  money: { label: "Money this month", sub: "Paid, due and overdue (once Stripe is on)" },
  needs: { label: "Needs you today", sub: "Client notes, documents waiting, drafts to confirm" },
  followups: { label: "Follow-ups", sub: "Due today or overdue (only when there are some)" },
  clients: { label: "Your clients", sub: "The first five, the ones waiting on you first" },
  activity: { label: "Recent activity", sub: "Views, notes and signatures" },
  recurring: { label: "Recurring revenue", sub: "Subscriptions and past-due payments (once Stripe is on)" },
  revenue_year: { label: "Revenue this year", sub: "Paid by month, from Reports" },
  outstanding: { label: "Outstanding", sub: "Invoices not due yet and late, from Reports" },
};

// Dec 15 (Heston): the phone tab bar is chosen in Settings › Tools: Dashboard always first, then the tools picked, in the
// order picked. It doesn't depend on the side menu: a tool off the side menu can still be a tab.
// Dec 19 (C-013, C-014; W2): five buttons: Dashboard, three picks, and a red Create tab at the right. Picks saved before
// keep their order and are trimmed to the first three. What one tap of Create does is chosen there too, saved as the
// prefs key "createTap" (prefs.ts; the iPhone app reads it there): an item of the Create menu, or "menu" (the default:
// the tap opens the menu). Holding Create always opens the whole menu.
export const TAB_MAX = 4; // Dashboard + three picks (Create is not a tool and is always last)
export const DEFAULT_TABS: ToolKey[] = ["messages", "work", "calendar"]; // after Dashboard (D243)
export const CREATE_TAPS = ["menu", "invoice", "proposal", "quote", "contract", "shoot", "callsheet", "briefing", "client", "task", "event"] as const;
export type CreateTap = (typeof CREATE_TAPS)[number];
export const createTapOf = (x: unknown): CreateTap => ((CREATE_TAPS as readonly unknown[]).includes(x) ? (x as CreateTap) : "menu");
export type Tools = { order: ToolKey[]; hidden: ToolKey[]; widgets: Array<{ id: WidgetKey; on: boolean }>; tabs: ToolKey[] };
export const DEFAULT_TOOLS: Tools = { order: [...TOOLS], hidden: [], widgets: WIDGETS.map((id) => ({ id, on: true })), tabs: [...DEFAULT_TABS] };

/** Whatever was saved, made whole: every known tool and widget exactly once (new ones at their default place). */
export function toolsOf(x: unknown): Tools {
  const t = (x && typeof x === "object" ? x : {}) as Partial<Tools>;
  const known = new Set<string>(TOOLS);
  // Tools folded into others keep their place: the first of them in a saved menu becomes the tool that holds it now.
  const savedAll = (Array.isArray(t.order) ? t.order : []) as string[];
  const legacy = !savedAll.some((k) => PHASE9.has(k)) && !(Array.isArray(t.hidden) && (t.hidden as string[]).some((k) => PHASE9.has(k)));
  const saved = legacy ? savedAll.filter((k) => k !== "creative" && k !== "review") : savedAll;
  const order = [...new Set(saved.map((k) => (known.has(k) ? k : FOLDED[k])).filter((k): k is ToolKey => !!k && known.has(k)))];
  // A missing tool goes right after the nearest tool that comes before it by default (or first, if none does).
  for (const k of TOOLS) if (!order.includes(k)) { const prev = TOOLS.slice(0, TOOLS.indexOf(k)).reverse().find((n) => order.includes(n)); order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, k); }
  // The groups are fixed (Nov 16): the saved order counts inside each group.
  order.sort((a, b) => groupOf(a) - groupOf(b));
  // Only tools of this menu can be off it (a tool from an older menu that was off doesn't hide what it folded into).
  const hiddenIn = ((Array.isArray(t.hidden) ? t.hidden : []) as string[]).filter((k) => !(legacy && (k === "creative" || k === "review")));
  const hidden = [...new Set(hiddenIn.flatMap((k) => (known.has(k) ? [k] : HIDES[k] ?? [])).filter((k): k is ToolKey => known.has(k) && !REQUIRED_TOOLS.includes(k as ToolKey)))];
  const kw = new Set<string>(WIDGETS);
  const seen = new Set<string>();
  const widgets = (Array.isArray(t.widgets) ? t.widgets : []).filter((w) => w && kw.has(w.id) && !seen.has(w.id) && seen.add(w.id)).map((w) => ({ id: w.id as WidgetKey, on: !!w.on }));
  for (const id of WIDGETS) if (!seen.has(id)) widgets.push({ id, on: true });
  // The tab bar after Dashboard: known tools once each (older names fold in), at most three. Never saved: the default.
  const tabs = Array.isArray(t.tabs)
    ? [...new Set((t.tabs as string[]).map((k) => (known.has(k) ? k : FOLDED[k])).filter((k): k is ToolKey => !!k && known.has(k) && k !== "dashboard"))].slice(0, TAB_MAX - 1)
    : [...DEFAULT_TABS];
  return { order, hidden, widgets, tabs };
}
