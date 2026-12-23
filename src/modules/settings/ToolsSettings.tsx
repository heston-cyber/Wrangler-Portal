// Nov 2 (Heston): Settings › Tools. Drag the side menu's tools into the order you want, take tools off it or put them
// back, and pick the Dashboard's widgets (and their order). Only your own menu changes: clients and vendors see what
// they always see, and a tool off the menu still opens from its links. Saves on every change. Built without a frame.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { DEFAULT_TOOLS, REQUIRED_TOOLS, TAB_MAX, TOOLS, TOOL_LABEL, WIDGET_LABEL, createTapOf, toolsOf, type ToolKey, type Tools, type WidgetKey } from "../../../convex/lib/tools";
import { CREATE_ITEMS } from "../home/CreateMenu";
import { SkeletonRows, Toggle } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { usePerms } from "../../lib/teamAccess";
import { errText } from "../docs/pages/common";
import { SetHead } from "./Frame";

const TOOL_ICON: Record<ToolKey, IconName> = { dashboard: "home", messages: "mail", work: "work", calendar: "calendar", creative: "creative", prepro: "clipboard", shoots: "clapper", prodtools: "crosshair", review: "review", delivery: "package", clients: "building", sales: "presentation", finances: "wallet", marketing: "send" };
const TOOL_SUB: Record<ToolKey, string> = {
  dashboard: "Today, clients and activity", messages: "Conversations, Inbox notes and what you sent", work: "To-do lists, tasks and projects", calendar: "Shoots, edits and calls",
  creative: "Canvas, docs, brand kits and locations", prepro: "Docs, shot lists, call sheets, crew, bookings, briefings and gear",
  shoots: "Every shoot", prodtools: "Gallery, LUTs, recipes and Sun Planner", review: "Cuts, the register and activity", delivery: "What you hand over to clients",
  clients: "Companies and testimonials", sales: "Pipeline, follow-ups, proposals, quotes and contracts", finances: "Payments, vendor payments, reports and budget",
  marketing: "Planner, calendar, flow and more (coming soon)",
};

/** A list you can drag to reorder (mouse), or move with the arrow buttons (keyboard, phones). */
function Reorder<K extends string>({ ids, label, row, onMove }: { ids: K[]; label: string; row: (id: K, i: number) => React.ReactNode; onMove: (from: number, to: number) => void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  return (
    <ol className="tl-list" aria-label={label}>
      {ids.map((id, i) => (
        <li key={id} className={`tl-row${drag === i ? " dragging" : ""}${over === i && drag !== null && drag !== i ? (drag < i ? " over-after" : " over-before") : ""}`}
          draggable onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); }}
          onDragOver={(e) => { if (drag === null) return; e.preventDefault(); setOver(i); }} onDragLeave={() => setOver((o) => (o === i ? null : o))}
          onDrop={(e) => { e.preventDefault(); if (drag !== null && drag !== i) onMove(drag, i); setDrag(null); setOver(null); }}
          onDragEnd={() => { setDrag(null); setOver(null); }}>
          <span className="tl-grip" aria-hidden><i /><i /><i /></span>
          {row(id, i)}
          <span className="tl-moves">
            <button type="button" className="icon-btn sm" aria-label="Move up" disabled={i === 0} onClick={() => onMove(i, i - 1)}><Icon name="arrow-up" size={16} /></button>
            <button type="button" className="icon-btn sm" aria-label="Move down" disabled={i === ids.length - 1} onClick={() => onMove(i, i + 1)}><Icon name="arrow-down" size={16} /></button>
          </span>
        </li>
      ))}
    </ol>
  );
}
const moved = <T,>(list: T[], from: number, to: number) => { const l = [...list]; const [x] = l.splice(from, 1); l.splice(to, 0, x); return l; };

/** Dec 15 (Heston): the phone's floating tab bar. Dashboard always first, then the tools in the order picked.
 *  Dec 19 (C-013, C-014; W2): three tools, then Create (red, last), whose one tap is picked here. */
