// How everything connects (Nov 16, D204–D206; Design Log "Handoff ready: How everything connects", frames 6c / …):
// Projects by client with "On their own" (1059-28911), Not attached (1060-29490), the Attach / Move picker
// (1062-30133, phone 1067-32311) and a project's Move confirmation (1062-30421). Every move goes through convex/homes.ts.
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button, Card, DialogHeader, EmptyState, PageHeader, SkeletonRows, TextArea, TextField } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { Menu, MenuGroup, MenuItem, Modal, useToast } from "../../ui/kit";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate } from "../../lib/router";
import { errLine, type ItemSpec } from "../../ui/hold";
import { DragScope, Holdable, dropZone, useActToast, type DropAt } from "../../ui/holdDrag";
import { assignedOnly, type TeamRole } from "../../../convex/lib/perms";
import { usePerms } from "../../lib/teamAccess";
import { useColumns, type Col } from "../../ui/columns";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- the kinds (labels, icons, where each opens) ----------

export type HomeKind = "shoot" | "shotList" | "quote" | "estimate" | "proposal" | "invoice" | "subscription" | "briefing" | "lead" | "brief" | "fileRequest" | "creativeDoc" | "canvas" | "kit" | "task" | "todoList";
export const KIND: Record<HomeKind, { one: string; many: string; icon: IconName; open?: (id: string) => string }> = {
  shoot: { one: "shoot day", many: "Shoot days", icon: "clapper", open: (id) => `/production/shoots/${id}` },
  shotList: { one: "shot list", many: "Shot lists", icon: "shot-list", open: (id) => `/production/shot-lists/${id}` },
  quote: { one: "quote", many: "Quotes", icon: "quote", open: (id) => `/payments/quotes/${id}` },
  estimate: { one: "estimate", many: "Estimates", icon: "chart", open: (id) => `/clients/estimates/${id}` },
  proposal: { one: "proposal", many: "Proposals", icon: "presentation", open: (id) => `/proposals/${id}` },
  invoice: { one: "invoice", many: "Invoices", icon: "invoice", open: (id) => `/payments/invoices/${id}` },
  subscription: { one: "subscription", many: "Subscriptions", icon: "repeat", open: (id) => `/payments/subscriptions/${id}` },
  briefing: { one: "briefing", many: "Briefings", icon: "briefing", open: (id) => `/vendors/briefings/${id}` },
  lead: { one: "lead", many: "Leads", icon: "funnel", open: (id) => `/clients/deals/${id}` },
  brief: { one: "kickoff brief", many: "Kickoff briefs", icon: "questionnaire" },
  fileRequest: { one: "file request", many: "File requests", icon: "upload" },
  creativeDoc: { one: "creative doc", many: "Creative docs", icon: "document", open: (id) => `/creative/docs/${id}` },
  canvas: { one: "canvas", many: "Canvases and mood boards", icon: "creative", open: (id) => `/creative/canvas/${id}` },
  kit: { one: "brand kit", many: "Brand kits", icon: "layers", open: (id) => `/creative/kits/${id}` },
  task: { one: "task", many: "Tasks", icon: "work", open: (id) => `/work/all?task=${id}` },
  todoList: { one: "to-do list", many: "To-do lists", icon: "check-circle", open: (id) => `/work/lists?list=${id}` },
};
const TYPE_ICON: Record<string, IconName> = { client: "building", project: "folder", shoot: "clapper", lead: "funnel" };

// ---------- Attach / Move: one picker for every kind ----------

