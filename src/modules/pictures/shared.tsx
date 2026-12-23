// C-153, C-184 (Heston, Dec 23): the pieces the Gallery and every "Pictures" place use: a grid, one picture opened, "Link to", "Move to a
// folder", picking pictures for a thing, and the block that shows what's linked to a thing (PicturesOn), on its page or
// in a window. The rules are the server's (convex/lib/pictures.ts); nothing here is shown to anyone without Shoots.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps } from "../../lib/router";
import { usePerms } from "../../lib/teamAccess";
import { DELETE_AT_ONCE, fileName, inSteps, KIND_ICON, kindOf, pics, savePicture, sendPicture, TOOL_NAME, type Folder, type Kind, type Shown, type Which } from "../../lib/pictures";
import { downloadZip, zipProblem, type Progress } from "../../lib/download";
import { Modal, useConfirm } from "../../ui/kit";
import { Button, ButtonLink, Card, DialogHeader, EmptyState, IconButton, SectionHead, SkeletonRows } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { uploadToStorage } from "../docs/pages/common";

export type Show = (t: string) => void;
/** What's being linked, moved or deleted. */
export type What = { ids: string[]; label: string } | { folderId: string; label: string };

/** Who has the Gallery: the owner, or a team member with Shoots who isn't an Editor. (The server checks again.) */
export function useHasPictures(): boolean {
  const p = usePerms();
  return !p.loading && !!p.perms.shoots && p.role !== "editor";
}
/** Keeps the last answer up while the next one loads. */
export function useKept<T>(now: T | undefined): T | undefined {
  const last = useRef<T | undefined>(undefined);
  if (now !== undefined) last.current = now;
  return now ?? last.current;
}
const when = (t: number) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/** Uploading from this computer, one after another. `after` gets each new picture's id. */
export function useUpload(show: Show, at: { folderId?: string; to?: { kind: Kind; id: string } } = {}) {
  const url = useMutation(api.pictures.uploadUrl), save = useMutation(api.pictures.save);
  const [busy, setBusy] = useState<string | null>(null);
  const send = async (list: FileList | File[] | null) => {
    const files = [...(list ?? [])];
    if (!files.length || busy) return;
    let ok = 0, why: string | null = null;
    for (const [i, f] of files.entries()) {
      setBusy(files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : "Uploading…");
      try { await sendPicture(f, { url: () => url({}), put: uploadToStorage, save: (a) => save({ ...a, ...at }) }); ok++; } catch (e) { why ??= errLine(e); }
    }
    setBusy(null);
    show(why ? (files.length > 1 ? `Added ${ok} of ${files.length}. ${why}` : why) : `Added ${pics(ok)}.`);
  };
  return { send, busy };
}
export function UploadButton({ up, variant, size, label = "Upload" }: { up: ReturnType<typeof useUpload>; variant?: "primary" | "ghost"; size?: "sm"; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <Button variant={variant} size={size} icon="upload" disabled={!!up.busy} onClick={() => input.current?.click()}>{up.busy ?? label}</Button>
    <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; void up.send(f); }} />
  </>;
}

// ---------- saving to this device (C-184) ----------