function PhoneTabs({ t, put, show }: { t: Tools; put: (next: Tools) => void; show: (m: string) => void }) {
  // One tap of Create follows the account (prefs "createTap"), so the iPhone app does the same thing.
  const prefs = useQuery(api.prefs.mine) as Record<string, unknown> | undefined;
  const setPref = useMutation(api.prefs.set);
  const [tap, setTap] = useState<string | null>(null);
  const createTap = tap ?? createTapOf(prefs?.createTap);
  const pickTap = (value: string) => { setTap(value); setPref({ key: "createTap", value }).then(() => show("Saved."), (e) => { setTap(null); show(errText(e)); }); };
  const room = TAB_MAX - 1 - t.tabs.length;
  const add = TOOLS.filter((k) => k !== "dashboard" && k !== "prodtools" /* the iPhone app has no tab for it yet */ && !t.tabs.includes(k));
  return (
    <div className="panel pay-card tl-card">
      <span className="wp-eyebrow">Phone tab bar</span>
      <div className="tl-row tl-fixed">
        <Icon name={TOOL_ICON.dashboard} size={20} />
        <span className="tl-txt"><b>Dashboard</b><span className="secondary">Always first.</span></span>
      </div>
      {t.tabs.length > 0 && (
        <Reorder ids={t.tabs} label="Tools on your phone tab bar" onMove={(a, b) => put({ ...t, tabs: moved(t.tabs, a, b) })} row={(k) => <>
          <Icon name={TOOL_ICON[k]} size={20} />
          <span className="tl-txt"><b>{TOOL_LABEL[k]}</b><span className="secondary">{TOOL_SUB[k]}</span></span>
          <button type="button" className="icon-btn sm" aria-label={`Take ${TOOL_LABEL[k]} off the tab bar`} onClick={() => put({ ...t, tabs: t.tabs.filter((x) => x !== k) })}><Icon name="minus" size={16} /></button>
        </>} />
      )}
      <span className="wp-label">{room > 0 ? `Add a tool (${room} more fit${room === 1 ? "s" : ""})` : `The bar is full (${TAB_MAX - 1} tools). Take one off to add another.`}</span>
      <div className="tl-add">
        {add.map((k) => (
          <button key={k} type="button" className="btn ghost sm" disabled={room <= 0} onClick={() => put({ ...t, tabs: [...t.tabs, k] })}>
            <Icon name="plus" size={14} />{TOOL_LABEL[k]}
          </button>
        ))}
      </div>
      <div className="tl-row tl-fixed">
        <Icon name="plus" size={20} />
        <span className="tl-txt"><b>Create</b><span className="secondary">Always last. Hold it for everything Create makes.</span></span>
      </div>
      <label className="wp-label" htmlFor="tl-create-tap">One tap of Create</label>
      <select id="tl-create-tap" className="input" value={createTap} disabled={prefs === undefined} onChange={(e) => pickTap(e.target.value)}>
        <option value="menu">Open the menu</option>
        {CREATE_ITEMS.map((i) => <option key={i.key} value={i.key}>{`New ${i.label.toLowerCase()}`}</option>)}
      </select>
      <p className="wp-small secondary tl-note">Hold a tab on your phone and what's inside it rises from it: Manager's pages, Calendar's views and a new event, Messages' Inbox and Sent, and the pages of any other tool. Shoots, Delivery and Clients open straight away.</p>
    </div>
  );
}

/** C-184 (Heston, Dec 23): the phone's Scout tools send what they save to the Gallery by themselves, unless this is off. */
function GallerySwitch({ show }: { show: (m: string) => void }) {
  const prefs = useQuery(api.prefs.mine) as Record<string, { auto?: boolean }> | undefined, set = useMutation(api.prefs.set), { perms } = usePerms();
  const [now, setNow] = useState<boolean | null>(null);
  if (!perms.shoots) return null;
  return (
    <div className="panel pay-card tl-card">
      <span className="wp-eyebrow">Gallery</span>
      <div className="tl-row tl-fixed">
        <Icon name="image" size={20} />
        <span className="tl-txt"><b>Send pictures by themselves</b><span className="secondary">What you save in the phone&apos;s Scout tools goes to the Gallery, where your team can see it. Off: only the ones you send yourself.</span></span>
        <Toggle label="Send pictures to the Gallery by themselves" checked={now ?? prefs?.gallery?.auto !== false} disabled={prefs === undefined}
          onChange={(auto) => { setNow(auto); set({ key: "gallery", value: { auto } }).then(() => show("Saved."), (e) => { setNow(null); show(errText(e)); }); }} />
      </div>
    </div>
  );
}