/** "Attach … to…" for a thing with no home, "Move … to…" for one that has one. Lists only the homes this kind can have. */
export function AttachDialog({ kind, id, name, hasHome, onClose, show }: { kind: HomeKind; id: string; name: string; hasHome: boolean; onClose: () => void; show: (t: string) => void }) {
  const places = useQuery(api.homes.places, { kind });
  const move = useMutation(api.homes.move);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const k = KIND[kind];
  const shown = (places ?? []).filter((p) => !q.trim() || `${p.name} ${p.sub ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));
  const go = async (to: { type: "client" | "project" | "shoot" | "lead"; id: string } | null, label: string) => {
    setBusy(true);
    try { await move({ kind, id, to }); show(to ? `${hasHome ? "Moved" : "Attached"} to ${label}.` : "On its own now."); onClose(); }
    catch (e) { show(errLine(e)); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label={`${hasHome ? "Move" : "Attach"} ${k.one}`} width={520}>
      <div className="crm-dialog hm-pick">
        <DialogHeader eyebrow={name} title={`${hasHome ? "Move" : "Attach"} this ${k.one} to…`} onClose={onClose} />
        <TextField placeholder="Search clients, projects, shoot days…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <div className="hm-list" role="list">
          {hasHome && (
            <button type="button" className="hm-row" disabled={busy} onClick={() => void go(null, "")}>
              <Icon name="minus" size={20} /><span className="t"><b>Nothing (on its own)</b><span className="secondary">It waits in Not attached</span></span>
            </button>
          )}
          {places === undefined ? <SkeletonRows n={3} /> : shown.length === 0 ? <p className="secondary hm-none">Nothing matches.</p>
            : shown.map((p) => (
              <button key={`${p.type}:${p.id}`} type="button" className="hm-row" disabled={busy || !!p.taken} onClick={() => void go({ type: p.type, id: p.id }, p.name)}>
                <Icon name={TYPE_ICON[p.type] ?? "folder"} size={20} />
                <span className="t"><b>{p.name}</b><span className="secondary">{p.taken ? "One list per day" : p.sub ?? (p.type === "client" ? "Client" : "")}</span></span>
              </button>
            ))}
        </div>
      </div>
    </Modal>
  );
}

// ---------- Move a project (to a client, to another client, or on its own) ----------

export function MoveProjectDialog({ projectId, onClose, show }: { projectId: string; onClose: () => void; show: (t: string) => void }) {
  const info = useQuery(api.homes.projectMove, { projectId });
  const clients = useQuery(api.homes.clientChoices, {});
  const move = useMutation(api.homes.moveProject);
  const [to, setTo] = useState<{ id: string | null; name: string } | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  if (info === null) return null;
  const go = async () => {
    if (!to) return;
    setBusy(true);
    try {
      const r = await move({ projectId, clientId: to.id });
      show(to.id ? `Moved to ${to.name}.${r.sharesOff ? ` ${info?.client ?? "The old client"}'s links are off.` : ""}` : "On its own now.");
      onClose();
    } catch (e) { show(errLine(e)); setBusy(false); }
  };
  // The confirmation (1062-30421): what moves, what stays because it was sent, and who stops seeing it.
  if (to && info) {
    const oc = info.oldClient;
    return (
      <Modal onClose={onClose} label="Move project" width={560}>
        <div className="crm-dialog hm-confirm">
          <DialogHeader eyebrow={info.label} title={to.id ? `Move ${info.label} and its ${plural(info.things, "thing")} to ${to.name}?` : `Take ${info.label} out of ${info.client ?? "its client"}?`} onClose={onClose} />
          <ul className="hm-what">
            <li><Icon name="check" size={16} /><span>Its shoots, call sheets, shot lists, briefs, requests, cuts and drafts go with it. Nothing is copied or relinked.</span></li>
            {info.staying.length > 0 && <li><Icon name="lock" size={16} /><span>Stays with {info.client ?? "its client"} because it was sent or addressed: {info.staying.map((s) => s.name).join(", ")}.</span></li>}
            {info.client && <li><Icon name="eye" size={16} /><span>{info.client}'s people stop seeing this project in their portal straight away. Their review links turn off; share again from each cut. Boards, creative docs and kits on it stop being shared, except crew's links to boards.</span></li>}
            {oc && <li className="warn"><Icon name="alert" size={16} /><span>{oc.name ?? "The old client"}'s {[oc.messages ? plural(oc.messages, "message") : null, oc.notes ? plural(oc.notes, "review note") : null].filter(Boolean).join(" and ")} go with it.{to.id ? ` ${to.name}'s people will see them.` : ""}</span></li>}
            {info.needsPayments && <li className="warn"><Icon name="alert" size={16} /><span>It has quotes or invoices: someone with Payments has to move it.</span></li>}
          </ul>
          <div className="dfoot">
            <button type="button" className="btn ghost" onClick={() => setTo(null)}>Back</button>
            <Button variant="primary" disabled={busy || info.needsPayments} onClick={() => void go()}>{to.id ? `Move to ${to.name}` : "Take it out"}</Button>
          </div>
        </div>
      </Modal>
    );
  }
  const shown = (clients ?? []).filter((c) => c._id !== info?.clientId && (!q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <Modal onClose={onClose} label="Move project" width={520}>
      <div className="crm-dialog hm-pick">
        <DialogHeader eyebrow={info?.label} title={info?.clientId ? "Move this project to…" : "Move to client…"} onClose={onClose} />
        <TextField placeholder="Search clients" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search clients" />
        <div className="hm-list" role="list">
          {info?.clientId && (
            <button type="button" className="hm-row" onClick={() => setTo({ id: null, name: "" })}>
              <Icon name="minus" size={20} /><span className="t"><b>Nothing (on its own)</b><span className="secondary">Not under a client</span></span>
            </button>
          )}
          {clients === undefined ? <SkeletonRows n={3} /> : shown.length === 0 ? <p className="secondary hm-none">No clients match.</p>
            : shown.map((c) => (
              <button key={c._id} type="button" className="hm-row" onClick={() => setTo({ id: c._id, name: c.name })}>
                <Icon name="building" size={20} /><span className="t"><b>{c.name}</b><span className="secondary">Client</span></span>
              </button>
            ))}
        </div>
      </div>
    </Modal>
  );
}

