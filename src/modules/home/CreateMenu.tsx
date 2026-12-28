// D174 (Heston, Nov 12): the Dashboard's red button says "Create" and opens one menu of everything that can be made.
// Each item opens the page or small dialog that already makes that thing, so nothing here writes to the backend itself.
// A popup under the button on a computer, the same bottom sheet as the hold menus on a phone (MenuSurface). A team
// member sees only what their role allows (pathNeeds, the same rule as the side menu); with nothing allowed, no button.
import { Suspense, useRef, useState } from "react";
import { lazy } from "../../lib/lazy";
import { Icon } from "../../ui/Icon";
import { Button } from "../../ui/wp";
import { Menu, MenuItem, MenuSep, MenuSub, useIsNarrow, useToast } from "../../ui/kit";
import { inDesktopApp } from "../../lib/inApp";
import { MenuSurface } from "../../ui/hold";
import { navigate } from "../../lib/router";
import { pathNeeds, usePerms } from "../../lib/teamAccess";
import { NewBriefing } from "../vendors/NewBriefing";

// The two dialogs live in big pages; load them only when picked.
const NewShoot = lazy(() => import("../production/Production").then((m) => ({ default: m.NewShoot })));
const NewClient = lazy(() => import("../review/Projects").then((m) => ({ default: m.NewClient })));

type Dialog = "shoot" | "briefing" | "client";
type Item = { key: string; label: string; icon: React.ReactNode; needs: string; to?: string; dialog?: Dialog; sep?: boolean; /** C-094: the side menu it sits in, in the Mac app */ group?: string };
const I = 16;

// Heston's order, then the rest. `needs` is a path whose access rule decides who sees the item.
export const CREATE_ITEMS: Item[] = [
  { key: "invoice", group: "Sales and money", label: "Invoice", icon: <Icon name="invoice" size={I} />, needs: "/payments/invoices/new", to: "/payments/invoices/new" },
  { key: "proposal", group: "Sales and money", label: "Proposal", icon: <Icon name="document" size={I} />, needs: "/proposals/new", to: "/proposals/new" },
  { key: "quote", group: "Sales and money", label: "Quote", icon: <Icon name="quote" size={I} />, needs: "/payments/quotes/new", to: "/payments/quotes/new" },
  { key: "contract", group: "Sales and money", label: "Contract", icon: <Icon name="contract" size={I} />, needs: "/sign/new", to: "/sign/new" },
  { key: "shoot", group: "Production", label: "Shoot", icon: <Icon name="clapper" size={I} />, needs: "/production/shoots", dialog: "shoot" },
  { key: "callsheet", group: "Production", label: "Call sheet", icon: <Icon name="clipboard" size={I} />, needs: "/production/call-sheets", to: "/production/call-sheets/new" },
  { key: "briefing", group: "Production", label: "Briefing", icon: <Icon name="note" size={I} />, needs: "/vendors/briefings", dialog: "briefing" },
  { key: "client", label: "Client", icon: <Icon name="user-plus" size={I} />, needs: "/clients", dialog: "client" },
  // Dec 19 (C-014, W2): a task and a calendar event, for the phone tab bar's one tap of Create (and the menu everywhere).
  { key: "task", label: "Task", icon: <Icon name="work" size={I} />, needs: "/work", to: "/work?new=1", sep: true },
  { key: "event", label: "Calendar event", icon: <Icon name="calendar-plus" size={I} />, needs: "/production/calendar", to: "/production/calendar?new=1" },
];

// Nov 17 (Heston, 09:33): the Production page's Create: everything that's made inside Production, stage by stage
// (Creative planning · Pre-pro · Prin-pro · Delivery); a line between stages.
export const PRODUCTION_CREATE: Item[] = [
  { key: "doc", group: "Creative", label: "Creative doc", icon: <Icon name="document" size={I} />, needs: "/creative/docs", to: "/creative/docs?new=1" },
  { key: "canvas", group: "Creative", label: "Canvas", icon: <Icon name="shapes" size={I} />, needs: "/creative/canvas", to: "/creative/canvas?new=1" },
  { key: "mood", group: "Creative", label: "Mood board", icon: <Icon name="creative" size={I} />, needs: "/creative/canvas", to: "/creative/canvas?new=mood" },
  { key: "place", group: "Creative", label: "Location", icon: <Icon name="map-pin" size={I} />, needs: "/creative/locations", to: "/creative/locations?new=1" },
  { key: "kit", group: "Creative", label: "Brand kit", icon: <Icon name="swatch" size={I} />, needs: "/creative/kits", to: "/creative/kits?new=1" },
  { key: "shotlist", group: "Pre-production", label: "Shot list", icon: <Icon name="shot-list" size={I} />, needs: "/production/shot-lists", to: "/production/shot-lists?new=1", sep: true },
  { key: "callsheet", group: "Pre-production", label: "Call sheet", icon: <Icon name="clipboard" size={I} />, needs: "/production/call-sheets", to: "/production/call-sheets/new" },
  { key: "briefing", group: "Pre-production", label: "Briefing", icon: <Icon name="note" size={I} />, needs: "/vendors/briefings", dialog: "briefing" },
  { key: "shoot", group: "On the shoot", label: "Shoot", icon: <Icon name="clapper" size={I} />, needs: "/production/shoots", dialog: "shoot", sep: true },
  { key: "packing", group: "On the shoot", label: "Packing list", icon: <Icon name="case" size={I} />, needs: "/production/gear", to: "/production/gear/packing?new=1" },
  { key: "delivery", label: "Delivery", icon: <Icon name="package" size={I} />, needs: "/delivery", to: "/delivery?new=1", sep: true },
];