/** One picture as it is, or several as one zip. `all`: everything in a folder, a client or a project, not only what's on screen. */
export function useSave(show: Show) {
  const convex = useConvex();
  const [busy, setBusy] = useState<Progress | "one" | null>(null);
  const some = async (all: Shown[], name: string) => {
    const got = all.filter((p) => p.url);
    if (busy || !got.length) return;
    if (got.length === 1) { setBusy("one"); try { await savePicture(got[0]!); show("Downloaded."); } catch (e) { show(errLine(e)); } finally { setBusy(null); } return; }
    if (zipProblem(got.map(() => ({ bytes: 3e6 })))) { show("That's more than a phone can save in one go. Pick fewer, or download them on a computer."); return; }
    setBusy({ done: 0, total: 0, file: "", files: 1, ofFiles: got.length });
    try {
      const r = await downloadZip(got.map((p) => ({ name: p.name, bytes: null, url: async () => ({ url: p.url!, name: fileName(p.name, await kindOf(p.url!)) }) })), `${name}.zip`, setBusy, { skip: true });
      if (r) show(r.missed.length ? `Downloaded ${pics(got.length - r.missed.length)}. ${r.missed.length} couldn't be fetched.` : `Downloaded ${pics(got.length)}.`);
    } catch (e) { show(errLine(e)); } finally { setBusy(null); }
  };
  const all = async (which: Which, name: string) => {
    if (busy) return;
    const got: Shown[] = [];
    try {
      let cursor: string | null = null;
      do { const r: { pictures: Shown[]; next: string | null } | null = await convex.query(api.pictures.library, { ...which, cursor }); got.push(...(r?.pictures ?? [])); cursor = r?.next ?? null; } while (cursor && got.length < 2000);
    } catch (e) { show(errLine(e)); return; }
    await some(got, name);
  };
  const node = busy && busy !== "one" ? createPortal(<div className="dv-prog" role="status"><span className="t"><b>Downloading {busy.files} of {busy.ofFiles}</b><span>{busy.file}</span></span><span className="n" /><span className="bar" aria-hidden><i style={{ width: `${Math.round((100 * busy.files) / busy.ofFiles)}%` }} /></span></div>, document.body) : null;
  return { some, all, busy: !!busy, node };
}

// ---------- a grid ----------

/** Pictures being dragged onto a folder (their ids). */
const DRAGGED = "application/x-wp-pictures";
/** One picture in a grid. While picking, a tap picks it; otherwise a tap opens it and the tick starts picking. */
export function Tile({ p, onOpen, picked, picking, onPick, extra, drag }: { p: Shown; onOpen?: () => void; picked?: boolean; picking?: boolean; onPick?: () => void; extra?: React.ReactNode; drag?: () => string[] }) {
  return (
    <figure className={`pic-tile${picked ? " on" : ""}${picking ? " picking" : ""}`} draggable={!!drag} onDragStart={drag && ((e) => { e.dataTransfer.setData(DRAGGED, JSON.stringify(drag())); e.dataTransfer.effectAllowed = "move"; })}>
      <button type="button" className="pic-open" onClick={picking ? onPick : onOpen} aria-label={picking ? `${picked ? "Leave out" : "Pick"} ${p.name}` : `Open ${p.name}`} aria-pressed={picking ? !!picked : undefined}>
        {p.thumb ? <img src={p.thumb} alt="" loading="lazy" draggable={false} /> : <Icon name="image" size={24} />}
      </button>
      {onPick && <button type="button" role="checkbox" aria-checked={!!picked} aria-label={`Select ${p.name}`} className={`selbox pic-tick${picked ? " on" : ""}`} onClick={onPick}>{picked && <Icon name="check" size={14} />}</button>}
      {extra}
      <figcaption title={p.name}>{p.name}</figcaption>
    </figure>
  );
}

/** The library, or one part of it, a page at a time. Each page starts where the one before ends as it is now, so a new
 *  picture never pushes one out of sight. */