/** The home chip at the top of a hub: the client, or a dashed "On its own" with Move to client… */
export function HomeChip({ client, onMove }: { client: { _id: string; name: string } | null; onMove?: () => void }) {
  return (
    <span className="hm-chip-row">
      {client ? <a className="hm-chip" {...linkProps(`/clients/${client._id}`)}><Icon name="building" size={14} />{client.name}</a>
        : <span className="hm-chip own"><Icon name="folder" size={14} />On its own</span>}
      {onMove && <button type="button" className="hm-move" onClick={onMove}>{client ? "Move to…" : "Move to client…"}</button>}
    </span>
  );
}

// ---------- New project ----------

export function NewProject({ onClose, show, clientId }: { onClose: () => void; show: (t: string) => void; clientId?: string }) {
  const mayFile = usePerms().perms.clients; // under a client only with the Clients switch
  const clients = useQuery(api.homes.clientChoices, mayFile ? {} : "skip");
  const create = useMutation(api.library.createProject);
  const move = useMutation(api.homes.moveProject);
  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  const [client, setClient] = useState(clientId ?? ""); // D248 step 9: "New project" on a client starts under that client
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const id = await create({ name, ...(job.trim() ? { jobNumber: job } : {}) });
      if (mayFile && client) await move({ projectId: id, clientId: client });
      navigate(`/projects/${id}`);
    } catch (e) { show(errLine(e)); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="New project" width={520}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <DialogHeader eyebrow="Projects" title="New project." body={mayFile ? "Put it under a client now, or leave it on its own and move it later." : "Someone who works with clients can put it under one later."} onClose={onClose} />
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="Launch" />
        <TextField label="Job number (optional)" value={job} onChange={(e) => setJob(e.target.value)} placeholder="26127" />
        {mayFile && <label className="field"><span className="flabel">Client</span>
          <select className="input" value={client} onChange={(e) => setClient(e.target.value)}>
            <option value="">On its own (no client)</option>
            {(clients ?? []).map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
          </select>
        </label>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit" disabled={busy || !name.trim()}>Make project</Button></div>
      </form>
    </Modal>
  );
}

// ---------- Projects (by client, by stage, list) ----------

type Board = NonNullable<ReturnType<typeof useQuery<typeof api.homes.projectsBoard>>>;
type Row = Board["projects"][number];
type View = "table" | "board";
type Scope = "active" | "all" | "done";
type GroupBy = "stage" | "client" | "none";
const STAGES: string[] = ["discovery", "strategy", "production", "polish", "delivery"];
type Stage = "discovery" | "strategy" | "production" | "polish" | "delivery";
export const STAGE_TONE: Record<string, string> = { discovery: "grey", strategy: "orange", production: "red", polish: "blue", delivery: "green" };
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const saved = <T extends string>(key: string, first: T, ok: readonly T[]): T => { try { const v = localStorage.getItem(key) as T | null; return v && ok.includes(v) ? v : first; } catch { return first; } };
const keep = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* private mode */ } };

