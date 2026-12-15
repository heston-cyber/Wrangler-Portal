// D248 step 6 (Dec 14): the project page, to S9 "Manager / Projects / Project page" (1236:155501) and its inline
// invoice (1236:156471). One page: the title and a line about the project, a table of what the project is (client,
// stage, key dates, people, rounds, budget), the stage bar, the next step, notes, and everything on the project by
// kind. Heston (Dec 14): notes take headings and checklists (images and embeds later); Budget is what the project is
// worth, shown only to people allowed to see that. The full views (Tasks, Cuts, Documents, Invoices, Shoots, Forms,
// Delivery, Ledger) stay one click away as the project's sub-pages.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { LinkGroup, LinkKind } from "../../../convex/links";
import { Icon, type IconName } from "../../ui/Icon";
import { Button, StatusChip } from "../../ui/wp";
import { Menu, MenuItem } from "../../ui/kit";
import { errLine } from "../../ui/hold";
import { linkProps, navigate, useLocation } from "../../lib/router";
import { usePerms } from "../../lib/teamAccess";
import { AssignDialog } from "../team/Assigned";
import { StageBar, STAGES, stageName, type Stage, dateText } from "./common";
import { STAGE_TONE } from "./Homes";
import { LinkPicker, openLink } from "./Links";

export type ProjectPageData = NonNullable<ReturnType<typeof useQuery<typeof api.projects.page>>>;
export type SubPage = "tasks" | "cuts" | "documents" | "invoices" | "shoots" | "forms" | "delivery" | "ledger";
type Items = NonNullable<ReturnType<typeof useQuery<typeof api.projectItems.forProject>>>;
type Linked = NonNullable<ReturnType<typeof useQuery<typeof api.links.forProject>>>[number];
type Group = LinkGroup | "Delivery";

const GROUPS: Group[] = ["Tasks", "Cuts", "Documents", "Invoices", "Shoots", "Forms", "To-do lists", "Canvas", "Delivery"];
const KIND_PARAM: Record<string, Group> = { todo: "To-do lists", canvas: "Canvas" };
const GROUP_ICON: Record<Group, IconName> = { Tasks: "flag", Cuts: "video", Documents: "document", Invoices: "invoice", Shoots: "camera", Forms: "questionnaire", "To-do lists": "check", Canvas: "creative", Delivery: "package" };
const KIND_ICON: Record<LinkKind, IconName> = { task: "flag", todoList: "check", cut: "video", creativeDoc: "document", proposal: "presentation", quote: "quote", estimate: "chart", invoice: "invoice", shoot: "camera", shotList: "shot-list", brief: "questionnaire", fileRequest: "upload", canvas: "creative" };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const shortDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
const newId = () => Math.random().toString(36).slice(2, 10);

function cutChip(v: ProjectPageData["videos"][number]) {
  if (v.final) return <StatusChip tone="success">Final</StatusChip>;
  if (!v.latest) return <StatusChip tone="neutral">No versions</StatusChip>;
  if (v.latest.status !== "ready") return <StatusChip tone="neutral">Converting</StatusChip>;
  if (v.openNotes) return <StatusChip tone="warning">Open notes</StatusChip>;
  return <StatusChip tone="success">Ready</StatusChip>;
}
function docChip(status: string) {
  return status === "completed" ? <StatusChip tone="success">Signed</StatusChip> : status === "voided" ? <StatusChip tone="neutral">Cancelled</StatusChip> : <StatusChip tone="warning">To sign</StatusChip>;
}
function invoiceChip(i: { status: string; paidAt: number | null }) {
  switch (i.status) {
    case "paid": return <StatusChip tone="success">Paid{i.paidAt ? ` ${shortDay(i.paidAt)}` : ""}</StatusChip>;
    case "draft": return <StatusChip tone="neutral">Draft</StatusChip>;
    case "sending": return <StatusChip tone="neutral">Sending</StatusChip>;
    case "overdue": return <StatusChip tone="danger">Overdue</StatusChip>;
    case "failed": return <StatusChip tone="danger">Payment failed</StatusChip>;
    case "partly_paid": return <StatusChip tone="warning">Partly paid</StatusChip>;
    case "processing": return <StatusChip tone="neutral">Processing</StatusChip>;
    case "uncollectible": return <StatusChip tone="neutral">Uncollectible</StatusChip>;
    default: return <StatusChip tone="warning">Due</StatusChip>;
  }
}
const quietChip = (t: string) => <span className="pjn-quiet">{t}</span>;

// ---------- a line of text that grows with what's typed ----------
function Grow({ value, onChange, className, placeholder, onKeyDown, onBlur, inputRef, label, readOnly }: {
  value: string; onChange?: (v: string, el: HTMLTextAreaElement) => void; className?: string; placeholder?: string; label: string; readOnly?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void; onBlur?: () => void; inputRef?: (el: HTMLTextAreaElement | null) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }, [value]);
  return <textarea ref={(el) => { ref.current = el; inputRef?.(el); }} rows={1} className={className} value={value} placeholder={placeholder} aria-label={label} readOnly={readOnly}
    onChange={(e) => onChange?.(e.target.value, e.target)} onKeyDown={onKeyDown} onBlur={onBlur} />;
}