export function LibraryPages(o: {
  which: Which; pages: number; onMore: () => void; onShown: (depth: number, all: Shown[]) => void; render: (p: Shown) => React.ReactNode;
}) {
  return <OnePage {...o} depth={0} cursor={null} />;
}
function OnePage({ depth, cursor, ...o }: Parameters<typeof LibraryPages>[0] & { depth: number; cursor: string | null }) {
  const d = useKept(useQuery(api.pictures.library, { ...o.which, cursor }));
  const { onShown } = o;
  useEffect(() => { if (d) onShown(depth, d.pictures); }, [d, depth, onShown]);
  useEffect(() => () => onShown(depth, []), [depth, onShown]);
  if (d === undefined) return <div className="pic-wide"><SkeletonRows n={depth ? 1 : 4} /></div>;
  if (!d) return null;
  return <>
    {d.pictures.map((p) => o.render(p))}
    {d.next && (depth + 1 < o.pages || !d.pictures.length /* looked through a lot and found none: keep going */ ? <OnePage {...o} depth={depth + 1} cursor={d.next} /> : <div className="pic-wide pic-more"><Button onClick={o.onMore}>Show more</Button></div>)}
  </>;
}
/** The pictures on screen, in order, gathered from the pages. */
export function useShown() {
  const [by, setBy] = useState<Record<number, Shown[]>>({});
  const all = useMemo(() => Object.keys(by).map(Number).sort((a, b) => a - b).flatMap((k) => by[k]!), [by]);
  const [put] = useState(() => (depth: number, list: Shown[]) => setBy((b) => (!list.length && !b[depth]?.length ? b : { ...b, [depth]: list })));
  return { all, put };
}

// ---------- Link to… ----------

/** Pick what the pictures or the folder show on. Stays open, so one lot can go on a shoot and its project. */
export function LinkTo({ what, onClose, show }: { what: What; onClose: () => void; show: Show }) {
  const [text, setText] = useState(""), [q, setQ] = useState(""), [kind, setKind] = useState<Kind | null>(null);
  useEffect(() => { const h = window.setTimeout(() => setQ(text.trim()), 200); return () => clearTimeout(h); }, [text]);
  const d = useKept(useQuery(api.pictureLinks.targets, { ...(q ? { q } : {}), ...(kind ? { kind } : {}) }));
  const one = "folderId" in what ? { folderId: what.folderId } : what.ids.length === 1 ? { id: what.ids[0]! } : null;
  const linked = useQuery(api.pictureLinks.of, one ?? "skip");
  const link = useMutation(api.pictureLinks.link), unlink = useMutation(api.pictureLinks.unlink);
  const [busy, setBusy] = useState<string | null>(null), [done, setDone] = useState<string[]>([]);
  const on = (k: string) => (one ? !!linked?.some((l) => !l.folder && `${l.kind}:${l.itemId}` === k) : done.includes(k));
  const act = async (i: { kind: Kind; id: string; title: string }) => {
    const k = `${i.kind}:${i.id}`, at = { kind: i.kind, itemId: i.id };
    setBusy(k);
    try {
      if (one && on(k)) await unlink({ ...one, ...at });
      else {
        if ("folderId" in what) await link({ folderId: what.folderId, ...at }); else await inSteps(what.ids, (ids) => link({ ids, ...at }));
        setDone((x) => [...x, k]);
        show(`Linked to ${i.title}.`);
      }
    } catch (e) { show(errLine(e)); } finally { setBusy(null); }
  };
  const groups = (d?.kinds ?? []).filter((g) => d!.items.some((i) => i.kind === g.kind));
  return (
    <Modal onClose={onClose} label="Link to" width={640}>
      <div className="lkp">
        <header className="lkp-head"><div><h2>Link {what.label} to…</h2><p>{"folderId" in what ? "It shows there with everything in it, and pictures added to the folder later show too." : "It shows there and stays where it is here. On a client or a project, it shows under that one in the Gallery too."}</p></div><button type="button" className="icon-btn sm" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button></header>
        <label className="lkp-search"><Icon name="search" size={16} /><input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Search shoots, projects, boards, tasks…" aria-label="Search" /></label>
        <div className="lkp-chips" role="group" aria-label="Kind"><button type="button" aria-pressed={!kind} onClick={() => setKind(null)}>All</button>{(d?.kinds ?? []).map((g) => <button key={g.kind} type="button" aria-pressed={kind === g.kind} onClick={() => setKind(g.kind)}>{g.label}</button>)}</div>
        <div className="lkp-list">
          {!d ? <SkeletonRows n={5} /> : !groups.length ? <EmptyState icon="search" title={q ? `Nothing matches “${q}”.` : "Nothing to link to yet."} /> : groups.map((g) => (
            <div key={g.kind} className="lk-group"><p className="lk-cap">{g.label}</p>
              {d.items.filter((i) => i.kind === g.kind).map((i) => { const k = `${i.kind}:${i.id}`, is = on(k); return (
                <div key={k} className={`lk-row${is ? " on" : ""}`}>
                  <Icon name={KIND_ICON[i.kind]} size={16} />
                  <span className="main"><span className="ttl">{i.title}</span>{i.sub && <span className="sub">{i.sub}</span>}</span>
                  {is && <span className="state on">Linked</span>}
                  {is && !one ? null : <Button size="sm" variant={is ? undefined : "primary"} aria-label={`${is ? "Unlink from" : "Link to"} ${i.title}`} disabled={!!busy || (!!one && linked === undefined)} loading={busy === k} onClick={() => void act(i)}>{is ? "Unlink" : "Link"}</Button>}
                </div>
              ); })}
            </div>
          ))}
        </div>
        <footer className="lkp-foot"><p>Linking never moves or copies a picture. Only your team sees it.</p><Button variant="primary" onClick={onClose}>Done</Button></footer>
      </div>
    </Modal>
  );
}