const Crumbs = ({ here }: { here: string }) => <TopBar><span>Manager</span><Sep /><a {...linkProps("/projects")}>Projects</a><Sep /><span className="here">{here}</span></TopBar>;

// D248 (Dec 8): Manager › Projects to S9 1234:155874: a table grouped by stage, Active / All / Done, a Board by stage.
// A project is finished with Mark done (it leaves Active and the Clients menu) and can be opened again.
export default function ProjectsHub() {
  const board = useQuery(api.homes.projectsBoard, {});
  const setDone = useMutation(api.projects.setDone);
  const renameP = useMutation(api.library.renameProject);
  const perms = usePerms();
  const [view, setViewRaw] = useState<View>(() => saved("wp.projects.view2", "table", ["table", "board"]));
  const [by, setByRaw] = useState<GroupBy>(() => saved("wp.projects.group", "stage", ["stage", "client", "none"]));
  const [scope, setScope] = useState<Scope>("active");
  const [client, setClient] = useState<string>(""); // "" any · "own" on its own · a client id
  const [making, setMaking] = useState(false);
  const [moving, setMoving] = useState<string | null>(null);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [toast, show] = useToast();
  const setView = (v: View) => { setViewRaw(v); keep("wp.projects.view2", v); };
  const setBy = (g: GroupBy) => { setByRaw(g); keep("wp.projects.group", g); };
  const canMove = perms.perms.clients;
  // Dec 15 (Heston): hold a project and drag it to another stage; a still hold opens its options. Moving the stage this
  // way tells no one: the note that follows offers Undo and Tell the client (the usual stage note, sent by you).
  const setStageM = useMutation(api.projects.setStage);
  const canStage = !perms.loading && (!perms.team || (perms.perms.projects && !assignedOnly(perms.role as TeamRole)));
  const [actToast, act] = useActToast();
  const [telling, setTelling] = useState<{ p: Row; stage: Stage } | null>(null);
  const stageLabel = (st: string) => board?.projects.find((p) => p.stage === st)?.stageName ?? st[0].toUpperCase() + st.slice(1);
  const moveTo = async (p: Row, to: string) => {
    if (p.stage === to || !STAGES.includes(to)) return;
    const from = p.stage as Stage;
    try { await setStageM({ projectId: p._id, stage: to as Stage, post: false }); } catch (e) { show(errLine(e)); return; }
    act({ text: `${p.label} moved to ${stageLabel(to)}.`, acts: [
      { label: "Undo", run: () => void setStageM({ projectId: p._id, stage: from, post: false }).then(() => show(`${p.label} is back in ${stageLabel(from)}.`), (e) => show(errLine(e))) },
      ...(p.clientId ? [{ label: "Tell the client", run: () => setTelling({ p, stage: to as Stage }) }] : []),
    ] });
  };
  const onDrop = (id: string, at: DropAt) => { const p = board?.projects.find((x) => x._id === id); if (p) void moveTo(p, at.zone); };
  // Dec 19 (C-017, W3): Rename joins the hold menu's quick edits (the project page's own rename: library.renameProject).
  const specOf = (p: Row): ItemSpec => ({ id: p._id, title: p.label, href: `/projects/${p._id}`, actions: [
    ...(canStage ? [{ key: "rename", label: "Rename", icon: <Icon name="edit" size={16} />, run: (v?: Record<string, string>) => { const x = v?.name?.trim(); if (x && x !== p.name) return renameP({ projectId: p._id as Id<"projects">, name: x }).then(() => show(`Renamed to ${x}.`), (e) => show(errLine(e))); },
      form: { title: () => "Rename", yes: () => "Save", fields: [{ key: "name", label: "Project", value: p.name }] } }] : []),
    ...(canStage ? [{ key: "stage", label: "Change stage", icon: <Icon name="layers" size={16} />, run: (v?: Record<string, string>) => moveTo(p, v?.stage ?? p.stage),
      form: { title: () => `Move ${p.label} to…`, yes: () => "Move", fields: [{ key: "stage", label: "Stage", type: "choice" as const, value: p.stage, options: STAGES.map((st) => ({ value: st, label: stageLabel(st) })) }] } }] : []),
    ...(canMove ? [{ key: "client", label: "Move to client…", icon: <Icon name="attach" size={16} />, run: () => setMoving(p._id) }] : []),
    { key: "done", label: p.done ? "Open again" : "Mark done", icon: <Icon name={p.done ? "repeat" : "check"} size={16} />, run: () => mark(p) },
  ] });
  const rows = useMemo(() => (board?.projects ?? []).filter((p) => (scope === "all" || (scope === "done") === p.done) && (!client || (client === "own" ? !p.clientId : p.clientId === client))), [board, scope, client]);
  const clients = useMemo(() => [...new Map((board?.projects ?? []).filter((p) => p.clientId).map((p) => [p.clientId as string, p.client ?? "Client"])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [board]);
  const groups = useMemo(() => {
    if (by === "stage") return STAGES.map((st) => ({ key: st, title: rows.find((p) => p.stage === st)?.stageName ?? st, tone: STAGE_TONE[st], rows: rows.filter((p) => p.stage === st) })).filter((g) => g.rows.length);
    if (by === "none") return rows.length ? [{ key: "all", title: scope === "done" ? "Done" : scope === "all" ? "All projects" : "Active", tone: "grey", rows }] : [];
    const m = new Map<string, Row[]>();
    for (const p of rows) m.set(p.clientId ?? "own", [...(m.get(p.clientId ?? "own") ?? []), p]);
    return [...m.entries()].map(([k, r]) => ({ key: k, title: k === "own" ? "On their own" : r[0].client ?? "Client", tone: k === "own" ? "grey" : "plain", rows: r })).sort((a, b) => (a.key === "own" ? -1 : b.key === "own" ? 1 : a.title.localeCompare(b.title)));
  }, [rows, by, scope]);
  const mark = (p: Row) => void setDone({ projectId: p._id, done: !p.done }).then(() => show(p.done ? `${p.label} is open again.` : `${p.label} is done. It's under Done, and out of the Clients menu.`), (e) => show(errLine(e)));
  const dash = <span className="mg-dash">—</span>;
  const count = (sc: Scope) => (board?.projects ?? []).filter((p) => sc === "all" || (sc === "done") === p.done).length;
  const rowMenu = (p: Row) => (
    <Menu label={`Options: ${p.label}`} align="end" trigger={(t) => <button type="button" className="td-more on" aria-label={`Options: ${p.label}`} {...t} onClick={(e) => { e.stopPropagation(); t.onClick(e); }}><Icon name="more" size={16} /></button>}>
      <MenuItem icon={<Icon name="folder" size={16} />} onSelect={() => navigate(`/projects/${p._id}`)}>Open</MenuItem>
      {canMove && <MenuItem icon={<Icon name="attach" size={16} />} onSelect={() => setMoving(p._id)}>Move to client…</MenuItem>}
      <MenuItem icon={<Icon name={p.done ? "repeat" : "check"} size={16} />} onSelect={() => mark(p)}>{p.done ? "Open again" : "Mark done"}</MenuItem>
    </Menu>
  );
  // Dec 19 (C-016, W4): the table keeps every column (a phone scrolls it sideways, the name pinned); Columns and a
  // held header choose which show, in what order, sorted how.
  const today = board?.today ?? "";
  const cols: Col<Row>[] = [
    { key: "name", label: "Project", sort: (p) => p.label.toLowerCase(), cell: (p) => <a className="mg-cell" {...linkProps(`/projects/${p._id}`)} onClick={(e) => e.stopPropagation()}><Icon name="folder" size={16} /><span className="ttl">{p.label}</span>{p.done && <span className="pj-donechip">Done</span>}</a> },
    { key: "client", label: "Client", className: "c-client", sort: (p) => p.client?.toLowerCase() ?? null, cell: (p) => (p.client ? <span className="mg-cell"><Icon name="building" size={14} /><span>{p.client}</span></span> : dash) },
    { key: "stage", label: "Stage", className: "c-st", sort: (p) => STAGES.indexOf(p.stage), cell: (p) => <span className={`pj-stagechip t-${STAGE_TONE[p.stage]}`}>{p.stageName}</span> },
    { key: "date", label: "Date", className: "c-day", sort: (p) => p.date || null, cell: (p) => (p.date ? day(p.date) : dash) },
    { key: "deadline", label: "Deadline", className: "c-day", sort: (p) => p.deadline, cell: (p) => <span className={!p.done && p.deadline && p.deadline < today ? "late" : undefined}>{p.deadline ? day(p.deadline) : dash}</span> },
    { key: "items", label: "Linked items", className: "c-items", sort: (p) => p.items, cell: (p) => <span className="mg-cell quiet"><Icon name="attach" size={14} /><span>{plural(p.items, "item")}</span></span> },
    { key: "who", label: "Who", className: "c-who", cell: () => (board?.owner ? <span className="avatar" style={{ width: 22, height: 22, flexBasis: 22 }} title={board.owner} aria-label={board.owner}>{board.owner.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span> : dash) },
  ];
  const tc = useColumns("projects", cols);
  return (
    <>
      <TopBar><span>Manager</span><Sep /><span className="here">Projects</span></TopBar>
      <div className="wp-page mg-page hm">
        <PageHeader eyebrow="Manager" title="Projects" sub="Every project, with everything linked to it." actions={<>
          <div className="mg-views" role="group" aria-label="View">{([["table", "Table", "chart"], ["board", "Board", "layers"]] as [View, string, IconName][]).map(([k, l, ic]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}><Icon name={ic} size={14} /><span>{l}</span></button>)}</div>
          <Button variant="primary" icon="plus" onClick={() => setMaking(true)}>New project</Button>
        </>} />
        <div className="mg-tabsrow">
          <nav className="wp-tabstrip" aria-label="Which projects">{([["active", "Active"], ["all", "All"], ["done", "Done"]] as [Scope, string][]).map(([k, l]) => <a key={k} href="#" aria-current={scope === k ? "page" : undefined} onClick={(e) => { e.preventDefault(); setScope(k); }}>{l}{board && k === "done" && count("done") > 0 ? <span className="n"> {count("done")}</span> : null}</a>)}</nav>
          <div className="mg-tools">
            <Menu label="Filter" align="end" trigger={(t) => <button type="button" className={`mg-tool${client ? " on" : ""}`} {...t}><Icon name="funnel" size={14} />Filter{client ? " · 1" : ""}</button>}>
              <MenuItem checked={client === ""} onSelect={() => setClient("")}>Every client</MenuItem>
              <MenuItem checked={client === "own"} onSelect={() => setClient("own")}>Not attached to a client</MenuItem>
              {clients.length > 0 && <hr className="sep" />}
              {clients.length > 0 && <MenuGroup icon={<Icon name="building" size={16} />} label="Client" value={clients.find(([id]) => id === client)?.[1]}>
                {clients.map(([id, name]) => <MenuItem key={id} checked={client === id} onSelect={() => setClient(id)}>{name}</MenuItem>)}
              </MenuGroup>}
              <hr className="sep" />
              <MenuItem icon={<Icon name="attach" size={16} />} kbd={board ? String(board.loose) : undefined} onSelect={() => navigate("/projects/not-attached")}>Things not attached yet</MenuItem>
            </Menu>
            <Menu label="Group" align="end" trigger={(t) => <button type="button" className="mg-tool" {...t}><Icon name="layers" size={14} />Group: {by === "stage" ? "Stage" : by === "client" ? "Client" : "None"}</button>}>
              <MenuItem checked={by === "stage"} onSelect={() => setBy("stage")}>Stage</MenuItem>
              <MenuItem checked={by === "client"} onSelect={() => setBy("client")}>Client</MenuItem>
              <MenuItem checked={by === "none"} onSelect={() => setBy("none")}>None</MenuItem>
            </Menu>
            {view === "table" && tc.button}
          </div>
        </div>
        {board === undefined ? <div className="mg-empty"><SkeletonRows n={4} /></div>
          : board.projects.length === 0 ? <div className="mg-empty"><EmptyState icon="folder" title="No projects yet" body="Make one under a client, or on its own and move it later." actions={<Button variant="primary" onClick={() => setMaking(true)}>New project</Button>} /></div>
          : rows.length === 0 ? <div className="mg-empty"><EmptyState icon="folder" title={scope === "done" ? "No finished projects yet." : client ? "No projects match the filter." : "No active projects."} body={scope === "done" ? "Mark done on a project moves it here." : undefined} actions={client ? <Button onClick={() => setClient("")}>Clear the filter</Button> : undefined} /></div>
          : view === "board" ? (
            <DragScope group="projects" onDrop={onDrop}>
            <div className="mg-board pj-board">
              {STAGES.map((st) => { const col = rows.filter((p) => p.stage === st); return (
                <div key={st} className={`mg-col t-${STAGE_TONE[st]}`} {...dropZone("projects", st)}>
                  <div className="mg-colhead"><i /><b>{board.projects.find((p) => p.stage === st)?.stageName ?? st[0].toUpperCase() + st.slice(1)}</b><span className="n">{col.length}</span></div>
                  {col.map((p) => <Holdable as="a" key={p._id} id={p._id} spec={specOf(p)} drag={canStage} className={`mg-card${p.done ? " done" : ""}`} {...linkProps(`/projects/${p._id}`)}><span className="top"><Icon name="folder" size={14} /><span className="ttl">{p.label}</span></span><span className="mg-meta">{p.client && <span><Icon name="building" size={14} />{p.client}</span>}{p.deadline && <span><Icon name="flag" size={14} />{day(p.deadline)}</span>}<span><Icon name="attach" size={14} />{plural(p.items, "item")}</span></span></Holdable>)}
                </div>
              ); })}
            </div>
            </DragScope>
          ) : (
            <DragScope group="projects" onDrop={onDrop}>
            <div className="mg-tables">
              {groups.map((g) => {
                const closed = shut.has(g.key);
                return (
                  <section key={g.key} className={`mg-group t-${g.tone}`} aria-label={g.title} {...(by === "stage" ? dropZone("projects", g.key) : {})}>
                    <header className="mg-ghead"><button type="button" className="mg-fold" aria-expanded={!closed} onClick={() => setShut((f) => { const n = new Set(f); if (closed) n.delete(g.key); else n.add(g.key); return n; })}><Icon name={closed ? "chevron-right" : "chevron-down"} size={14} /><b>{g.title}</b><span className="n">{plural(g.rows.length, "project")}</span></button><span className="sp" />{by === "client" && g.key !== "own" && <a className="mg-act quiet" {...linkProps(`/clients/${g.key}`)}>Open client</a>}</header>
                    {!closed && <div className="mg-table pj-table">
                      <table>
                        <thead><tr>{tc.head}<th className="c-more" aria-label="Options" /></tr></thead>
                        <tbody>{tc.sortRows(g.rows).map((p) => (
                          <Holdable as="tr" key={p._id} id={p._id} spec={specOf(p)} drag={canStage && by === "stage"} pill={p.label} className={p.done ? "done" : ""} onClick={() => navigate(`/projects/${p._id}`)}>
                            {tc.cells(p)}
                            <td className="c-more">{rowMenu(p)}</td>
                          </Holdable>
                        ))}</tbody>
                      </table>
                      {scope !== "done" && <button type="button" className="mg-addline" onClick={() => setMaking(true)}><Icon name="plus" size={14} />Add project</button>}
                    </div>}
                  </section>
                );
              })}
            </div>
            </DragScope>
          )}
      </div>
      {telling && <TellClient p={telling.p} stage={telling.stage} name={stageLabel(telling.stage)} onClose={() => setTelling(null)} show={show} />}
      {actToast}
      {making && <NewProject onClose={() => setMaking(false)} show={show} />}
      {tc.menus}
      {moving && <MoveProjectDialog projectId={moving} onClose={() => setMoving(null)} show={show} />}
      {toast}
    </>
  );
}

/** After a drag to a new stage: the usual stage note to the client's Inbox, written and sent by you (nothing goes otherwise). */
function TellClient({ p, stage, name, onClose, show }: { p: Row; stage: Stage; name: string; onClose: () => void; show: (t: string) => void }) {
  const setStage = useMutation(api.projects.setStage);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const client = p.client ?? "the client";
  return (
    <Modal onClose={onClose} label="Tell the client" width={520}>
      <form className="crm-dialog" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try {
          const r = await setStage({ projectId: p._id, stage, post: true, note: note.trim() || undefined });
          show(r.posted ? `Posted to ${client}'s Inbox.` : `No one at ${client} has portal access yet.`);
          onClose();
        } catch (err) { setError(errLine(err)); setBusy(false); }
      }}>
        <DialogHeader title={`Tell ${client}?`} onClose={onClose} />
        <p className="secondary" style={{ margin: 0 }}>Posts "Stage moved to {name}" to {client}'s Inbox for {p.label}.</p>
        <TextArea label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={400} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit" loading={busy}>Post it</Button></div>
      </form>
    </Modal>
  );
}

// ---------- Not attached (1060-29490) ----------

export function NotAttached() {
  const loose = useQuery(api.homes.loose, {});
  const [attaching, setAttaching] = useState<{ kind: HomeKind; id: string; name: string } | null>(null);
  const [toast, show] = useToast();
  const byKind = useMemo(() => {
    const m = new Map<HomeKind, NonNullable<typeof loose>>();
    for (const x of loose ?? []) m.set(x.kind as HomeKind, [...(m.get(x.kind as HomeKind) ?? []), x]);
    return [...m.entries()];
  }, [loose]);
  return (
    <>
      <Crumbs here="Not attached" />
      <div className="wp-page hm">
        <PageHeader eyebrow="Projects" title="Not attached." sub="Things made on their own. Give each a home when you are ready, or leave it here." />
        {loose === undefined ? <Card label="Loading"><SkeletonRows n={4} /></Card>
          : loose.length === 0 ? <EmptyState icon="attach" title="Everything has a home" body="Shot lists, quotes, briefs and the rest made on their own wait here until you attach them." />
          : byKind.map(([kind, rows]) => (
              <Card key={kind} className="hm-kind" label={KIND[kind].many}>
                <header className="hm-khead"><Icon name={KIND[kind].icon} size={20} /><b>{KIND[kind].many}</b><span className="secondary">{rows.length}</span></header>
                {rows.map((x) => {
                  const open = KIND[kind].open?.(x.id);
                  return (
                    <div key={x.id} className="hm-krow">
                      {open ? <a className="t" {...linkProps(open)}>{x.name}</a> : <span className="t">{x.name}</span>}
                      <span className="secondary">{new Date(x.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                      <button type="button" className="btn sm" onClick={() => setAttaching({ kind, id: x.id, name: x.name })}><Icon name="attach" size={16} />Attach to…</button>
                    </div>
                  );
                })}
              </Card>
            ))}
      </div>
      {attaching && <AttachDialog {...attaching} hasHome={false} onClose={() => setAttaching(null)} show={show} />}
      {toast}
    </>
  );
}
export type { Id };
