// Delivery, the owner's side (C-095 to C-097, Heston, Dec 22): the folder menu on the left (Clients, Projects, One-offs),
// the page in the middle as people will see it but editable, and sharing and settings on the right. /delivery is the
// covers of every delivery; /delivery/<project> is one, with ?folder= for the folder that's open and ?file= for a file.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate, useLocation } from "../../lib/router";
import { placeKey } from "../../lib/place";
import { Menu, MenuItem, MenuSep, MenuSub, Modal, useConfirm, useIsNarrow, useToast } from "../../ui/kit";
import { Button, DialogHeader, EmptyState, IconButton, PillTabs, SkeletonRows, StatusChip } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { AddFiles, AskName, Publish, Renewal, Term, useDelivery, type Data } from "./dialogs";
import { Gallery, type Dragged, type Tools } from "./Gallery";
import { kidsOf, longDay, pathOf, plural, under, type GFile, type GFolder, type Mark } from "./model";
import { Panel, useLinks } from "./Panel";
import { AREAS, Tree, type Area, type TreeRow } from "./Tree";
import { coverPicture, usePictures, useStills, useUploads } from "./upload";
import "./delivery.css";

type ListRow = NonNullable<ReturnType<typeof useQuery<typeof api.delivery.list>>>["deliveries"][number];
const kept = (k: string, or: boolean) => { try { const v = localStorage.getItem(placeKey(k)); return v === null ? or : v === "1"; } catch { return or; } };
const keep = (k: string, on: boolean) => { try { localStorage.setItem(placeKey(k), on ? "1" : "0"); } catch { /* private mode */ } };
const inApp = () => document.documentElement.classList.contains("in-app");
type Asking = null | { k: "pick"; area: Area } | { k: "oneoff" } | { k: "name"; title: string; label: string; start?: string; yes: string; save: (n: string) => Promise<unknown> };