// ---------- Move to a folder ----------

export function NameDialog({ title, value = "", yes, onSave, onClose }: { title: string; value?: string; yes: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(value), [busy, setBusy] = useState(false);
  const go = async () => { if (!name.trim() || busy) return; setBusy(true); try { await onSave(name.trim()); } finally { setBusy(false); } };
  return (
    <Modal onClose={onClose} label={title} width={440}><form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <DialogHeader title={title} onClose={onClose} />
      <input className="input" aria-label="Name" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} placeholder="Name" />
      <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit" loading={busy} disabled={!name.trim()}>{yes}</Button></div>
    </form></Modal>
  );
}

export function MoveTo({ ids, label, from, onClose, onMoved, show }: { ids: string[]; label: string; /** The folder they're in; "" when they're in different ones. */ from?: string | null; onClose: () => void; onMoved?: () => void; show: Show }) {
  const folders = useQuery(api.pictures.folders, {});
  const move = useMutation(api.pictures.move), add = useMutation(api.pictures.addFolder);
  const [busy, setBusy] = useState<string | null>(null), [name, setName] = useState("");
  const go = async (folderId: string | null, said: string, key: string) => {
    setBusy(key);
    try { await inSteps(ids, (some) => move({ ids: some, folderId })); show(said); onMoved?.(); onClose(); } catch (e) { show(errLine(e)); setBusy(null); }
  };
  const make = async () => {
    const n = name.trim(); if (!n || busy) return;
    setBusy("new");
    try { await go(await add({ name: n }), `Moved to ${n}.`, "new"); } catch (e) { show(errLine(e)); setBusy(null); }
  };
  return (
    <Modal onClose={onClose} label="Move to a folder" width={480}>
      <div className="lkp">
        <header className="lkp-head"><div><h2>Move {label} to…</h2><p>Links stay as they are.</p></div><button type="button" className="icon-btn sm" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button></header>
        <form className="pic-new" onSubmit={(e) => { e.preventDefault(); void make(); }}><input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="New folder" aria-label="New folder's name" /><Button type="submit" variant="primary" icon="folder-plus" disabled={!name.trim() || !!busy} loading={busy === "new"}>Make and move</Button></form>
        <div className="lkp-list pic-short">
          {folders === undefined ? <SkeletonRows n={4} /> : <>
            {from != null && <div className="lk-row"><Icon name="image" size={16} /><span className="main"><span className="ttl">No folder</span></span><Button size="sm" disabled={!!busy} loading={busy === "none"} onClick={() => void go(null, "Taken out of the folder.", "none")}>Move</Button></div>}
            {folders.filter((f) => f._id !== from).map((f) => <div key={f._id} className="lk-row"><Icon name="folder" size={16} /><span className="main"><span className="ttl">{f.name}</span><span className="sub">{pics(f.count)}</span></span><Button size="sm" aria-label={`Move to ${f.name}`} disabled={!!busy} loading={busy === f._id} onClick={() => void go(f._id, `Moved to ${f.name}.`, f._id)}>Move</Button></div>)}
          </>}
        </div>
      </div>
    </Modal>
  );
}