// ---------- the line under the title ----------
function Description({ page, editable, show }: { page: ProjectPageData; editable: boolean; show: (m: string) => void }) {
  const save = useMutation(api.projects.setDescription);
  const [text, setText] = useState(page.description ?? "");
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setText(page.description ?? ""); }, [page.description]);
  if (!editable && !page.description) return null;
  const commit = () => {
    editing.current = false;
    const t = text.replace(/\s+/g, " ").trim();
    if (t !== (page.description ?? "")) save({ projectId: page._id, text: t }).catch((e) => show(errLine(e)));
  };
  return <Grow className="pjn-desc" label="About this project" value={text} readOnly={!editable} placeholder="Add a line about this project"
    onChange={(v) => { editing.current = true; setText(v.replace(/\n/g, "").slice(0, 400)); }} onBlur={commit}
    onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }} />;
}

// ---------- the table under the title ----------
function Row({ name, children, onClick, title, phoneHide }: { name: string; children: ReactNode; onClick?: () => void; title?: string; phoneHide?: boolean }) {
  return (
    <div className={`pjn-row${phoneHide ? " ph-hide" : ""}`} role="row">
      <span className="k" role="rowheader">{name}</span>
      {onClick ? <button type="button" className="v act" role="cell" onClick={onClick} title={title}>{children}<Icon name="edit" size={14} /></button> : <span className="v" role="cell">{children}</span>}
    </div>
  );
}

function Budget({ projectId, goTab }: { projectId: Id<"projects">; goTab: (t: SubPage) => void }) {
  const l = useQuery(api.crm.ledger, { projectId });
  if (l === undefined) return <Row name="Budget"><span className="pjn-faint">…</span></Row>;
  if (l === null) return null;
  const a = l.actual;
  const none = !l.estimate && !a.priceCents;
  return (
    <Row name="Budget" onClick={() => goTab("ledger")} title="Open the ledger">
      {none ? <span className="pjn-faint">No estimate yet</span> : <>{money(a.priceCents)}<span className="pjn-faint">{a.billed ? (l.finalSent ? " · billed" : " · billed so far") : " · from the estimate"}</span></>}
    </Row>
  );
}

function Team({ projectId }: { projectId: Id<"projects"> }) {
  const d = useQuery(api.team.projectPeople, { projectId });
  const [open, setOpen] = useState(false);
  if (!d || (!d.people.length && !d.candidates.length)) return null;
  return (
    <>
      <Row name="Team" onClick={d.canAssign ? () => setOpen(true) : undefined} title="Assign people">
        {d.people.length ? <span className="pjn-people">{d.people.map((p) => <span key={p.userId} className="who"><i>{initials(p.name)}</i>{p.name}</span>)}</span> : <span className="pjn-faint">Nobody else is on this project.</span>}
      </Row>
      {open && <AssignDialog projectId={projectId} people={d.people.map((p) => p.userId)} candidates={d.candidates} onClose={() => setOpen(false)} />}
    </>
  );
}

function HeaderTable({ page, editable, onMove, onDialog, onHome, goTab }: {
  page: ProjectPageData; editable: boolean; onMove: (s: Stage) => void; onDialog: (d: "rounds" | "dates" | "next") => void; onHome?: () => void; goTab: (t: SubPage) => void;
}) {
  const { perms } = usePerms();
  const client = page.client?.name ?? "the client";
  const from = page.rounds.from === "project" ? "this project's own" : page.rounds.from === "client" ? `${client}'s setting` : "your business setting";
  return (
    <div className="pjn-table" role="table" aria-label="About this project">
      <div className="pjn-row" role="row">
        <span className="k" role="rowheader">Client</span>
        <span className="v" role="cell">
          {page.client ? <a className="pjn-client" {...linkProps(`/clients/${page.client._id}`)}><Icon name="building" size={15} />{page.client.name}</a> : <span className="pjn-faint">On its own</span>}
          {onHome && <button type="button" className="pjn-mini" onClick={onHome}>{page.client ? "Move…" : "Move to a client…"}</button>}
        </span>
      </div>
      <div className="pjn-row" role="row">
        <span className="k" role="rowheader">Stage</span>
        <span className="v" role="cell">
          {editable ? (
            <Menu label="Stage" trigger={(p) => <button {...p} type="button" className={`pj-stagechip t-${STAGE_TONE[page.stage]} pjn-stagebtn`}>{stageName(page.stage)}<Icon name="chevron-down" size={12} /></button>}>
              {STAGES.map((s) => <MenuItem key={s} checked={s === page.stage} onSelect={() => s !== page.stage && onMove(s)}>{stageName(s)}</MenuItem>)}
            </Menu>
          ) : <span className={`pj-stagechip t-${STAGE_TONE[page.stage]}`}>{stageName(page.stage)}</span>}
          {page.doneAt && <span className="pj-donechip">Done</span>}
        </span>
      </div>
      <Row name="Key dates" onClick={editable ? () => onDialog("dates") : undefined} title="Change the key dates">
        {page.keyDates.length ? <span className="pjn-dates">{page.keyDates.map((d, i) => <span key={d.label + d.date}>{i > 0 && <i>·</i>}{d.label} {dateText(d.date)}</span>)}</span> : <span className="pjn-faint">Add key dates</span>}
      </Row>
      <Row name="People">
        {page.people.length ? <span className="pjn-people">{page.people.map((p) => <span key={p._id} className="who" title={p.email}><i>{initials(p.name ?? p.email)}</i>{p.name ?? p.email}</span>)}</span>
          : <span className="pjn-faint">{page.client ? `No one at ${client} yet.` : "This project has no client."}</span>}
      </Row>
      {perms.projects && <Team projectId={page._id} />}
      <Row name="Revision rounds" phoneHide onClick={editable ? () => onDialog("rounds") : undefined} title="Change the rounds">
        {page.rounds.off ? "Off" : `${plural(page.rounds.included, "round", "rounds")} per video`}<span className="pjn-faint"> ({from})</span>
      </Row>
      {perms.clients && perms.value && <Budget projectId={page._id} goTab={goTab} />}
    </div>
  );
}

