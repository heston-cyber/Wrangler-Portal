// The portal's frame (Figma "03 · Shell", approved Oct 29). Desktop: a 256 px glass sidebar, fixed, with layers:
// clicking a layer item opens its main page, the chevron opens its layer. Phone: the layers become chips under the
// top bar and a glass tab bar is fixed at the bottom. The back office and the client side share it; the client side
// wears its business's look (lib/brand.ts). Work surfaces (the review page) hide the sidebar and open it as a drawer.
import { MenuChats } from "./MenuChats";
import { ItemMenuHost } from "../ui/hold";
import { CreateMenu, useCreate } from "../modules/home/CreateMenu";
import { BellButton } from "../modules/bell/BellButton";
import { DownloadsButton } from "../ui/DownloadsButton";
import { SetupTracker } from "../ui/SetupTracker";
import { useWalkThrough } from "../lib/setupTrack";
import { Children, Component, createContext, Fragment, isValidElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { deskMotion, nextSlide, pulse, slideDir } from "../lib/motion";
import { useQuery } from "convex/react";
import { createPortal } from "react-dom";
import { useSignOutAsk } from "./SignOut";
import { InviteCards, PlaceItems, PlaceSwitch, useMove } from "./Places";
import { PlanNotice } from "../modules/plan/ReadOnly";
import { EmailLimitNote } from "./Limits";
import { DEFAULT_TOOLS, TAB_MAX, TOOL_GROUPS, groupOf, toolsOf, createTapOf, type ToolKey, type Tools } from "../../convex/lib/tools";
import { api } from "../../convex/_generated/api";
import { cameBackByBrowser, linkProps, navigate, useLocation } from "../lib/router";
import { noteRecent } from "../lib/recent";
import { clickedSteps, foldSteps, keepSteps, resolveSteps, samePage, showSteps, useShownSteps, type Step } from "../lib/trail";
import { marketingLive } from "../modules/marketing/live";
import { placeKey } from "../lib/place";
import { useUploads } from "../lib/uploads";
import { canAskClientsMenu, canOpen, treeKindHere, treeKindsFor, usePerms, type TreeKind } from "../lib/teamAccess";
import { useBrand, type Brand } from "../lib/brand";
import { Menu, MenuItem, MenuSep, Modal, Thumb, swallowNextClick } from "../ui/kit";
import { Icon, type IconName } from "../ui/Icon";
import { hapticHold } from "../lib/haptic";
import { Avatar, Badge, IconButton } from "../ui/wp";
import { projectLabel } from "../lib/format";
import wpLogo from "../assets/d1/wp-logo.svg";

export type Side = "owner" | "client" | "vendor"; // Phase 3c: the vendor side
type Me = { name: string | null; email: string };
// `inApp`: drawn inside the signed-in app's shell. Dec 16 (Heston's report): a share link's video page draws TopBar with no
// shell around it, and the default side is "owner", so the owner's + New and search showed to signed-out visitors.
// Owner buttons now need inApp, which only the shell's own provider sets.
type ShellCtx = { openSidebar: () => void; peekSidebar: (on: boolean) => void; openSearch: () => void; overlay: boolean; side: Side; trail: TrailCrumb[]; canSearch: boolean; bell: boolean; inApp: boolean };
export const ShellContext = createContext<ShellCtx>({ openSidebar: () => {}, peekSidebar: () => {}, openSearch: () => {}, overlay: false, side: "owner", trail: [], canSearch: false, bell: false, inApp: false });
const Ctx = ShellContext;
export const useShell = () => useContext(Ctx);

// ---------- what goes where ----------
// D150 (Heston, Nov 4): a layer can be split into groups (Production's Pre-pro · Prin-pro · Post-pro · Delivery).
// D151 (Nov 4, 21:40): Docs (Proposals · Contracts) and People (Clients · Vendors) are grouped the same way.
// `only`: a group with no pages under it yet (Delivery): it names the group, and isn't listed itself.
type Sub = { to: string; label: string; /** What Recent calls it, when the label alone could be another page. */ recent?: string; match: (p: string, search?: string) => boolean; group?: string; only?: boolean; soon?: boolean };
export type Item = { to: string; label: string; icon: IconName; match: (p: string) => boolean; tab?: (p: string) => boolean; layer?: Sub[]; layerHas?: (p: string) => boolean; badge?: number; group?: string; tree?: boolean; /** C-178: it folds open to its conversations (MenuChats) */ chats?: { leads: boolean; sent: boolean }; /** D248: the item has no page of its own (Manager opens Tasks), so its first page still gets a crumb. */ noPage?: boolean; /** Nothing to pick on holding its tab. */ plain?: boolean };
// D247 (Heston, Dec 6): Clients in the menu is a tree, client › project › what's inside the project. The three pages that
// were its layer (Overview, Companies, Testimonials) are tabs on the Clients page.
export type ClientTree = { _id: string; name: string; picture?: string | null; projects: { _id: string; label: string }[] }[];
export type TreeTab = TreeKind;
const VIA = "wp.via"; // the project last opened from the Clients tree (this browser tab only): on its pages the tree stays open, not Projects
const treeVia = () => { try { return sessionStorage.getItem(VIA); } catch { return null; } };
/** A link inside the Clients tree (or a client's fold-out on the Clients page) to a project: remembers that you came through the client,
 *  and its breadcrumb reads Clients › the client › the project (C-201). */
export function viaClientProps(projectId: string, to: string, client?: { _id: string; name: string }) {
  const link = linkProps(to, client && [{ to: "/clients/overview", label: "Clients" }, { to: `/clients/${client._id}`, label: client.name }]);
  return { href: to, onClick: (e: React.MouseEvent) => { try { sessionStorage.setItem(VIA, projectId); } catch { /* private window */ } link.onClick(e); } };
}
export const CLIENTS_TABS: [string, string][] = [["Overview", "/clients/overview"], ["Companies", "/clients"], ["Testimonials", "/clients/testimonials"]];
const inClientsTabs = (p: string) => CLIENTS_TABS.some(([, to]) => p === to || p === `${to}/`);

/** Opens a page from the menu, search or a dropdown: its breadcrumb starts again (C-201). */
const jump = (to: string) => navigate(to, { start: true });
const starts = (p: string, ...pre: string[]) => pre.some((x) => p === x || p.startsWith(x + "/"));
const OWNER_DOCS: Sub[] = [
  { to: "/sign/new", label: "New document", match: (p) => starts(p, "/sign/new", "/sign/b") },
  { to: "/sign/docs", label: "All docs", match: (p) => starts(p, "/sign/docs", "/sign/d") },
  { to: "/sign/templates", label: "Templates", match: (p) => starts(p, "/sign/templates") },
  { to: "/sign/signature", label: "Your signature", match: (p) => starts(p, "/sign/signature") },
];
const OWNER_PAYMENTS: Sub[] = [{ to: "/payments", label: "Overview", match: (p) => p === "/payments" }, { to: "/payments/invoices", label: "Invoices", match: (p) => starts(p, "/payments/invoices") },
  { to: "/payments/quotes", label: "Quotes", match: (p) => starts(p, "/payments/quotes") }, // Phase 3b
  { to: "/payments/subscriptions", label: "Subscriptions", match: (p) => starts(p, "/payments/subscriptions") }, { to: "/payments/plans", label: "Plans", match: (p) => starts(p, "/payments/plans") },
  { to: "/payments/products", label: "Products", match: (p) => starts(p, "/payments/products") }, // Nov 21: the product library
  { to: "/payments/reports", label: "Reports", match: (p) => starts(p, "/payments/reports") }]; // Phase 5e step 5
const inPayments = (p: string) => starts(p, "/payments");
// Phase 3b (D69): Proposals is its own item with a layer.
const OWNER_PROPOSALS: Sub[] = [
  { to: "/proposals/new", label: "New proposal", match: (p) => starts(p, "/proposals/new") },
  { to: "/proposals", label: "All proposals", match: (p) => starts(p, "/proposals") && !starts(p, "/proposals/overview", "/proposals/new", "/proposals/templates", "/proposals/questionnaire") },
  { to: "/proposals/templates", label: "Templates", match: (p) => starts(p, "/proposals/templates") },
  { to: "/proposals/questionnaire", label: "Questionnaire", match: (p) => starts(p, "/proposals/questionnaire") },
];
const inProposals = (p: string) => starts(p, "/proposals");
// Phase 3c (D95): Vendors is its own layer after Payments. Bookings, Briefings and Payments join as they're built.
const OWNER_VENDORS: Sub[] = [
  { to: "/vendors", label: "All vendors", match: (p) => starts(p, "/vendors") && !starts(p, "/vendors/overview", "/vendors/bookings", "/vendors/briefings", "/vendors/payments") },
  { to: "/vendors/payments", label: "Payments", match: (p) => starts(p, "/vendors/payments") }, // step 5
];
// D150: Bookings and Briefings moved to Production › Pre-pro (their addresses stay).
const inVendors = (p: string) => starts(p, "/vendors") && !starts(p, "/vendors/bookings", "/vendors/briefings");
// Phase 5b (D126): Production after Vendors: Overview · Shoots, then Call sheets (step 3) and Calendar (step 5).
// D150 (Heston, Nov 4): Production holds the whole pipeline, in four stages. Projects and Review (cuts) moved in from
// Review, Bookings and Briefings from Vendors; every address stays as it was, so links already sent keep working.
const OWNER_PRODUCTION: Sub[] = [
  { to: "/production", label: "Overview", match: (p) => p === "/production" || p === "/production/" },
  { group: "Pre-pro", to: "/projects", label: "Projects", match: (p) => starts(p, "/projects") },
  { group: "Pre-pro", to: "/vendors/bookings", label: "Bookings", match: (p) => starts(p, "/vendors/bookings") },
  { group: "Pre-pro", to: "/vendors/briefings", label: "Briefings", match: (p) => starts(p, "/vendors/briefings") },
  { group: "Pre-pro", to: "/production/call-sheets", label: "Call sheets", match: (p) => starts(p, "/production/call-sheets") },
  { group: "Pre-pro", to: "/production/shot-lists", label: "Shot lists", match: (p) => starts(p, "/production/shot-lists") }, // Nov 16
  { group: "Prin-pro", to: "/production/shoots", label: "Shoots", match: (p) => starts(p, "/production/shoots") },
  { group: "Prin-pro", to: "/production/calendar", label: "Calendar", match: (p) => starts(p, "/production/calendar") },
  { group: "Prin-pro", to: "/production/gear", label: "Gear", match: (p) => starts(p, "/production/gear") },
  { group: "Post-pro", to: "/review/overview", label: "Review", match: (p) => starts(p, "/review", "/v") },
  { group: "Post-pro", to: "/activity", label: "Activity", match: (p) => starts(p, "/activity") },
  { group: "Delivery", to: "/production/delivery", label: "Delivery", match: (p) => starts(p, "/production/delivery"), only: true },
];
// Heston (Nov 4, 21:01): each stage folds with an arrow, and its name opens the stage's own overview. Delivery is only
// its "Coming soon" page for now, so it has no pages under it.
// D151: the same for Docs (Proposals · Contracts) and People (Clients · Vendors): each name opens that tool's overview.
export const STAGE_TO: Record<string, string> = { "Creative planning": "/creative", "Pre-pro": "/production/pre-pro", "Prin-pro": "/production/prin-pro", "Post-pro": "/production/post-pro", Delivery: "/delivery",
  Proposals: "/proposals/overview", Contracts: "/sign/overview", Clients: "/clients/overview", Vendors: "/vendors/overview", Payments: "/payments" };
// D176 (Nov 15): every submenu item gets an icon, one per kind of thing (the same kind has the same icon wherever it appears).
export const SUB_ICON: Record<string, IconName> = {
  "/delivery?area=clients": "building", "/delivery?area=projects": "folder", "/delivery?area=oneoffs": "package", "/production": "overview", "/payments": "overview", "/projects": "folder", "/vendors/bookings": "booking", "/vendors/briefings": "briefing",
  "/production/call-sheets": "call-sheet", "/production/shot-lists": "shot-list", "/production/shoots": "clapper", "/production/pictures": "image", "/production/looks": "palette", "/production/sun": "cloud-sun", "/production/calendar": "calendar", "/production/gear": "case",
  "/review/overview": "review", "/activity": "activity", "/production/delivery": "package",
  "/clients/pipeline": "funnel", "/clients": "building", "/clients/follow-ups": "flag", "/clients/testimonials": "star",
  "/vendors": "users", "/vendors/payments": "wallet", "/proposals/new": "plus", "/sign/new": "plus", "/proposals": "register", "/sign/docs": "register",
  "/proposals/templates": "template", "/sign/templates": "template", "/proposals/questionnaire": "questionnaire", "/sign/signature": "sign",
  "/payments/invoices": "invoice", "/payments/quotes": "quote", "/payments/subscriptions": "repeat", "/payments/plans": "layers", "/payments/products": "package", "/payments/reports": "chart",
  "/review": "register", "/pre-pro/docs": "document", "/register": "register", "/sales": "overview", "/finances": "overview", "/budget": "chart", "/proposals/overview": "presentation", "/marketing/planner": "note", "/marketing/calendar": "calendar", "/marketing/flow": "layers", "/marketing/ideas": "star", "/marketing/kit": "template", "/marketing/threads": "mail", "/marketing/journal": "edit", "/marketing/packets": "package", "/projects/not-attached": "attach", "/creative": "overview", "/creative/locations": "map-pin", "/creative/docs": "document", "/creative/canvas": "creative", "/creative/kits": "layers", "/work": "flag", "/work/lists": "check", "/work/notes": "note", "/work/meetings": "users", "/delivery": "package", "/review/library": "video", "/production/post-pro": "overview", "/sign/overview": "overview", "/clients/overview": "overview",
};
export const STAGE_ICON: Record<string, IconName> = { "Creative planning": "creative", "Pre-pro": "clipboard", "Prin-pro": "camera", "Post-pro": "scissors", Delivery: "package",
  Proposals: "presentation", Contracts: "contract", Clients: "user", Vendors: "briefcase", Payments: "invoice" };
export const subIcon = (to: string): IconName => SUB_ICON[to] ?? "folder"; // a shared project is a folder
const groupsOf = (layer: Sub[]) => [...new Set(layer.map((s) => s.group).filter((g): g is string => !!g))];
const stageItems = (layer: Sub[], g: string) => layer.filter((s) => s.group === g && !s.only);
const inStage = (layer: Sub[], g: string, p: string) => starts(p, STAGE_TO[g]) || stageItems(layer, g).some((s) => s.match(p));
const inProduction = (p: string) => starts(p, "/production", "/projects", "/review", "/activity", "/v", "/vendors/bookings", "/vendors/briefings");
// Phase 3 (Heston, Oct 29): Clients becomes a layer: Pipeline · Companies · Follow-ups. Companies is the client list.
const CRM = ["/clients/overview", "/clients/pipeline", "/clients/follow-ups", "/clients/deals", "/clients/estimates", "/clients/testimonials"];
const OWNER_CLIENTS: Sub[] = [
  { to: "/clients/pipeline", label: "Pipeline", match: (p) => starts(p, "/clients/pipeline", "/clients/deals", "/clients/estimates") },
  { to: "/clients", label: "Companies", match: (p) => starts(p, "/clients") && !CRM.some((x) => starts(p, x)) },
  { to: "/clients/follow-ups", label: "Follow-ups", match: (p) => starts(p, "/clients/follow-ups") },
  { to: "/clients/testimonials", label: "Testimonials", match: (p) => starts(p, "/clients/testimonials") }, // Phase 5 (D99)
];
const inClients = (p: string) => starts(p, "/clients");
const inDocs = (p: string) => starts(p, "/sign", "/docs");
// D151 (Heston, Nov 4): Docs holds Proposals and Contracts (what Docs was); People holds Clients and Vendors.
const OWNER_DOCS_ALL: Sub[] = [...OWNER_PROPOSALS.map((x) => ({ ...x, group: "Proposals" })), ...OWNER_DOCS.map((x) => ({ ...x, label: x.label === "All docs" ? "All contracts" : x.label === "New document" ? "New contract" : x.label, group: "Contracts" }))];
const inDocsAll = (p: string) => inDocs(p) || inProposals(p);
const OWNER_PEOPLE: Sub[] = [...OWNER_CLIENTS.map((x) => ({ ...x, group: "Clients" })), ...OWNER_VENDORS.map((x) => ({ ...x, group: "Vendors" }))];
const inPeople = (p: string) => inClients(p) || inVendors(p);

// Nov 16 (How everything connects, Q133): ten items in three groups (Every day · Making the work · Running the
// business), Settings at the foot. Every old address keeps working; the old layers' pages sit under their new items.
// D248 (Heston, Dec 6; S9 "Manager"): Tasks is Manager, holding To-do lists, Tasks and Projects. My tasks, All tasks and
// Templates are tabs on the Tasks page; Not attached is a tab on Projects. Projects left the top of the menu. Every
// address stays as it was (/work…, /projects…).
const MANAGER: Sub[] = [
  { to: "/work/lists", label: "To-do lists", match: (p) => starts(p, "/work/lists") },
  { to: "/work", label: "Tasks", match: (p) => starts(p, "/work") && !starts(p, "/work/lists", "/work/notes", "/work/meetings") },
  { to: "/work/notes", label: "Notes", match: (p) => starts(p, "/work/notes") }, // WP Notes (M1, Dec 22)
  { to: "/work/meetings", label: "Meetings", match: (p) => starts(p, "/work/meetings") }, // WP Meetings (M2, Dec 22)
  { to: "/projects", label: "Projects", match: (p) => starts(p, "/projects") },
];
const inManager = (p: string) => starts(p, "/work", "/projects");
// Nov 17 (Heston, approved 09:00): Production is the hub of the pipeline, in five stages: Creative planning, Pre-pro,
// Prin-pro, Post-pro and Delivery. Each stage's name opens its overview and folds with its arrow (Nov 11). Every address
// stays as it was.
const NEW_PRODUCTION: Sub[] = [
  { to: "/production", label: "Overview", match: (p) => p === "/production" || p === "/production/" },
  { group: "Creative planning", to: "/creative/docs", label: "Docs", match: (p) => starts(p, "/creative/docs") },
  { group: "Creative planning", to: "/creative/canvas", label: "Canvas and mood boards", match: (p) => starts(p, "/creative/canvas") },
  { group: "Creative planning", to: "/creative/locations", label: "Locations", match: (p) => starts(p, "/creative/locations") },
  { group: "Creative planning", to: "/creative/kits", label: "Brand kits", match: (p) => starts(p, "/creative/kits") },
  { group: "Pre-pro", to: "/production/shot-lists", label: "Shot lists", match: (p) => starts(p, "/production/shot-lists") },
  { group: "Pre-pro", to: "/production/call-sheets", label: "Call sheets", match: (p) => starts(p, "/production/call-sheets") },
  { group: "Pre-pro", to: "/vendors", label: "Crew", match: (p) => starts(p, "/vendors") && !starts(p, "/vendors/overview", "/vendors/bookings", "/vendors/briefings", "/vendors/payments") },
  { group: "Pre-pro", to: "/vendors/bookings", label: "Bookings", match: (p) => starts(p, "/vendors/bookings") },
  { group: "Pre-pro", to: "/vendors/briefings", label: "Briefings", match: (p) => starts(p, "/vendors/briefings") },
  { group: "Prin-pro", to: "/production/shoots", label: "Shoots", match: (p) => starts(p, "/production/shoots") },
  { group: "Prin-pro", to: "/production/gear", label: "Gear", match: (p) => starts(p, "/production/gear") },
  { group: "Post-pro", to: "/review/overview", label: "Review", match: (p) => starts(p, "/review", "/v") && !starts(p, "/review/library") },
  { group: "Post-pro", to: "/review/library", label: "All cuts", match: (p) => starts(p, "/review/library") },
  { group: "Post-pro", to: "/activity", label: "Activity", match: (p) => starts(p, "/activity") },
  { group: "Delivery", to: "/delivery", label: "Delivery", match: (p) => starts(p, "/delivery", "/production/delivery"), only: true },
];
const inNewProduction = (p: string) => (starts(p, "/production", "/vendors", "/creative", "/review", "/v", "/delivery", "/activity") && !starts(p, "/production/calendar", "/vendors/payments", "/vendors/overview"));
// Dec 5 (Phase 9, D240): the owner's new menu. Each stage of the old Production is its own item; every old address stays.
const NEW_CREATIVE: Sub[] = [
  { to: "/creative/canvas", label: "Canvas", match: (p) => starts(p, "/creative/canvas") },
  { to: "/creative/docs", label: "Docs", match: (p) => starts(p, "/creative/docs") },
  { to: "/creative/kits", label: "Brand kits", match: (p) => starts(p, "/creative/kits") },
  { to: "/creative/locations", label: "Locations", match: (p) => starts(p, "/creative/locations") },
];
const inCreative = (p: string) => starts(p, "/creative");
const PRE_PRO: Sub[] = [
  { to: "/pre-pro/docs", label: "Docs", match: (p) => starts(p, "/pre-pro/docs") }, // the same doc maker as Creative planning › Docs (Heston, Dec 5)
  { to: "/production/shot-lists", label: "Shot lists", match: (p) => starts(p, "/production/shot-lists") },
  { to: "/production/call-sheets", label: "Call sheets", match: (p) => starts(p, "/production/call-sheets") },
  { to: "/vendors", label: "Crew", match: (p) => starts(p, "/vendors") && !starts(p, "/vendors/overview", "/vendors/bookings", "/vendors/briefings", "/vendors/payments") },
  { to: "/vendors/bookings", label: "Bookings", match: (p) => starts(p, "/vendors/bookings") },
  { to: "/vendors/briefings", label: "Briefings", match: (p) => starts(p, "/vendors/briefings") },
  { to: "/production/gear", label: "Gear", match: (p) => starts(p, "/production/gear") },
];
const inPrePro = (p: string) => starts(p, "/pre-pro", "/production/pre-pro", "/production/shot-lists", "/production/call-sheets", "/production/gear", "/vendors") && !starts(p, "/vendors/payments", "/vendors/overview");
const inShoots = (p: string) => p === "/production" || p === "/production/" || starts(p, "/production/shoots", "/production/prin-pro"); // the old Production overview sits here
// Heston (Dec 23): "production tools", since renamed "Scout tools" (C-173; its addresses stay), is a top-level item of its own, with its own dashboard, holding the desktop's tools.
// The Viewfinder, Light Meter and Sun Tracker need the phone's camera, so they're only in the iPhone app.
const inTools = (p: string) => starts(p, "/production/tools", "/production/pictures", "/production/looks", "/production/sun");
const SCOUT_TOOLS: Sub[] = [
  { to: "/production/pictures", label: "Gallery", match: (p) => starts(p, "/production/pictures") },
  { to: "/production/looks", label: "LUTs and recipes", match: (p) => starts(p, "/production/looks") }, // C-166 (Dec 23): "Keep on the Mac: editor and importer for luts and recipes"
  { to: "/production/sun", label: "Sun Planner", match: (p) => starts(p, "/production/sun") }, // C-168 (Dec 23): "Approve, one sun planner"
];
const NEW_REVIEW: Sub[] = [
  { to: "/review/overview", label: "Overview", match: (p) => starts(p, "/review", "/v") && !starts(p, "/review/library") },
  { to: "/review/library", label: "All cuts", match: (p) => starts(p, "/review/library") },
  { to: "/register", label: "Register", match: (p) => starts(p, "/register") },
  { to: "/activity", label: "Activity", match: (p) => starts(p, "/activity") },
];
const inReview = (p: string) => starts(p, "/review", "/v", "/activity", "/register", "/production/post-pro");
const inDelivery = (p: string) => starts(p, "/delivery", "/production/delivery");
// C-177 (Heston, Dec 23): Delivery folds open to its three lists. /delivery itself opens on Clients; one project's delivery lights Delivery.
const areaOf = (q = "") => new URLSearchParams(q).get("area");
const DELIVERY: Sub[] = ([["clients", "Clients"], ["projects", "Projects"], ["oneoffs", "One-offs"]] as const).map(([k, label]) => ({
  to: `/delivery?area=${k}`, label, recent: `Delivery · ${label}`, match: (p, q) => /^\/delivery\/?$/.test(p) && (k === "clients" ? !["projects", "oneoffs"].includes(areaOf(q) ?? "") : areaOf(q) === k),
}));
const SALES: Sub[] = [
  { to: "/clients/pipeline", label: "Pipeline", match: (p) => starts(p, "/clients/pipeline", "/clients/deals", "/clients/estimates") },
  { to: "/clients/follow-ups", label: "Follow-ups", match: (p) => starts(p, "/clients/follow-ups") },
  { to: "/proposals/overview", label: "Proposals", match: (p) => starts(p, "/proposals") },
  { to: "/payments/quotes", label: "Quotes", match: (p) => starts(p, "/payments/quotes") },
  { to: "/sign/overview", label: "Contracts", match: (p) => starts(p, "/sign", "/docs") },
];
const inSales = (p: string) => starts(p, "/sales", "/clients/pipeline", "/clients/deals", "/clients/estimates", "/clients/follow-ups", "/proposals", "/payments/quotes", "/sign");
const financesLayer = (payments: boolean): Sub[] => [
  ...(payments ? [
    { to: "/payments", label: "Payments", match: (p: string) => p === "/payments" },
    { to: "/payments/invoices", label: "Invoices", match: (p: string) => starts(p, "/payments/invoices") },
    { to: "/payments/subscriptions", label: "Subscriptions", match: (p: string) => starts(p, "/payments/subscriptions") },
    { to: "/payments/plans", label: "Plans", match: (p: string) => starts(p, "/payments/plans") },
    { to: "/payments/products", label: "Products", match: (p: string) => starts(p, "/payments/products") },
  ] : []),
  { to: "/vendors/payments", label: "Vendor payments", match: (p) => starts(p, "/vendors/payments") },
  ...(payments ? [{ to: "/payments/reports", label: "Reports", match: (p: string) => starts(p, "/payments/reports") }] : []),
  { to: "/budget", label: "Budget", match: (p) => starts(p, "/budget") },
];
const inFinances = (p: string) => starts(p, "/finances", "/budget", "/vendors/payments") || (starts(p, "/payments") && !starts(p, "/payments/quotes"));
// Dec 5 (D242): Marketing's eight pages, for the owner and whoever has the Marketing switch. The ones not finished yet say "Coming soon" (modules/marketing/live.ts).
export const MARKETING_PAGES = [
  ["planner", "Planner", "Plan and schedule posts, with captions and the details each one needs."],
  ["calendar", "Calendar", "See your content on the calendar and drag it to a new date and time."],
  ["flow", "Flow", "The create section: automated flows for the steps of making content."],
  ["ideas", "Ideas", "Store and clip ideas with notes, and turn an idea into content in Flow."],
  ["kit", "Creative kit", "A style direction built from reference media and your saved ideas, to inform Flow."],
  ["threads", "Threads", "Email and text blasts to your contacts."],
  ["journal", "Journal", "Write blog posts and put them on your website or elsewhere."],
  ["packets", "Packets", "A client's or project's finished brand work and assets, ready to reuse in Flow."],
] as const;
const MARKETING: Sub[] = MARKETING_PAGES.map(([k, label]) => ({ to: `/marketing/${k}`, label, match: (p: string) => starts(p, `/marketing/${k}`), soon: !marketingLive(k) }));
const inMarketing = (p: string) => starts(p, "/marketing");

const TAB_ORDER = ["/", "/messages", "/work", "/production/calendar"]; // D243: Dashboard, Messages, Manager (it opens Tasks; D248), Calendar
export function ownerItems(payments = false, saved: Tools = DEFAULT_TOOLS, msgs = 0): { main: Item[]; tabs: Item[] } {
  const tools = toolsOf(saved);
  const g = (k: ToolKey) => TOOL_GROUPS[groupOf(k)].label;
  const byKey: Record<ToolKey, Item | null> = {
    dashboard: { to: "/", label: "Dashboard", icon: "home", match: (p) => p === "/", group: g("dashboard") },
    messages: { to: "/messages", label: "Messages", icon: "mail", match: (p) => starts(p, "/messages"), tab: (p) => starts(p, "/messages", "/sent"), layerHas: (p) => starts(p, "/messages", "/sent"), chats: { leads: true, sent: true }, badge: msgs, group: g("messages") }, // Sent folds in
    work: { to: "/work", label: "Manager", icon: "work", match: () => false, tab: inManager, layer: MANAGER, layerHas: inManager, noPage: true, group: g("work") },
    calendar: { to: "/production/calendar", label: "Calendar", icon: "calendar", match: (p) => starts(p, "/production/calendar"), group: g("calendar") },
    creative: { to: "/creative", label: "Creative planning", icon: "creative", match: () => false, tab: inCreative, layer: NEW_CREATIVE, layerHas: inCreative, group: g("creative") },
    prepro: { to: "/pre-pro", label: "Pre pro", icon: "clipboard", match: () => false, tab: inPrePro, layer: PRE_PRO, layerHas: inPrePro, group: g("prepro") },
    shoots: { to: "/production/shoots", label: "Shoots", icon: "clapper", match: inShoots, group: g("shoots") },
    prodtools: { to: "/production/tools", label: "Scout tools", icon: "crosshair", match: () => false, tab: inTools, layer: SCOUT_TOOLS, layerHas: inTools, group: g("prodtools") },
    review: { to: "/review/overview", label: "Review", icon: "review", match: () => false, tab: inReview, layer: NEW_REVIEW, layerHas: inReview, group: g("review") },
    delivery: { to: "/delivery", label: "Delivery", icon: "package", match: (p) => inDelivery(p) && !/^\/delivery\/?$/.test(p), tab: inDelivery, layer: DELIVERY, layerHas: inDelivery, group: g("delivery") },
    clients: { to: "/clients/overview", label: "Clients", icon: "building", match: inClientsTabs, tab: (p) => starts(p, "/clients") && !inSales(p), tree: true, layerHas: (p) => starts(p, "/clients") && !inSales(p), group: g("clients") },
    sales: { to: "/sales", label: "Sales", icon: "presentation", match: () => false, tab: inSales, layer: SALES, layerHas: inSales, group: g("sales") },
    finances: { to: "/finances", label: "Finances", icon: "wallet", match: () => false, tab: inFinances, layer: financesLayer(payments), layerHas: inFinances, group: g("finances") },
    marketing: { to: "/marketing", label: "Marketing", icon: "send", match: () => false, tab: inMarketing, layer: MARKETING, layerHas: inMarketing, group: g("marketing") },
  };
  const main = tools.order.filter((k) => !tools.hidden.includes(k)).map((k) => byKey[k]).filter((x): x is Item => !!x);
  // Phones: the floating tab bar is Dashboard and the tools picked in Settings › Tools (Dec 15, D243's Messages, Manager
  // and Calendar to start; Dec 19 W2: three picks, then the Create tab the bar adds). A tool off the side menu can still be a tab.
  const tabbed = (["dashboard", ...tools.tabs] as ToolKey[]).slice(0, TAB_MAX).map((k) => byKey[k]).filter((x): x is Item => !!x);
  return { main, tabs: tabbed }; // the menu itself is the drawer (the button at the top left); the bottom bar is only the four shortcuts
}

/**
 * Phase 5e (Design Log › Role views): a team member's menu is the owner's, keeping only what their switches open (nothing
 * greyed). A tool whose own page they can't use opens their first page inside it. An Editor (D157) gets Dashboard,
 * Messages and Review.
 */
function teamItems(can: (p: string) => boolean, role: string | null, payments = false, saved: Tools = DEFAULT_TOOLS, msgs = 0): { main: Item[]; tabs: Item[] } {
  const home: Item = { to: "/", label: "Dashboard", icon: "home", match: (p) => p === "/" };
  if (role === "editor") {
    const review: Item = { to: "/review", label: "Review", icon: "review", match: (p) => starts(p, "/review", "/v") };
    const messages: Item = { to: "/messages", label: "Messages", icon: "mail", match: (p) => starts(p, "/messages"), layerHas: (p) => starts(p, "/messages"), chats: { leads: false, sent: false }, badge: msgs, plain: true }; // Channels: everyone on the team is in some
    return { main: [home, messages, review], tabs: [home, messages, review] };
  }
  const own = ownerItems(payments, saved, msgs);
  const main: Item[] = [];
  for (const it of own.main) {
    if (it.to === "/") { main.push(it); continue; }
    const layer = it.layer?.filter((x) => can(x.to));
    if (it.layer && !layer?.length) continue;
    if (!it.layer && !can(it.to)) continue;
    main.push({ ...it, to: can(it.to) ? it.to : layer![0].to, ...(layer ? { layer } : {}), ...(it.chats && !can("/sent") ? { plain: true, chats: { leads: false, sent: false } } : {}) });
  }
  const tabbed = TAB_ORDER.map((to) => main.find((x) => x.to === to || (x.layer ?? []).some((s) => s.to === to && x.to === s.to))).filter((x): x is Item => !!x);
  for (const it of main) if (tabbed.length < TAB_MAX && !tabbed.includes(it)) tabbed.push(it); // a team member without some of them: the next items
  void TOOL_GROUPS;
  return { main, tabs: tabbed };
}

const foldsOpen = (it: Item) => !!(it.layer || it.tree || it.chats);
type SharedProject = { to: string; label: string };
const CLIENT_PAYMENTS: Sub[] = [{ to: "/payments/invoices", label: "Invoices", match: (p) => starts(p, "/payments/invoices", "/i") },
  { to: "/payments/subscriptions", label: "Subscriptions", match: (p) => starts(p, "/payments/subscriptions", "/sub") }];
function clientItems(shared: SharedProject[], unread: number, payments = false, msgs = 0): { main: Item[]; tabs: Item[] } {
  const layer: Sub[] = [...shared.map((s) => ({ to: s.to, label: s.label, match: (p: string) => starts(p, s.to) })), { to: "/review", label: "All shared", match: (p: string) => p === "/review" }];
  const home: Item = { to: "/", label: "Home", icon: "home", match: (p) => p === "/" };
  const inbox: Item = { to: "/inbox", label: "Inbox", icon: "inbox", match: (p) => starts(p, "/inbox"), badge: unread };
  const review: Item = { to: "/review", label: "Review", icon: "review", match: () => false, tab: (p) => starts(p, "/review", "/s", "/projects"), layer, layerHas: (p) => starts(p, "/review", "/s", "/projects") };
  const docs: Item = { to: "/docs", label: "Docs", icon: "document", match: (p) => starts(p, "/docs") };
  const delivery: Item = { to: "/delivery", label: "Delivery", icon: "package", match: (p) => starts(p, "/delivery") }; // 5n: after Review (under More on a phone)
  const messages: Item = { to: "/messages", label: "Messages", icon: "mail", match: (p) => starts(p, "/messages"), badge: msgs }; // Phase 5d step 2
  const more: Item = { to: "/more", label: "More", icon: "menu", match: (p) => starts(p, "/more", "/settings", "/payments", "/i", "/sub") };
  // Part B step 3: Payments › Invoices once something has been billed to them (2b: or a subscription started for them).
  const inPay = (p: string) => starts(p, "/payments", "/i", "/sub");
  const pay: Item = { to: "/payments/invoices", label: "Payments", icon: "invoice", match: (p) => p === "/payments", tab: inPay, layer: CLIENT_PAYMENTS, layerHas: inPay };
  return { main: payments ? [home, inbox, messages, review, delivery, docs, pay] : [home, inbox, messages, review, delivery, docs], tabs: [home, inbox, review, docs, more] };
}

// ---------- the shell ----------
export type Recent = { _id: string; title: string; thumb: string | null };
export function Shell({ me, side = "owner", overlay, light = true, subtitle, children }: {
  me: Me; side?: Side; overlay: boolean; light?: boolean; subtitle?: string | null; children: React.ReactNode;
}) {
  const brands = useQuery(api.business.brand);
  const brand: Brand | null = brands?.[0] ?? null;
  useBrand(brand);
  const mine = useQuery(api.shares.mine, side === "client" ? {} : "skip");
  const unread = useQuery(api.inbox.unreadCount, side === "client" ? {} : "skip") ?? 0;
  const msgs = useQuery(api.messages.unread, side !== "vendor" ? {} : "skip") ?? 0; // Phase 5d step 2
  const inChannels = useQuery(api.channels.unread, side !== "vendor" ? {} : "skip")?.channels ?? 0; // Channels: the ones with something new
  const { perms, team, role, loading: permsLoading } = usePerms(); // Phase 5e: a team member's switches
  const overview = useQuery(api.library.overview, side === "owner" && (!team || perms.review) ? {} : "skip");
  const pay = useQuery(api.payments.settings, side === "owner" && (!team || perms.payments) ? {} : "skip");
  const billed = useQuery(api.invoicePay.mine, side === "client" ? {} : "skip");
  const subs = useQuery(api.subscriptions.mine, side === "client" ? {} : "skip");
  const tools = useQuery(api.users.me)?.tools as Tools | undefined; // the owner's Settings › Tools
  // D247: the Clients tree (client › project). Asked only by someone the backend answers: the owner, or a team member with Clients on (never an Editor).
  // It is read in its own small part (ClientTreeFeed) so a refused or failed read only leaves Clients without its list.
  const askTree = side === "owner" && canAskClientsMenu({ perms, team, role, loading: permsLoading });
  const [clientTree, setClientTree] = useState<ClientTree>();
  // what's inside a project: the project page's kinds (D248 step 9, lib/teamAccess.ts)
  const projectTabs = useMemo<TreeTab[]>(() => treeKindsFor(perms, !!pay?.stripe), [perms, pay?.stripe]);
  // Phase 2: the client's Review layer lists their projects (each opens its project page), then any other shared
  // collection that isn't one of those projects.
  const myProjects = useQuery(api.projects.mine, side === "client" ? {} : "skip");
  const shared = useMemo(() => {
    const projects = (myProjects ?? []).map((p) => ({ to: `/projects/${p._id}`, label: p.label }));
    const labels = new Set(projects.map((p) => p.label));
    return [...projects, ...(mine ?? []).filter((s) => s.kind !== "video" && !labels.has(s.label)).map((s) => ({ to: `/s/${s.token}`, label: s.label }))];
  }, [mine, myProjects]);
  const recent: Recent[] = side === "owner"
    ? (overview?.videos ?? []).filter((x) => x.lastOpenedAt).sort((a, b) => b.lastOpenedAt! - a.lastOpenedAt!).slice(0, 4).map((x) => ({ _id: x._id, title: x.title, thumb: x.latest?.thumbUrl ?? null }))
    : [];
  return (
    <>
    {askTree && <QuietPart><ClientTreeFeed onData={setClientTree} /></QuietPart>}
    <ShellFrame me={me} side={side} overlay={overlay} light={light} subtitle={subtitle} logo={brand?.logoUrl ?? wpLogo} bizName={brand?.name ?? "WranglerPortal"}
      shared={shared} unread={unread} msgs={msgs + inChannels} recent={recent} search={side === "owner" && !team} tools={tools} payments={side === "owner" ? !!pay?.stripe : !!billed?.length || !!subs?.length}
      team={team ? { can: (p: string) => canOpen(p, perms, true, role), role } : undefined} clientTree={askTree ? clientTree : undefined} projectTabs={projectTabs}>
      {children}
    </ShellFrame>
    </>
  );
}

/** D247: reads the Clients tree for the menu. On its own, inside QuietPart: if the read is refused or fails, the Clients
 *  item simply has no list under it and every page carries on. */
function ClientTreeFeed({ onData }: { onData: (t: ClientTree | undefined) => void }) {
  const tree = useQuery(api.clients.menu, {});
  useEffect(() => { onData(tree ?? undefined); }, [tree]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onData(undefined), []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
class QuietPart extends Component<{ children: React.ReactNode }, { off: boolean }> {
  state = { off: false };
  static getDerivedStateFromError() { return { off: true }; }
  componentDidCatch(e: Error) { console.error("Menu list", e); }
  render() { return this.state.off ? null : this.props.children; }
}

/** The frame itself, fed by Shell (or by the dev-only component page with sample data). */
export function ShellFrame({ me, side, overlay, light, subtitle, logo, bizName, shared, unread, msgs = 0, recent, search: canSearch, payments, nav: navIn, top, tools, team, clientTree, projectTabs, children }: {
  clientTree?: ClientTree; projectTabs?: TreeTab[]; // D247: the Clients tree
  me: Me; side: Side; overlay: boolean; light: boolean; subtitle?: string | null; logo: string; bizName: string; tools?: Tools;
  team?: { can: (p: string) => boolean; role: string | null }; // Phase 5e: a team member's menu
  shared: SharedProject[]; unread: number; msgs?: number; recent: Recent[]; search: boolean; payments?: boolean; children: React.ReactNode;
  nav?: { main: Item[]; tabs: Item[] }; top?: React.ReactNode; // Phase 3c: the vendor side's own items and its "Working for" switcher
}) {
  useWalkThrough(side === "vendor"); // Dec 23: after sign-in, the first setup step that's left
  // The drawer on work surfaces: "open" from a click (stays until closed); "peek" from hovering the menu button with a
  // mouse (Heston, Oct 29): it slides out, and slides back once the pointer leaves it.
  const [drawer, setDrawerState] = useState<false | "peek" | "open">(false);
  const setDrawer = (on: boolean) => setDrawerState(on ? "open" : false);
  const peekTimer = useRef<number | null>(null);
  const peek = useCallback((on: boolean) => {
    if (peekTimer.current) { clearTimeout(peekTimer.current); peekTimer.current = null; }
    if (on) { if (matchMedia("(pointer: fine)").matches) setDrawerState((d) => d || "peek"); return; }
    peekTimer.current = window.setTimeout(() => setDrawerState((d) => (d === "peek" ? false : d)), 280);
  }, []);
  // D176 (Heston, Nov 15): on a computer the side menu has a hamburger. Pinned: full width, pushing the page over (as
  // before). Rail (D176 follow-up, Nov 15 13:34: "I dont want the menu to completly go away, just shrink to the icons, or
  // expand to the full width"): only the icons, still pushing the page; hovering the rail opens the full menu over the page
  // (peek) and a click on the hamburger keeps it open. The choice is remembered in this browser. Phones keep their own menu
  // button (D172) and work surfaces keep their drawer.
  const [pinned, setPinned] = useState(() => { try { return !/^(rail|hidden)$/.test(localStorage.getItem("wp.menu") ?? ""); } catch { return true; } });
  const [peeking, setPeeking] = useState(false);
  const deskTimer = useRef<number | null>(null);
  // after a click on the hamburger the pointer is still on the menu: that isn't a hover until it has left the menu once
  const armed = useRef(true);
  const hoverDesk = useCallback((on: boolean) => {
    if (deskTimer.current) { clearTimeout(deskTimer.current); deskTimer.current = null; }
    if (on) {
      if (!armed.current || !matchMedia("(pointer: fine)").matches) return;
      setPeeking(true); // opens the moment the pointer arrives (Heston, Nov 15 14:00: "more responsive")
      return;
    }
    deskTimer.current = window.setTimeout(() => setPeeking(false), 150); // a short grace, so a slip off the edge doesn't snap it shut
  }, []);
  const toggleDesk = useCallback((e?: React.MouseEvent) => {
    if (deskTimer.current) { clearTimeout(deskTimer.current); deskTimer.current = null; }
    if (e && e.detail > 0) {
      armed.current = false;
      const onMove = (m: PointerEvent) => { if (!(m.target as Element | null)?.closest?.(".wp-side")) { armed.current = true; window.removeEventListener("pointermove", onMove); } };
      window.addEventListener("pointermove", onMove);
    }
    setPinned((was) => { const now = !was; try { localStorage.setItem("wp.menu", now ? "pinned" : "rail"); } catch { /* private window */ } return now; });
    setPeeking(false);
  }, []);
  const [search, setSearch] = useState(false);
  const { path, search: tabQuery } = useLocation();
  // Phones: while a text box has the keyboard, the tab bar steps aside (it would ride up above the keyboard) and the background holds still.
  useEffect(() => {
    const root = document.documentElement;
    const typing = (el: Element | null) => !!el && (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && !/^(checkbox|radio|button|submit|range|file|color|image|reset)$/.test(el.type)) || (el as HTMLElement).isContentEditable);
    const sync = () => root.classList.toggle("kb", matchMedia("(max-width: 820px)").matches && typing(document.activeElement));
    const onOut = () => window.setTimeout(sync, 60);
    // Nov 17 (Heston): a text box removed while it had the keyboard (the canvas's, when the board is tapped) never says
    // so on iPhone Safari, which left the tab bar hidden. Check again when the visible area changes size (the keyboard
    // closing) and on the next tap, while it's hidden.
    const vv = window.visualViewport;
    const onTap = () => { if (root.classList.contains("kb")) window.setTimeout(sync, 60); };
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", onOut);
    vv?.addEventListener("resize", onOut);
    document.addEventListener("pointerup", onTap, true);
    return () => { document.removeEventListener("focusin", sync); document.removeEventListener("focusout", onOut); vv?.removeEventListener("resize", onOut); document.removeEventListener("pointerup", onTap, true); root.classList.remove("kb"); };
  }, []);
  // D172 (Heston, Nov 11): on a phone the same sidebar slides in from a menu button, instead of rows of chips.
  const [phoneMenu, setPhoneMenu] = useState(false);
  useEffect(() => { setDrawer(false); setPhoneMenu(false); }, [path, tabQuery]); // D247: a project's tabs change only the ?tab
  useEffect(() => {
    if (!phoneMenu && !drawer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setPhoneMenu(false); setDrawer(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phoneMenu, drawer]);
  useEffect(() => {
    if (!phoneMenu) return;
    const mq = matchMedia("(max-width: 820px)");
    const onChange = () => { if (!mq.matches) setPhoneMenu(false); };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [phoneMenu]);
  useEffect(() => {
    if (!peeking) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPeeking(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [peeking]);
  useEffect(() => {
    if (!canSearch) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearch((s) => !s); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSearch]);
  const nav = navIn ?? (side === "owner" ? (team ? teamItems(team.can, team.role, payments, tools, msgs) : ownerItems(payments, tools, msgs)) : clientItems(shared, unread, payments, msgs));
  // D172: where this page sits in the menu; the top bar's crumbs open the pages beside them (desktop), the phone shows it as a path.
  const trail = useMemo(() => {
    const all = [...nav.main, ...nav.tabs];
    const section = all.find((it) => (it.tab ?? it.match)(path));
    return section?.layer ? trailOf(section, nav.main, path, side, tabQuery) : [];
  }, [nav, path, side, tabQuery]);
  // D175: the page area slides in when you change pages: from the right going later down the menu or deeper, from the left going back.
  const mainEl = useRef<HTMLDivElement>(null);
  const lastPath = useRef(path);
  useLayoutEffect(() => {
    const prev = lastPath.current; if (prev === path) return;
    lastPath.current = path;
    const el = mainEl.current;
    if (!el || !deskMotion() || cameBackByBrowser()) return;
    const dir = slideDir([...nav.main, ...nav.tabs], prev, path);
    if (dir) pulse(el, "data-slide", nextSlide(el.getAttribute("data-slide") ?? undefined, dir));
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  const bell = side === "owner" && !navIn; // Phase 5e step 4: the owner's and the team's bell
  const ctx = useMemo(() => ({ openSidebar: () => setDrawerState("open"), peekSidebar: peek, openSearch: () => setSearch(true), overlay, side, trail, canSearch, bell, inApp: true }), [overlay, side, trail, canSearch, bell]);
  const showSidebar = !overlay || drawer;
  const onSearch = canSearch ? () => setSearch(true) : undefined;
  return (
    <Ctx.Provider value={ctx}>
      <div className={`wp-shell${overlay ? " overlay" : ""}${side !== "owner" ? " client-side" : ""}`} data-menu={overlay ? undefined : pinned ? "pinned" : peeking ? "peek" : "rail"}>
        {!overlay && <div className="wp-sidegap" aria-hidden />}
        {showSidebar && (
          <Sidebar me={me} side={side} items={nav.main} logo={logo} bizName={bizName} subtitle={subtitle} recent={recent} top={top}
            drawer={(overlay && !!drawer) || phoneMenu} tools={overlay} onClose={() => { setDrawer(false); setPhoneMenu(false); }} onSearch={onSearch} bell={bell}
            onHover={overlay && drawer === "peek" ? peek : !overlay && !pinned ? hoverDesk : undefined}
            deskMenu={overlay ? undefined : { pinned, state: pinned ? "pinned" : peeking ? "peek" : "rail", toggle: toggleDesk }}
            tree={clientTree ? { clients: clientTree, tabs: projectTabs ?? [] } : undefined} />
        )}
        {((overlay && drawer) || phoneMenu) && <div className="wp-scrim" onClick={() => { setDrawer(false); setPhoneMenu(false); }} />}
        <PhoneTop me={me} side={side} items={[...nav.main, ...nav.tabs]} sections={nav.main} logo={logo} bizName={bizName} onSearch={onSearch} bell={bell} onMenu={() => setPhoneMenu(true)} />
        <div className="main" ref={mainEl}>{path === "/" && <InviteCards />}{side === "owner" && !overlay && <><PlanNotice /><EmailLimitNote /></>}{children}</div>
        <TabBar items={nav.tabs} create={side === "owner" && bell} />
      </div>
      {search && <SearchPalette onClose={() => setSearch(false)} />}
      <ItemMenuHost />
    </Ctx.Provider>
  );
}

/** D247: the Clients tree in the side menu. A client opens its page and unfolds to its projects; a project opens its page
 *  and unfolds to what's inside it (the project page's own tabs). */
const initialsOf = (name: string) => name.split(/[\s&]+/).filter((w) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "·";

// D248 step 9 (S9 "Clients tree", 1253:169341): client (its initials) › project (a folder) › the project's kinds (each with its icon).
function ClientTreeRows({ tree, tabs, folds, fold, clientHere, projectHere, tabHere }: {
  tree: ClientTree; tabs: TreeTab[]; folds: Record<string, boolean>; fold: (id: string, on: boolean) => void; clientHere: string | null; projectHere: string | null; tabHere: string;
}) {
  if (!tree.length) return <a className="wp-sub wp-tclient none" {...linkProps("/clients")}><span>No clients yet</span></a>;
  return (
    <>
      {tree.map((c) => {
        const open = !!folds[c._id] && c.projects.length > 0;
        return (
          <Fragment key={c._id}>
            <div className="wp-stagewrap wp-twrap l1">
              <a className="wp-sub wp-tclient" aria-current={c._id === clientHere ? "page" : undefined} {...linkProps(`/clients/${c._id}`)} title={c.name}>{c.picture ? <i className="wp-tbadge pic" aria-hidden><img src={c.picture} alt="" loading="lazy" /></i> : <i className="wp-tbadge" aria-hidden>{initialsOf(c.name)}</i>}<span>{c.name}</span></a>
              {c.projects.length > 0 && (
                <button type="button" className="layer-toggle stage-toggle" aria-expanded={open} aria-label={`${open ? "Close" : "Open"} ${c.name}'s projects`} onClick={() => fold(c._id, !open)}>
                  <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
                </button>
              )}
            </div>
            {open && c.projects.map((p) => {
              const here = p._id === projectHere, inside = !!folds[p._id];
              return (
                <Fragment key={p._id}>
                  <div className="wp-stagewrap wp-twrap l2">
                    <a className={`wp-sub wp-tproject${here ? " in" : ""}`} aria-current={here && !tabHere ? "page" : undefined} {...viaClientProps(p._id, `/projects/${p._id}`, c)} title={p.label}><Icon name="folder" size={16} /><span>{p.label}</span></a>
                    {tabs.length > 0 && (
                      <button type="button" className="layer-toggle stage-toggle" aria-expanded={inside} aria-label={`${inside ? "Close" : "Open"} ${p.label}`} onClick={() => fold(p._id, !inside)}>
                        <Icon name={inside ? "chevron-down" : "chevron-right"} size={14} />
                      </button>
                    )}
                  </div>
                  {inside && tabs.map((t) => (
                    <a key={t.key} className="wp-sub wp-ttab" aria-current={here && t.key === tabHere ? "page" : undefined} {...viaClientProps(p._id, `/projects/${p._id}?${t.key}`, c)} title={`${p.label}: ${t.label}`}><Icon name={t.icon} size={16} /><span>{t.label}</span></a>
                  ))}
                </Fragment>
              );
            })}
          </Fragment>
        );
      })}
    </>
  );
}

function LastOpened({ recent, path }: { recent: Recent[]; path: string }) {
  return (
    <>
      <div className="wp-layerlabel"><span className="wp-label">Last opened</span></div>
      {recent.map((x) => (
        <a key={x._id} className="wp-recent" aria-current={path === `/v/${x._id}` ? "page" : undefined} {...linkProps(`/v/${x._id}`)} title={x.title}>
          <Thumb src={x.thumb} className="th" /><span>{x.title}</span>
        </a>
      ))}
    </>
  );
}

// Dec 5 (D237): Recent, the last three menu pages you opened. Kept in this browser (nothing is sent anywhere).
type RecentPage = { to: string; label: string };
export function useRecentPages(items: Item[], path: string, on: boolean, search = ""): RecentPage[] {
  const read = (): RecentPage[] => { try { const v = JSON.parse(localStorage.getItem(placeKey("wp.recent")) ?? "[]"); return Array.isArray(v) ? v.filter((x) => x && typeof x.to === "string" && typeof x.label === "string").slice(0, 3) : []; } catch { return []; } };
  const [list, setList] = useState<RecentPage[]>(read);
  useEffect(() => {
    if (!on || path === "/") return;
    let hit: RecentPage | null = null;
    for (const it of items) {
      const sub = it.layer?.find((x) => x.match(path, search));
      if (sub) { hit = { to: sub.to, label: sub.recent ?? sub.label }; break; }
      if (it.match(path) && it.to !== "/") { hit = { to: it.to, label: it.label }; break; }
    }
    if (!hit) return;
    const h = hit;
    setList((cur) => {
      const next = [h, ...cur.filter((x) => x.to !== h.to)].slice(0, 3);
      try { localStorage.setItem(placeKey("wp.recent"), JSON.stringify(next)); } catch { /* private window */ }
      return next;
    });
  }, [path, items, on, search]);
  return on ? list : []; // MT3: a client's or vendor's menu has no Recent, so another business's never shows there (a link page is one)
}

function Logo({ src, name }: { src: string; name: string }) {
  return <span className="wp-logo"><span className="rec" aria-hidden /><img src={src} alt={name} /></span>;
}

function Sidebar({ me, side, items, logo, bizName, subtitle, recent, drawer, tools, onClose, onSearch, onHover, top, bell, deskMenu, tree }: {
  tree?: { clients: ClientTree; tabs: TreeTab[] };
  me: Me; side: Side; items: Item[]; logo: string; bizName: string; subtitle?: string | null; recent: Recent[]; drawer: boolean; tools?: boolean; onClose: () => void; onSearch?: () => void; top?: React.ReactNode; bell?: boolean;
  onHover?: (on: boolean) => void; deskMenu?: { pinned: boolean; state: string; toggle: () => void };
}) {
  const { path, search } = useLocation();
  const uploads = useUploads().filter((u) => u.status === "starting" || u.status === "uploading");
  const [signOut, signOutDialog] = useSignOutAsk();
  // D247: a project opened through the Clients tree keeps the tree as its place in the menu (Projects stays shut) until you leave that project.
  const projectHere = /^\/projects\/([^/]+)/.exec(path)?.[1] ?? null;
  const clientHere = /^\/clients\/([^/]+)\/?$/.exec(path)?.[1] ?? null;
  const viaTree = !!projectHere && treeVia() === projectHere && !!tree?.clients.some((c) => c.projects.some((x) => x._id === projectHere));
  useEffect(() => { const v = treeVia(); if (v && !starts(path, `/projects/${v}`)) { try { sessionStorage.removeItem(VIA); } catch { /* private window */ } } }, [path]);
  const layerOn = (it: Item) => (viaTree ? !!it.tree : !!it.layerHas?.(path));
  // which clients and projects are unfolded: remembered in this browser, and the branch you're in opens itself
  const [folds, setFolds] = useState<Record<string, boolean>>(() => { try { const v = JSON.parse(localStorage.getItem("wp.ctree") ?? "{}"); return v && typeof v === "object" ? v as Record<string, boolean> : {}; } catch { return {}; } });
  const fold = (id: string, on: boolean) => setFolds((cur) => {
    const keep = new Set((tree?.clients ?? []).flatMap((c) => [c._id, ...c.projects.map((x) => x._id)]));
    const next: Record<string, boolean> = {};
    for (const [k, v] of Object.entries({ ...cur, [id]: on })) if (keep.has(k) || k === id) next[k] = v;
    try { localStorage.setItem("wp.ctree", JSON.stringify(next)); } catch { /* private window */ }
    return next;
  });
  useEffect(() => {
    if (!tree) return;
    const c = tree.clients.find((x) => x._id === clientHere || (viaTree && x.projects.some((y) => y._id === projectHere)));
    if (!c) return;
    setFolds((cur) => (cur[c._id] === true && (!viaTree || cur[projectHere!] === true) ? cur : { ...cur, [c._id]: true, ...(viaTree ? { [projectHere!]: true } : {}) }));
  }, [path, viaTree, !!tree]); // eslint-disable-line react-hooks/exhaustive-deps
  const placeMove = useMove(); // MT3: the account menu's "Switch to …"
  const recentPages = useRecentPages(items, path, side === "owner", search);
  const acctPerms = usePerms();
  // Step 7: in a short window the menu scrolls; move it so the page you're on shows (after its layer has opened).
  useEffect(() => {
    const t = window.setTimeout(() => { document.querySelector<HTMLElement>(".wp-side .scroll [aria-current='page']")?.scrollIntoView?.({ block: "nearest" }); }, 60);
    return () => window.clearTimeout(t);
  }, [path, search, drawer]); // D247: also when only the project tab changes, and when the phone drawer opens
  // A layer opens by itself on its own pages; the chevron opens or closes it anywhere. Nov 18 (Heston): one menu open at a time:
  // opening a layer closes the others, opening a stage (Proposals, Contracts, Payments) closes the other stages of its layer, and
  // moving to another page starts again from the page's own layer.
  const [openState, setOpenState] = useState<{ at: string; v: Record<string, boolean> }>({ at: path, v: {} });
  const open = openState.at === path ? openState.v : {};
  const setOpen = (fn: (o: Record<string, boolean>) => Record<string, boolean>) => setOpenState({ at: path, v: fn(open) });
  const isOpen = (it: Item) => open[it.to] ?? layerOn(it);
  const settingsOn = starts(path, "/settings");
  const touchX = useRef<number | null>(null); // a swipe left closes the drawer
  // D175: the highlight behind the current item slides from the old item to the new one (desktop). Up to three pills: the
  // section, and its page (and the stage above it). Only transform and size move; the items keep their own look on a phone.
  const scrollEl = useRef<HTMLDivElement>(null);
  // D176 rail: the menu changes width; the pills are placed again once it has
  const [sized, setSized] = useState(0);
  const onWidth = (e: React.TransitionEvent) => { if (e.target === e.currentTarget && e.propertyName === "width") setSized((n) => n + 1); };
  useLayoutEffect(() => {
    const root = scrollEl.current; if (!root) return;
    const on = deskMotion();
    if (on) root.setAttribute("data-hl", ""); else { root.removeAttribute("data-hl"); return; }
    // the deepest current item gets the first pill, so one pill travels from item to item; the section above it gets the next
    const cur = Array.from(root.querySelectorAll<HTMLElement>(".wp-nav[aria-current=page], .wp-sub[aria-current=page], .wp-recent[aria-current=page]")).filter((el) => el.getClientRects().length > 0).reverse();
    const box = root.getBoundingClientRect();
    root.querySelectorAll<HTMLElement>(".wp-hl").forEach((pill, i) => {
      const el = cur[i];
      if (!el) { pill.dataset.show = "0"; return; }
      const r = el.getBoundingClientRect(), was = pill.dataset.show === "1";
      if (!was) pill.style.transition = "none"; // a pill coming back appears where it belongs instead of sliding from where it was
      pill.style.transform = `translate(${r.left - box.left + root.scrollLeft}px, ${r.top - box.top + root.scrollTop}px)`;
      pill.style.width = `${r.width}px`; pill.style.height = `${r.height}px`; pill.dataset.show = "1";
      if (!was) { void pill.offsetWidth; pill.style.transition = ""; }
    });
    if (!root.hasAttribute("data-ready")) requestAnimationFrame(() => root.setAttribute("data-ready", ""));
  }, [path, search, open, folds, tree?.clients.length, items.length, recent.length, recentPages.length, uploads.length, deskMenu?.state, sized]);
  return (
    <nav className={`wp-side${drawer ? " drawer" : ""}`} data-trail-start aria-label="Main" onTransitionEnd={onWidth} onMouseEnter={onHover && (() => onHover(true))} onMouseLeave={onHover && (() => onHover(false))}
      onTouchStart={drawer ? (e) => { touchX.current = e.touches[0].clientX; } : undefined}
      onTouchEnd={drawer ? (e) => { const x0 = touchX.current; touchX.current = null; if (x0 != null && e.changedTouches[0].clientX - x0 < -60) onClose(); } : undefined}>
      <div className={`wp-brand${side === "client" ? " client" : ""}`}>
        <span className="wp-brandl">
          {/* Phase 9: the business at the top of the menu (initials in the accent colour and its name), as in the frames */}
          {/* M8 (Mac parity, C-004): the square shows the business's own logo from Settings › Business, else its initials */}
          {side === "owner" ? <a className="wp-biz" {...linkProps("/")} aria-label={`${bizName} home`}><span className={`sq${logo && logo !== wpLogo ? " img" : ""}`} aria-hidden>{logo && logo !== wpLogo ? <img src={logo} alt="" /> : bizName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "W"}</span><span className="nm">{bizName}</span></a>
            : <a {...linkProps("/")} aria-label={`${bizName} home`}><Logo src={logo} name={bizName} /></a>}
        </span>
        <span className="wp-brandr">
          {deskMenu && <IconButton icon="menu" label={deskMenu.pinned ? "Shrink menu to icons" : "Keep menu open"} iconSize={20} className="wp-deskmenu" onClick={deskMenu.toggle} />}
          {tools && bell && <BellButton />}
          {tools && onSearch && <IconButton icon="search" label="Search (⌘K)" onClick={onSearch} />}
          {drawer && <IconButton icon="close" label="Close menu" onClick={onClose} />}
        </span>
      </div>
      {top ?? <PlaceSwitch />}
      <div className="scroll" ref={scrollEl}>
        <span className="wp-hl" aria-hidden /><span className="wp-hl" aria-hidden /><span className="wp-hl" aria-hidden />
        {recentPages.length > 0 && (
          <div className="wp-recentpages">
            <div className="wp-recenthead">Recent</div>
            {recentPages.map((r) => <a key={r.to} className="wp-recentpage" {...linkProps(r.to)} title={r.label}><Icon name="clock" size={16} /><span>{r.label}</span></a>)}
          </div>
        )}
        {items.map((it, i) => (
          <div key={it.to} style={{ display: "contents" }}>
            {it.group && it.group !== items[i - 1]?.group && <div className={`wp-navgroup${i === 0 ? " first" : ""}`} aria-hidden>{it.group}</div>}
            <div className={`wp-navwrap${foldsOpen(it) ? " has-layer" : ""}`}>
              <a className={`wp-nav${!it.match(path) && layerOn(it) ? " in" : ""}`} aria-current={it.match(path) ? "page" : undefined} {...linkProps(it.to)} title={deskMenu?.state === "rail" ? it.label : undefined}>
                <Icon name={it.icon} size={20} />
                <span className="t">{it.label}</span>
                {it.badge ? <Badge n={it.badge} label={`${it.badge} unread`} /> : null}
              </a>
              {foldsOpen(it) && (
                <button type="button" className="layer-toggle" aria-expanded={isOpen(it)} aria-label={`${isOpen(it) ? "Close" : "Open"} the ${it.label} layer`}
                  onClick={() => setOpen((o) => {
                    if (isOpen(it)) return { ...o, [it.to]: false };
                    const n: Record<string, boolean> = {};
                    for (const x of items) if (foldsOpen(x)) n[x.to] = x.to === it.to;
                    return n;
                  })}>
                  <Icon name={isOpen(it) ? "chevron-down" : "chevron-right"} size={16} />
                </button>
              )}
            </div>
            {it.tree && tree && isOpen(it) && <ClientTreeRows tree={tree.clients} tabs={tree.tabs} folds={folds} fold={fold} clientHere={clientHere} projectHere={viaTree ? projectHere : null} tabHere={treeKindHere(search)} />}
            {it.chats && isOpen(it) && <QuietPart><MenuChats {...it.chats} /></QuietPart>}
            {it.layer && isOpen(it) && (
              <>
                {it.layer.filter((s) => !s.group).map((s) => (
                  <a key={s.to} className={`wp-sub${it.layer!.some((x) => x.group) ? " wp-stage wp-stagetop" : ""}`} aria-current={s.match(path, search) ? "page" : undefined} {...linkProps(s.to)} title={s.label}><Icon name={subIcon(s.to)} size={20} /><span>{s.label}</span>{s.soon && <span className="wp-soon">Soon</span>}</a>
                ))}
                {it.layer.some((s) => s.group) && groupsOf(it.layer).map((g) => {
                  const kids = stageItems(it.layer!, g);
                  const only = it.layer!.find((s) => s.group === g && s.only); // a stage that is one page (Delivery)
                  const key = `${it.to}#${g}`;
                  const on = open[key] ?? inStage(it.layer!, g, path);
                  return (
                    <Fragment key={g}>
                      <div className="wp-stagewrap">
                        <a className={`wp-sub wp-stage${kids.length || only ? "" : " soon"}`} aria-current={starts(path, STAGE_TO[g]) || (only?.match(path) ?? false) ? "page" : undefined} {...linkProps(STAGE_TO[g])} title={only ? g : `${g} overview`}>
                          <Icon name={STAGE_ICON[g] ?? "folder"} size={20} /><span>{g}</span>{!kids.length && !only && <span className="wp-soon">Soon</span>}
                        </a>
                        {kids.length > 0 && (
                          <button type="button" className="layer-toggle stage-toggle" aria-expanded={on} aria-label={`${on ? "Close" : "Open"} ${g}`} onClick={() => setOpen((o) => {
                            if (on) return { ...o, [key]: false };
                            const n = { ...o };
                            for (const h of groupsOf(it.layer!)) n[`${it.to}#${h}`] = h === g;
                            return n;
                          })}>
                            <Icon name={on ? "chevron-down" : "chevron-right"} size={14} />
                          </button>
                        )}
                      </div>
                      {on && kids.map((s) => (
                        <Fragment key={s.to}>
                          <a className="wp-sub wp-stagesub" aria-current={s.match(path, search) ? "page" : undefined} {...linkProps(s.to)} title={s.label}><Icon name={subIcon(s.to)} size={20} /><span>{s.label}</span></a>
                          {/* D150: the last-opened cuts sit under Post-pro, while you're in Post-pro */}
                          {s.to === "/activity" && side === "owner" && starts(path, "/review", "/v", "/activity") && recent.length > 0 && <LastOpened recent={recent} path={path} />}
                        </Fragment>
                      ))}
                    </Fragment>
                  );
                })}
                {it.to === "/review" && recent.length > 0 && <LastOpened recent={recent} path={path} />}
              </>
            )}
          </div>
        ))}
      </div>
      {uploads.length > 0 && (
        <div className="wp-upload" aria-live="polite">
          <span className="wp-label">Uploading</span>
          {uploads.map((u) => {
            const pct = u.total ? Math.round((100 * u.sent) / u.total) : 0;
            return (
              <div key={u.key} style={{ display: "grid", gap: 6 }}>
                <span className="f">{u.fileName} · {pct}%</span>
                <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${u.fileName}`}><i style={{ width: `${pct}%` }} /></div>
              </div>
            );
          })}
        </div>
      )}
      <a className="wp-nav" aria-current={settingsOn ? "page" : undefined} {...linkProps("/settings")}><Icon name="settings" size={24} /><span className="t">Settings</span></a>
      <Menu side="top" label="Account" trigger={(p) => (
        <button {...p} className="wp-acct">
          <Avatar name={me.name || me.email} />
          <span className="who"><span className="nm">{me.name || me.email}</span>{side === "client" && <span className="sub">{subtitle ?? bizName}</span>}{side === "vendor" && <span className="sub">Vendor</span>}</span>
          {side !== "owner" && <Icon name="chevron-down" size={16} />}
        </button>
      )}>
        <div className="mlabel" style={{ textTransform: "none", letterSpacing: 0, fontFamily: "var(--font-body)", fontSize: 12 }}>{me.email}</div>
        {/* M8 (Mac parity, C-005): the profile circle opens Account, Business, Preferences and More, as on the iPhone */}
        {side === "owner" ? <>
          <MenuItem icon={<Icon name="user" size={20} />} onSelect={() => jump("/settings/account")}>Account</MenuItem>
          {(!acctPerms.team || acctPerms.perms.settings) && <MenuItem icon={<Icon name="briefcase" size={20} />} onSelect={() => jump("/settings/business")}>Business</MenuItem>}
          <MenuItem icon={<Icon name="sliders" size={20} />} onSelect={() => jump("/settings/appearance")}>Preferences</MenuItem>
          <MenuItem icon={<Icon name="more" size={20} />} onSelect={() => jump("/settings")}>More settings</MenuItem>
        </> : <MenuItem icon={<Icon name="settings" size={20} />} onSelect={() => jump("/settings")}>Settings</MenuItem>}
        {side === "owner" && <PlatformItem />}
        <PlaceItems move={placeMove} />
        <MenuSep />
        <MenuItem icon={<Icon name="sign-out" size={20} />} onSelect={signOut}>Sign out</MenuItem>
      </Menu>
      {signOutDialog}
      {placeMove.node}
    </nav>
  );
}

// D172: where you are, as a path of crumbs: Production › Pre-pro › Briefings. Each crumb opens the pages beside it.
type Opt = { to: string; label: string; current: boolean };
export type TrailCrumb = { label: string; to: string; options: Opt[] };
export function trailOf(section: Item, sections: Item[], path: string, side: Side, search = ""): TrailCrumb[] {
  const opt = (to: string, label: string, current: boolean): Opt => ({ to, label, current });
  const out: TrailCrumb[] = [{ label: section.label, to: section.to, options: sections.map((x) => opt(x.to, x.label, x.to === section.to)) }];
  const layer = section.layer;
  if (!layer) return out;
  if (layer.some((x) => x.group)) {
    const groups = groupsOf(layer);
    const g = groups.find((x) => inStage(layer, x, path));
    if (g) {
      out.push({ label: g, to: STAGE_TO[g], options: groups.map((x) => opt(STAGE_TO[x], x, x === g)) });
      const kids = stageItems(layer, g);
      const page = kids.find((x) => x.match(path));
      if (page) out.push({ label: page.label, to: page.to, options: kids.map((x) => opt(x.to, x.label, x === page)) });
    } else {
      const top = layer.filter((x) => !x.group);
      const page = top.find((x) => x.match(path));
      if (page) out.push({ label: page.label, to: page.to, options: [...top.map((x) => opt(x.to, x.label, x === page)), ...groups.map((x) => opt(STAGE_TO[x], x, false))] });
    }
    return out;
  }
  const pages = layer.filter((x) => !(side === "client" && x.to === "/review"));
  const page = pages.find((x) => x.match(path, search));
  if (page && (page.to !== section.to || section.noPage)) out.push({ label: page.label, to: page.to, options: pages.map((x) => opt(x.to, x.label, x === page)) });
  return out;
}

/** A crumb with `options` opens the pages beside it; one without (a page you clicked through, C-201) goes back to that page. */
type PhoneCrumb = Omit<TrailCrumb, "options"> & { options?: Opt[]; fold?: boolean };
export function NavTrail({ crumbs, label }: { crumbs: PhoneCrumb[]; label: string }) {
  return (
    <nav className="wp-trail" aria-label={label}>
      {crumbs.map((c, i) => (
        <Fragment key={`${i}:${c.to}`}>
          {i > 0 && <span className="tsep" aria-hidden>›</span>}
          {c.fold ? <Menu label="The pages in between" trigger={(p) => <button {...p} type="button" className="tcrumb" aria-label="The pages in between">…</button>}>
            {c.options!.map((o) => <MenuItem key={o.to} onSelect={() => navigate(o.to)}>{o.label}</MenuItem>)}
          </Menu> : !c.options ? <a className="tcrumb" {...linkProps(c.to)}><span>{c.label}</span></a> : <Menu label={`${c.label}: pages`} trigger={(p) => (
            <button {...p} type="button" className="tcrumb" aria-current={i === crumbs.length - 1 ? "location" : undefined}>
              <span>{c.label}</span><Icon name="chevron-down" size={14} />
            </button>
          )}>
            {c.options.map((o) => <MenuItem key={o.to} checked={o.current} onSelect={() => jump(o.to)}>{o.label}</MenuItem>)}
          </Menu>}
        </Fragment>
      ))}
    </nav>
  );
}

/** C-201: a phone's path when you clicked your way here: the pages you came through (the page's own name is its title), then
 *  this page when it's one of the menu's, so the pages beside it stay a tap away. A long one folds its middle, to stay on one line. */
export function clickPath(steps: Step[], menu: TrailCrumb[], path: string): PhoneCrumb[] {
  const here = menu.at(-1);
  const all: PhoneCrumb[] = [...steps.filter((s): s is Step & { to: string } => !!s.to).map((s) => ({ to: s.to, label: s.label, options: menu.find((c) => c.to === s.to)?.options })), ...(here && samePage(here.to, path) ? [here] : [])];
  return all.length <= 3 ? all : [all[0], { to: "", label: "…", fold: true, options: all.slice(1, -1).map((c) => ({ to: c.to, label: c.label, current: false })) }, all[all.length - 1]];
}

// Phones: the menu button, logo, search and the account; under it where you are (the crumbs).
function PhoneTop({ me, side, items, sections, logo, bizName, onSearch, bell, onMenu }: { me: Me; side: Side; items: Item[]; sections: Item[]; logo: string; bizName: string; onSearch?: () => void; bell?: boolean; onMenu: () => void }) {
  const { path, search } = useLocation();
  const section = items.find((it) => (it.tab ?? it.match)(path));
  const crumbs = section?.layer ? trailOf(section, sections, path, side, search) : null;
  const shown = useShownSteps(), clicked = clickedSteps() && shown && samePage(shown.url, path) ? clickPath(shown.steps, crumbs ?? [], path) : null;
  return (
    <div className="wp-ptop">
      <div className="bar" data-trail-start>
        <IconButton icon="menu" label="Open menu" iconSize={20} onClick={onMenu} />
        <a {...linkProps("/")} aria-label={`${bizName} home`}><Logo src={logo} name={bizName} /></a>
        <span className="sp" />
        {bell && <CreateMenu label="New" />}
        {bell && <BellButton phone />}
        {onSearch && <IconButton icon="search" label="Search" iconSize={20} onClick={onSearch} />}
        <a {...linkProps("/more")} aria-label="Account and more"><Avatar name={me.name || me.email} /></a>
        <SetupTracker side={side} phone /> {/* last here, first of the buttons on screen (newlook.css orders this bar) */}
      </div>
      {/* one page with nothing beside it is the page's own "← Clients" */}
      {clicked && (clicked.length > 1 || clicked[0]?.options) ? <NavTrail crumbs={clicked} label="The way you came" /> : crumbs && <NavTrail crumbs={crumbs} label={`${section!.label}: where you are`} />}
    </div>
  );
}

// Dec 15 (Heston): hold a tab and a panel rises from it with what's inside: Manager's pages, Calendar's views and a new
// event, Messages' Inbox and Sent, and the sub-pages of any other tool put on the bar. Tools with nothing inside
// (Dashboard, Shoots, Clients) are plain tabs.
// Dec 19 (C-013, C-014; W2): Create is a tab of its own, red, at the right (owner and team, when Create offers them
// anything). One tap does what Settings › Tools › "One tap of Create" says; holding it raises the whole Create menu.
type HoldEntry = { key: string; label: string; icon?: React.ReactNode; to?: string; run?: () => void; current?: boolean };
const CAL_ENTRIES: Array<[string, string, IconName]> = [["month", "Month", "calendar"], ["week", "Week", "calendar"], ["agenda", "Agenda", "overview"]];
export function holdEntries(it: Item, path: string, search = ""): HoldEntry[] {
  if (it.to === "/production/calendar") return [
    ...CAL_ENTRIES.map(([k, label, icon]) => ({ key: k, label, icon: <Icon name={icon} size={20} />, to: `/production/calendar?view=${k}` })),
    { key: "new", label: "New event", icon: <Icon name="calendar-plus" size={20} />, to: "/production/calendar?new=1" },
  ];
  if (it.to === "/messages") return it.plain ? [] : [
    { key: "inbox", label: "Inbox", icon: <Icon name="inbox" size={20} />, to: "/messages", current: starts(path, "/messages") },
    { key: "sent", label: "Sent", icon: <Icon name="send" size={20} />, to: "/sent", current: starts(path, "/sent") },
  ];
  return (it.layer ?? []).map((sub) => ({ key: sub.to, label: sub.label, to: sub.to, current: sub.match(path, search) }));
}

const CREATE_TAB: Item = { to: "#create", label: "Create", icon: "plus", match: () => false };

function TabBar({ items, create }: { items: Item[]; create: boolean }) {
  const { path, search } = useLocation();
  const prefs = useQuery(api.prefs.mine, create ? {} : "skip") as Record<string, unknown> | undefined; // a team member's is empty: the menu
  const createTap = createTapOf(prefs?.createTap);
  const made = useCreate();
  const createEntries: HoldEntry[] = create ? made.items.map((i) => ({ key: i.key, label: i.label, icon: i.icon, run: () => made.pick(i) })) : [];
  // The chosen one-tap item, if this login may make it; otherwise the tap opens the menu.
  const tapItem = createTap === "menu" ? undefined : made.items.find((i) => i.key === createTap);
  return (
    <nav className="wp-tabbar" data-trail-start aria-label="Sections">
      {items.map((it) => {
        const entries = it.to === "/" ? [] : holdEntries(it, path, search);
        return entries.length ? <HoldTab key={it.to} it={it} path={path} entries={entries} title={it.label} /> : (
          <a key={it.to} className="wp-tab" aria-current={(it.tab ?? it.match)(path) ? "page" : undefined} {...linkProps(it.to)}>
            <Icon name={it.icon} size={20} />
            {it.label}
            {it.badge ? <Badge n={it.badge} /> : null}
          </a>
        );
      })}
      {createEntries.length > 0 && (
        <HoldTab key="#create" it={CREATE_TAB} path={path} entries={createEntries} title="Create" create
          tap={tapItem ? () => made.pick(tapItem) : "menu"} tapLabel={tapItem ? `Create: ${tapItem.label}. Hold for everything Create makes.` : "Create"} />
      )}
      {create && made.node}
    </nav>
  );
}

/**
 * Nov 17 (Heston, approved 09:00), every tab since Dec 15: hold a tab and a panel rises from it with what's inside. Slide
 * onto a row and let go to open it, or let go and tap one; a tap outside or Escape closes it. A plain tap still opens
 * the tab's page.
 */
export function HoldTab({ it, path, entries, title, tap, tapLabel, create }: {
  it: Item; path: string; entries: HoldEntry[]; title: string;
  /** Dec 19 (W2): instead of opening the tab's page, a tap does this, or opens the panel ("menu"). */
  tap?: "menu" | (() => void); tapLabel?: string; create?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hot, setHot] = useState<string | null>(null);
  const t = useRef({ timer: 0, x: 0, y: 0, held: false });
  const tab = useRef<HTMLAnchorElement>(null);
  const [ox, setOx] = useState(0);
  const under = (x: number, y: number) => (document.elementFromPoint(x, y)?.closest("[data-hold-row]") as HTMLElement | null)?.dataset.holdRow ?? null;
  const go = (key: string) => { const e = entries.find((x) => x.key === key); if (!e) return; setOpen(false); if (e.run) e.run(); else if (e.to) jump(e.to); };

  useEffect(() => () => window.clearTimeout(t.current.timer), []);
  useEffect(() => { setOpen(false); }, [path]);
  // While the finger that opened it is still down: sliding lights a row, letting go on one opens it (window-wide, so
  // it works whatever element the finger is over).
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  useEffect(() => {
    if (!open || !dragging) return;
    const move = (e: PointerEvent) => setHot(under(e.clientX, e.clientY)); // Heston (Nov 17, 10:01): the tap is for the hold itself
    const up = (e: PointerEvent) => { setDragging(false); const k = under(e.clientX, e.clientY); if (k) { swallowNextClick(); go(k); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
  }, [open, dragging]); // eslint-disable-line react-hooks/exhaustive-deps
  const cancel = () => { window.clearTimeout(t.current.timer); t.current.timer = 0; tab.current?.classList.remove("holding"); };
  const show = (held = true) => { // held: by a hold (the finger is still down); a tap of Create's "menu" opens it too (W2)
    const r = tab.current?.getBoundingClientRect();
    if (r) setOx(r.left + r.width / 2);
    t.current.held = held; setHot(null); setOpen(true); setDragging(held);
    if (held) hapticHold(); // Nov 17 (Heston, 09:33): Android now; iPhone as the finger lifts
    tab.current?.classList.remove("holding");
  };
  const w = Math.min(280, (typeof window !== "undefined" ? window.innerWidth : 390) - 32);
  const left = Math.max(16, Math.min(ox - w / 2, (typeof window !== "undefined" ? window.innerWidth : 390) - 16 - w));
  return (
    <>
      <a ref={tab} className={`wp-tab has-hold${create ? " wp-tab-create" : ""}`} aria-current={!tap && (it.tab ?? it.match)(path) ? "page" : undefined} aria-haspopup="menu" aria-expanded={open} draggable={false}
        {...(tap ? { href: it.to, role: "button", "aria-label": tapLabel, onClick: (e: React.MouseEvent) => { e.preventDefault(); if (tap === "menu") { if (!open) show(false); else setOpen(false); } else tap(); } } : linkProps(it.to))}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          cancel(); t.current.held = false; t.current.x = e.clientX; t.current.y = e.clientY;
          tab.current?.classList.add("holding");
          t.current.timer = window.setTimeout(() => { t.current.timer = 0; show(); }, 380);
        }}
        onPointerMove={(e) => { if (t.current.timer && Math.hypot(e.clientX - t.current.x, e.clientY - t.current.y) > 10) cancel(); }}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onContextMenu={(e) => { e.preventDefault(); if (!open) show(); }}
        onClickCapture={(e) => { if (t.current.held) { e.preventDefault(); e.stopPropagation(); t.current.held = false; } }}>
        {create ? <span className="wp-tab-plus" aria-hidden><Icon name="plus" size={16} /></span> : <Icon name={it.icon} size={20} />}
        {it.label}
        {it.badge ? <Badge n={it.badge} /> : null}
      </a>
      {open && createPortal(<>
        <div className="wp-stagescrim" onPointerDown={() => { swallowNextClick(); setOpen(false); }} aria-hidden />
        <div className="wp-stagepanel" data-trail-start role="menu" aria-label={title} style={{ left, width: w, ["--ox" as string]: `${ox - left}px` }}>
          {entries.map((e) => e.to && !e.run ? (
            <a key={e.key} role="menuitem" data-hold-row={e.key} className={`wp-stagerow${hot === e.key ? " hot" : ""}${e.icon ? "" : " plain"}`} aria-current={e.current ? "page" : undefined} {...linkProps(e.to)} onClick={() => setOpen(false)}>
              {e.icon}<span>{e.label}</span>
            </a>
          ) : (
            <button key={e.key} type="button" role="menuitem" data-hold-row={e.key} className={`wp-stagerow${hot === e.key ? " hot" : ""}${e.icon ? "" : " plain"}`} onClick={() => go(e.key)}>
              {e.icon}<span>{e.label}</span>
            </button>
          ))}
        </div>
      </>, document.body)}
    </>
  );
}

/** The More page on phones: what doesn't fit in the tab bar. */
export function MorePage({ me, side }: { me: Me; side: Side }) {
  const [signOut, signOutDialog] = useSignOutAsk();
  // Phones: Payments lives here (the tab bar has five places).
  const pay = useQuery(api.payments.settings, side === "owner" ? {} : "skip");
  const billed = useQuery(api.invoicePay.mine, side === "client" ? {} : "skip");
  const subs = useQuery(api.subscriptions.mine, side === "client" ? {} : "skip");
  const payRow = side === "owner" ? (pay?.stripe ? [{ to: "/payments", icon: "invoice" as IconName, title: "Payments", sub: "Overview, invoices and subscriptions" }] : [])
    : [...(billed?.length ? [{ to: "/payments/invoices", icon: "invoice" as IconName, title: "Payments", sub: "Your invoices" }] : []),
      ...(subs?.length ? [{ to: "/payments/subscriptions", icon: "activity" as IconName, title: "Subscriptions", sub: "Your plans" }] : [])];
  // The owner's: the tools on their menu that don't fit the tab bar (Settings › Tools sets which and in what order).
  const tools = useQuery(api.users.me, side === "owner" ? {} : "skip")?.tools as Tools | undefined;
  const admin = useQuery(api.platform.me, side === "owner" ? {} : "skip")?.admin ?? false; // Phase 7: Heston only
  const TOOL_SUB: Record<string, string> = { "/messages": "Conversations with clients and leads", "/": "Today, clients and activity", "/clients/overview": "Pipeline, companies, follow-ups", "/review": "Projects and activity", "/review/overview": "Projects and activity", "/sign/overview": "Documents and templates",
    "/proposals/overview": "Written pitches, templates", "/payments": "Overview, invoices and subscriptions", "/vendors/overview": "Shooters, editors and crew you hire", "/sent": "Notes and items you sent",
    "/production/calendar": "Shoots, edits and calls", "/projects": "Every project, under its client or on its own", "/production": "Shoots, call sheets, shot lists, gear, crew" };
  const own = side === "owner" ? ownerItems(!!pay?.stripe, tools) : null;
  const rest = own ? own.main.filter((x) => !own.tabs.some((t) => t.to === x.to)) : [];
  const rows: { to?: string; icon: IconName; title: string; sub?: string; onClick?: () => void }[] = side === "owner"
    ? [
      ...rest.map((it) => ({ to: it.to, icon: it.icon, title: it.label, sub: TOOL_SUB[it.to] })),
      { to: "/settings", icon: "settings", title: "Settings", sub: "Your account, business and connections" },
      { to: "/settings/account", icon: "user", title: "Account", sub: `${me.name ?? ""}${me.name ? " · " : ""}${me.email}` },
      ...(admin ? [{ to: "/admin", icon: "building" as IconName, title: "Platform admin", sub: "Businesses on WranglerPortal · only you" }] : []),
      { icon: "sign-out", title: "Sign out", onClick: signOut },
    ]
    : [
      ...payRow,
      { to: "/messages", icon: "mail" as IconName, title: "Messages", sub: "Conversations about your projects" },
      { to: "/settings", icon: "settings", title: "Settings", sub: `${me.name ?? ""}${me.name ? " · " : ""}${me.email}` },
      { icon: "sign-out", title: "Sign out", onClick: signOut },
    ];
  return (
    <>
      {signOutDialog}
      <TopBar><span className="here">More</span></TopBar>
      <div className="wp-page">
        <div className="vp-phoneswitch"><PlaceSwitch /></div>
        <div className="wp-morelist glass" data-trail-start>
          {rows.map((r, i) => (
            <div key={r.title} style={{ display: "contents" }}>
              {i > 0 && <hr className="wp-divider" style={{ background: "var(--border-faint)" }} />}
              {r.to ? (
                <a className="wp-row" {...linkProps(r.to)}><Icon name={r.icon} size={20} className="lead-icon" /><span className="txt"><span className="ttl"><span>{r.title}</span></span>{r.sub && <span className="meta">{r.sub}</span>}</span><Icon name="chevron-right" size={16} className="chev" /></a>
              ) : (
                <button type="button" className="wp-row" onClick={r.onClick}><Icon name={r.icon} size={20} className="lead-icon" /><span className="txt"><span className="ttl"><span>{r.title}</span></span></span><Icon name="chevron-right" size={16} className="chev" /></button>
              )}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

// The bar at the top of the main area: breadcrumb on the left, actions on the right. On a work surface it also
// holds the button that opens the sidebar.
//
// Phase 5f (Design Log "Handoff ready: Phase 5f (glass)"): on a desktop it is a glass bar floating over the page. Once the
// page scrolls, its content fades under the bar (the main area's data-scrolled); a page whose breadcrumb is one crumb
// shows an empty bar until its own title has scrolled up under it, then its name fades in (.titled).
export function TopBar({ children, right, className }: { children: React.ReactNode; right?: React.ReactNode; className?: string }) {
  const { openSidebar, peekSidebar, overlay, trail, openSearch, canSearch, bell, side, inApp } = useShell();
  const owner = inApp && side === "owner";
  const ref = useRef<HTMLElement>(null);
  // C-201: inside the app the crumbs before the page's name are the path you clicked (lib/trail.ts), else the page's own place.
  const { path, search } = useLocation();
  const url = path + search;
  const own = inApp ? readCrumbs(children, path) : null;
  const at = own && resolveSteps({ steps: clickedSteps(), own: own.steps, here: own.here, url, menu: trail });
  // D172: a crumb that is one of the menu's own places gets a small arrow that opens the pages beside it.
  const crumbs: React.ReactNode = own && at ? drawCrumbs(own, at.steps, path, overlay ? [] : trail) : children;
  useEffect(() => {
    if (!at) return;
    keepSteps();
    showSteps({ url, steps: at.steps, self: own!.self, label: ref.current?.querySelector(".crumbs .here")?.textContent?.trim() ?? "", up: at.up });
  });
  // M5 (C-040): the page's name (its last crumb) goes to this section's recents strip; checked after every render, since
  // the name often arrives once the page's data loads. Owner only, kept in this browser.
  useEffect(() => {
    if (side !== "owner") return;
    const here = ref.current?.querySelector(".crumbs .here")?.textContent?.trim();
    if (here) noteRecent(window.location.pathname + window.location.search, here);
  });
  useEffect(() => {
    const bar = ref.current, main = bar?.parentElement, page = bar?.nextElementSibling as HTMLElement | null;
    if (!bar || !main || !page || overlay) return;
    let raf = 0;
    const check = () => {
      raf = 0;
      const scrolled = page.scrollTop > 0;
      if (scrolled) main.dataset.scrolled = "1"; else delete main.dataset.scrolled;
      const head = page.querySelector<HTMLElement>(".wp-pagehead, .wp-sethead");
      const under = !!head && head.getBoundingClientRect().bottom <= bar.getBoundingClientRect().bottom;
      bar.classList.toggle("titled", under);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check); };
    check();
    page.addEventListener("scroll", onScroll, { passive: true });
    return () => { cancelAnimationFrame(raf); page.removeEventListener("scroll", onScroll); delete main.dataset.scrolled; };
  }, [overlay]);
  return (
    <header className={`topbar${className ? " " + className : ""}`} ref={ref}>
      {overlay && <IconButton icon="menu" label="Open menu" onClick={openSidebar} onMouseEnter={() => peekSidebar(true)} onMouseLeave={() => peekSidebar(false)} />}
      {!overlay && owner && canSearch && <button type="button" className="topsearch" onClick={openSearch} aria-label="Search (⌘K)"><Icon name="search" size={16} /><span>Search anything…</span><kbd>⌘K</kbd></button>}
      <div className="crumbs">{crumbs}</div>
      {right && <div className="right">{right}</div>}
      {/* Phase 9 (D233): Search at the left; the bell and + New at the right */}
      {!overlay && owner && <div className="topglobal r"><SetupTracker side={side} /><DownloadsButton /><CreateMenu label="New" />{bell && <BellButton />}</div>}
      {(overlay || !owner) && inApp && <SetupTracker side={side} />}
      {(overlay || !owner) && <DownloadsButton />}
    </header>
  );
}

// ---------- the crumbs (C-201) ----------
/** What a page wrote in its top bar, sorted: what comes before the crumbs (a logo), the pages it says it sits under, and
 *  the rest: its own page's crumbs (a project's name on one of its tabs), its name and whatever follows. */
type OwnCrumbs = { head: React.ReactNode[]; steps: Step[]; self: Step[]; els: Map<string, React.ReactElement>; rest: React.ReactNode[]; here: string };
const flat = (n: React.ReactNode): React.ReactNode[] => Children.toArray(n).flatMap((el) => (isValidElement(el) && el.type === Fragment ? flat((el.props as { children?: React.ReactNode }).children) : [el]));
const textOf = (n: React.ReactNode): string => Children.toArray(n).map((x) => (isValidElement(x) ? textOf((x.props as { children?: React.ReactNode }).children) : String(x))).join("");
export function readCrumbs(children: React.ReactNode, path: string): OwnCrumbs {
  const out: OwnCrumbs = { head: [], steps: [], self: [], els: new Map(), rest: [], here: "" };
  let begun = false, named = false;
  for (const el of flat(children)) {
    const pr = isValidElement(el) ? el.props as { href?: string; className?: string; children?: React.ReactNode; "aria-label"?: string } : {};
    const type = isValidElement(el) ? el.type : "text", cls = pr.className ?? "";
    if (named) { out.rest.push(el); continue; }
    if (/\bhere\b/.test(cls)) { named = true; out.here = textOf(pr.children).trim(); out.rest.push(el); continue; }
    if (type === Sep) { if (!begun) out.head.push(el); else if (out.rest.length) out.rest.push(el); continue; }
    const crumb = (type === "a" && !!pr.href && !pr["aria-label"]) || (type === "span" && /^(secondary)?$/.test(cls));
    if (!crumb) { (begun ? out.rest : out.head).push(el); continue; }
    begun = true;
    const s: Step = { ...(type === "a" ? { to: pr.href } : {}), label: textOf(pr.children).trim() };
    if (s.to && samePage(s.to, path)) { out.rest.push(el); out.self.push(s); continue; }
    out.steps.push(s);
    if (s.to) out.els.set(s.to, el as React.ReactElement);
  }
  return out;
}
function drawCrumbs(own: OwnCrumbs, steps: Step[], path: string, menu: TrailCrumb[]): React.ReactNode[] {
  const { first, middle, last } = foldSteps(steps);
  const one = (s: Step, i: number) => {
    const mine = s.to ? own.els.get(s.to)?.props as { onContextMenu?: React.MouseEventHandler } | undefined : undefined; // a right-click menu the page gave it
    const hit = menu.find((c) => c.to === s.to), key = `${i}:${s.to ?? s.label}`;
    return [
      s.to && !samePage(s.to, path) ? <a key={key} className="cstep" title={s.label} {...linkProps(s.to)} onContextMenu={mine?.onContextMenu}>{s.label}</a> : <span key={key} className="cstep secondary">{s.label}</span>,
      hit && <CrumbMenu key={`cm:${key}`} crumb={hit} />, <Sep key={`s:${key}`} />,
    ];
  };
  const list = (label: string, of: Step[], cls: string) => [
    <Menu key={cls} label={label} trigger={(p) => <button {...p} type="button" className={`crumb-more ${cls}`} aria-label={label}>…</button>}>
      {of.map((s, i) => (s.to ? <MenuItem key={i} onSelect={() => navigate(s.to!)}>{s.label}</MenuItem> : null))}
    </Menu>, <Sep key={`s:${cls}`} />,
  ];
  const linked = steps.some((s) => s.to);
  const rest = own.rest.flatMap((el) => {
    const pr = isValidElement(el) ? el.props as { className?: string; children?: unknown } : {};
    const hit = isValidElement(el) && el.type === "span" && /\bhere\b/.test(pr.className ?? "") && typeof pr.children === "string" ? menu.find((c) => c.label === pr.children) : undefined;
    return hit ? [el, <CrumbMenu key={`cm:here:${hit.to}`} crumb={hit} />] : [el];
  });
  const out = [
    ...own.head,
    ...(linked ? list("The pages you came through", steps, "all") : []), // a crowded bar shows this in place of the crumbs (newlook.css)
    ...first.flatMap(one), ...(middle.length ? list("The pages in between", middle, "mid") : []), ...last.flatMap((s) => one(s, steps.length - 1)),
    ...rest,
  ];
  const end = out.at(-1);
  return isValidElement(end) && end.type === Sep ? out.slice(0, -1) : out; // the name is still loading
}
function CrumbMenu({ crumb }: { crumb: TrailCrumb }) {
  return (
    <Menu label={`${crumb.label}: pages`} trigger={(p) => (
      <button {...p} type="button" className="crumb-menu" aria-label={`Pages beside ${crumb.label}`}><Icon name="chevron-down" size={14} /></button>
    )}>
      {crumb.options.map((o) => <MenuItem key={o.to} checked={o.current} onSelect={() => jump(o.to)}>{o.label}</MenuItem>)}
    </Menu>
  );
}
export const Sep = () => <span className="sep" aria-hidden>›</span>;

// ⌘K: find a video or a project.
function SearchPalette({ onClose }: { onClose: () => void }) {
  const overview = useQuery(api.library.overview);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<"all" | "videos" | "projects">("all");
  const [i, setI] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const projects = overview?.projects ?? [];
  const pmap = new Map(projects.map((p) => [p._id as string, p]));
  const needle = q.trim().toLowerCase();
  type Row = { key: string; to: string; kind: "video" | "project"; title: string; sub: string; thumb?: string | null };
  const vids: Row[] = (overview?.videos ?? [])
    .filter((x) => !needle || `${x.title} ${projectLabel(pmap.get(x.projectId))}`.toLowerCase().includes(needle))
    .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0) || b.updatedAt - a.updatedAt)
    .map((x) => ({ key: x._id, to: `/v/${x._id}`, kind: "video", title: x.title, sub: projectLabel(pmap.get(x.projectId)), thumb: x.latest?.thumbUrl ?? null }));
  const projs: Row[] = projects
    .filter((p) => !needle || projectLabel(p).toLowerCase().includes(needle) || (p.client ?? "").toLowerCase().includes(needle))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((p) => ({ key: p._id, to: `/projects/${p._id}`, kind: "project", title: projectLabel(p), sub: `${p.videoCount} video${p.videoCount === 1 ? "" : "s"}` }));
  const rows = (tab === "videos" ? vids : tab === "projects" ? projs : [...vids.slice(0, needle ? 8 : 5), ...projs.slice(0, needle ? 6 : 4)]).slice(0, 14);
  const go = (r: Row | undefined) => { if (!r) return; onClose(); jump(r.to); };

  return (
    <Modal onClose={onClose} label="Search" width={560}>
      <div style={{ display: "grid", gap: 12, margin: -8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 6px" }}>
          <Icon name="search" size={20} />
          <input ref={inputRef} className="input" style={{ background: "transparent", border: 0, boxShadow: "none", padding: 0, height: 40, fontSize: 16 }}
            placeholder="Search videos and projects…" value={q}
            onChange={(e) => { setQ(e.target.value); setI(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setI((x) => Math.min(rows.length - 1, x + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
              else if (e.key === "Enter") { e.preventDefault(); go(rows[i]); }
            }} />
          <span className="kbd">esc</span>
        </div>
        <div className="tabs" role="tablist">
          {(["all", "videos", "projects"] as const).map((k) => (
            <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => { setTab(k); setI(0); }}>{k === "all" ? "All" : k === "videos" ? "Videos" : "Projects"}</button>
          ))}
        </div>
        <div style={{ display: "grid", gap: 2, maxHeight: "50vh", overflowY: "auto" }}>
          {!needle && tab === "all" && vids.length > 0 && <div className="mlabel">Recent</div>}
          {rows.length === 0 && <p className="caption" style={{ padding: "8px 10px" }}>{overview === undefined ? "Loading…" : "Nothing matches."}</p>}
          {rows.map((r, n) => (<span key={r.key} style={{ display: "contents" }}>
            {tab === "all" && r.kind === "project" && rows[n - 1]?.kind !== "project" && <div className="mlabel" style={{ marginTop: 6 }}>Projects</div>}
            <button className="mitem" style={{ background: n === i ? "var(--surface-block-hover)" : undefined }} onMouseEnter={() => setI(n)} onClick={() => go(r)}>
              {r.kind === "video" ? <Thumb src={r.thumb ?? null} className="thumb" /> : <span className="thumb ph" style={{ display: "grid" }}><Icon name="folder" size={16} /></span>}
              <span style={{ display: "grid", minWidth: 0 }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</span>
                <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{r.sub}</span>
              </span>
            </button>
          </span>))}
        </div>
      </div>
    </Modal>
  );
}

/** Phase 7 (D110): the platform admin page, in Heston's account menu only. */
function PlatformItem() {
  const admin = useQuery(api.platform.me, {})?.admin;
  if (!admin) return null;
  return <MenuItem icon={<Icon name="building" size={20} />} onSelect={() => jump("/admin")}>Platform admin</MenuItem>;
}