/** Asks, then deletes. Says whose they are when they aren't the caller's to delete. */
export function useDelete(show: Show) {
  const remove = useMutation(api.pictures.remove);
  const { team } = usePerms();
  const [ask, node] = useConfirm();
  const may = (all: Shown[]) => !team || all.every((p) => p.mine);
  const go = async (all: Shown[]): Promise<boolean> => {
    if (!all.length || !(await ask({ title: all.length === 1 ? `Delete ${all[0]!.name}?` : `Delete ${pics(all.length)}?`, body: "Deleted from WP for good, and from everything linked to it. A copy still on the phone stays there.", yes: "Delete", danger: true }))) return false;
    try { await inSteps(all.map((p) => p._id), (ids) => remove({ ids }), DELETE_AT_ONCE); show(all.length === 1 ? "Deleted." : `Deleted ${pics(all.length)}.`); return true; } catch (e) { show(errLine(e)); return false; }
  };
  return { may, go, node };
}

// ---------- one picture, opened ----------

export function PictureView({ all, id, onGo, onClose, show }: { all: Shown[]; id: string; onGo: (id: string) => void; onClose: () => void; show: Show }) {
  const i = all.findIndex((p) => p._id === id), p = all[i];
  const rename = useMutation(api.pictures.rename), unlink = useMutation(api.pictureLinks.unlink);
  const links = useQuery(api.pictureLinks.of, p ? { id: p._id } : "skip");
  const folders = useQuery(api.pictures.folders, {});
  const del = useDelete(show), save = useSave(show);
  const [open, setOpen] = useState<"link" | "move" | "name" | null>(null);
  const prev = all[i - 1]?._id, next = all[i + 1]?._id;
  const gone = i < 0;
  useEffect(() => { if (gone) onClose(); }, [gone, onClose]);
  useEffect(() => {
    if (open) return;
    const key = (e: KeyboardEvent) => { if ((e.target as HTMLElement).closest?.("input, textarea")) return; const to = e.key === "ArrowLeft" ? prev : e.key === "ArrowRight" ? next : undefined; if (to) { e.preventDefault(); onGo(to); } };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, [prev, next, open, onGo]);
  if (!p) return null;
  const folder = folders?.find((f) => f._id === p.folderId);
  return (
    <Modal onClose={onClose} label={p.name} width={1040}>
      <div className="pic-view">
        <div className="pic-stage">
          {p.url ? <img src={p.url} alt={p.name} /> : <Icon name="image" size={24} />}
          {prev && <IconButton icon="chevron-left" label="The one before" className="pic-prev" onClick={() => onGo(prev)} />}
          {next && <IconButton icon="chevron-right" label="The next one" className="pic-next" onClick={() => onGo(next)} />}
        </div>
        <div className="pic-side">
          <DialogHeader title={p.name} body={`${TOOL_NAME[p.tool]} · ${when(p.at)} · ${p.by}`} onClose={onClose} />
          {p.facts.length > 0 && <ul className="pic-facts">{p.facts.map((f, n) => <li key={n}>{f}</li>)}</ul>}
          <div className="pic-acts">
            <Button size="sm" variant="primary" icon="link" onClick={() => setOpen("link")}>Link to…</Button>
            <Button size="sm" icon="folder" onClick={() => setOpen("move")}>{p.folderId ? "Move" : "Add to a folder"}</Button>
            <Button size="sm" icon="edit" onClick={() => setOpen("name")}>Rename</Button>
            {p.url && <Button size="sm" icon="download" disabled={save.busy} onClick={() => void save.some([p], p.name)}>Download</Button>}
            {p.url && <a className="btn sm" href={p.url} target="_blank" rel="noreferrer"><Icon name="external" size={16} />Full size</a>}
            {del.may([p]) && <Button size="sm" variant="ghost" icon="trash" onClick={() => void del.go([p])}>Delete</Button>}
          </div>
          {folder && <p className="pic-in"><Icon name="folder" size={14} />In <a {...linkProps(`/production/pictures/${folder._id}`)}>{folder.name}</a></p>}
          <p className="lk-cap">Linked to</p>
          {links === undefined ? <SkeletonRows n={1} /> : !links.length ? <p className="lk-none">Nothing yet.</p> : links.map((l) => (
            <div key={`${l.kind}:${l.itemId}:${l.folder}`} className="lk-row">
              <Icon name={KIND_ICON[l.kind]} size={16} />
              <span className="main"><a className="ttl" {...linkProps(l.path)}>{l.title}</a>{l.folder && <span className="sub">Through its folder</span>}</span>
              {!l.folder && <button type="button" className="icon-btn sm" aria-label={`Unlink from ${l.title}`} title="Unlink" onClick={() => void unlink({ id: p._id, kind: l.kind, itemId: l.itemId }).catch((e) => show(errLine(e)))}><Icon name="close" size={14} /></button>}
            </div>
          ))}
        </div>
      </div>
      {open === "link" && <LinkTo what={{ ids: [p._id], label: p.name }} onClose={() => setOpen(null)} show={show} />}
      {open === "move" && <MoveTo ids={[p._id]} label={p.name} from={p.folderId} onClose={() => setOpen(null)} show={show} />}
      {open === "name" && <NameDialog title="Rename the picture" value={p.name} yes="Save" onClose={() => setOpen(null)} onSave={async (name) => { try { await rename({ id: p._id, name }); setOpen(null); } catch (e) { show(errLine(e)); } }} />}
      {del.node}{save.node}
    </Modal>
  );
}

// ---------- picking pictures for a thing ----------

function PicturePicker({ kind, itemId, where, has, onClose, show }: { kind: Kind; itemId: string; where: string; has: { folders: string[]; pictures: string[] }; onClose: () => void; show: Show }) {
  const folders = useQuery(api.pictures.folders, {});
  const [from, setFrom] = useState("all"), [pages, setPages] = useState(1), [ids, setIds] = useState<string[]>([]), [busy, setBusy] = useState<string | null>(null);
  const link = useMutation(api.pictureLinks.link);
  const folder = folders?.find((f) => f._id === from) ?? null;
  const up = useUpload(show, { ...(folder ? { folderId: folder._id } : {}), to: { kind, id: itemId } });
  const seen = useShown();
  const go = async (key: string, run: () => Promise<unknown>, said: string, close: boolean) => {
    setBusy(key);
    try { await run(); show(said); if (close) onClose(); } catch (e) { show(errLine(e)); } finally { setBusy(null); }
  };
  const flip = (id: string) => setIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <Modal onClose={onClose} label="Add pictures" width={860}>
      <div className="lkp">
        <header className="lkp-head"><div><h2>Add pictures</h2><p>Pick pictures, or a whole folder, to show on {where}. Pictures added to a linked folder later show too.</p></div><button type="button" className="icon-btn sm" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button></header>
        <div className="pic-new">
          <select className="input" aria-label="Which pictures" value={from} onChange={(e) => { setFrom(e.target.value); setPages(1); }}>
            <option value="all">All pictures</option><option value="none">Not in a folder</option>
            {(folders ?? []).map((f) => <option key={f._id} value={f._id}>{f.name} ({f.count})</option>)}
          </select>
          {folder && (has.folders.includes(folder._id) ? <span className="state on pic-linked">Linked</span>
            : <Button variant="primary" icon="folder" disabled={!!busy} loading={busy === "folder"} onClick={() => void go("folder", () => link({ folderId: folder._id, kind, itemId }), `Linked ${folder.name}.`, true)}>Link the whole folder</Button>)}
          <UploadButton up={up} />
        </div>
        {from === "all" && !!folders?.length && <div className="pic-folders small">{folders.map((f) => <FolderCard key={f._id} f={f} onOpen={() => { setFrom(f._id); setPages(1); }} />)}</div>}
        <div className="lkp-list pic-pick"><div className="pic-grid small">
          <LibraryPages key={from} which={folder ? { folderId: folder._id } : from === "none" ? { unfiled: true } : {}} pages={pages} onMore={() => setPages(pages + 1)} onShown={seen.put}
            render={(p) => <Tile key={p._id} p={p} picking picked={ids.includes(p._id) || has.pictures.includes(p._id)} onPick={() => { if (!has.pictures.includes(p._id)) flip(p._id); }} />} />
          {folders !== undefined && !seen.all.length && <p className="lk-none pic-wide">{folder ? "Nothing in this folder yet." : "Pictures you save from the phone's Scout tools, or upload, show here."}</p>}
        </div></div>
        <footer className="lkp-foot"><p>{ids.length ? `${pics(ids.length)} picked` : "Tap pictures to pick them."}</p><Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ids.length || !!busy} loading={busy === "ids"} onClick={() => void go("ids", () => inSteps(ids, (some) => link({ ids: some, kind, itemId })), `Added ${pics(ids.length)}.`, true)}>{ids.length ? `Add ${pics(ids.length)}` : "Add"}</Button></footer>
      </div>
    </Modal>
  );
}

