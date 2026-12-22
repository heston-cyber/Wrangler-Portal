// M4 (Mac parity, C-037/C-038/C-017): the Dashboard's widgets on the website (so on the Mac app too), the same layout
// as the iPhone app's (prefs "dashWidgets"; a section's own in "sectionWidgets"). Right-click a widget, hold it, or use
// "Edit widgets" to arrange them: they wiggle, each gets remove (top left), edit (top right) and a size corner (bottom
// right: one cell, 2 wide, 2 tall); drag one to move it. Edit changes what it shows and which fields. Clicking anywhere
// but a widget (or Done) settles them and saves to the account. Outside edit mode a click opens what it's about.
import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { navigate } from "../lib/router";
import { holdMs } from "../lib/inApp";
import { KINDS, WIDGET_KINDS, WIDGETS_MAX, addWidget, moveWidget, nextSize, widgetsOf, withField, withKind, type Widget, type WidgetKind, type WidgetSize } from "../lib/widgets";
import { Icon, type IconName } from "./Icon";
import { Modal } from "./kit";
import { Button, DialogHeader, Toggle } from "./wp";

const ICON: Record<WidgetKind, IconName> = { today: "video", edits: "play", money: "invoice", needs: "alert", coming: "calendar", tasks: "check-circle", messages: "mail", notes: "note", cuts: "play" };
const money = (c: number) => `${c < 0 ? "−" : ""}$${(Math.abs(c) / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const md = (d: string) => d.slice(5).replace("-", "/").replace(/^0/, "");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const mapOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** One line for each kind of thing that needs the owner (as the iPhone's lib/needs.ts). */
export function needLine(n: any): string {
  switch (n?.kind) {
    case "notes": return `${n.who} left ${plural(n.count ?? 1, "note")}`;
    case "doc": return `${n.title ?? n.label} is waiting on ${(n.waitingOn ?? []).join(", ")}`;
    case "draft": return `Draft note: ${n.title}`;
    case "request": return `Claude asked to ${n.what} ${n.title}`;
    case "quote": return `${n.who} ${n.what} quote ${n.number}`;
    case "proposal": return `${n.who} ${n.what} proposal ${n.number}`;
    case "vendorInvoice": return `${n.vendor} sent invoice ${n.number}`;
    case "footage": return `Footage for ${n.project}`;
    case "testimonial": return `${n.who} left a testimonial`;
    case "shootMoved": return `A shoot for ${n.project} moved`;
    case "call": return `${n.who} ${n.what} a call`;
    case "weatherChanged": return `Forecast changed for ${n.title}`;
    case "post": return n.what === "failed" ? `${n.on} didn't take ${n.title}` : `Time to post ${n.title} on ${n.on}`;
    case "social": return `Sign in to ${n.name} again`;
    default: return "Needs you";
  }
}