// Nov 17 (Heston, 11:46): the Payments page's button is Create too: a new invoice, quote or subscription.
export const PAYMENTS_CREATE: Item[] = [
  { key: "invoice", label: "Invoice", icon: <Icon name="invoice" size={I} />, needs: "/payments/invoices/new", to: "/payments/invoices/new" },
  { key: "quote", label: "Quote", icon: <Icon name="quote" size={I} />, needs: "/payments/quotes/new", to: "/payments/quotes/new" },
  { key: "subscription", label: "Subscription", icon: <Icon name="repeat" size={I} />, needs: "/payments/subscriptions/new", to: "/payments/subscriptions/new" },
];

/** The items this login may make: a team member only what their role's switches open (the side menu's rule). */
export function createAllowed(list: Item[], perms: Partial<Record<string, boolean>>, team: boolean): Item[] {
  return list.filter((i) => {
    const n = pathNeeds(i.needs);
    return n === "any" || (n === "owner" ? !team : n.some((p) => perms[p]));
  });
}

/** What Create offers this login, how to pick one, and the dialogs it opens (shared by the button and the phone tab bar's
 * *  Create tab, Dec 15; its own tab since Dec 19). Render `node` once wherever the hook is used. */
export function useCreate(list: Item[] = CREATE_ITEMS) {
  const { perms, team, loading } = usePerms();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [toast, show] = useToast();
  const items = loading ? [] : createAllowed(list, perms, team);
  const pick = (i: Item) => { if (i.to) navigate(i.to, { start: true }); else if (i.dialog) setDialog(i.dialog); };
  const node = (
    <>
      <Suspense fallback={null}>
        {dialog === "shoot" && <NewShoot onClose={() => setDialog(null)} />}
        {dialog === "client" && <NewClient onClose={() => setDialog(null)} onDone={(name) => { setDialog(null); show(`Added ${name}.`); }} />}
      </Suspense>
      {dialog === "briefing" && <NewBriefing onClose={() => setDialog(null)} />}
      {toast}
    </>
  );
  return { items, pick, node, loading };
}
export type CreateItem = Item;

export function CreateMenu({ items: list = CREATE_ITEMS, label: btnLabel = "Create" }: { items?: Item[]; label?: string } = {}) {
  const { items, pick: choose, node, loading } = useCreate(list);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const narrow = useIsNarrow();
  if (loading || !items.length) return null;
  const close = () => setAt(null);
  const pick = (i: Item) => { close(); choose(i); };
  // C-094: the Mac app's menu opens on hover too, with the long list in side menus (docs/MAC-MENUS.md).
  if (inDesktopApp() && !narrow) {
    const GROUP_ICON: Record<string, React.ReactNode> = { "Sales and money": <Icon name="invoice" size={I} />, Production: <Icon name="clapper" size={I} />, Creative: <Icon name="creative" size={I} />, "Pre-production": <Icon name="clipboard" size={I} />, "On the shoot": <Icon name="camera" size={I} /> };
    const row = (i: Item) => <MenuItem key={i.key} icon={i.icon} onSelect={() => choose(i)}>{i.label}</MenuItem>;
    const long = items.length > 7, groups = [...new Set(items.map((i) => (long && i.group) || i.key))];
    return (
      <>
        <Menu label="Create" align="end" trigger={(p) => (
          <Button {...p} variant="primary" className="create-btn">{btnLabel === "Create" ? <>Create <Icon name="chevron-down" size={16} /></> : <><Icon name="plus" size={16} /> {btnLabel}</>}</Button>
        )}>
          {groups.map((g) => { const own = items.filter((i) => ((long && i.group) || i.key) === g); return own.length > 1 ? <MenuSub key={g} icon={GROUP_ICON[g]} label={g}>{own.map(row)}</MenuSub> : row(own[0]); })}
        </Menu>
        {node}
      </>
    );
  }
  const open = () => { const r = btn.current?.getBoundingClientRect(); setAt(r ? { x: r.left, y: r.bottom + 6 } : { x: 16, y: 120 }); };
  return (
    <>
      <Button ref={btn} variant="primary" className="create-btn" aria-haspopup="menu" aria-expanded={!!at} onClick={() => (at ? close() : open())}>
        {btnLabel === "Create" ? <>Create <Icon name="chevron-down" size={16} /></> : <><Icon name="plus" size={16} /> {btnLabel}</>}
      </Button>
      {at && (
        <MenuSurface at={at} onClose={close} label="Create" title="Create">
          {items.map((i, k) => <span key={i.key} style={{ display: "contents" }}>{i.sep && k > 0 && <MenuSep />}<MenuItem icon={i.icon} onSelect={() => pick(i)}>{i.label}</MenuItem></span>)}
        </MenuSurface>
      )}
      {node}
    </>
  );
}
