// C-153, C-184 (Heston, Dec 23): the Gallery: "all of the saved images organized in folders and projects and clients. Or
// they don't have to be organized". Every still the Scout tools saved, on the phone and here, and ones added here. Select
// several to download, move, link or delete; link a whole folder to a shoot, a project, a board or anything else. A client
// or project shows what's linked to it (convex/lib/pictures.ts), so filing a picture there is linking it.
import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps, navigate } from "../../lib/router";
import { inSteps, KIND_ICON, pics, type Which } from "../../lib/pictures";
import { Sep, TopBar } from "../../shell/Shell";
import { Menu, MenuItem, useConfirm, useToast } from "../../ui/kit";
import { Button, EmptyState, PageHeader, PillTabs, SectionHead } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { CoverCard, FolderCard, LibraryPages, LinkTo, MoveTo, NameDialog, PictureView, Tile, UploadButton, useDelete, useSave, useShown, useUpload, type What } from "./shared";

const HOME = "/production/pictures";
/** `on`: one client's or project's pictures. */
export default function Pictures({ folderId, on: at }: { folderId?: string; on?: { kind: "client" | "project"; id: string } }) {
  const folders = useQuery(api.pictures.folders, {}), groups = useQuery(api.pictures.groups, {});
  const which: Which | null = at ? (at.kind === "client" ? { clientId: at.id } : { projectId: at.id }) : folderId ? { folderId } : null, main = !which;
  const first = useQuery(api.pictures.library, at ? { ...which, cursor: null } : "skip"), group = first?.group ?? null;
  const [toast, show] = useToast();
  const [ask, asking] = useConfirm();
  const [only, setOnly] = useState<"all" | "none">("all"), [pages, setPages] = useState(1);
  const [on, setOn] = useState(false), [ids, setIds] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null), [linking, setLinking] = useState<What | null>(null), [dialog, setDialog] = useState<"new" | "rename" | "move" | null>(null);
  const addFolder = useMutation(api.pictures.addFolder), renameFolder = useMutation(api.pictures.renameFolder), move = useMutation(api.pictures.move), removeFolder = useMutation(api.pictures.removeFolder), link = useMutation(api.pictureLinks.link), unlink = useMutation(api.pictureLinks.unlink);
  const up = useUpload(show, folderId ? { folderId } : at ? { to: at } : {});
  const del = useDelete(show), save = useSave(show);
  const seen = useShown();
  const folder = folderId ? folders?.find((f) => f._id === folderId) : undefined;
  const links = useQuery(api.pictureLinks.of, folderId && folder ? { folderId } : "skip");
  const close = useCallback(() => setOpen(null), []);

  const client = at?.kind === "client" ? groups?.clients.find((c) => c._id === at.id) : undefined, over = at?.kind === "project" ? groups?.clients.find((c) => c.projects.some((p) => p._id === at.id)) : undefined; // a client's projects; a project's client
  const name = folder?.name ?? group?.name ?? (main ? "Gallery" : "…");
  const top = <TopBar><a {...linkProps("/production/tools")}>Scout tools</a><Sep />{main ? <span className="here">Gallery</span> : <><a {...linkProps(HOME)}>Gallery</a><Sep />{over && <><a {...linkProps(`${HOME}?client=${over._id}`)}>{over.name}</a><Sep /></>}<span className="here">{name}</span></>}</TopBar>;
  if (at && first === null) return <>{top}<div className="wp-page prod"><EmptyState icon={at.kind === "client" ? "building" : "folder"} title={`This ${at.kind} isn't here.`} body="It may have been deleted, or it isn't one you can open." actions={<Button onClick={() => navigate(HOME)}>The whole Gallery</Button>} /></div></>;
  if (folderId && folders && !folder) return <>{top}<div className="wp-page prod"><EmptyState icon="folder" title="This folder isn't here any more." body="Its pictures are still in the Gallery." actions={<Button onClick={() => navigate(HOME)}>All pictures</Button>} /></div></>;

  const picked = seen.all.filter((p) => ids.includes(p._id)); // one that's gone from the page leaves the selection
  const stop = () => { setOn(false); setIds([]); };
  const flip = (id: string) => { setOn(true); setIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])); };
  const label = picked.length === 1 ? picked[0]!.name : pics(picked.length);
  const nothing = !seen.all.length && (at ? !!first && !first.pictures.length && !first.next : folders !== undefined && (folder ? folder.count === 0 : folders.every((f) => !f.count) && !!groups && !groups.clients.length && !groups.projects.length));
  const drop = (some: string[], go: (few: string[]) => Promise<unknown>, said: string) => void inSteps(some, go).then(() => { show(said); stop(); }, (e) => show(errLine(e)));
  const card = (kind: "client" | "project", g: { _id: string; name: string; cover: string | null; projects?: unknown[] }) => <CoverCard key={g._id} name={g.name} cover={g.cover} icon={kind === "client" ? "building" : "folder"} to={`${HOME}?${kind}=${g._id}`}
    sub={kind === "project" ? "Project" : g.projects!.length ? `Client · ${g.projects!.length} project${g.projects!.length === 1 ? "" : "s"}` : "Client"} onDrop={(some) => drop(some, (few) => link({ ids: few, kind, itemId: g._id }), `Added ${pics(some.length)} to ${g.name}.`)} />;
  const cards = main && groups ? [...groups.clients.map((c) => card("client", c)), ...groups.projects.map((p) => card("project", p))] : (client?.projects ?? []).map((p) => card("project", p));
  const everything = <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void save.all(which ?? {}, name)}>Download all</MenuItem>;

  return (
    <>
      {top}
      <div className="wp-page prod pic-page" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void up.send(e.dataTransfer.files); } }}>
        <PageHeader title={name} sub={folder ? pics(folder.count) : at ? (at.kind === "client" ? "What's linked to this client and its projects. Only your team sees it." : "What's linked to this project and its shoots, boards and lists. Only your team sees it.") : folderId ? undefined : "Everything your Scout tools save, and pictures you add here. Only your team sees them."}
          actions={<>
            {folder ? <>
              <Button variant="primary" icon="link" onClick={() => setLinking({ folderId: folder._id, label: folder.name })}>Link folder to…</Button>
              <UploadButton up={up} />
              <Menu label="Folder options" align="end" trigger={(p) => <button {...p} type="button" className="icon-btn" aria-label="Folder options"><Icon name="more" size={20} /></button>}>
                {folder.count > 0 && everything}
                <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setDialog("rename")}>Rename</MenuItem>
                <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={async () => { if (await ask({ title: `Delete the folder ${folder.name}?`, body: "Its pictures stay in the Gallery. It comes off everything it's linked to.", yes: "Delete the folder" })) { try { await removeFolder({ folderId: folder._id }); navigate(HOME); } catch (e) { show(errLine(e)); } } }}>Delete the folder</MenuItem>
              </Menu>
            </> : at ? <>{!nothing && <Button icon="download" disabled={save.busy} onClick={() => void save.all(which!, name)}>Download all</Button>}{group && <Button icon="external" onClick={() => navigate(`/${at.kind}s/${at.id}`)}>{at.kind === "client" ? "Open the client" : "Open the project"}</Button>}<UploadButton up={up} variant="primary" /></>
            : !folderId && <><UploadButton up={up} variant="primary" /><Button icon="folder-plus" onClick={() => setDialog("new")}>New folder</Button></>}
          </>} />

        {folder && !!links?.length && <div className="pic-links"><span className="secondary">Linked to</span>{links.map((l) => <span key={`${l.kind}:${l.itemId}`} className="pic-chip"><a {...linkProps(l.path)}><Icon name={KIND_ICON[l.kind]} size={14} />{l.title}</a><button type="button" aria-label={`Unlink from ${l.title}`} title="Unlink" onClick={() => void unlink({ folderId: folder._id, kind: l.kind, itemId: l.itemId }).catch((e) => show(errLine(e)))}><Icon name="close" size={14} /></button></span>)}</div>}

        {cards.length > 0 && <section aria-label={main ? "Clients and projects" : "Projects"}>
          <SectionHead label={main ? "Clients and projects" : "Projects"} count={cards.length} />
          <div className="pic-folders">{cards}</div>
        </section>}
        {main && !!folders?.length && <section aria-label="Folders">
          <SectionHead label="Folders" count={folders.length} />
          <div className="pic-folders">{folders.map((f) => <FolderCard key={f._id} f={f} onDrop={(some) => drop(some, (few) => move({ ids: few, folderId: f._id }), `Moved ${pics(some.length)} to ${f.name}.`)} />)}</div>
        </section>}
        {!nothing && <div className="pic-bar">{main && <PillTabs label="Which pictures" value={only} onChange={(k) => { setOnly(k); setPages(1); stop(); }} items={[{ key: "all", label: "All pictures" }, { key: "none", label: "Not organized" }]} />}<span className="sp" />{seen.all.length > 0 && !on && <Button size="sm" icon="select" onClick={() => setOn(true)}>Select</Button>}</div>}
        {nothing && <EmptyState icon="image" title={folder ? "Nothing in this folder yet." : at ? "No pictures here yet." : "No pictures yet."} body={folder ? "Upload some, or move pictures here from the Gallery." : at ? "Upload some, or link pictures to it from the Gallery." : "Save one in the phone's Viewfinder, Light Meter or Sun Tracker, or in Sun Planner, or upload some here."} actions={<UploadButton up={up} variant="primary" />} />}
        {(!folderId || folder) && <div className="pic-grid" hidden={nothing}>
          <LibraryPages key={`${folderId ?? at?.id ?? ""}:${only}`} which={which ?? (only === "none" ? { loose: true } : {})} pages={pages} onMore={() => setPages(pages + 1)} onShown={seen.put}
            render={(p) => <Tile key={p._id} p={p} picking={on} picked={ids.includes(p._id)} onPick={() => flip(p._id)} onOpen={() => setOpen(p._id)} drag={() => (ids.includes(p._id) ? picked.map((x) => x._id) : [p._id])} />} />
        </div>}
      </div>

      {on && createPortal(<div className="selbar hold-bar" role="toolbar" aria-label="Selected pictures">
        <span className="rbold">{picked.length} selected</span>
        {picked.length < seen.all.length && <button type="button" className="linkbtn" onClick={() => setIds(seen.all.map((p) => p._id))}>Select all {seen.all.length}</button>}
        <span className="right">
          <button type="button" className="btn sm" disabled={!picked.length || save.busy} onClick={() => void save.some(picked, picked.length === 1 ? label : name)}><Icon name="download" size={14} />Download</button>
          <button type="button" className="btn sm" disabled={!picked.length} onClick={() => setLinking({ ids: picked.map((p) => p._id), label })}><Icon name="link" size={14} />Link to…</button>
          <button type="button" className="btn sm" disabled={!picked.length} onClick={() => setDialog("move")}><Icon name="folder" size={14} />Move to…</button>
          <button type="button" className="btn sm danger" disabled={!picked.length || !del.may(picked)} title={del.may(picked) ? undefined : "You can delete the ones you saved"} onClick={() => void del.go(picked).then((ok) => { if (ok) stop(); })}><Icon name="trash" size={14} />Delete</button>
          <button type="button" className="btn sm ghost" onClick={stop}><Icon name="close" size={14} />Done</button>
        </span>
      </div>, document.body)}
      {open && <PictureView all={seen.all} id={open} onGo={setOpen} onClose={close} show={show} />}
      {linking && <LinkTo what={linking} onClose={() => setLinking(null)} show={show} />}
      {dialog === "move" && <MoveTo ids={picked.map((p) => p._id)} label={label} from={folderId ?? (picked.some((p) => p.folderId) ? "" : null)} onClose={() => setDialog(null)} onMoved={stop} show={show} />}
      {dialog === "new" && <NameDialog title="New folder" yes="Make it" onClose={() => setDialog(null)} onSave={async (name) => { try { navigate(`/production/pictures/${await addFolder({ name })}`); setDialog(null); } catch (e) { show(errLine(e)); } }} />}
      {dialog === "rename" && folder && <NameDialog title="Rename the folder" value={folder.name} yes="Save" onClose={() => setDialog(null)} onSave={async (name) => { try { await renameFolder({ folderId: folder._id, name }); setDialog(null); } catch (e) { show(errLine(e)); } }} />}
      {del.node}{save.node}{asking}{toast}
    </>
  );
}
