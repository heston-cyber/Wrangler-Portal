// 5m Work (D197–D200; Design Log "Handoff ready: Work" rounds 1 and 2): My tasks, All tasks (Table · List · Board by
// status · Board by project stage · Calendar), a task open in the side panel, To-do lists, Templates (and Use a template
// on a project), Import from Todoist, the project page's Tasks tab, and the client's and a vendor's tasks with Done.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate } from "../../lib/router";
import { Menu, MenuItem, MenuSub, Modal, useConfirm, useToast } from "../../ui/kit";
import { Button, Card, DialogHeader, EmptyState, ListRow, PageHeader, SectionHead, SkeletonRows, TextField } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { errLine, type ItemSpec } from "../../ui/hold";
import { DragScope, Holdable, dropZone, reorder, type DropAt } from "../../ui/holdDrag";
import { usePerms } from "../../lib/teamAccess";
import { assignedOnly, type TeamRole } from "../../../convex/lib/perms";
import { AttachDialog } from "../projects/Homes";
import { usePicturesWindow } from "../pictures/shared";
import { HomeSelect, homeLink } from "../creative/parts";

import type { Priority } from "../../../convex/lib/tasks";
import { AddRow, MenuMonth, TaskLine, TaskPanel, TaskTabs, Tick as RoundTick, dayLabel, useTaskMenu } from "./Tasks";
import { DateInput } from "../../ui/pickers";
export { AllTasks, MyTasks, TaskPanel } from "./Tasks";

type Prio = Priority;
const dayText = (d: string, today?: string) => {
  if (today && d === today) return "Today";
  const dt = new Date(`${d}T12:00:00Z`);
  return dt.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "numeric", day: "numeric" });
};
const plusDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
// D248: these pages live in Manager (To-do lists · Tasks · Projects)
const crumbs = (here: string) => <TopBar><span>Manager</span><Sep /><a {...linkProps("/work")}>Tasks</a><Sep /><span className="here">{here}</span></TopBar>;


// ---------- To-do lists (1092-40433) ----------