export function DashWidgets({ dash, needs, scope, defaults, onSeeNeeds }: { dash: any; needs: any[] | undefined; scope?: string; defaults?: Widget[]; onSeeNeeds?: () => void }) {
  const prefs = useQuery(api.prefs.mine, {}) as Record<string, unknown> | undefined;
  const setPref = useMutation(api.prefs.set);
  const [list, setList] = useState<Widget[] | null>(null);
  const saved = prefs === undefined ? undefined : scope ? mapOf(prefs.sectionWidgets)[scope] : prefs.dashWidgets;
  useEffect(() => { if (list === null && prefs !== undefined) setList(widgetsOf(saved, defaults)); }, [prefs, list]); // eslint-disable-line react-hooks/exhaustive-deps
  const widgets = list ?? widgetsOf(saved ?? null, defaults);
  const tasks = useQuery(api.work.mine, widgets.some((w) => w.kind === "tasks") ? {} : "skip") as any;
  const threads = useQuery(api.messages.threads, widgets.some((w) => w.kind === "messages") ? {} : "skip") as any[] | undefined;
  const lib = useQuery(api.library.overview, widgets.some((w) => w.kind === "notes" || w.kind === "cuts") ? {} : "skip") as any;

  const [editing, setEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const latest = useRef(widgets); latest.current = widgets;
  const prefsRef = useRef(prefs); prefsRef.current = prefs;
  const grid = useRef<HTMLDivElement>(null);

  const save = useCallback(async (l: Widget[]) => {
    setErr(null);
    try { await setPref(scope ? { key: "sectionWidgets", value: { ...mapOf(prefsRef.current?.sectionWidgets), [scope]: l } } : { key: "dashWidgets", value: l }); }
    catch { setErr("Couldn't save the widgets. Try again."); }
  }, [setPref, scope]);
  const settle = useCallback(() => { setEditing(false); setDragId(null); void save(latest.current); }, [save]);
  // Clicking anywhere but a widget (or its cards) settles and saves; so does Escape and leaving the page.
  useEffect(() => {
    if (!editing) return;
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".dw-cell, .dw-bar, .modal, .modal-scrim, [role=dialog], .menu")) return;
      settle();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !editingId && !adding) settle(); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    window.addEventListener("wr:navigate", settle);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key); window.removeEventListener("wr:navigate", settle); };
  }, [editing, editingId, adding, settle]);

  const change = (l: Widget[]) => setList(l);
  const open = (w: Widget) => {
    switch (w.kind) {
      case "today": { const f = dash?.tiles?.todayFirst; navigate(f ? `/projects/${f.projectId}` : "/production/shoots"); return; }
      case "edits": navigate("/review"); return;
      case "money": navigate("/payments"); return;
      case "needs": if (onSeeNeeds) onSeeNeeds(); else navigate("/"); return;
      case "coming": navigate("/production/shoots"); return;
      case "tasks": navigate("/tasks"); return;
      case "messages": navigate("/messages"); return;
      case "notes": case "cuts": navigate("/review"); return;
    }
  };

  // Holding a widget (touch, or a long mouse press) starts arranging, like the Home Screen; right-click does at once.
  const hold = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const cancelHold = () => { if (hold.current) clearTimeout(hold.current.t); hold.current = null; };
  // Dragging while arranging: the widget lifts, and passing over another one moves it there (the rest make room).
  const down = (w: Widget) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!editing) { hold.current = { t: setTimeout(() => { hold.current = null; setEditing(true); }, holdMs()), x: e.clientX, y: e.clientY }; return; }
    if ((e.target as HTMLElement).closest(".dw-badge")) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragId(w.id);
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 10) cancelHold();
    if (!dragId || !grid.current) return;
    const over = [...grid.current.querySelectorAll<HTMLElement>(".dw-cell")].find((el) => { const r = el.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
    const to = over ? latest.current.findIndex((x) => x.id === over.dataset.id) : -1;
    const from = latest.current.findIndex((x) => x.id === dragId);
    if (to >= 0 && to !== from) change(moveWidget(latest.current, from, to));
  };
  const up = () => { cancelHold(); setDragId(null); };

  const editingW = widgets.find((w) => w.id === editingId) ?? null;
  return (
    <section className={`dw${editing ? " editing" : ""}`} aria-label="Widgets">
      <div className="dw-grid" ref={grid} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {widgets.map((w, i) => (
          <div key={w.id} data-id={w.id} className={`dw-cell s-${w.size}${dragId === w.id ? " lifted" : ""}${i % 2 ? " odd" : ""}`}
            onPointerDown={down(w)} onContextMenu={(e) => { e.preventDefault(); cancelHold(); setEditing(true); }}>
            <button type="button" className="dw-card" disabled={editing} onClick={() => { if (!editing) open(w); }} aria-label={KINDS[w.kind].label}
              title={editing ? undefined : "Right-click or hold to arrange the widgets"}>
              <WidgetBody w={w} dash={dash} needs={needs} tasks={tasks?.tasks ?? tasks} threads={threads} lib={lib} />
            </button>
            {editing && <>
              <button type="button" className="dw-badge rm" aria-label={`Remove ${KINDS[w.kind].label}`} onClick={() => change(widgets.filter((x) => x.id !== w.id))}><Icon name="minus" size={14} /></button>
              <button type="button" className="dw-badge ed" aria-label={`Edit ${KINDS[w.kind].label}`} onClick={() => setEditingId(w.id)}><Icon name="edit" size={14} /></button>
              <button type="button" className="dw-badge sz" aria-label={`Change the size of ${KINDS[w.kind].label}`} title={w.size === "small" ? "Make it 2 wide" : w.size === "wide" ? "Make it 2 tall" : "Make it one cell"}
                onClick={() => change(widgets.map((x) => (x.id === w.id ? { ...x, size: nextSize(x.size) } : x)))}><Icon name="fullscreen" size={14} /></button>
            </>}
          </div>
        ))}
      </div>
      <div className="dw-bar">
        {editing ? <>
          {widgets.length < WIDGETS_MAX && <button type="button" className="btn sm dw-add" onClick={() => setAdding(true)}><Icon name="plus" size={14} />Add a widget</button>}
          <span className="sp" /><Button size="sm" variant="primary" onClick={settle}>Done</Button>
        </> : <button type="button" className="btn ghost sm dw-editbtn" onClick={() => setEditing(true)}>Edit widgets</button>}
        {err && <span className="dw-err" role="alert">{err}</span>}
      </div>
      {editingW && <EditWidget widget={editingW} onClose={() => setEditingId(null)} onChange={(n) => change(widgets.map((x) => (x.id === n.id ? n : x)))} />}
      {adding && (
        <Modal onClose={() => setAdding(false)} label="Add a widget" width={420}>
          <div className="crm-dialog dw-pick">
            <DialogHeader eyebrow="Widgets" title="Add a widget" onClose={() => setAdding(false)} />
            {WIDGET_KINDS.map((k) => <button key={k} type="button" className="dw-kind" onClick={() => { setAdding(false); change(addWidget(latest.current, k)); }}><Icon name={ICON[k]} size={16} />{KINDS[k].label}</button>)}
          </div>
        </Modal>
      )}
    </section>
  );
}