/** `onDrop`: pictures dragged onto it. */
export const FolderCard = ({ f, ...o }: { f: Folder; onOpen?: () => void; onDrop?: (ids: string[]) => void }) =>
  <CoverCard name={f.name} sub={`${pics(f.count)}${f.links ? ` · linked to ${f.links}` : ""}`} cover={f.cover} icon="folder" to={`/production/pictures/${f._id}`} {...o} />;
/** A folder, a client or a project (C-184), with its newest picture. */
export function CoverCard({ name, sub, cover, icon, to, onOpen, onDrop }: { name: string; sub: string; cover: string | null; icon: IconName; to: string; onOpen?: () => void; onDrop?: (ids: string[]) => void }) {
  const [over, setOver] = useState(false);
  const drop = onDrop && {
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes(DRAGGED)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(true); } },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => { setOver(false); const ids = e.dataTransfer.getData(DRAGGED); if (ids) { e.preventDefault(); e.stopPropagation(); onDrop(JSON.parse(ids) as string[]); } },
  };
  const inside = <><span className="pic-cover">{cover ? <img src={cover} alt="" loading="lazy" draggable={false} /> : <Icon name={icon} size={24} />}</span><span className="t"><b>{name}</b><span>{sub}</span></span></>;
  return onOpen ? <button type="button" className="pic-folder" onClick={onOpen}>{inside}</button> : <a className={`pic-folder${over ? " over" : ""}`} {...drop} {...linkProps(to)}>{inside}</a>;
}