export function ToolsSettings({ show }: { show: (m: string) => void }) {
  const me = useQuery(api.users.me);
  const save = useMutation(api.users.setTools);
  const [t, setT] = useState<Tools | null>(null);
  const saving = useRef(0);
  useEffect(() => { if (me?.tools && !t) setT(toolsOf(me.tools)); }, [me, t]);
  const head = <SetHead title="Your menu and Dashboard." sub="Drag tools into the order you want, take them off the menu or put them back, and pick what your Dashboard shows. Only your menu changes." />;
  if (!t) return <>{head}<div className="panel"><SkeletonRows n={6} /></div></>;
  const put = (next: Tools) => {
    setT(next);
    const n = ++saving.current;
    save({ tools: next }).then(() => { if (n === saving.current) show("Saved."); }, (e) => { show(errText(e)); if (me?.tools) setT(toolsOf(me.tools)); });
  };
  const visible = t.order.filter((k) => !t.hidden.includes(k));
  return (
    <>
      {head}
      <div className="panel pay-card tl-card">
        <span className="wp-eyebrow">Side menu</span>
        <Reorder ids={t.order} label="Tools on your side menu" onMove={(a, b) => put({ ...t, order: moved(t.order, a, b) })} row={(k) => {
          const on = !t.hidden.includes(k);
          const tab = visible.indexOf(k);
          return <>
            <Icon name={TOOL_ICON[k]} size={20} />
            <span className="tl-txt"><b>{TOOL_LABEL[k]}</b><span className="secondary">{TOOL_SUB[k]}{k === "dashboard" || t.tabs.includes(k) ? " · on the phone tab bar" : ""}</span></span>
            <Toggle label={`${TOOL_LABEL[k]} on the menu`} checked={on} disabled={REQUIRED_TOOLS.includes(k)}
              onChange={(v) => put({ ...t, hidden: v ? t.hidden.filter((x) => x !== k) : [...t.hidden, k] })} />
          </>;
        }} />
        <p className="wp-small secondary tl-note">The Dashboard always stays on. A tool off the menu still opens from links and search. Tools stay in their group (Every day, Making the work, Running the business); the order counts inside each.</p>
      </div>
      <PhoneTabs t={t} put={put} show={show} />
      <GallerySwitch show={show} />
      <div className="panel pay-card tl-card">
        <span className="wp-eyebrow">Dashboard widgets</span>
        <Reorder ids={t.widgets.map((w) => w.id)} label="Dashboard widgets" onMove={(a, b) => put({ ...t, widgets: moved(t.widgets, a, b) })} row={(id: WidgetKey) => {
          const w = t.widgets.find((x) => x.id === id)!;
          return <>
            <span className="tl-txt"><b>{WIDGET_LABEL[id].label}</b><span className="secondary">{WIDGET_LABEL[id].sub}</span></span>
            <Toggle label={`${WIDGET_LABEL[id].label} on the Dashboard`} checked={w.on} onChange={(v) => put({ ...t, widgets: t.widgets.map((x) => (x.id === id ? { ...x, on: v } : x)) })} />
          </>;
        }} />
        <p className="wp-small secondary tl-note">On a wide screen, lists stay on the left and Live edits, Money this month, Recent activity and Recurring revenue on the right, each in this order.</p>
        <button type="button" className="btn ghost sm" onClick={() => put(DEFAULT_TOOLS)}>Reset menu and Dashboard</button>
      </div>
    </>
  );
}