// ---------- notes: text, headings and checklists ----------
type Block = { id: string; type: "text" | "h" | "check"; text: string; done?: boolean };
const SLASH: Array<{ type: Block["type"]; label: string; icon: IconName; words: string }> = [
  { type: "text", label: "Text", icon: "note", words: "text paragraph" },
  { type: "h", label: "Heading", icon: "layers", words: "heading title h" },
  { type: "check", label: "Checklist", icon: "check", words: "checklist todo to-do check box" },
];

function Notes({ page, editable, show }: { page: ProjectPageData; editable: boolean; show: (m: string) => void }) {
  const save = useMutation(api.projects.setNotes);
  const [blocks, setBlocks] = useState<Block[]>(() => (page.notes ?? []).map((b) => ({ ...b })));
  const latest = useRef(blocks); latest.current = blocks;
  const dirty = useRef(false), timer = useRef<number | undefined>(undefined), wrap = useRef<HTMLDivElement | null>(null);
  const refs = useRef(new Map<string, HTMLTextAreaElement>());
  const [focus, setFocus] = useState<{ id: string; at: number } | null>(null);
  const [slash, setSlash] = useState<string | null>(null);
  const server = JSON.stringify(page.notes ?? []);
  useEffect(() => { if (!dirty.current && !wrap.current?.contains(document.activeElement)) setBlocks((page.notes ?? []).map((b) => ({ ...b }))); }, [server]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!focus) return;
    const el = refs.current.get(focus.id);
    if (el) { el.focus(); const at = Math.min(focus.at, el.value.length); el.setSelectionRange(at, at); }
    setFocus(null);
  }, [focus]);
  const flush = () => {
    window.clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    const keep = latest.current.filter((b) => b.text.trim() || b.type === "check" && b.done).map((b) => ({ id: b.id, type: b.type, text: b.text.slice(0, 2000), ...(b.type === "check" ? { done: !!b.done } : {}) }));
    save({ projectId: page._id, blocks: keep.slice(0, 300) }).catch((e) => { dirty.current = true; show(errLine(e)); });
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (next: Block[]) => { setBlocks(next); latest.current = next; dirty.current = true; window.clearTimeout(timer.current); timer.current = window.setTimeout(flush, 700); };

  const shown: Block[] = blocks.length ? blocks : [{ id: "first", type: "text", text: "" }];
  if (!editable && !blocks.some((b) => b.text.trim())) return null;
  const at = (id: string) => shown.findIndex((b) => b.id === id);
  const put = (i: number, b: Partial<Block>) => commit(shown.map((x, j) => (j === i ? { ...x, ...b } : x)));
  const pick = (id: string, type: Block["type"]) => { const i = at(id); setSlash(null); put(i, { type, text: shown[i]!.text.replace(/^\/\S*/, ""), ...(type === "check" ? { done: false } : {}) }); setFocus({ id, at: 0 }); };
  const slashMatches = (b: Block) => { const q = b.text.slice(1).toLowerCase(); return SLASH.filter((s) => !q || s.words.includes(q)); };

  const onChange = (id: string, v: string) => {
    const i = at(id), b = shown[i]!;
    if (b.type === "text" && /^#{1,3} /.test(v)) { put(i, { type: "h", text: v.replace(/^#{1,3} /, "") }); return; }
    if (b.type === "text" && /^(\[\]|\[ \]|- \[ \]) /.test(v)) { put(i, { type: "check", done: false, text: v.replace(/^(\[\]|\[ \]|- \[ \]) /, "") }); return; }
    setSlash(v.startsWith("/") && !v.includes(" ") ? id : null);
    put(i, { text: v });
  };
  const onKey = (id: string, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget, i = at(id), b = shown[i]!;
    if (e.nativeEvent.isComposing) return;
    if (slash === id) {
      if (e.key === "Escape") { e.preventDefault(); setSlash(null); return; }
      if (e.key === "Enter") { e.preventDefault(); const m = slashMatches(b)[0]; if (m) pick(id, m.type); else setSlash(null); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (b.type === "check" && !b.text) { put(i, { type: "text", done: undefined }); return; } // Enter on an empty checklist line ends the list
      const before = el.value.slice(0, el.selectionStart), after = el.value.slice(el.selectionEnd);
      const nb: Block = { id: newId(), type: b.type === "check" ? "check" : "text", text: after, ...(b.type === "check" ? { done: false } : {}) };
      commit([...shown.slice(0, i), { ...b, text: before }, nb, ...shown.slice(i + 1)]);
      setFocus({ id: nb.id, at: 0 });
      return;
    }
    if (e.key === "Backspace" && el.selectionStart === 0 && el.selectionEnd === 0) {
      if (b.type !== "text") { e.preventDefault(); put(i, { type: "text", done: undefined }); return; }
      if (i > 0) { e.preventDefault(); const prev = shown[i - 1]!; commit([...shown.slice(0, i - 1), { ...prev, text: prev.text + b.text }, ...shown.slice(i + 1)]); setFocus({ id: prev.id, at: prev.text.length }); }
      return;
    }
    if (e.key === "ArrowUp" && el.selectionStart === 0 && i > 0) { e.preventDefault(); setFocus({ id: shown[i - 1]!.id, at: Infinity }); }
    if (e.key === "ArrowDown" && el.selectionStart === el.value.length && i < shown.length - 1) { e.preventDefault(); setFocus({ id: shown[i + 1]!.id, at: 0 }); }
  };
  return (
    <div className="pjn-notes" ref={wrap} onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget as Node)) { setSlash(null); flush(); } }}>
      {shown.map((b, i) => (
        <div key={b.id} className={`pjn-block t-${b.type}${b.done ? " done" : ""}`}>
          {b.type === "check" && <button type="button" className={`pjn-box${b.done ? " on" : ""}`} aria-pressed={!!b.done} aria-label={b.done ? "Mark not done" : "Mark done"} disabled={!editable} onClick={() => put(i, { done: !b.done })}>{b.done && <Icon name="check" size={12} plain />}</button>}
          <Grow label={b.type === "h" ? "Heading" : b.type === "check" ? "Checklist item" : "Notes"} value={b.text} readOnly={!editable}
            inputRef={(el) => { if (el) refs.current.set(b.id, el); else refs.current.delete(b.id); }}
            placeholder={shown.length === 1 && i === 0 ? "Type / for a heading or checklist" : b.type === "h" ? "Heading" : b.type === "check" ? "To-do" : undefined}
            onChange={(v) => onChange(b.id, v)} onKeyDown={(e) => onKey(b.id, e)} />
          {slash === b.id && (
            <div className="pjn-slash" role="listbox" aria-label="Turn into">
              {slashMatches(b).length ? slashMatches(b).map((s, k) => (
                <button key={s.type} type="button" role="option" aria-selected={k === 0} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(b.id, s.type)}><Icon name={s.icon} size={15} />{s.label}</button>
              )) : <span className="none">No match. Images, tables and embeds come later.</span>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------- an invoice draft, edited right here ----------
function DraftInvoice({ id, page, onClose, show }: { id: Id<"invoices">; page: ProjectPageData; onClose: () => void; show: (m: string) => void }) {
  const full = useQuery(api.invoices.get, { invoiceId: id });
  const save = useMutation(api.invoices.saveDraft);
  const [amount, setAmount] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (full === undefined) return <div className="pjn-inv"><p className="pjn-faint">Loading the draft…</p></div>;
  if (full === null || (full.status !== "draft" && full.status !== "sending")) return null;
  const line = full.lines[0];
  const simple = full.lines.length <= 1 && (!line || line.qty === 1) && !full.discountCents && !full.taxPercent;
  const people = page.people.map((p) => ({ name: p.name ?? p.email, email: p.email }));
  if (full.billTo.email && !people.some((p) => p.email === full.billTo.email)) people.unshift({ name: full.billTo.name || full.billTo.email, email: full.billTo.email });
  const write = async (change: { cents?: number; dueDate?: string; email?: string }) => {
    setBusy(true);
    try {
      const who = change.email ? people.find((p) => p.email === change.email) : null;
      const lines = change.cents !== undefined
        ? [line ? { ...line, qty: 1, unitCents: change.cents } : { id: newId(), description: full.title, qty: 1, unitCents: change.cents }]
        : full.lines;
      await save({
        invoiceId: id, clientId: full.clientId ?? undefined, projectId: full.projectId ?? undefined, kind: full.kind === "subscription" ? "other" : full.kind, title: full.title,
        billTo: who ? { ...full.billTo, name: who.name, email: who.email } : full.billTo, lines, discountCents: full.discountCents || undefined, taxPercent: full.taxPercent || undefined,
        dueDate: change.dueDate ?? full.dueDate, memo: full.memo || undefined,
      });
      return true;
    } catch (e) { show(errLine(e)); return false; } finally { setBusy(false); }
  };
  const typed = amount !== null ? Math.round(Number(amount.replace(/[$,\s]/g, "")) * 100) : null;
  const saveAmount = async () => {
    if (amount === null) return true;
    if (typed === null || !Number.isFinite(typed) || typed < 0) { show("Type an amount, like 1,500.00."); return false; }
    const ok = typed === (line?.unitCents ?? 0) || await write({ cents: typed });
    if (ok) setAmount(null);
    return ok;
  };
  const shownAmount = amount ?? (simple ? ((line?.unitCents ?? 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : money(full.totals.total));
  return (
    <div className="pjn-inv" role="group" aria-label={`${full.title}: edit the draft`}>
      <div className="top"><Icon name="invoice" size={16} /><b>{full.title}</b>{full.memo && <span className="pjn-faint">{full.memo}</span>}<span className="sp" />{invoiceChip({ status: full.status, paidAt: null })}
        <button type="button" className="icon-btn sm" aria-label="Close the draft" onClick={() => void saveAmount().then((ok) => ok && onClose())}><Icon name="close" size={14} /></button></div>
      <div className="fields">
        <label><span>Amount</span>
          {simple ? <span className="money"><i>$</i><input className="input" inputMode="decimal" value={shownAmount} autoFocus onChange={(e) => setAmount(e.target.value)} onBlur={() => void saveAmount()} onKeyDown={(e) => { if (e.key === "Enter") void saveAmount(); }} /></span>
            : <span className="input ro" title="This draft has more than one line, a discount or tax. Change it on the invoice.">{shownAmount}</span>}
        </label>
        <label><span>Due</span><input className="input" type="date" value={full.dueDate} onChange={(e) => e.target.value && void write({ dueDate: e.target.value })} /></label>
        <label><span>Send to</span>
          <select className="input" value={full.billTo.email} onChange={(e) => void write({ email: e.target.value })} disabled={people.length < 2}>
            {people.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}
          </select>
        </label>
        <label><span>Status</span><span className="input ro">{full.status === "sending" ? "Sending" : "Draft"}</span></label>
      </div>
      <div className="foot">
        <p>{simple ? "Edits here save to the invoice itself, the same one in Finances › Invoices." : `${plural(full.lines.length, "line", "lines")}${full.discountCents ? ", a discount" : ""}${full.taxPercent ? ", tax" : ""}: change the amount on the invoice. Due and Send to save here.`}</p>
        <Button size="sm" icon="invoice" onClick={() => void saveAmount().then((ok) => ok && navigate(`/payments/invoices/${id}`))}>Open invoice</Button>
        <Button size="sm" variant="primary" loading={busy} onClick={() => void saveAmount().then((ok) => ok && navigate(`/payments/invoices/${id}?send=1`))}>Approve and send</Button>
      </div>
    </div>
  );
}

// ---------- everything on the project, by kind ----------
type GroupView = { group: Group; count: number; open: { label: string; go: () => void } | null; add: (() => void) | null; rows: ReactNode[]; more?: ReactNode };

function ItemRow({ icon, title, to, sub, right, onClick, lead, pre }: { icon?: IconName; lead?: ReactNode; pre?: ReactNode; title: ReactNode; to?: string | null; sub?: ReactNode; right?: ReactNode; onClick?: () => void }) {
  const body = <>{lead ?? (icon && <Icon name={icon} size={16} />)}<span className="pjn-main"><span className="ttl">{title}</span>{sub && <span className="sub">{sub}</span>}</span></>;
  return (
    <div className="pjn-item">
      {pre}
      {onClick ? <button type="button" className="hit" onClick={onClick}>{body}</button> : to ? <a className="hit" {...linkProps(to)}>{body}</a> : <span className="hit">{body}</span>}
      {right && <span className="right">{right}</span>}
    </div>
  );
}

export function ProjectItems({ page, show, goTab, onAddFiles, payOn }: { page: ProjectPageData; show: (m: string) => void; goTab: (t: SubPage) => void; onAddFiles: () => void; payOn: boolean }) {
  const { perms, role } = usePerms();
  const team = perms.projects && role !== "editor"; // an Editor sees the project's cuts, documents and delivery (from projects.page)
  const items = useQuery(api.projectItems.forProject, team ? { projectId: page._id } : "skip");
  const linked = useQuery(api.links.forProject, team ? { projectId: page._id } : "skip");
  const unlink = useMutation(api.links.unlink);
  const done = useMutation(api.work.done);
  // D248 step 9: the Clients tree opens To-do lists and Canvas here, on that kind (?kind=todo, ?kind=canvas).
  const { search } = useLocation();
  const asked = KIND_PARAM[new URLSearchParams(search).get("kind") ?? ""] ?? "All";
  const [kind, setKind] = useState<"All" | Group>(asked);
  useEffect(() => { setKind(asked); }, [asked]);
  const [closed, setClosed] = useState<Set<Group>>(new Set());
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<Id<"invoices"> | null>(null);
  const today = todayIso();
  const client = page.client?.name ?? "the client";

  const linkedRows = (g: Group) => (linked ?? []).filter((l) => l.group === g).map((l: Linked) => (
    <ItemRow key={`l:${l.kind}:${l.id}`} icon={KIND_ICON[l.kind]} to={openLink(l.kind, l.id, l.livesOnId)} title={l.title}
      sub={[l.sub, l.livesOn ? `Linked · lives on ${l.livesOn}` : "Linked · not attached anywhere"].filter(Boolean).join(" · ")}
      right={<button type="button" className="td-more on" aria-label={`Unlink ${l.title}`} title="Unlink (it stays where it lives)" onClick={() => void unlink({ projectId: page._id, kind: l.kind, itemId: l.id }).then(() => show("Unlinked. It's still where it lives."), (e) => show(errLine(e)))}><Icon name="close" size={14} /></button>} />
  ));
  const views: GroupView[] = [];
  const it: Items | null | undefined = items;

  if (team) {
    const t = it?.tasks;
    views.push({
      group: "Tasks", count: t?.rows.length ?? 0, open: { label: "Open in Tasks", go: () => goTab("tasks") }, add: () => goTab("tasks"),
      rows: (t?.rows ?? []).map((x) => (
        <ItemRow key={x.id} to={`/work/all?task=${x.id}`} title={x.title}
          pre={<button type="button" className={`mg-tick p-${x.priority === "medium" ? "medium" : x.priority}`} aria-pressed={false} aria-label={`Mark "${x.title}" done`} onClick={() => { void done({ taskId: x.id, done: true }).then(() => show("Done."), (er) => show(errLine(er))); }} />}
          right={<>
            {x.due ? <span className={`pjn-when${x.due < today ? " late" : ""}`}><Icon name="calendar" size={12} />{x.due === today ? "Today" : dateText(x.due)}</span>
              : x.deadline ? <span className={`pjn-when${x.deadline < today ? " late" : ""}`}><Icon name="flag" size={12} />Deadline {dateText(x.deadline)}</span> : null}
            {x.who && <i className="pjn-av" title={x.who.name}>{x.who.initials}</i>}
          </>} />
      )),
      more: t && t.done > 0 ? <button type="button" className="pjn-moreline" onClick={() => goTab("tasks")}>{plural(t.done, "done task", "done tasks")}</button> : undefined,
    });
  }
  views.push({
    group: "Cuts", count: page.videos.length, open: { label: "Open in Review", go: () => goTab("cuts") }, add: () => goTab("cuts"),
    rows: page.videos.slice(0, 12).map((v) => (
      <ItemRow key={v._id} to={`/v/${v._id}`} lead={v.thumbUrl ? <img className="pjn-thumb" src={v.thumbUrl} alt="" /> : <span className="pjn-thumb" />}
        title={<>{v.number && <span className="pjn-num">{String(v.number).padStart(5, "0")}</span>}{v.title}</>}
        sub={v.latest ? `${v.final ? `Final v${v.final.version}` : `v${v.latest.number}`}${v.round ? ` · ${v.round.label}` : ""}` : "No versions yet"}
        right={<>{cutChip(v)}<span className="pjn-open">Open</span></>} />
    )),
    more: page.videos.length > 12 ? <button type="button" className="pjn-moreline" onClick={() => goTab("cuts")}>{plural(page.videos.length - 12, "more cut", "more cuts")}</button> : undefined,
  });
  {
    const rows: ReactNode[] = page.documents.slice(0, 12).map((d) => <ItemRow key={d._id} icon="sign" to={`/sign/d/${d._id}`} title={<>{d.label} · {d.title}</>} right={docChip(d.status)} />);
    for (const d of it?.creativeDocs ?? []) rows.push(<ItemRow key={d.id} icon="document" to={`/creative/docs/${d.id}`} title={d.title} right={quietChip(d.kind ?? "Doc")} />);
    for (const d of it?.proposals ?? []) rows.push(<ItemRow key={d.id} icon="presentation" to={`/proposals/${d.id}`} title={d.title} right={quietChip(d.status[0]!.toUpperCase() + d.status.slice(1))} />);
    for (const d of it?.quotes ?? []) rows.push(<ItemRow key={d.id} icon="quote" to={`/payments/quotes/${d.id}`} title={d.title} right={<>{d.totalCents !== null && <span className="pjn-amt">{money(d.totalCents)}</span>}{quietChip(d.status[0]!.toUpperCase() + d.status.slice(1))}</>} />);
    for (const d of it?.estimates ?? []) rows.push(<ItemRow key={d.id} icon="chart" to={`/clients/estimates/${d.id}`} title={d.title} right={quietChip("Estimate")} />);
    views.push({ group: "Documents", count: rows.length, open: { label: "Open all", go: () => goTab("documents") }, add: perms.docs ? () => navigate("/sign/new") : null, rows });
  }
  if (it?.invoices) {
    views.push({
      group: "Invoices", count: it.invoices.length, open: payOn ? { label: "Open all", go: () => goTab("invoices") } : null, add: () => navigate(`/payments/invoices/new?project=${page._id}${page.client ? `&client=${page.client._id}` : ""}`),
      rows: it.invoices.map((i) => draft === i.id ? <DraftInvoice key={i.id} id={i.id} page={page} onClose={() => setDraft(null)} show={show} /> : (
        <ItemRow key={i.id} icon="invoice" title={<>{i.title}{i.number && <> · {i.number}</>}</>} to={i.status === "draft" ? undefined : `/payments/invoices/${i.id}`}
          onClick={i.status === "draft" ? () => setDraft(i.id) : undefined} sub={i.status === "draft" ? `Draft · due ${dateText(i.dueDate)} · to ${i.billTo.name || i.billTo.email}` : undefined}
          right={<>{i.totalCents !== null && <span className="pjn-amt">{money(i.totalCents)}</span>}{invoiceChip(i)}</>} />
      )),
    });
  }
  if (it?.shoots) {
    const rows: ReactNode[] = it.shoots.map((s) => (
      <ItemRow key={s.id} icon="camera" to={`/production/shoots/${s.id}`} title={<>Shoot day <span className="pjn-faint">{dateText(s.date)}</span></>}
        right={<>{s.crew.length > 0 && <span className="pjn-faint pjn-crew">Crew: {s.crew.join(", ")}</span>}{s.status === "cancelled" ? quietChip("Cancelled") : s.date < today ? <StatusChip tone="success">Done</StatusChip> : <StatusChip tone="neutral">Scheduled</StatusChip>}</>} />
    ));
    for (const l of it.shotLists ?? []) rows.push(<ItemRow key={l.id} icon="shot-list" to={`/production/shot-lists/${l.id}`} title={l.title} right={quietChip("Shot list")} />);
    views.push({ group: "Shoots", count: rows.length, open: { label: "Open all", go: () => goTab("shoots") }, add: () => goTab("shoots"), rows });
  }
  if (it) {
    const rows: ReactNode[] = [
      ...it.forms.briefs.map((b) => <ItemRow key={b.id} icon="questionnaire" onClick={() => goTab("forms")} title="Kickoff brief" right={quietChip(b.status === "submitted" ? "Answered" : b.status === "sent" ? "Sent" : "Draft")} />),
      ...it.forms.fileRequests.map((r) => <ItemRow key={r.id} icon="upload" onClick={() => goTab("forms")} title={r.title} sub={r.due ? `Due ${dateText(r.due)}` : undefined} right={quietChip(r.status === "open" ? "Open" : r.status === "closed" ? "Closed" : "Draft")} />),
    ];
    views.push({ group: "Forms", count: rows.length, open: { label: "Open all", go: () => goTab("forms") }, add: () => goTab("forms"), rows });
    views.push({
      group: "To-do lists", count: it.todoLists.length, open: { label: "Open all", go: () => navigate("/work/lists") }, add: () => navigate("/work/lists"),
      rows: it.todoLists.map((l) => <ItemRow key={l.id} icon="check" to={`/work/lists?list=${l.id}`} title={l.name}
        right={<><span className="pjn-bar" aria-hidden><i style={{ width: `${l.total ? Math.round((l.done / l.total) * 100) : 0}%` }} /></span><span className="pjn-faint">{l.done}/{l.total}</span></>} />),
    });
    views.push({
      group: "Canvas", count: it.canvases.length, open: { label: "Open all", go: () => navigate("/creative/canvas") }, add: () => navigate("/creative/canvas"),
      rows: it.canvases.map((c) => <ItemRow key={c.id} icon="creative" to={`/creative/canvas/${c.id}`} title={c.name} right={<span className="pjn-faint">Edited {shortDay(c.updatedAt)}</span>} />),
    });
  }
  {
    const d = page.delivery;
    const line = d.open ? `Open for ${client} until ${shortDay(d.expiresAt!)}.` : d.files.length ? `${plural(d.files.length, "file", "files")} ready. They unlock for ${client} when you unlock them, or when the final invoice is paid.` : `Final files unlock for ${client} when the final invoice is paid.`;
    views.push({
      group: "Delivery", count: 1, open: { label: "Open all", go: () => goTab("delivery") }, add: onAddFiles,
      rows: [<ItemRow key="final" icon={d.open ? "download" : "package"} onClick={() => goTab("delivery")} title="Final delivery" sub={line} right={<button type="button" className="pjn-link" onClick={onAddFiles}>Add files</button>} />],
    });
  }
  // Things linked here from elsewhere go in their kind's group.
  for (const v of views) { const extra = linkedRows(v.group); v.rows.push(...extra); v.count += extra.length; }

  const live = views.filter((v) => v.count > 0);
  const total = live.reduce((t, v) => t + v.count, 0);
  const pick = kind === "All" ? live : live.filter((v) => v.group === kind);
  const newMenu = views.filter((v) => v.add);
  return (
    <section className="pjn-items" aria-label="Linked items">
      <header className="pjn-ihead">
        <h2>Linked items</h2><span className="n">{total}</span><span className="sp" />
        {team && <button type="button" className="btn sm" onClick={() => setPicking(true)}><Icon name="attach" size={14} />Link<span className="pc-only"> an item</span></button>}
        {newMenu.length > 0 && (
          <Menu align="end" label="New" trigger={(p) => <button {...p} type="button" className="btn sm primary"><Icon name="plus" size={14} />New</button>}>
            {newMenu.map((v) => <MenuItem key={v.group} icon={<Icon name={GROUP_ICON[v.group]} size={16} />} onSelect={() => v.add?.()}>{NEW_LABEL[v.group]}</MenuItem>)}
          </Menu>
        )}
      </header>
      <div className="pjn-chips" role="group" aria-label="Kind">
        <button type="button" aria-pressed={kind === "All"} onClick={() => setKind("All")}>All <span>{total}</span></button>
        {live.map((v) => <button key={v.group} type="button" aria-pressed={kind === v.group} onClick={() => setKind(v.group)}>{v.group} <span>{v.count}</span></button>)}
      </div>
      {team && items === undefined && <p className="pjn-faint pjn-loading">Loading…</p>}
      {pick.map((v) => {
        const shut = closed.has(v.group);
        return (
          <div key={v.group} className={`pjn-group${shut ? " shut" : ""}`}>
            <div className="pjn-ghead">
              <button type="button" className="tg" aria-expanded={!shut} onClick={() => setClosed((s) => { const n = new Set(s); if (shut) n.delete(v.group); else n.add(v.group); return n; })}>
                <Icon name="chevron-down" size={14} /><Icon name={GROUP_ICON[v.group]} size={16} /><b>{v.group}</b><span className="n">{v.count}</span>
              </button>
              <span className="sp" />
              {v.open && <button type="button" className="pjn-link" onClick={v.open.go}>{v.open.label}</button>}
              {v.add && <button type="button" className="icon-btn sm" aria-label={NEW_LABEL[v.group]} title={NEW_LABEL[v.group]} onClick={v.add}><Icon name="plus" size={14} /></button>}
            </div>
            {!shut && <>{v.rows}{v.more}</>}
          </div>
        );
      })}
      {picking && <LinkPicker projectId={page._id} onClose={() => setPicking(false)} show={show} />}
    </section>
  );
}

const NEW_LABEL: Record<Group, string> = {
  Tasks: "New task", Cuts: "Upload a cut", Documents: "New document to sign", Invoices: "New invoice", Shoots: "Plan a shoot", Forms: "Brief or file request",
  "To-do lists": "New to-do list", Canvas: "New canvas", Delivery: "Add final files",
};

// ---------- the page ----------
export function ProjectHome({ page, show, onMove, onDialog, onHome, goTab, onAddFiles, payOn }: {
  page: ProjectPageData; show: (m: string) => void; onMove: (s: Stage) => void; onDialog: (d: "rounds" | "dates" | "next") => void; onHome?: () => void;
  goTab: (t: SubPage) => void; onAddFiles: () => void; payOn: boolean;
}) {
  const { perms, role } = usePerms();
  const editable = perms.projects && role !== "editor"; // the description and notes save with requireAll (not an Editor)
  return (
    <div className="pjn">
      <span className={`pjn-tile t-${STAGE_TONE[page.stage]}`} aria-hidden><Icon name="folder" size={22} /></span>
      <h1 className="pjn-title" title={page.label}>{page.label}</h1>
      <Description page={page} editable={editable} show={show} />
      <HeaderTable page={page} editable={perms.projects} onMove={onMove} onDialog={onDialog} onHome={onHome} goTab={goTab} />
      <div className="pjn-stage"><StageBar stage={page.stage} onPick={perms.projects ? (s) => s !== page.stage && onMove(s) : undefined} /></div>
      <button type="button" className={`pjn-next${page.nextStep ? "" : " empty"}`} onClick={() => onDialog("next")} disabled={!perms.projects}>
        <Icon name="flag" size={16} /><span>{page.nextStep ? <>Next step: {page.nextStep}</> : "Add the next step"}</span>
      </button>
      <Notes page={page} editable={editable} show={show} />
      <ProjectItems page={page} show={show} goTab={goTab} onAddFiles={onAddFiles} payOn={payOn} />
    </div>
  );
}

// ---------- D248 step 9: the Clients page's lines under a project ----------

/** One line per kind for the Clients tree (S9 1253:169341): its count and its newest item, counted as the project page
 *  counts them (Linked items), and the address that opens that kind. Forms show only when there are some. */
export type KindLine = { group: Group; icon: IconName; count: number; latest: string; to: string };
const TREE_ICON: Record<Group, IconName> = { Tasks: "check", Cuts: "review", Documents: "document", Invoices: "invoice", Shoots: "camera", Forms: "questionnaire", "To-do lists": "work", Canvas: "creative", Delivery: "package" };
const STATUS_WORD: Record<string, string> = { completed: "Signed", voided: "Cancelled", paid: "Paid", draft: "Draft", overdue: "Overdue", open: "Open", sent: "Sent", partly_paid: "Partly paid" };
const word = (s: string) => STATUS_WORD[s] ?? (s ? s[0]!.toUpperCase() + s.slice(1).replace(/_/g, " ") : s);
export function kindLines(page: ProjectPageData, it: Items | null | undefined, linked: Linked[] | undefined, opts: { tasks: boolean; payOn: boolean; today: string }): KindLine[] {
  const at = (q: string) => `/projects/${page._id}?${q}`;
  const out: KindLine[] = [];
  const push = (group: Group, count: number, latest: string | null, to: string) => {
    const extra = (linked ?? []).filter((l) => l.group === group);
    const n = count + extra.length;
    if (n > 0 || group === "Delivery") out.push({ group, icon: TREE_ICON[group], count: n, latest: latest ?? extra[0]?.title ?? "", to });
  };
  if (opts.tasks && it) { const t = it.tasks.rows[0]; push("Tasks", it.tasks.rows.length, t ? `${t.title}${t.due ? ` · ${dateText(t.due)}` : t.deadline ? ` · Deadline ${dateText(t.deadline)}` : ""}` : null, at("tab=tasks")); }
  { const v = page.videos[0]; push("Cuts", page.videos.length, v ? [v.title, v.final ? `Final v${v.final.version}` : v.latest ? `v${v.latest.number}` : "No versions yet", v.round?.label].filter(Boolean).join(" · ") : null, at("tab=cuts")); }
  {
    const d = page.documents[0];
    const others = [...(it?.creativeDocs ?? []).map((x) => x.title), ...(it?.proposals ?? []).map((x) => x.title), ...(it?.quotes ?? []).map((x) => x.title), ...(it?.estimates ?? []).map((x) => x.title)];
    push("Documents", page.documents.length + others.length, d ? `${d.label} · ${d.title} · ${word(d.status)}` : others[0] ?? null, at("tab=documents"));
  }
  if (it?.invoices) { const i = it.invoices[it.invoices.length - 1]; push("Invoices", it.invoices.length, i ? [i.title, i.totalCents !== null ? money(i.totalCents) : null, word(i.status)].filter(Boolean).join(" · ") : null, opts.payOn ? at("tab=invoices") : `/projects/${page._id}`); }
  if (it?.shoots) {
    const s = [...it.shoots].sort((a, b) => b.date.localeCompare(a.date))[0];
    push("Shoots", it.shoots.length + (it.shotLists?.length ?? 0), s ? `Shoot day · ${dateText(s.date)} · ${s.status === "cancelled" ? "Cancelled" : s.date < opts.today ? "Done" : "Scheduled"}` : it.shotLists?.[0]?.title ?? null, at("tab=shoots"));
  }
  if (it) {
    const f = it.forms.fileRequests[0];
    push("Forms", it.forms.briefs.length + it.forms.fileRequests.length, it.forms.briefs.length ? "Kickoff brief" : f ? f.title : null, at("tab=forms"));
    const l = it.todoLists[0];
    push("To-do lists", it.todoLists.length, l ? `${l.name} · ${l.done}/${l.total}` : null, at("kind=todo"));
    const c = [...it.canvases].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    push("Canvas", it.canvases.length, c ? `${c.name} · Edited ${shortDay(c.updatedAt)}` : null, at("kind=canvas"));
  }
  push("Delivery", 1, page.delivery.open ? "Final delivery · open" : "Final delivery", at("tab=delivery"));
  return out;
}