/** What a widget shows, by its kind, size and chosen fields. Bigger widgets list the details behind the number. */
function WidgetBody({ w, dash, needs, tasks, threads, lib }: { w: Widget; dash: any; needs: any[] | undefined; tasks: any[] | undefined; threads: any[] | undefined; lib: any }) {
  const has = (f: string) => w.fields.includes(f);
  const lines = w.size === "tall" ? 6 : w.size === "wide" ? 3 : 0;
  const dash0 = "–";
  const head = (n: string | null, sub: string | null) => (
    <>
      <span className="dw-lbl"><Icon name={ICON[w.kind]} size={14} />{KINDS[w.kind].label}</span>
      {n !== null && <b className="dw-n">{n}</b>}
      {sub && <span className="dw-sub">{sub}</span>}
    </>
  );
  const rows = (xs: Array<{ k: string; a: string; b?: string }>) => (lines && xs.length ? (
    <ul className="dw-list">{xs.slice(0, lines).map((r) => <li key={r.k}><span>{r.a}</span>{r.b && <small>{r.b}</small>}</li>)}</ul>
  ) : null);
  switch (w.kind) {
    case "today": {
      const f = dash?.tiles?.todayFirst, today = (dash?.coming ?? []).filter((s: any) => s.date === dash?.today);
      return <>{head(has("count") ? (dash ? String(dash.tiles.today) : dash0) : null,
        f ? [has("first") ? f.client ?? f.project : null, has("call") && f.call ? f.call : null, has("location") ? f.location : null].filter(Boolean).join(" · ") || null : dash ? "No shoots today" : null)}
        {rows(today.map((s: any) => ({ k: s._id, a: has("first") ? s.project : s.label, b: [has("call") ? s.call : null, has("location") ? s.location : null].filter(Boolean).join(" · ") })))}</>;
    }
    case "edits":
      return <>{head(has("count") ? (dash ? String(dash.tiles.edits) : dash0) : null, "in Production or Polish")}
        {has("list") ? rows((dash?.edits ?? []).map((e: any) => ({ k: e._id, a: e.label, b: has("next") ? e.nextStep ?? undefined : undefined }))) : null}</>;
    case "money":
      if (dash && !dash.money?.stripe) return head(dash0, "Stripe isn't connected");
      if (w.size === "small") return head(has("paid") ? (dash ? money(dash.money.paid) : dash0) : null,
        dash ? [has("paid") ? "paid" : null, has("due") ? `${money(dash.money.due)} due` : null, has("overdue") && dash.money.overdue ? `${money(dash.money.overdue)} overdue` : null].filter(Boolean).join(" · ") : null);
      return <>{head(null, null)}<dl className={`dw-money ${w.size}`}>
        {([["paid", "Paid"], ["due", "Due"], ["overdue", "Overdue"]] as const).filter(([k]) => has(k)).map(([k, l]) => (
          <div key={k}><dt>{l}</dt><dd className={k === "overdue" && dash?.money?.overdue > 0 ? "bad" : ""}>{dash ? money(dash.money[k]) : dash0}</dd></div>
        ))}</dl></>;
    case "needs":
      return <>{head(has("count") ? (needs ? String(needs.length) : dash0) : null, "across your tools")}
        {has("list") ? rows((needs ?? []).map((n, i) => ({ k: `${n.kind}${i}`, a: needLine(n) }))) : null}</>;
    case "coming":
      return <>{head(has("count") ? (dash ? String(dash.comingTotal ?? dash.coming?.length ?? 0) : dash0) : null, "shoots coming up")}
        {has("list") ? rows((dash?.coming ?? []).map((s: any) => ({ k: s._id, a: s.project ?? s.label, b: has("call") ? `${md(s.date)} · ${s.call}` : undefined }))) : null}</>;
    case "tasks": {
      const open = (tasks ?? []).filter((x: any) => x.status !== "done");
      return <>{head(has("count") ? (tasks ? String(open.length) : dash0) : null, "open tasks")}
        {has("list") ? rows(open.map((x: any) => ({ k: x._id, a: x.title, b: has("due") && x.due ? md(x.due) : undefined }))) : null}</>;
    }
    case "messages": {
      const unread = (threads ?? []).filter((x) => x.unread);
      return <>{head(has("count") ? (threads ? String(unread.length) : dash0) : null, "unread conversations")}
        {has("list") ? rows((threads ?? []).map((x) => ({ k: x._id, a: x.title, b: x.unread ? "Unread" : undefined }))) : null}</>;
    }
    case "notes": {
      const withNotes = (lib?.videos ?? []).filter((v: any) => v.openNotes > 0).sort((x: any, y: any) => y.updatedAt - x.updatedAt);
      return <>{head(has("count") ? (lib ? String(withNotes.reduce((n: number, v: any) => n + v.openNotes, 0)) : dash0) : null, lib ? `on ${plural(withNotes.length, "cut")}` : null)}
        {has("list") ? rows(withNotes.map((v: any) => ({ k: v._id, a: v.title, b: `${v.openNotes} open` }))) : null}</>;
    }
    case "cuts": {
      const vids = (lib?.videos ?? []).slice().sort((x: any, y: any) => (y.lastOpenedAt ?? y.updatedAt) - (x.lastOpenedAt ?? x.updatedAt));
      return <>{head(has("count") ? (lib ? String(vids.length) : dash0) : null, "cuts in Review")}
        {has("list") ? rows(vids.map((v: any) => ({ k: v._id, a: v.title, b: has("version") && v.latest ? `v${v.latest.number}` : undefined }))) : null}</>;
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Edit: what the widget shows, its fields, its size. */
function EditWidget({ widget, onClose, onChange }: { widget: Widget; onClose: () => void; onChange: (w: Widget) => void }) {
  const kind = KINDS[widget.kind];
  const sizes: Array<[WidgetSize, string]> = [["small", "One"], ["wide", "2 wide"], ["tall", "2 tall"]];
  return (
    <Modal onClose={onClose} label="Edit widget" width={480}>
      <div className="crm-dialog dw-edit">
        <DialogHeader eyebrow="Widgets" title="Edit widget" onClose={onClose} />
        <div className="dw-eh">Shows</div>
        <div className="dw-chips" role="radiogroup" aria-label="Shows">
          {WIDGET_KINDS.map((k) => <button key={k} type="button" role="radio" aria-checked={k === widget.kind} className={`dw-chip${k === widget.kind ? " on" : ""}`} onClick={() => onChange(withKind(widget, k))}><Icon name={ICON[k]} size={14} />{KINDS[k].label}</button>)}
        </div>
        <div className="dw-eh">Fields</div>
        {kind.fields.map((f) => <div key={f.key} className="dw-field"><span>{f.label}</span><Toggle checked={widget.fields.includes(f.key)} label={f.label} onChange={(on) => onChange(withField(widget, f.key, on))} /></div>)}
        <div className="dw-eh">Size</div>
        <div className="dw-sizes" role="radiogroup" aria-label="Size">
          {sizes.map(([s, l]) => <button key={s} type="button" role="radio" aria-checked={widget.size === s} className={`dw-chip${widget.size === s ? " on" : ""}`} onClick={() => onChange({ ...widget, size: s })}>{l}</button>)}
        </div>
        <div className="dfoot"><Button variant="primary" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