// ---------- what's linked to a thing ----------

/** `place`: on a board, puts a picture on it as an item of its own. `bare`: without its own card (in a window or panel). */
export function PicturesOn({ kind, id, where, show, bare, place }: { kind: Kind; id: string; where: string; show: Show; bare?: boolean; place?: (p: Shown) => Promise<void> }) {
  const has = useHasPictures();
  const d = useQuery(api.pictureLinks.on, has ? { kind, itemId: id } : "skip");
  const unlink = useMutation(api.pictureLinks.unlink);
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<string | null>(null), [busy, setBusy] = useState<string | null>(null);
  if (!has || d === null) return null;
  const all = d ? [...d.folders.flatMap((f) => f.pictures), ...d.pictures] : [], n = d ? d.folders.reduce((s, f) => s + f.count, 0) + d.pictures.length : 0;
  const off = (w: { id: string } | { folderId: string }) => void unlink({ ...w, kind, itemId: id }).then(() => show("Unlinked. It's still in the Gallery."), (e) => show(errLine(e)));
  const tile = (p: Shown, single: boolean) => <Tile key={p._id} p={p} onOpen={() => setOpen(p._id)} extra={<span className="pic-over">
    {place && <button type="button" className="icon-btn sm" aria-label={`Put ${p.name} on the board`} title="Put on the board" disabled={!!busy} onClick={() => { setBusy(p._id); void place(p).then(() => show("On the board."), (e) => show(errLine(e))).finally(() => setBusy(null)); }}><Icon name={busy === p._id ? "loader" : "plus"} size={14} /></button>}
    {single && <button type="button" className="icon-btn sm" aria-label={`Unlink ${p.name}`} title="Unlink (it stays in the Gallery)" onClick={() => off({ id: p._id })}><Icon name="close" size={14} /></button>}
  </span>} />;
  const add = <Button size="sm" variant="ghost" icon="plus" onClick={() => setAdding(true)}>Add pictures</Button>;
  const body = d === undefined ? <SkeletonRows n={2} /> : !all.length && !d.folders.length ? <p className="lk-none">Nothing linked yet. Add stills from the Viewfinder, Light Meter or Sun Tracker, or a whole folder of them.</p> : <>
    {d.folders.map((f) => <div key={f._id} className="pic-linkedf">
      <div className="pic-fhead"><Icon name="folder" size={16} /><a {...linkProps(`/production/pictures/${f._id}`)}>{f.name}</a><span className="secondary">{pics(f.count)}</span><span className="sp" /><button type="button" className="icon-btn sm" aria-label={`Unlink the folder ${f.name}`} title="Unlink (the folder stays in the Gallery)" onClick={() => off({ folderId: f._id })}><Icon name="close" size={14} /></button></div>
      {f.pictures.length > 0 && <div className="pic-grid small">{f.pictures.map((p) => tile(p, false))}</div>}
      {f.count > f.pictures.length && <ButtonLink size="sm" variant="ghost" to={`/production/pictures/${f._id}`}>All {f.count}</ButtonLink>}
    </div>)}
    {d.pictures.length > 0 && <div className="pic-grid small">{d.pictures.map((p) => tile(p, true))}</div>}
  </>;
  return <>
    {bare ? <div className="pic-bare"><div className="pic-fhead"><span className="secondary">{n ? pics(n) : ""}</span><span className="sp" />{add}</div>{body}</div>
      : <Card className="pic-on" label="Pictures" head={<SectionHead label="Pictures" count={n || undefined} action={add} />}><div className="pic-body">{body}</div></Card>}
    {adding && d && <PicturePicker kind={kind} itemId={id} where={where} has={{ folders: d.folders.map((f) => f._id), pictures: d.pictures.map((p) => p._id) }} onClose={() => setAdding(false)} show={show} />}
    {open && <PictureView all={all} id={open} onGo={setOpen} onClose={() => setOpen(null)} show={show} />}
  </>;
}

/** The same, in a window: for things whose page has no room for a block (a board, a list, a note). */
export function PicturesModal({ onClose, ...on }: { kind: Kind; id: string; where: string; show: Show; onClose: () => void; place?: (p: Shown) => Promise<void> }) {
  return (
    <Modal onClose={onClose} label="Pictures" width={860}>
      <DialogHeader title="Pictures" body={`On ${on.where}. Only your team sees these.`} onClose={onClose} />
      <PicturesOn {...on} bare />
    </Modal>
  );
}
/** For a page with a menu: whether to offer Pictures there, opening it, and the window itself. */
export function usePicturesWindow(on: { kind: Kind; id: string; where: string; show: Show; place?: (p: Shown) => Promise<void> } | null) {
  const has = useHasPictures();
  const [open, setOpen] = useState(false);
  return { has: has && !!on, open: () => setOpen(true), node: open && has && on ? <PicturesModal {...on} onClose={() => setOpen(false)} /> : null };
}
