// The owner's folder menu (C-096): three top menus, Clients, Projects and One-offs (Heston, Dec 22). A client opens to its
// projects, a project to its folders, a folder to the folders inside it. Clients and Projects are two ways to the same
// deliveries; a one-off is a project with no client.
import { useEffect, useMemo, useState } from "react";
import { Icon, type IconName } from "../../ui/Icon";
import { Menu, useContextMenu } from "../../ui/kit";
import { IconButton } from "../../ui/wp";
import { linkProps, navigate } from "../../lib/router";
import { placeKey } from "../../lib/place";
import { drag, type Dragged } from "./Gallery";

export type Area = "clients" | "projects" | "oneoffs";
export const AREAS: Array<[Area, string, IconName]> = [["clients", "Clients", "users"], ["projects", "Projects", "briefcase"], ["oneoffs", "One-offs", "star"]];
export const NEW: Record<Area, string> = { clients: "New client", projects: "New project", oneoffs: "New one-off" };
type Folder = { _id: string; parentId: string | null; title: string; files: number };
export type TreeRow = { _id: string; projectId: string; project: string; client: { _id: string; name: string } | null; state: string; changed: boolean; folders: Folder[] };

const read = (k: string): string[] => { try { const v = JSON.parse(localStorage.getItem(placeKey(k)) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };

export function Tree({ rows, added, canAddClients, projectId, folder, area, onNew, onProject, menuFor, clientMenu, dropOn, dropFiles, onClose, onGo }: {
  rows: TreeRow[] | undefined; /** clients added by hand: they show before they have a project here */ added: Array<{ _id: string; name: string }>; projectId: string | null; folder: string | null; area: Area | null;
  canAddClients: boolean; onNew: (a: Area) => void; onProject: (c: { _id: string; name: string }) => void;
  menuFor: (r: TreeRow, f: Folder | null) => React.ReactNode; clientMenu: (c: { _id: string; name: string }, empty: boolean) => React.ReactNode;
  dropOn: (r: TreeRow, folder: string | null, d: Dragged) => void; dropFiles: (r: TreeRow, folder: string, files: File[]) => void;
  onClose: () => void; onGo?: () => void;
}) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(read("wp.delivery.open").concat("clients", "oneoffs")));
  const [q, setQ] = useState("");
  const [over, setOver] = useState<string | null>(null);
  const [openMenu, menuNode] = useContextMenu();
  const set = (k: string, on: boolean) => setOpen((s) => { const n = new Set(s); if (on) n.add(k); else n.delete(k); try { localStorage.setItem(placeKey("wp.delivery.open"), JSON.stringify([...n].slice(-400))); } catch { /* private mode */ } return n; });
  // Where you are is always open in the tree.
  const cur = rows?.find((r) => r.projectId === projectId);
  useEffect(() => {
    if (!cur) return;
    setOpen((s) => {
      const n = new Set(s);
      n.add(cur.client ? "clients" : "oneoffs"); if (cur.client) n.add(`c:${cur.client._id}`); n.add(`p:${cur.projectId}`);
      for (let at = folder ? cur.folders.find((f) => f._id === folder)?.parentId : null, i = 0; at && i < 20; i++) { n.add(`f:${at}`); at = cur.folders.find((f) => f._id === at)?.parentId ?? null; }
      return n;
    });
  }, [cur?.projectId, folder]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (area && !projectId) setOpen((s) => (s.has(area) ? s : new Set(s).add(area))); }, [area, projectId]);

  const find = q.trim().toLowerCase();
  const list = useMemo(() => [...(rows ?? [])].sort((a, b) => a.project.localeCompare(b.project, undefined, { numeric: true })).filter((r) => !find || r.project.toLowerCase().includes(find) || r.client?.name.toLowerCase().includes(find) || r.folders.some((f) => f.title.toLowerCase().includes(find))), [rows, find]);
  const clients = [...new Map([...added.filter((c) => !find || c.name.toLowerCase().includes(find)), ...list.flatMap((r) => (r.client ? [r.client] : []))].map((c) => [c._id, c.name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const isOpen = (k: string) => !!find || open.has(k);

  const line = ({ k, depth, icon, name, to, on, kids, note, more, drop }: { k: string; depth: number; icon: IconName; name: string; to: string; on: boolean; kids: boolean; note?: React.ReactNode; more?: React.ReactNode; drop?: { on: (d: Dragged) => void; files?: (f: File[]) => void } }) => (
    <div className={`tr${on ? " on" : ""}${over === k ? " into" : ""}`} style={{ "--d": depth } as React.CSSProperties} role="treeitem" aria-expanded={kids ? isOpen(k) : undefined} aria-selected={on}
      onContextMenu={more ? (e) => openMenu(e, more, name) : undefined}
      {...(drop ? {
        onDragOver: (e: React.DragEvent) => { if (drag.now || (drop.files && e.dataTransfer.types.includes("Files"))) { e.preventDefault(); if (over !== k) setOver(k); } },
        onDragLeave: () => setOver((o) => (o === k ? null : o)),
        onDrop: (e: React.DragEvent) => { e.preventDefault(); setOver(null); if (drag.now) drop.on(drag.now); else drop.files?.([...e.dataTransfer.files]); drag.now = null; },
      } : {})}>
      {kids ? <button type="button" className="tw" aria-label={isOpen(k) ? `Close ${name}` : `Open ${name}`} onClick={() => set(k, !open.has(k))}><Icon name={isOpen(k) ? "chevron-down" : "chevron-right"} size={14} /></button> : <i className="tw" />}
      <a {...linkProps(to)} aria-current={on ? "page" : undefined} onClick={(e) => { linkProps(to).onClick(e); if (e.defaultPrevented) { if (kids) set(k, true); onGo?.(); } }} draggable={false}><Icon name={icon} size={16} /><span>{name}</span>{note}</a>
      {more && <Menu align="end" label={name} trigger={(p) => <button type="button" className="mo" aria-label={`Options for ${name}`} {...p}><Icon name="more" size={14} /></button>}>{more}</Menu>}
    </div>
  );
  const folders = (r: TreeRow, parent: string | null, depth: number, where: string): React.ReactNode => r.folders.filter((f) => (f.parentId ?? null) === parent).map((f) => {
    const kids = r.folders.some((x) => x.parentId === f._id), k = `f:${f._id}`;
    return <div key={`${where}${f._id}`} role="none">
      {line({ k, depth, icon: "folder", name: f.title, to: `/delivery/${r.projectId}?folder=${f._id}`, on: folder === f._id, kids, note: f.files ? <small>{f.files}</small> : null, more: menuFor(r, f), drop: { on: (d) => dropOn(r, f._id, d), files: (x) => dropFiles(r, f._id, x) } })}
      {kids && isOpen(k) && folders(r, f._id, depth + 1, where)}
    </div>;
  });
  const project = (r: TreeRow, depth: number, where: string) => {
    const k = `p:${r.projectId}`;
    return <div key={`${where}${r.projectId}`} role="none">
      {line({ k, depth, icon: "package", name: r.project, to: `/delivery/${r.projectId}`, on: projectId === r.projectId && !folder, kids: r.folders.length > 0, note: r.state === "draft" || r.changed ? <i className="dot" title={r.state === "draft" ? "Draft" : "Unpublished changes"} /> : null, more: menuFor(r, null), drop: { on: (d) => { if ("folder" in d) dropOn(r, null, d); } } })}
      {isOpen(k) && folders(r, null, depth + 1, where)}
    </div>;
  };
  const top = (a: Area) => {
    const [, label, icon] = AREAS.find(([k]) => k === a)!, rowsOf = a === "oneoffs" ? list.filter((r) => !r.client) : list.filter((r) => r.client);
    return (
      <div key={a} className="area" role="none">
        <div className={`tr top${area === a && !projectId ? " on" : ""}`} role="treeitem" aria-expanded={isOpen(a)} aria-selected={area === a && !projectId}>
          <button type="button" className="tw" aria-label={isOpen(a) ? `Close ${label}` : `Open ${label}`} onClick={() => set(a, !open.has(a))}><Icon name={isOpen(a) ? "chevron-down" : "chevron-right"} size={14} /></button>
          <a {...linkProps(`/delivery?area=${a}`)} onClick={(e) => { e.preventDefault(); set(a, true); navigate(`/delivery?area=${a}`); onGo?.(); }}><Icon name={icon} size={16} /><span>{label}</span><small>{a === "clients" ? clients.length || "" : rowsOf.length || ""}</small></a>
          {(a !== "clients" || canAddClients) && <button type="button" className="mo" aria-label={NEW[a]} title={NEW[a]} onClick={() => { set(a, true); onNew(a); }}><Icon name="plus" size={14} /></button>}
        </div>
        {isOpen(a) && (a === "clients" ? clients.map(([id, name]) => {
          const k = `c:${id}`, its = list.filter((r) => r.client?._id === id), empty = !(rows ?? []).some((r) => r.client?._id === id);
          return <div key={id} role="none">{line({ k, depth: 1, icon: "building", name, to: `/delivery?area=clients&client=${id}`, on: area === "clients" && !projectId && new URLSearchParams(location.search).get("client") === id, kids: true, more: clientMenu({ _id: id, name }, empty) })}
            {isOpen(k) && (empty ? <button type="button" className="addone" onClick={() => onProject({ _id: id, name })}><Icon name="plus" size={14} />Add a project</button> : its.map((r) => project(r, 2, "c")))}</div>;
        }) : rowsOf.map((r) => project(r, 1, a)))}
        {isOpen(a) && !(a === "clients" ? clients : rowsOf).length && rows && <p className="none">{find ? "Nothing matches." : a === "oneoffs" ? "Projects with no client show here." : a === "clients" ? "No clients here yet." : "No projects here yet."}</p>}
      </div>
    );
  };
  return (
    <nav className="dv-tree" data-trail-start aria-label="Delivery folders">
      <div className="th"><Icon name="package" size={16} /><b>Deliveries</b><span className="sp" /><IconButton icon="chevron-left" label="Close the folder menu" iconSize={16} className="sm" bare onClick={onClose} /></div>
      <label className="tf"><Icon name="search" size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a folder" aria-label="Find a client, project or folder" />{q && <button type="button" aria-label="Clear" onClick={() => setQ("")}><Icon name="close" size={14} /></button>}</label>
      <div className="tb" role="tree" aria-label="Clients, projects and one-offs">{AREAS.map(([a]) => top(a))}</div>
      {menuNode}
    </nav>
  );
}