export function OwnerDelivery({ projectId }: { projectId: string | null }) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const folder = projectId ? params.get("folder") : null;
  const area = (AREAS.find(([k]) => k === params.get("area"))?.[0] ?? null) as Area | null;
  const list = useQuery(api.delivery.list);
  const narrow = useIsNarrow(900);
  const [tree, setTreeOn] = useState(() => kept("wp.delivery.tree", true));
  const [panel, setPanelOn] = useState(() => kept("wp.delivery.panel", window.innerWidth >= 1280));
  const [sheet, setSheet] = useState<null | "tree" | "panel">(null);
  const setTree = (on: boolean) => { if (narrow) setSheet(on ? "tree" : null); else { setTreeOn(on); keep("wp.delivery.tree", on); } };
  const setPanel = (on: boolean) => { if (narrow) setSheet(on ? "panel" : null); else { setPanelOn(on); keep("wp.delivery.panel", on); } };
  const [toast, show] = useToast();
  const [confirm, confirmNode] = useConfirm();
  const [asking, setAsking] = useState<Asking>(() => (params.has("new") ? { k: "pick", area: "clients" } : null)); // New › Delivery
  const addFolder = useMutation(api.delivery.addAlbum), editItem = useMutation(api.delivery.editItem), removeItem = useMutation(api.delivery.removeItem), moveAssets = useMutation(api.delivery.moveAssets);
  const failed = (e: unknown) => show(errLine(e));
  const go = (pid: string, f: string | null) => navigate(`/delivery/${pid}${f ? `?folder=${f}` : ""}`);

  const newFolder = (deliveryId: string, pid: string, parentId: string | null) => setAsking({ k: "name", title: "New folder", label: "Name", yes: "Make it", save: async (title) => { const id = await addFolder({ deliveryId, title, ...(parentId ? { parentId: parentId as Id<"deliveryItems"> } : {}) }); go(pid, id); } });
  const rename = (id: string, title: string) => setAsking({ k: "name", title: "Rename folder", label: "Name", start: title, yes: "Save", save: (t) => editItem({ itemId: id as Id<"deliveryItems">, title: t }) });
  const takeOut = async (r: { projectId: string }, f: { _id: string; title: string; parentId: string | null }, files: number) => {
    if (!(await confirm({ title: `Remove ${f.title}?`, body: `${files ? `It and the ${plural(files, "file")} inside leave the page` : "It leaves the page"}, and links to it stop working. Files in Dropbox and Review aren't deleted.`, yes: "Remove" }))) return;
    try { await removeItem({ itemId: f._id as Id<"deliveryItems"> }); if (folder && projectId === r.projectId) go(r.projectId, f.parentId); } catch (e) { failed(e); }
  };
  const moveFolder = (id: string, to: string | null) => void editItem({ itemId: id as Id<"deliveryItems">, parentId: to as Id<"deliveryItems"> | null, before: null }).catch(failed);
  const moveFiles = (ids: string[], to: string | null) => moveAssets({ assetIds: ids as Array<Id<"deliveryAssets">>, to: to as Id<"deliveryItems"> | null });
  const dropOn = (to: string | null, d: Dragged) => { if ("folder" in d) { if (d.folder !== to) moveFolder(d.folder, to); } else if (to) void moveFiles(d.files, to).then((r) => show(`Moved ${plural(r.moved, "file")}.`), failed); };
  const folderMenu = (r: { _id: string; projectId: string; folders: Array<{ _id: string; parentId: string | null; title: string }> }, f: { _id: string; parentId: string | null; title: string }, files: number) => {
    const inside = new Set(under(r.folders as unknown as GFolder[], f._id).map((x) => x._id));
    const spots = r.folders.filter((x) => !inside.has(x._id) && x._id !== f.parentId);
    return <>
      <MenuItem icon={<Icon name="folder-plus" size={16} />} onSelect={() => newFolder(r._id, r.projectId, f._id)}>New folder inside…</MenuItem>
      <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => rename(f._id, f.title)}>Rename…</MenuItem>
      {(spots.length > 0 || f.parentId) && <MenuSub icon={<Icon name="arrow-right" size={16} />} label="Move to">
        {f.parentId && <MenuItem icon={<Icon name="home" size={16} />} onSelect={() => moveFolder(f._id, null)}>The top of the page</MenuItem>}
        {spots.map((x) => <MenuItem key={x._id} icon={<Icon name="folder" size={16} />} onSelect={() => moveFolder(f._id, x._id)}>{pathOf(r.folders as unknown as GFolder[], x._id).map((y) => y.title).join(" › ")}</MenuItem>)}
      </MenuSub>}
      <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void takeOut(r, f, files)}>Remove…</MenuItem>
    </>;
  };
  const treeMenu = (r: TreeRow, f: TreeRow["folders"][number] | null) => (f ? folderMenu(r, f, r.folders.filter((x) => x._id === f._id).reduce((n, x) => n + x.files, 0)) : <>
    <MenuItem icon={<Icon name="folder-plus" size={16} />} onSelect={() => newFolder(r._id, r.projectId, null)}>New folder…</MenuItem>
    <MenuItem icon={<Icon name="briefcase" size={16} />} onSelect={() => navigate(`/projects/${r.projectId}`)}>Open the project</MenuItem>
  </>);
  const dropped = useRef<((files: File[], into: string | null) => void) | null>(null); // the open page's own uploader
  const treeNode = (onGo?: () => void) => <Tree rows={list?.deliveries} projectId={projectId} folder={folder} area={area ?? (projectId ? null : "clients")} onNew={(a) => setAsking(a === "oneoffs" ? { k: "oneoff" } : { k: "pick", area: a })} menuFor={treeMenu}
    dropOn={(_r, to, d) => dropOn(to, d)} dropFiles={(r, to, files) => { if (r.projectId === projectId) dropped.current?.(files, to); else show("Open that delivery first, then drop the files."); }} onClose={() => setTree(false)} onGo={onGo} />;

  return (
    <>
      {projectId ? <One key={projectId} projectId={projectId} folder={folder} file={params.get("file")} renew={params.has("renew")} narrow={narrow} tree={tree && !narrow ? treeNode() : null} onTree={() => setTree(true)} panel={narrow ? sheet === "panel" : panel} setPanel={setPanel}
        show={show} confirm={confirm} folderMenu={folderMenu} newFolder={newFolder} moveFiles={moveFiles} dropOn={dropOn} dropped={dropped} />
        : <Covers list={list} area={area ?? "clients"} client={params.get("client")} tree={tree && !narrow ? treeNode() : null} onTree={() => setTree(true)} onNew={(a) => setAsking(a === "oneoffs" ? { k: "oneoff" } : { k: "pick", area: a })} />}
      {narrow && sheet === "tree" && <Modal label="Delivery folders" onClose={() => setSheet(null)} slideOut><div className="dv-sheet">{treeNode(() => setSheet(null))}</div></Modal>}
      {asking?.k === "pick" && <PickProject area={asking.area} have={new Set((list?.deliveries ?? []).map((x) => x.projectId as string))} onOneOff={() => setAsking({ k: "oneoff" })} onClose={() => setAsking(null)} show={show} />}
      {asking?.k === "oneoff" && <OneOff onClose={() => setAsking(null)} onPick={() => setAsking({ k: "pick", area: "oneoffs" })} />}
      {asking?.k === "name" && <AskName {...asking} onClose={() => setAsking(null)} />}
      {confirmNode}{toast}
    </>
  );
}

