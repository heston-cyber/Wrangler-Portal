// Phase 5e step 1 (Nov 5): what a team member's menu and pages show. The server checks every call again; this only keeps
// the menu to what the role allows ("nothing greyed", Design Log › Role views) and sends a direct link to a page the role
// can't use to the no-access page.
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { PERMS, type Perm, type Perms } from "../../convex/lib/perms";
import { errSaid } from "./errText";

export type { Perm, Perms };
const ALL = Object.fromEntries(PERMS.map((p) => [p, true])) as Perms;
const NONE = Object.fromEntries(PERMS.map((p) => [p, false])) as Perms;

/** The caller's switches: everything for the owner, their role's for a team member, nothing while loading. */
export function usePerms(): { perms: Perms; team: boolean; role: string | null; loading: boolean } {
  const me = useQuery(api.users.me);
  if (me === undefined) return { perms: NONE, team: false, role: null, loading: true };
  if (me?.role === "team" && me.team) return { perms: me.team.perms as Perms, team: true, role: me.team.role, loading: false };
  return { perms: ALL, team: false, role: null, loading: false };
}

/** D247: who the backend answers `clients.menu` for, so the Shell asks only then: the owner, or a team member with
 *  Clients on who isn't an Editor. Never while it's still unknown who is asking. (Proved against the backend in clientsMenu.test.ts.) */
export const canAskClientsMenu = (a: { perms: Perms; team: boolean; role: string | null; loading: boolean }): boolean =>
  !a.loading && (!a.team || (a.perms.clients && a.role !== "editor"));

/** What's inside a project: its page's tabs. One list for the project page and for the menu's Clients tree (D247), so the
 *  menu never offers a tab the page wouldn't show. `stripe`: the business takes payments. */
export type ProjectTabKey = "overview" | "tasks" | "cuts" | "documents" | "invoices" | "delivery" | "ledger";
export function projectTabsFor(perms: Perms, stripe: boolean): { key: ProjectTabKey; label: string }[] {
  return [
    { key: "overview", label: "Overview" }, ...(perms.projects ? [{ key: "tasks" as const, label: "Tasks" }] : []), { key: "cuts", label: "Cuts" }, { key: "documents", label: "Documents" },
    ...(stripe && perms.payments ? [{ key: "invoices" as const, label: "Invoices" }] : []), { key: "delivery", label: "Delivery" }, ...(perms.clients && perms.value ? [{ key: "ledger" as const, label: "Ledger" }] : []),
  ];
}

/** D248 step 9 (S9 "Clients tree", 1253:169341): what the Clients tree lists under a project: the new project page's kinds,
 *  each opening that kind (a tab, or the page's Linked items on that kind). It follows the page's own switches: Tasks,
 *  To-do lists and Canvas need Projects, Invoices needs payments set up and Payments, Shoots needs Shoots. `key` is the
 *  address's query. */
export type TreeKind = { key: string; label: string; icon: "check" | "review" | "document" | "invoice" | "camera" | "work" | "creative" | "package" };
export function treeKindsFor(perms: Perms, stripe: boolean): TreeKind[] {
  const out: TreeKind[] = [];
  if (perms.projects) out.push({ key: "tab=tasks", label: "Tasks", icon: "check" });
  out.push({ key: "tab=cuts", label: "Cuts", icon: "review" }, { key: "tab=documents", label: "Documents", icon: "document" });
  if (stripe && perms.payments) out.push({ key: "tab=invoices", label: "Invoices", icon: "invoice" });
  if (perms.shoots) out.push({ key: "tab=shoots", label: "Shoots", icon: "camera" });
  if (perms.projects) out.push({ key: "kind=todo", label: "To-do lists", icon: "work" }, { key: "kind=canvas", label: "Canvas", icon: "creative" });
  out.push({ key: "tab=delivery", label: "Delivery", icon: "package" });
  return out;
}
/** Which of those an address is on ("tab=cuts", "kind=canvas"), or "" for the project's own page. */
export function treeKindHere(search: string): string {
  const q = new URLSearchParams(search);
  const tab = q.get("tab"), kind = q.get("kind");
  return tab ? `tab=${tab}` : kind ? `kind=${kind}` : "";
}