export function TodoLists() {
  const lists = useQuery(api.work.lists);
  const createL = useMutation(api.work.createList);
  const save = useMutation(api.work.saveList);
  const dup = useMutation(api.work.duplicateList);
  const removeL = useMutation(api.work.removeList);
  const toTask = useMutation(api.work.itemToTask);
  const moveItem = useMutation(api.work.moveItem);
  const [toast, show] = useToast();
  const [ask, confirmNode] = useConfirm();
  const [openId, setOpenId] = useState<string | null>(() => new URLSearchParams(location.search).get("list"));
  // M7 (Mac parity for C-050): smart-list tiles above My Lists, as on the iPhone. A tile opens its items from every list.
  const mine = useQuery(api.lists.mine);
  const [smart, setSmart] = useState<Smart | null>(() => { const k = new URLSearchParams(location.search).get("smart"); return SMART_TILES.some((t) => t.kind === k) ? (k as Smart) : null; });
  const pickList = (id: string | null) => { setSmart(null); setOpenId(id); };
  const [making, setMaking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [text, setText] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(true);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const sorted = [...(lists ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const open = sorted.find((l) => l._id === openId) ?? sorted[0];
  const pictures = usePicturesWindow(open ? { kind: "todoList", id: open._id, where: open.name, show } : null); // C-153
  type Item = { id: string; text: string; done: boolean; due?: string };
  const setItems = (items: Item[]) => open && void save({ listId: open._id, items }).catch((e) => show(errLine(e)));
  const patch = (id: string, p: Partial<Item>) => open && setItems(open.items.map((x: Item) => (x.id === id ? { ...x, ...p } : x)).map(({ due, ...x }) => (due ? { ...x, due } : x)));
  const convert = (i: Item) => open && void toTask({ listId: open._id, itemId: i.id }).then(() => show("It's a task now, in All tasks."), (e) => show(errLine(e)));
  // Dec 15 (Heston): hold an item to move it (up and down, into Done, or onto another list's name) or for its options;
  // hold a list's name for the list's options.
  const P = usePerms();
  const canMove = !P.loading && P.perms.projects && !(P.team && assignedOnly(P.role as TeamRole));
  const moveTo = (i: Item, to: string) => { const l = sorted.find((x) => x._id === to); if (open && l) void moveItem({ listId: open._id, itemId: i.id, toListId: l._id }).then(() => show(`Moved to ${l.name}.`), (e) => show(errLine(e))); };
  const itemSpec = (i: Item): ItemSpec => ({ id: i.id, title: i.text, actions: [
    { key: "edit", label: "Edit", icon: <Icon name="edit" size={16} />, run: (v) => { const t = (v?.text ?? "").trim(); if (t) patch(i.id, { text: t.slice(0, 300) }); },
      form: { title: () => "Edit the item", yes: () => "Save", fields: [{ key: "text", label: "Item", value: i.text }] } },
    { key: "done", label: i.done ? "Not done" : "Done", icon: <Icon name="check" size={16} />, run: () => patch(i.id, { done: !i.done }) },
    ...(!i.done ? [{ key: "task", label: "Convert to task", icon: <Icon name="flag" size={16} />, run: () => convert(i) }] : []),
    ...(sorted.length > 1 ? [{ key: "move", label: "Move to another list", icon: <Icon name="layers" size={16} />, run: (v?: Record<string, string>) => { if (v?.list) moveTo(i, v.list); },
      form: { title: () => "Move to…", yes: () => "Move", fields: [{ key: "list", label: "List", type: "choice" as const, options: sorted.filter((l) => l._id !== open?._id).map((l) => ({ value: l._id, label: l.name })) }] } }] : []),
    { key: "date", label: i.due ? "Change the date" : "Add a date", icon: <Icon name="calendar" size={16} />, run: (v) => patch(i.id, { due: v?.due || undefined }),
      form: { title: () => "Date", yes: () => "Save", fields: [{ key: "due", label: "Date", type: "date" as const, optional: true, value: i.due ?? "" }] } },
    { key: "dup", label: "Duplicate", icon: <Icon name="document" size={16} />, run: () => { if (!open) return; const at = open.items.findIndex((x: Item) => x.id === i.id); setItems([...open.items.slice(0, at + 1), { ...i, id: uid(), done: false }, ...open.items.slice(at + 1)]); } },
    { key: "delete", label: "Delete", danger: true, icon: <Icon name="close" size={16} />, run: () => open && setItems(open.items.filter((x: Item) => x.id !== i.id)) },
  ] });
  const listSpec = (l: { _id: string; name: string; home?: unknown }): ItemSpec => ({ id: l._id, title: l.name, actions: [
    { key: "rename", label: "Rename", icon: <Icon name="edit" size={16} />, run: () => { setOpenId(l._id); setRenaming(l.name); } },
    { key: "link", label: l.home ? "Move to…" : "Link to a project or client", icon: <Icon name="attach" size={16} />, run: () => { setOpenId(l._id); setMoving(true); } },
    { key: "dup", label: "Duplicate", icon: <Icon name="document" size={16} />, run: () => void dup({ listId: l._id }).then((id) => setOpenId(id), (e) => show(errLine(e))) },
    { key: "delete", label: "Delete", danger: true, icon: <Icon name="close" size={16} />, confirm: { title: `Delete ${l.name}?`, yes: "Delete" }, run: () => removeL({ listId: l._id }).then(() => setOpenId(null)) },
  ] });
  const dropItem = (id: string, at: DropAt) => {
    if (!open) return;
    const i = open.items.find((x: Item) => x.id === id);
    if (!i) return;
    if (at.zone.startsWith("list:")) { moveTo(i, at.zone.slice(5)); return; }
    const done = at.zone === "done";
    const ids = reorder(open.items.map((x: Item) => x.id), id, at.before);
    const byId = new Map(open.items.map((x: Item) => [x.id, x]));
    setItems(ids.map((x) => (x === id ? { ...i, done } : byId.get(x)!)).map(({ due, ...x }) => (due ? { ...x, due } : x)));
  };
  const row = (i: Item) => (
    <Holdable key={i.id} id={i.id} spec={itemSpec(i)} drag={canMove} className={`td-item${i.done ? " done" : ""}`}>
      <RoundTick done={i.done} label={i.text} onToggle={() => patch(i.id, { done: !i.done })} />
      <span className="t">{i.text}{i.due && <span className={`due${!i.done && i.due < today ? " late" : i.due === today ? " today" : ""}`}><Icon name="calendar" size={14} />{dayLabel(i.due, today)}</span>}</span>
      {!i.done && <button type="button" className="td-conv" onClick={() => convert(i)}>Convert to task</button>}
      <Menu label="Item options" align="end" trigger={(p) => <button type="button" className="td-more" aria-label={`Options: ${i.text}`} {...p}><Icon name="more" size={16} /></button>}>
        <MenuItem icon={<Icon name="flag" size={16} />} onSelect={() => convert(i)}>Convert to task</MenuItem>
        {sorted.length > 1 && <MenuSub icon={<Icon name="layers" size={16} />} label="Move to another list">{sorted.filter((l) => l._id !== open!._id).map((l) => <MenuItem key={l._id} onSelect={() => void moveItem({ listId: open!._id, itemId: i.id, toListId: l._id }).then(() => show(`Moved to ${l.name}.`), (e) => show(errLine(e)))}>{l.name}</MenuItem>)}</MenuSub>}
        <MenuSub icon={<Icon name="calendar" size={16} />} label={i.due ? "Change the date" : "Add a date"}>
          <MenuItem onSelect={() => patch(i.id, { due: today })}>Today</MenuItem>
          <MenuItem onSelect={() => patch(i.id, { due: plusDays(today, 1) })}>Tomorrow</MenuItem>
          <MenuItem onSelect={() => patch(i.id, { due: plusDays(today, 7) })}>In a week</MenuItem>
          {i.due && <MenuItem onSelect={() => patch(i.id, { due: undefined })}>No date</MenuItem>}
          <hr className="sep" />
          <MenuMonth value={i.due ?? null} onPick={(d) => patch(i.id, { due: d })} />
        </MenuSub>
        <MenuItem icon={<Icon name="document" size={16} />} onSelect={() => { const at = open!.items.findIndex((x: Item) => x.id === i.id); setItems([...open!.items.slice(0, at + 1), { ...i, id: uid(), done: false }, ...open!.items.slice(at + 1)]); }}>Duplicate</MenuItem>
        <hr className="sep" />
        <MenuItem danger icon={<Icon name="close" size={16} />} onSelect={() => setItems(open!.items.filter((x: Item) => x.id !== i.id))}>Delete</MenuItem>
      </Menu>
    </Holdable>
  );
  return (
    <>
      <TopBar><span>Manager</span><Sep /><span className="here">To-do lists</span></TopBar>
      <div className="wp-page td-page">
        <PageHeader eyebrow="Manager" title="To-do lists" sub="Quick punch lists. Tick things off, or turn one into a task." actions={<Button variant="primary" icon="plus" onClick={() => setMaking(true)}>New list</Button>} />
        <div className="td-smart" role="group" aria-label="Smart lists">
          {SMART_TILES.map((t) => (
            <button key={t.kind} type="button" className={`td-tile k-${t.kind}${smart === t.kind ? " on" : ""}`} aria-pressed={smart === t.kind} onClick={() => setSmart(smart === t.kind ? null : t.kind)}>
              <span className="ic"><Icon name={t.icon} size={16} /></span><b className="n">{mine ? mine.smart[t.kind] : "–"}</b><span className="lb">{t.label}</span>
            </button>
          ))}
        </div>
        {lists === undefined ? <Card label="Loading"><SkeletonRows n={3} /></Card> : lists.length === 0 ? <div className="wp-tablecard glass"><EmptyState icon="check-circle" title="No lists yet." actions={<Button variant="primary" onClick={() => setMaking(true)}>New list</Button>} /></div> : (
          <DragScope group="todo" onDrop={dropItem}>
          <div className="td-two">
            <nav className="td-lists" aria-label="Lists">
              <span className="td-cap">My Lists</span>
              {sorted.map((l) => <Holdable as="button" key={l._id} id={`list-${l._id}`} spec={listSpec(l)} drag={false} {...(open?._id !== l._id ? dropZone("todo", `list:${l._id}`) : {})} type="button" className={`td-list${!smart && open?._id === l._id ? " on" : ""}`} aria-current={!smart && open?._id === l._id ? "true" : undefined} onClick={() => pickList(l._id)}><Icon name="check" size={14} /><span className="nm">{l.name}</span><span className="n">{l.items.filter((i) => !i.done).length}</span></Holdable>)}
              <button type="button" className="td-list new" onClick={() => setMaking(true)}><Icon name="plus" size={14} /><span className="nm">New list</span></button>
            </nav>
            {smart ? <SmartView kind={smart} onOpenList={pickList} show={show} /> : open && <section className="td-open" aria-label={open.name}>
              <header className="td-head">
                <h2>{open.name}</h2><span className="sp" />
                {open.home ? <a className="td-home" {...linkProps(homeLink(open.home))}><Icon name={open.home.type === "shoot" ? "camera" : open.home.type === "client" ? "building" : open.home.type === "lead" ? "funnel" : "folder"} size={14} /><span>{open.home.name}</span></a> : null}
                <Menu label="List options" align="end" trigger={(p) => <button type="button" className="td-more on" aria-label="List options" {...p}><Icon name="more" size={20} /></button>}>
                  <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setRenaming(open.name)}>Rename</MenuItem>
                  <MenuItem icon={<Icon name="attach" size={16} />} onSelect={() => setMoving(true)}>{open.home ? "Move to…" : "Link to a project or client"}</MenuItem>
                  {pictures.has && <MenuItem icon={<Icon name="image" size={16} />} onSelect={pictures.open}>Pictures</MenuItem>}
                  <MenuItem icon={<Icon name="document" size={16} />} onSelect={() => void dup({ listId: open._id }).then((id) => setOpenId(id), (e) => show(errLine(e)))}>Duplicate</MenuItem>
                  <MenuItem icon={<Icon name="check" size={16} />} disabled={!open.items.some((i) => i.done)} onSelect={() => setItems(open.items.filter((i) => !i.done))}>Clear done</MenuItem>
                  <hr className="sep" />
                  <MenuItem danger icon={<Icon name="close" size={16} />} onSelect={async () => { if (await ask({ title: `Delete ${open.name}?`, yes: "Delete", danger: true })) void removeL({ listId: open._id }).then(() => setOpenId(null), (e) => show(errLine(e))); }}>Delete</MenuItem>
                </Menu>
              </header>
              {open.home && <p className="td-sub">Also shows on {open.home.name}.</p>}
              <div className="td-items" {...dropZone("todo", "open", { line: true })}>
                {open.items.filter((i) => !i.done).map(row)}
                <form className="mg-addrow" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { setItems([...open.items, { id: uid(), text: text.trim(), done: false }]); setText(""); } }}><Icon name="plus" size={14} /><input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add item, press Enter for the next" aria-label="Add an item" maxLength={300} /></form>
              </div>
              {open.items.some((i) => i.done) && <div {...dropZone("todo", "done", { line: showDone })}>
                <button type="button" className="td-donehead" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}><Icon name={showDone ? "chevron-down" : "chevron-right"} size={14} /><b>Done</b><span className="n">{open.items.filter((i) => i.done).length}</span></button>
                {showDone && <div className="td-items">{open.items.filter((i) => i.done).map(row)}</div>}
              </div>}
            </section>}
          </div>
          </DragScope>
        )}
      </div>
      {making && <NewList onClose={() => setMaking(false)} onMade={(id) => { setMaking(false); pickList(id); }} create={createL} show={show} />}
      {renaming !== null && open && <Modal onClose={() => setRenaming(null)} label="Rename" width={440}><form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void save({ listId: open._id, name: renaming }).then(() => setRenaming(null), (er) => show(errLine(er))); }}>
        <DialogHeader title="Rename the list" onClose={() => setRenaming(null)} /><TextField label="Name" value={renaming} onChange={(e) => setRenaming(e.target.value)} autoFocus />
        <div className="dfoot"><button type="button" className="btn ghost" onClick={() => setRenaming(null)}>Cancel</button><Button variant="primary" type="submit" disabled={!renaming.trim()}>Save</Button></div></form></Modal>}
      {pictures.node}
      {moving && open && <AttachDialog kind="todoList" id={open._id} name={open.name} hasHome={!!open.home} onClose={() => setMoving(false)} show={show} />}
      {confirmNode}{toast}
    </>
  );
}
type Smart = "today" | "scheduled" | "all" | "flagged" | "urgent" | "completed";
/** The smart tiles (C-050), in the iPhone's order, icons and names. */
export const SMART_TILES: Array<{ kind: Smart; label: string; icon: IconName }> = [
  { kind: "today", label: "Today", icon: "calendar" }, { kind: "scheduled", label: "Scheduled", icon: "clock" },
  { kind: "all", label: "All", icon: "inbox" }, { kind: "flagged", label: "Flagged", icon: "flag" },
  { kind: "urgent", label: "Urgent", icon: "alert" }, { kind: "completed", label: "Completed", icon: "check" },
];
/** A smart list's items, gathered from every list; tick one off where it lives, or open its list. */
function SmartView({ kind, onOpenList, show }: { kind: Smart; onOpenList: (id: string) => void; show: (t: string) => void }) {
  const items = useQuery(api.lists.smart, { kind });
  const complete = useMutation(api.lists.completeItem);
  const tile = SMART_TILES.find((t) => t.kind === kind)!;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  return (
    <section className="td-open" aria-label={tile.label}>
      <header className="td-head"><h2>{tile.label}</h2><span className="sp" /></header>
      {items === undefined ? <SkeletonRows n={3} /> : items.length === 0 ? <EmptyState icon="check-circle" title={kind === "completed" ? "Nothing completed yet." : "Nothing here."} /> : (
        <div className="td-items">
          {items.map((i) => (
            <div key={`${i.listId}:${i.id}`} className={`td-item${i.done ? " done" : ""}`}>
              <RoundTick done={i.done} label={i.text} onToggle={() => void complete({ listId: i.listId!, itemId: i.id, done: !i.done }).catch((e) => show(errLine(e)))} />
              <span className="t">{i.text}{i.due && <span className={`due${!i.done && i.due < today ? " late" : i.due === today ? " today" : ""}`}><Icon name="calendar" size={14} />{dayLabel(i.due, today)}{i.time ? ` · ${i.time}` : ""}</span>}
                {i.flagged && <Icon name="flag" size={14} />}{i.urgent && <Icon name="alert" size={14} />}</span>
              <button type="button" className="td-conv on" onClick={() => onOpenList(i.listId!)}>{i.listName}</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
function NewList({ onClose, onMade, create, show }: { onClose: () => void; onMade: (id: string) => void; create: ReturnType<typeof useMutation<typeof api.work.createList>>; show: (t: string) => void }) {
  const [name, setName] = useState(""), [home, setHome] = useState<{ type: "client" | "project" | "shoot" | "lead"; id: string } | null>(null);
  return (
    <Modal onClose={onClose} label="New list" width={480}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void create({ name, home }).then(onMade, (er) => show(errLine(er))); }}>
        <DialogHeader title="New to-do list" onClose={onClose} />
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Shoot day packing" autoFocus />
        <HomeSelect kind="todoList" value={home} onChange={setHome} />
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit">Make it</Button></div>
      </form>
    </Modal>
  );
}

// ---------- Templates (1093-40299) and Use a template (1093-40898) ----------

type TplItem = { id: string; title: string; from: "shoot" | "delivery"; days: number; role: string; audience: "team" | "client" | "vendor"; priority: Prio };
const SECTIONS: Array<{ k: string; label: string; test: (i: TplItem) => boolean }> = [
  { k: "before", label: "Before the shoot", test: (i) => i.from === "shoot" && i.days < 0 },
  { k: "day", label: "Shoot day", test: (i) => i.from === "shoot" && i.days >= 0 },
  { k: "after", label: "After the shoot", test: (i) => i.from === "delivery" },
];
const whenText = (i: TplItem) => (i.days === 0 ? `On the ${i.from} day` : `${Math.abs(i.days)} day${Math.abs(i.days) === 1 ? "" : "s"} ${i.days < 0 ? "before" : "after"} the ${i.from} day`);

export function Templates() {
  const list = useQuery(api.work.templates);
  const save = useMutation(api.work.saveTemplate);
  const removeT = useMutation(api.work.removeTemplate);
  const [toast, show] = useToast();
  const [edit, setEdit] = useState<{ _id?: string; name: string; items: TplItem[] } | null>(null);
  const [using, setUsing] = useState<string | null>(null);
  return (
    <>
      {crumbs("Templates")}
      <div className="wp-page">
        <PageHeader eyebrow="Manager" title="Templates" sub="“When” counts from the project’s shoot day or delivery day. “Who” is a role; you pick the person when you use the template." actions={<Button variant="primary" icon="plus" onClick={() => setEdit({ name: "", items: [] })}>New template</Button>} />
        <TaskTabs here="Templates" />
        {edit ? <TemplateEditor tpl={edit} onCancel={() => setEdit(null)} onSave={async (t) => { try { await save({ ...(t._id ? { templateId: t._id } : {}), name: t.name, items: t.items }); setEdit(null); show("Template saved."); } catch (e) { show(errLine(e)); } }} />
          : list === undefined ? <Card label="Loading"><SkeletonRows n={3} /></Card> : list.length === 0 ? <div className="wp-tablecard glass"><EmptyState icon="template" title="No templates yet." body="A template is a kind of job's usual tasks, dated from the shoot or delivery day." actions={<Button variant="primary" onClick={() => setEdit({ name: "", items: [] })}>New template</Button>} /></div>
          : <div className="wp-tablecard glass">{list.map((t) => <ListRow key={t._id} lead={{ icon: "template" }} title={t.name} meta={`${t.items.length} task${t.items.length === 1 ? "" : "s"} · ${[...new Set(t.items.map((i) => i.role))].join(", ") || "no roles"}`}
            action={<span className="wk-acts"><Button size="sm" onClick={() => setUsing(t._id)}>Use on a project</Button><Button size="sm" variant="ghost" onClick={() => setEdit({ _id: t._id, name: t.name, items: t.items as TplItem[] })}>Edit</Button><Button size="sm" variant="ghost" onClick={() => void removeT({ templateId: t._id })}>Delete</Button></span>} />)}</div>}
      </div>
      {using && list && <UseTemplate tpl={list.find((t) => t._id === using)!} onClose={() => setUsing(null)} show={show} />}
      {toast}
    </>
  );
}

function TemplateEditor({ tpl, onCancel, onSave }: { tpl: { _id?: string; name: string; items: TplItem[] }; onCancel: () => void; onSave: (t: { _id?: string; name: string; items: TplItem[] }) => void }) {
  const [name, setName] = useState(tpl.name);
  const [items, setItems] = useState<TplItem[]>(tpl.items);
  const up = (id: string, p: Partial<TplItem>) => setItems(items.map((i) => (i.id === id ? { ...i, ...p } : i)));
  const addIn = (k: string) => setItems([...items, { id: uid(), title: "", from: k === "after" ? "delivery" : "shoot", days: k === "before" ? -7 : k === "after" ? 0 : 0, role: "Owner", audience: "team", priority: "none" }]);
  return (
    <Card label="Template">
      <div className="cr-pad wk-tpl">
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Social package" />
        {SECTIONS.map((s) => (
          <div key={s.k} className="wk-sec"><span className="wp-field-label">{s.label}</span>
            {items.filter(s.test).map((i) => (
              <div key={i.id} className="wk-tplrow">
                <input className="input" value={i.title} onChange={(e) => up(i.id, { title: e.target.value })} placeholder="Task" aria-label="Task" />
                <span className="wk-when"><input className="input sm" type="number" value={Math.abs(i.days)} onChange={(e) => up(i.id, { days: (i.days < 0 || s.k === "before" ? -1 : 1) * Math.abs(Number(e.target.value) || 0) })} aria-label="Days" />
                  <select className="input sm" value={`${i.days < 0 ? "before" : "after"}:${i.from}`} onChange={(e) => { const [ba, from] = e.target.value.split(":"); up(i.id, { from: from as "shoot", days: (ba === "before" ? -1 : 1) * Math.abs(i.days) }); }} aria-label="When">
                    <option value="before:shoot">days before the shoot</option><option value="after:shoot">days after the shoot</option><option value="before:delivery">days before delivery</option><option value="after:delivery">days after delivery</option>
                  </select></span>
                <input className="input sm" value={i.role} onChange={(e) => up(i.id, { role: e.target.value })} placeholder="Role" aria-label="Who (a role)" list="wk-roles" />
                <select className="input sm" value={i.audience} onChange={(e) => up(i.id, { audience: e.target.value as "team" })} aria-label="Who sees it"><option value="team">Only the team</option><option value="client">For the client</option><option value="vendor">For a vendor</option></select>
                <button className="icon-btn sm" aria-label="Remove" onClick={() => setItems(items.filter((x) => x.id !== i.id))}><Icon name="close" size={14} /></button>
              </div>
            ))}
            <button type="button" className="rt-add" onClick={() => addIn(s.k)}><Icon name="plus" size={14} />Add a task</button>
          </div>
        ))}
        <datalist id="wk-roles"><option value="Owner" /><option value="Producer" /><option value="Editor" /><option value="Client" /><option value="Shooter" /></datalist>
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onCancel}>Cancel</button><Button variant="primary" disabled={!name.trim()} onClick={() => onSave({ _id: tpl._id, name, items: items.filter((i) => i.title.trim()).map((i) => (SECTIONS[2].test(i) || i.from === "delivery" ? i : i)) })}>Save template</Button></div>
      </div>
    </Card>
  );
}

function UseTemplate({ tpl, onClose, show, projectId: fixed }: { tpl: { _id: string; name: string; items: TplItem[] }; onClose: () => void; show: (t: string) => void; projectId?: string }) {
  const board = useQuery(api.homes.projectsBoard);
  const [projectId, setProjectId] = useState(fixed ?? "");
  const people = useQuery(api.work.people, projectId ? { projectId } : {});
  const use = useMutation(api.work.useTemplate);
  const [shootDay, setShootDay] = useState(""), [deliveryDay, setDeliveryDay] = useState("");
  const roles = [...new Set(tpl.items.map((i) => i.role))];
  const [pick, setPick] = useState<Record<string, string>>({});
  const p = board?.projects.find((x) => x._id === projectId);
  useEffect(() => { if (p?.next && !shootDay) setShootDay(p.next); }, [p]); // eslint-disable-line react-hooks/exhaustive-deps
  const vendorRoles = new Set(tpl.items.filter((i) => i.audience === "vendor").map((i) => i.role));
  const dates = tpl.items.map((i) => { const base = i.from === "shoot" ? shootDay : deliveryDay; return base ? plusDays(base, i.days) : null; }).filter(Boolean).sort() as string[];
  const toClient = tpl.items.filter((i) => i.audience === "client").length, toVendor = tpl.items.filter((i) => i.audience === "vendor" && pick[i.role]).length;
  const count = tpl.items.filter((i) => i.audience !== "vendor" || pick[i.role]).length;
  const go = async () => {
    try {
      const r = await use({ templateId: tpl._id as Id<"taskTemplates">, projectId: projectId as Id<"projects">, ...(shootDay ? { shootDay } : {}), ...(deliveryDay ? { deliveryDay } : {}),
        roles: roles.map((role) => { const v = pick[role]; if (!v) return { role }; if (vendorRoles.has(role)) { const x = people?.vendors.find((y) => y._id === v); return { role, vendorId: v as Id<"vendors">, ...(x ? { email: x.email, name: x.name } : {}) }; } const t = people?.team.find((y) => y.email === v); return { role, email: v, ...(t ? { name: t.name } : {}) }; }) });
      show(`Added ${r.added} tasks.`); onClose();
    } catch (e) { show(errLine(e)); }
  };
  return (
    <Modal onClose={onClose} label="Use a template" width={560}>
      <div className="crm-dialog">
        <DialogHeader eyebrow={tpl.name} title="Use this template on a project" onClose={onClose} />
        {!fixed && <label className="wp-field"><span className="wp-field-label">Project</span><select className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">Pick a project</option>{(board?.projects ?? []).map((x) => <option key={x._id} value={x._id}>{x.label}{x.client ? ` · ${x.client}` : ""}</option>)}</select></label>}
        <div className="cv-two"><label className="wp-field"><span className="wp-field-label">Shoot day</span><DateInput className="input" value={shootDay} onChange={(e) => setShootDay(e.target.value)} /></label><label className="wp-field"><span className="wp-field-label">Delivery day</span><DateInput className="input" value={deliveryDay} onChange={(e) => setDeliveryDay(e.target.value)} /></label></div>
        {roles.map((role) => (
          <label key={role} className="wp-field"><span className="wp-field-label">{role}</span>
            <select className="input" value={pick[role] ?? ""} onChange={(e) => setPick({ ...pick, [role]: e.target.value })}>
              <option value="">{vendorRoles.has(role) ? "Pick a vendor (or leave their tasks out)" : "No one yet"}</option>
              {vendorRoles.has(role) ? (people?.vendors ?? []).map((v) => <option key={v._id} value={v._id}>{v.name}{v.booked ? " (booked)" : ""}</option>) : (people?.team ?? []).map((t) => <option key={t.email} value={t.email}>{t.name}</option>)}
            </select></label>
        ))}
        <p className="secondary">{count} task{count === 1 ? "" : "s"} will be added{p ? ` to ${p.label}` : ""}{dates.length ? `, from ${dayText(dates[0])} to ${dayText(dates[dates.length - 1])}` : ""}.{toClient ? ` ${toClient} go${toClient === 1 ? "es" : ""} to the client’s portal.` : ""}{toVendor ? ` ${toVendor} to the vendor’s.` : ""}</p>
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" disabled={!projectId || !count} onClick={() => void go()}>Add {count} task{count === 1 ? "" : "s"}</Button></div>
      </div>
    </Modal>
  );
}

// ---------- the project page's Tasks tab (1094-40815) ----------

export function ProjectTasks({ projectId, show }: { projectId: string; show: (t: string) => void }) {
  const ts = useQuery(api.work.forProject, { projectId });
  const done = useMutation(api.work.done);
  const create = useMutation(api.work.create);
  const tpls = useQuery(api.work.templates);
  const [open, setOpen] = useState<string | null>(null);
  const [using, setUsing] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const placeM = useMutation(api.work.place);
  const toggle = (t: { _id: string; status: string }) => void done({ taskId: t._id, done: t.status !== "done" }).catch((e) => show(errLine(e)));
  const menu = useTaskMenu({ show, onOpen: setOpen, onToggle: toggle });
  if (ts === undefined || ts === null) return <Card label="Loading"><SkeletonRows n={3} /></Card>;
  const openTs = ts.filter((t) => t.status !== "done"), doneTs = ts.filter((t) => t.status === "done");
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  return (
    <>
      <Card label="Tasks" head={<SectionHead label="Tasks" count={openTs.length} action={<span className="wk-acts">{tpls && tpls.length > 0 && <select className="input sm" value="" onChange={(e) => setUsing(e.target.value)} aria-label="Use a template"><option value="">Use a template…</option>{tpls.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select>}<Button size="sm" variant="ghost" onClick={() => navigate("/work/all")}>Open in All tasks</Button></span>} />}>
        <p className="secondary wp-small cr-pad">These are the project’s tasks from Work. Add one here and it’s attached to this project.</p>
        <DragScope group="ptasks" onDrop={(id, at) => void placeM({ taskId: id, before: at.before }).catch((e) => show(errLine(e)))}>
          <div className="mg-rows" {...dropZone("ptasks", "open", { line: true })}>{openTs.map((t) => <TaskLine key={t._id} t={t} today={today} slim onOpen={setOpen} onToggle={() => void done({ taskId: t._id, done: true }).catch((e) => show(errLine(e)))} hold={{ spec: menu.spec(t), drag: menu.canMove }} />)}</div>
        </DragScope>
        <div className="cr-pad"><AddRow onAdd={(title) => void create({ title, home: { type: "project", id: projectId } }).catch((e) => show(errLine(e)))} /></div>
        {doneTs.length > 0 && <button type="button" className="rt-add" onClick={() => setShowDone(!showDone)}><Icon name={showDone ? "chevron-down" : "chevron-right"} size={14} />{doneTs.length} done</button>}
        {showDone && <div className="mg-rows">{doneTs.map((t) => <TaskLine key={t._id} t={t} today={today} slim onOpen={setOpen} onToggle={() => void done({ taskId: t._id, done: false }).catch((e) => show(errLine(e)))} hold={{ spec: menu.spec(t), drag: false }} />)}</div>}
      </Card>
      {menu.node}
      {open && <TaskPanel taskId={open} onClose={() => setOpen(null)} show={show} />}
      {using && tpls && <UseTemplate tpl={tpls.find((t) => t._id === using) as unknown as { _id: string; name: string; items: TplItem[] }} projectId={projectId} onClose={() => setUsing(null)} show={show} />}
    </>
  );
}