/** A project that has no delivery yet. */
function PickProject({ area, have, onOneOff, onClose, show }: { area: Area; have: Set<string>; onOneOff: () => void; onClose: () => void; show: (t: string) => void }) {
  const board = useQuery(api.homes.projectsBoard);
  const ensure = useMutation(api.delivery.ensure);
  const [q, setQ] = useState("");
  const rows = (board?.projects ?? []).filter((p) => !have.has(p._id) && (area === "oneoffs" ? !p.clientId : true) && `${p.label} ${p.client ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Modal onClose={onClose} label="New delivery" width={520}><div className="crm-dialog hm-pick">
      <DialogHeader eyebrow="New delivery" title="Which project?" body="Each project has one delivery: its finished videos, photos, logos and anything else you hand over." onClose={onClose} />
      <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a project" aria-label="Find a project" />
      <div className="hm-list">{board === undefined ? <SkeletonRows n={4} /> : rows.length === 0 ? <p className="secondary">{q ? "Nothing matches." : "Every project has one."}</p> : rows.map((p) => <button key={p._id} className="hm-row" onClick={() => void ensure({ projectId: p._id }).then(() => { onClose(); navigate(`/delivery/${p._id}`); }, (e) => show(errLine(e)))}><Icon name="briefcase" size={20} /><span className="t"><b>{p.label}</b><span className="secondary">{p.client ?? "One-off"}</span></span></button>)}</div>
      <div className="dfoot"><Button variant="ghost" icon="plus" onClick={onOneOff}>New one-off</Button></div>
    </div></Modal>
  );
}
function OneOff({ onClose, onPick }: { onClose: () => void; onPick: () => void }) {
  const create = useMutation(api.library.createProject), ensure = useMutation(api.delivery.ensure);
  const board = useQuery(api.homes.projectsBoard);
  const some = (board?.projects ?? []).some((p) => !p.clientId);
  return <AskName title="New one-off" body="A project with no client. It also shows on your Projects page." label="Name" yes="Make it" onClose={onClose} extra={some ? <button type="button" className="btn ghost" onClick={onPick}>Use one I have</button> : undefined}
    save={async (name) => { const id = await create({ name }); await ensure({ projectId: id }); navigate(`/delivery/${id}`); }} />;
}

// ---------- every delivery, by its cover ----------

function Covers({ list, area, client, tree, onTree, onNew }: { list: ReturnType<typeof useQuery<typeof api.delivery.list>>; area: Area; client: string | null; tree: React.ReactNode; onTree: () => void; onNew: (a: Area) => void }) {
  const [f, setF] = useState<"all" | "draft" | "ending">("all");
  const all = (list?.deliveries ?? []).filter((r) => (area === "oneoffs" ? !r.client : !!r.client) && (!client || area !== "clients" || r.client?._id === client));
  const draft = (r: ListRow) => r.state === "draft" || r.changed;
  const rows = all.filter((r) => f === "all" || (f === "draft" ? draft(r) : r.endingSoon));
  const groups = area === "clients" ? [...new Map(rows.map((r) => [r.client!._id as string, r.client!.name])).entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => ({ id, name, rows: rows.filter((r) => r.client!._id === id) })) : [{ id: "all", name: null, rows }];
  const name = client && area === "clients" ? all[0]?.client?.name ?? "Client" : AREAS.find(([k]) => k === area)![1];
  const card = (r: ListRow) => (
    <a key={r._id} className="dv-cover" {...linkProps(`/delivery/${r.projectId}`)}>
      <span className="pic">{r.cover ? <img src={r.cover} alt="" loading="lazy" /> : <Icon name="package" size={24} />}
        {r.state === "draft" ? <StatusChip tone="neutral">Draft</StatusChip> : r.state === "ended" ? <StatusChip tone="neutral">Ended</StatusChip> : r.endingSoon ? <StatusChip tone="warning">Ends {longDay(r.keptUntil!)}</StatusChip> : r.changed ? <StatusChip tone="accent">Unpublished changes</StatusChip> : null}</span>
      <b>{r.name}</b>
      <span className="s">{[area === "projects" ? r.client?.name : null, r.files ? plural(r.files, "file") : "Nothing in it yet"].filter(Boolean).join(" · ")}</span>
    </a>
  );
  return (
    <>
      <TopBar><span className="here">Delivery</span></TopBar>
      <div className={`dv-shell${tree ? " t" : ""}`}>
        {tree}
        <div className="dv-mid"><div className="dv-list">
          <header>{!tree && <IconButton icon="folder" label="Open the folder menu" iconSize={20} onClick={onTree} />}<div><h1>{name}</h1><p>{area === "clients" && !client ? "Finished files, kept for each client." : area === "clients" ? plural(all.length, "delivery", "deliveries") : area === "projects" ? "Every client project with a delivery." : "Projects with no client."}</p></div><span className="sp" /><Button variant="primary" icon="plus" onClick={() => onNew(area)}>{area === "oneoffs" ? "New one-off" : "New delivery"}</Button></header>
          <nav className="wp-tabstrip" aria-label="Clients, projects or one-offs">{AREAS.map(([k, l]) => <a key={k} {...linkProps(`/delivery?area=${k}`)} aria-current={area === k && !client ? "page" : undefined}>{l}</a>)}</nav>
          <PillTabs label="Which deliveries" value={f} onChange={setF} items={[{ key: "all", label: "All", count: all.length }, { key: "draft", label: "Not published", count: all.filter(draft).length }, { key: "ending", label: "Ending soon", count: all.filter((r) => r.endingSoon).length }]} />
          {list === undefined ? <SkeletonRows n={4} /> : rows.length === 0 ? <EmptyState icon="package" title={all.length ? "Nothing here." : area === "oneoffs" ? "No one-offs yet." : "No deliveries yet."} body={all.length ? undefined : "Make one, add the finished files, and send a link."} actions={all.length ? undefined : <Button variant="primary" onClick={() => onNew(area)}>{area === "oneoffs" ? "New one-off" : "New delivery"}</Button>} />
            : groups.map((g) => <section key={g.id} aria-label={g.name ?? name}>{g.name && !client && <h2><a {...linkProps(`/delivery?area=clients&client=${g.id}`)}>{g.name}</a><small>{plural(g.rows.length, "project")}</small></h2>}<div className="dv-covers">{g.rows.map(card)}</div></section>)}
        </div></div>
      </div>
    </>
  );
}

// ---------- one delivery ----------

function One({ projectId, folder, file, renew, narrow, tree, onTree, panel, setPanel, show, confirm, folderMenu, newFolder, moveFiles, dropOn, dropped }: {
  projectId: string; folder: string | null; file: string | null; renew: boolean; narrow: boolean; tree: React.ReactNode; onTree: () => void; panel: boolean; setPanel: (on: boolean) => void;
  show: (t: string) => void; confirm: ReturnType<typeof useConfirm>[0];
  folderMenu: (r: { _id: string; projectId: string; folders: GFolder[] }, f: GFolder, files: number) => React.ReactNode; newFolder: (deliveryId: string, pid: string, parent: string | null) => void;
  moveFiles: (ids: string[], to: string | null) => Promise<{ moved: number }>; dropOn: (to: string | null, d: Dragged) => void; dropped: React.MutableRefObject<((files: File[], into: string | null) => void) | null>;
}) {
  const g = useDelivery(projectId);
  const ensure = useMutation(api.delivery.ensure);
  const bare = (body: React.ReactNode, label?: string) => <><TopBar><a {...linkProps("/delivery")}>Delivery</a>{label && <><Sep /><span className="here">{label}</span></>}</TopBar><div className={`dv-shell${tree ? " t" : ""}`}>{tree}<div className="dv-mid"><div className="dv-list">{body}</div></div></div></>;
  if (g === undefined) return bare(<SkeletonRows n={4} />);
  if (g === null) return bare(<EmptyState icon="package" title="That project isn't here." actions={<Button onClick={() => navigate("/delivery")}>All deliveries</Button>} />);
  if (!g.delivery) return bare(<EmptyState icon="package" title={`${g.project.label} has no delivery yet.`} body="A page for this project's finished videos, photos and files, kept apart from Review." actions={<Button variant="primary" onClick={() => void ensure({ projectId }).catch((e) => show(errLine(e)))}>Make the delivery</Button>} />, g.project.label);
  return <Editing {...{ projectId, folder, file, renew, narrow, tree, onTree, panel, setPanel, show, confirm, folderMenu, newFolder, moveFiles, dropOn, dropped, g }} d={g.delivery} />;
}

function Editing({ projectId, folder, file, renew, narrow, tree, onTree, panel, setPanel, show, confirm, folderMenu, newFolder, moveFiles, dropOn, dropped, g, d }: Parameters<typeof One>[0] & { g: Data; d: NonNullable<Data["delivery"]> }) {
  const setLook = useMutation(api.delivery.setLook), editItem = useMutation(api.delivery.editItem), editAsset = useMutation(api.delivery.editAsset), addFolder = useMutation(api.delivery.addAlbum);
  const [dialog, setDialog] = useState<null | "publish" | "renew" | "term" | "dropbox" | "cuts">(renew ? "renew" : null);
  const [preview, setPreview] = useState(false);
  const ups = useUploads(d._id, show), pics = usePictures(d._id);
  const picker = useRef<HTMLInputElement>(null), coverPick = useRef<HTMLInputElement>(null), logoPick = useRef<HTMLInputElement>(null);
  const items = d.items as unknown as GFolder[];
  const shown = useMemo(() => (preview ? published(items) : items), [preview, items]);
  const here = items.find((i) => i._id === folder) ?? null;
  const links = useLinks(d._id);
  const mark = ((links ?? []).find((l) => l.on && (l.itemId ?? null) === (here?._id ?? null) && l.watermark)?.watermark ?? null) as Mark | null;
  const waiting = items.flatMap((i) => i.assets).filter((x) => !x.published).length;
  useStills(d._id, items.flatMap((i) => i.assets).filter((x) => x.wantsPicture));
  const failed = (e: unknown) => show(errLine(e));
  const look = (c: Omit<Parameters<typeof setLook>[0], "deliveryId">) => void setLook({ deliveryId: d._id, ...c }).catch(failed);
  const go = (f: string | null, x: string | null = null) => navigate(`/delivery/${projectId}${f || x ? "?" : ""}${[f && `folder=${f}`, x && `file=${x}`].filter(Boolean).join("&")}`);
  /** Where new files go: the folder that's open, or one named Files when none is. */
  const into = async (at: string | null) => at ?? items.find((i) => !i.parentId && i.title === "Files")?._id ?? (await addFolder({ deliveryId: d._id, title: "Files" }));
  const upload = (files: File[], at: string | null) => { if (files.length) void into(at).then((id) => ups.add(files, id), failed); };
  useEffect(() => { dropped.current = upload; return () => { dropped.current = null; }; });
  const take = (e: React.ChangeEvent<HTMLInputElement>) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; return f; };
  const saveCover = async (f: File | undefined) => { if (!f) return; show("Saving the cover…"); try { await pics.save(await coverPicture(f), "cover"); show("Cover changed."); } catch (e) { failed(e); } };
  const saveLogo = async (f: File | undefined) => { if (!f) return; try { await pics.save(f, "logo"); show("Logo changed."); } catch (e) { failed(e); } };
  const out = async (files: string[], folders: string[]) => {
    const n = files.length + folders.length;
    if (!(await confirm({ title: `Remove ${plural(n, "item")}?`, body: `${n === 1 ? "It leaves" : "They leave"} the page${folders.length ? " with everything inside" : ""}. Files in Dropbox and Review aren't deleted.`, yes: "Remove" }))) return false;
    try { if (files.length) await moveFiles(files, null); for (const f of folders) await removeOne(f); return true; } catch (e) { failed(e); return false; }
  };
  const removeItem = useMutation(api.delivery.removeItem);
  const removeOne = (id: string) => removeItem({ itemId: id as Id<"deliveryItems"> });
  const day = (id: string | null | undefined, on: (v: Id<"shoots"> | null) => void) => g.shoots.length > 0 && <MenuSub icon={<Icon name="calendar" size={16} />} label="Shoot day">
    <MenuItem checked={!id} onSelect={() => on(null)}>None</MenuItem>{g.shoots.map((s) => <MenuItem key={s._id} checked={id === s._id} onSelect={() => on(s._id)}>{longDay(s.date)}{s.location ? ` · ${s.location}` : ""}</MenuItem>)}
  </MenuSub>;
  const spots = (ids: string[], done?: () => void) => items.filter((i) => i._id !== here?._id).map((i) => <MenuItem key={i._id} icon={<Icon name="folder" size={16} />} onSelect={() => void moveFiles(ids, i._id).then((r) => { show(`Moved ${plural(r.moved, "file")} to ${i.title}.`); done?.(); }, failed)}>{pathOf(items, i._id).map((x) => x.title).join(" › ")}</MenuItem>);
  const folderOf = (x: GFile) => items.find((i) => i.assets.some((y) => y._id === x._id));
  const addMenu = <>
    <MenuItem icon={<Icon name="upload" size={16} />} onSelect={() => picker.current?.click()}>Upload from this {narrow ? "phone" : "computer"}…</MenuItem>
    <MenuItem icon={<Icon name="folder" size={16} />} onSelect={() => setDialog("dropbox")}>From the project's Dropbox…</MenuItem>
    <MenuItem icon={<Icon name="review" size={16} />} onSelect={() => setDialog("cuts")}>A cut from Review…</MenuItem>
  </>;
  const tools: Tools = {
    setTitle: (title) => look({ title }), setDescription: (description) => look({ description }),
    cover: <Menu align="end" label="Cover" trigger={(p) => <button type="button" className="hpill" {...p}><Icon name="image" size={16} />Cover</button>}>
      <MenuItem icon={<Icon name="upload" size={16} />} onSelect={() => coverPick.current?.click()}>Upload a picture…</MenuItem><MenuSep />
      <MenuItem checked={d.look.cover === "auto"} onSelect={() => look({ cover: "auto" })}>First picture on the page</MenuItem>
      {d.look.cover === "file" && <MenuItem checked>The file you picked</MenuItem>}{d.look.cover === "upload" && <MenuItem checked>The picture you uploaded</MenuItem>}
      <MenuItem checked={d.look.cover === "none"} onSelect={() => look({ cover: "none" })}>No cover</MenuItem>
    </Menu>,
    logo: <Menu label="Logo" trigger={(p) => <button type="button" className="lch" aria-label="Change the logo" {...p}><Icon name="image" size={20} /><span>Logo</span></button>}>
      <MenuItem icon={<Icon name="upload" size={16} />} onSelect={() => logoPick.current?.click()}>Upload a logo…</MenuItem>
      <MenuItem checked={d.look.logo === "auto"} onSelect={() => look({ logo: "auto" })}>{g.project.client ? "The client's own logo" : "No logo"}</MenuItem>
    </Menu>,
    add: <>
      <Button size="sm" className="ctl" aria-label="New folder" onClick={() => newFolder(d._id, projectId, here?._id ?? null)}><Icon name="folder-plus" size={16} /><span className="w">New folder</span></Button>
      <Menu align="end" label="Add files" trigger={(p) => <Button size="sm" className="ctl" {...p}><Icon name="plus" size={16} />Add files</Button>}>{addMenu}</Menu>
    </>,
    folderMenu: (f) => <>{folderMenu({ _id: d._id, projectId, folders: items }, f, under(items, f._id).reduce((n, i) => n + i.assets.length, 0))}{day(f.shootId, (shootId) => void editItem({ itemId: f._id as Id<"deliveryItems">, shootId }).catch(failed))}</>,
    fileMenu: (x) => { const f = folderOf(x); return <>
      {(x.media === "photo" || x.media === "video") && <MenuItem icon={<Icon name="image" size={16} />} onSelect={() => look({ cover: { assetId: x._id as Id<"deliveryAssets"> } })}>Use as the page's cover</MenuItem>}
      {f && (x.media === "photo" || x.media === "video") && <MenuItem icon={<Icon name="folder" size={16} />} checked={f.coverId === x._id ? true : undefined} onSelect={() => void editItem({ itemId: f._id as Id<"deliveryItems">, coverId: x._id as Id<"deliveryAssets"> }).then(() => show(`It's ${f.title}'s picture now.`), failed)}>Use as the folder's picture</MenuItem>}
      {items.length > 1 && <MenuSub icon={<Icon name="arrow-right" size={16} />} label="Move to">{spots([x._id])}</MenuSub>}
      {day(x.shootId, (shootId) => void editAsset({ assetId: x._id as Id<"deliveryAssets">, shootId }).catch(failed))}
      <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void out([x._id], [])}>Remove from Delivery…</MenuItem>
    </>; },
    many: (ids, clear) => { const folders = ids.filter((id) => items.some((i) => i._id === id)), files = ids.filter((id) => !folders.includes(id)); return <>
      {files.length > 0 && !folders.length && items.length > 1 && <Menu align="end" side="top" label="Move to" trigger={(p) => <Button size="sm" {...p}>Move to</Button>}>{spots(files, clear)}</Menu>}
      <Button size="sm" onClick={() => void out(files, folders).then((ok) => { if (ok) clear(); })}>Remove</Button>
    </>; },
    dropOn,
    dropBefore: (before, x) => { if (!("files" in x)) return; const f = items.find((i) => i.assets.some((y) => y._id === before)); const ids = x.files.filter((id) => id !== before && f?.assets.some((y) => y._id === id)); void (async () => { for (const id of ids) await editAsset({ assetId: id as Id<"deliveryAssets">, before: before as Id<"deliveryAssets"> }); })().catch(failed); },
    dropFiles: upload,
    empty: <div className="dv-drop"><Icon name="upload" size={24} /><b>{here ? "This folder is empty" : "Nothing here yet"}</b><p>{narrow ? "Add videos, photos, logos, audio, any kind of file." : "Drop videos, photos, logos, audio or any kind of file here."}</p><Menu align="center" label="Add files" trigger={(p) => <Button variant="primary" size="sm" icon="plus" {...p}>Add files</Button>}>{addMenu}</Menu></div>,
  };
  const state = d.state === "draft" ? "Draft" : d.state === "ended" ? "Ended" : d.changed ? null : "Published"; // with changes waiting, the button says so
  const controls = <>
    {state && <span className="ws-save saved hide-sm">{state}</span>}
    <Button size="sm" variant="ghost" className="hide-sm" onClick={() => setPreview(!preview)}>{preview ? "Back to editing" : "Preview"}</Button>
    {!panel && <Button size="sm" onClick={() => setPanel(true)}><Icon name="share" size={16} />Share</Button>}
    <Button size="sm" variant="primary" disabled={d.state !== "draft" && !d.changed} onClick={() => setDialog("publish")}>{d.state === "draft" ? "Publish" : narrow ? "Publish" : "Publish changes"}</Button>
  </>;
  const inPage = narrow || inApp(); // the apps and a phone have no room for (or no) top bar
  const panelNode = <Panel g={g} d={d} here={here} show={show} onClose={() => setPanel(false)} onDialog={setDialog} />;
  return (
    <>
      <TopBar right={inPage ? undefined : controls}><a {...linkProps("/delivery")}>Delivery</a><Sep />{g.project.client && <><a {...linkProps(`/delivery?area=clients&client=${g.project.client._id}`)}>{g.project.client.name}</a><Sep /></>}<span className="here">{g.project.label}</span></TopBar>
      <div className={`dv-shell${tree ? " t" : ""}${panel && !narrow ? " p" : ""}`}>
        {tree}
        <div className="dv-mid">
          {(inPage || !tree) && <div className="dv-ctl">{!tree && <Button size="sm" onClick={onTree}><Icon name="folder" size={16} />Folders</Button>}<span className="sp" />{inPage && controls}</div>}
          {preview && <div className="dv-pre"><Icon name="eye" size={16} /><span>This is what people see: only what's published.</span><button type="button" onClick={() => setPreview(false)}>Back to editing</button></div>}
          <Gallery page={d.page} folders={shown} at={folder} go={(f) => go(f)} downloads mark={mark} tools={preview ? undefined : tools} open={file} onOpen={(x) => go(folder, x)} talking={{ as: "owner", deliveryId: d._id }}
            top={d.state === "ended" ? <div className="dv-note"><Icon name="alert" size={16} /><span>This delivery ended{d.keptUntil ? ` ${longDay(d.keptUntil)}` : ""}, so nobody else can see it. Nothing was deleted. Change its date to bring it back.</span><Button size="sm" onClick={() => setDialog("term")}>Change the date</Button></div>
              : d.state === "published" && waiting > 0 && !preview && !panel ? <div className="dv-note"><Icon name="info" size={16} /><span>{plural(waiting, "new file")} people can't see yet.</span><Button size="sm" onClick={() => setDialog("publish")}>Publish</Button></div> : undefined} />
        </div>
        {panel && !narrow && panelNode}
      </div>
      {panel && narrow && <Modal label="Sharing and settings" onClose={() => setPanel(false)} slideOut><div className="dv-sheet">{panelNode}</div></Modal>}
      <input ref={picker} type="file" multiple hidden onChange={(e) => upload(take(e), here?._id ?? null)} />
      <input ref={coverPick} type="file" accept="image/*" hidden onChange={(e) => void saveCover(take(e)[0])} />
      <input ref={logoPick} type="file" accept="image/svg+xml,image/png,image/jpeg,image/webp" hidden onChange={(e) => void saveLogo(take(e)[0])} />
      {ups.node}
      {(dialog === "dropbox" || dialog === "cuts") && <AddFiles projectId={projectId} from={dialog} hasDropbox={g.project.dropbox} where={here?.title ?? "Files"} into={() => into(here?._id ?? null)} onClose={() => setDialog(null)} show={show} />}
      {dialog === "publish" && <Publish d={d} fresh={waiting} onClose={() => setDialog(null)} show={show} />}
      {dialog === "renew" && <Renewal d={d} onClose={() => setDialog(null)} show={show} />}
      {dialog === "term" && <Term d={d} onClose={() => setDialog(null)} show={show} />}
    </>
  );
}

/** Only what's published, without folders that would be empty: the server's own rule for people with a link. */
function published(all: GFolder[]): GFolder[] {
  const live = all.filter((i) => i.published !== false).map((i) => ({ ...i, assets: i.assets.filter((x) => x.published).map((x) => ({ ...x, published: undefined })) }));
  const ok = (i: GFolder) => pathOf(live, i._id).length === pathOf(all, i._id).length && under(live, i._id).some((x) => x.assets.length);
  return live.filter(ok).filter((i) => !i.parentId || kidsOf(live, i.parentId).includes(i));
}