const starts = (p: string, ...xs: string[]) => xs.some((x) => p === x || p.startsWith(`${x}/`) || p.startsWith(`${x}?`));

/**
 * What an address needs: a list of switches (any one opens it), "any" (every team member: Dashboard, Account), or
 * "owner" (the owner only, whatever the switches say).
 */
export function pathNeeds(path: string): Perm[] | "any" | "owner" {
  if (path === "/" || path === "" || starts(path, "/more", "/settings/account", "/settings/security", "/settings/notifications", "/notifications")) return "any"; // Phase 5e step 4: everyone's own bell
  if (starts(path, "/v", "/review", "/register")) return ["review"];
  if (starts(path, "/pre-pro/docs")) return ["projects"]; // Phase 9: the doc maker, as in Creative planning
  if (starts(path, "/pre-pro")) return ["production", "shoots", "projects"]; // Phase 9 landing pages: whoever can open one page inside
  if (starts(path, "/sales")) return ["docs", "clients"];
  if (starts(path, "/finances")) return ["payments", "reports", "vendorPayments"];
  if (starts(path, "/budget")) return ["budget"]; // D241
  if (starts(path, "/marketing")) return ["marketing"]; // off for every role until the owner turns it on
  if (starts(path, "/projects")) return ["projects", "review"];
  if (starts(path, "/activity")) return "owner";
  if (starts(path, "/delivery")) return ["projects"]; // 5n
  if (path === "/work" || path === "/work/") return "any"; // 5m: My tasks: everyone's own
  if (starts(path, "/work/notes")) return ["notes"]; // WP Notes (M1)
  if (starts(path, "/work/meetings")) return ["meetings"]; // WP Meetings (M2)
  if (starts(path, "/work")) return ["projects"];
  if (starts(path, "/creative/locations")) return ["shoots"]; // 5k: places are Shoots'
  if (starts(path, "/creative")) return ["projects"]; // 5l: creative docs, canvases and brand kits
  if (starts(path, "/production/call-sheets", "/production/shoots", "/production/tools", "/production/pictures", "/production/looks", "/production/sun", "/production/calendar", "/production/prin-pro")) return ["shoots"];
  if (starts(path, "/production")) return ["production", "shoots"];
  if (starts(path, "/vendors/payments")) return ["vendorPayments"];
  if (starts(path, "/vendors")) return ["production"];
  if (starts(path, "/clients/pipeline", "/clients/deals", "/clients/estimates")) return ["clients"]; // the server also wants project value
  if (starts(path, "/messages")) return "any"; // Channels: everyone on the team; earlier conversations and leads still ask for Clients
  if (starts(path, "/clients", "/sent")) return ["clients"];
  if (starts(path, "/sign/signature", "/sign/connector")) return "owner";
  if (starts(path, "/sign", "/proposals")) return ["docs"];
  if (starts(path, "/payments/reports")) return ["reports"]; // Phase 5e step 5
  if (starts(path, "/payments")) return ["payments"];
  if (starts(path, "/settings/business", "/settings/brand", "/settings/calls")) return ["settings"];
  if (starts(path, "/settings")) return "owner";
  return "owner";
}

/** May a viewer with these switches open this address? */
export function canOpen(path: string, perms: Perms, team: boolean, role?: string | null): boolean {
  if (!team) return true;
  const n = pathNeeds(path);
  if (n === "any") return true;
  if (n === "owner") return false;
  // An Editor (D157: Review on assigned projects only) gets Review's own page and the videos there, nothing else
  // but what every team member has.
  if (role === "editor") return perms.review && (path === "/review" || path === "/review/" || starts(path, "/v"));
  return n.some((p) => perms[p]);
}

// Dec 9: on live the words are in the error's data, not its message (src/lib/errText.ts).
export const isNotAllowed = (e: unknown) => /Not allowed/.test(errSaid(e));
