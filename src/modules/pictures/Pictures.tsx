// C-153 (Heston, Dec 23): the Pictures page: every still the phone's Production tools saved, and ones added here, in
// folders. Select several to move, link or delete; link a whole folder to a shoot, a project, a board or anything else.
import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps, navigate } from "../../lib/router";
import { inSteps, KIND_ICON, pics } from "../../lib/pictures";
import { Sep, TopBar } from "../../shell/Shell";
import { Menu, MenuItem, useConfirm, useToast } from "../../ui/kit";
import { Button, EmptyState, PageHeader, PillTabs, SectionHead } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { FolderCard, LibraryPages, LinkTo, MoveTo, NameDialog, PictureView, Tile, UploadButton, useDelete, useShown, useUpload, type What } from "./shared";

export default function Pictures({ folderId }: { folderId?: string }) {
  const folders = useQuery(api.pictures.folders, {});
  const [toast, show] = useToast();
  const [ask, asking] = useConfirm();
  const [only, setOnly] = useState<"all" | "none">("all"), [pages, setPages] = useState(1);
  const [on, setOn] = useState(false), [ids, setIds] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null), [linking, setLinking] = useState<What | null>(null), [dialog, setDialog] = useState<"new" | "rename" | "move" | null>(null);
  const addFolder = useMutation(api.pictures.addFolder), renameFolder = useMutation(api.pictures.renameFolder), move = useMutation(api.pictures.move), removeFolder = useMutation(api.pictures.removeFolder), unlink = useMutation(api.pictureLinks.unlink);
  const up = useUpload(show, folderId ? { folderId } : {});
  const del = useDelete(show);
  const seen = useShown();
  const folder = folderId ? folders?.find((f) => f._id === folderId) : undefined;
  const links = useQuery(api.pictureLinks.of, folderId && folder ? { folderId } : "skip");
  const close = useCallback(() => setOpen(null), []);

  const top = <TopBar><a {...linkProps("/production/shoots")}>Shoots</a><Sep />{folderId ? <><a {...linkProps("/production/pictures")}>Pictures</a><Sep /><span className="here">{folder?.name ?? "…"}</span></> : <span className="here">Pictures</span>}</TopBar>;
  if (folderId && folders && !folder) return <>{top}<div className="wp-page prod"><EmptyState icon="folder" title="This folder isn't here any more." body="Its pictures are still in Pictures." actions={<Button onClick={() => navigate("/production/pictures")}>All pictures</Button>} /></div></>;

  const picked = seen.all.filter((p) => ids.includes(p._id)); // one that's gone from the page leaves the selection
  const stop = () => { setOn(false); setIds([]); };
  const flip = (id: string) => { setOn(true); setIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])); };
  const label = picked.length === 1 ? picked[0]!.name : pics(picked.length);
  const nothing = !seen.all.length && folders !== undefined && (folder ? folder.count === 0 : folders.every((f) => !f.count));

  return (
    <>
      {top}
      <div className="wp-page prod pic-page" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void up.send(e.dataTransfer.files); } }}>
        <PageHeader title={folderId ? folder?.name ?? "…" : "Pictures"} sub={folder ? pics(folder.count) : folderId ? undefined : "Stills from the Viewfinder, Light Meter and Sun Tracker, and ones you add here. Only your team sees them."}
          actions={<>
            {folder ? <>
              <Button variant="primary" icon="link" onClick={() => setLinking({ folderId: folder._id, label: folder.name })}>Link folder to…</Button>
              <UploadButton up={up} />
              <Menu label="Folder options" align="end" trigger={(p) => <button {...p} type="button" className="icon-btn" aria-label="Folder options"><Icon name="more" size={20} /></button>}>
                <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setDialog("rename")}>Rename</MenuItem>
                <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={async () => { if (await ask({ title: `Delete the folder ${folder.name}?`, body: "Its pictures stay in Pictures. It comes off everything it's linked to.", yes: "Delete the folder" })) { try { await removeFolder({ folderId: folder._id }); navigate("/production/pictures"); } catch (e) { show(errLine(e)); } } }}>Delete the folder</MenuItem>
              </Menu>
            </> : !folderId && <><UploadButton up={up} variant="primary" /><Button icon="folder-plus" onClick={() => setDialog("new")}>New folder</Button></>}
          </>} />

        {folder && !!links?.length && <div className="pic-links"><span className="secondary">Linked to</span>{links.map((l) => <span key={`${l.kind}:${l.itemId}`} className="pic-chip"><a {...linkProps(l.path)}><Icon name={KIND_ICON[l.kind]} size={14} />{l.title}</a><button type="button" aria-label={`Unlink from ${l.title}`} title="Unlink" onClick={() => void unlink({ folderId: folder._id, kind: l.kind, itemId: l.itemId }).catch((e) => show(errLine(e)))}><Icon name="close" size={14} /></button></span>)}</div>}

        {!folderId && !!folders?.length && <>
          <SectionHead label="Folders" count={folders.length} />
          <div className="pic-folders">{folders.map((f) => <FolderCard key={f._id} f={f} onDrop={(some) => void inSteps(some, (few) => move({ ids: few, folderId: f._id })).then(() => { show(`Moved ${pics(some.length)} to ${f.name}.`); stop(); }, (e) => show(errLine(e)))} />)}</div>
        </>}
        {!folderId && !nothing && <div className="pic-bar"><PillTabs label="Which pictures" value={only} onChange={(k) => { setOnly(k); setPages(1); stop(); }} items={[{ key: "all", label: "All pictures" }, { key: "none", label: "Not in a folder" }]} /></div>}
        {!nothing && seen.all.length > 0 && !on && <div className="pic-pickline"><Button size="sm" variant="ghost" icon="select" onClick={() => setOn(true)}>Select</Button></div>}
        {nothing && <EmptyState icon="image" title={folder ? "Nothing in this folder yet." : "No pictures yet."} body={folder ? "Upload some, or move pictures here from Pictures." : "Save a still in the phone's Viewfinder, Light Meter or Sun Tracker, or upload some here."} actions={<UploadButton up={up} variant="primary" />} />}
        {(!folderId || folder) && <div className="pic-grid" hidden={nothing}>
          <LibraryPages key={`${folderId ?? ""}:${only}`} {...(folderId ? { folderId } : only === "none" ? { unfiled: true } : {})} pages={pages} onMore={() => setPages(pages + 1)} onShown={seen.put}
            render={(p) => <Tile key={p._id} p={p} picking={on} picked={ids.includes(p._id)} onPick={() => flip(p._id)} onOpen={() => setOpen(p._id)} drag={() => (ids.includes(p._id) ? picked.map((x) => x._id) : [p._id])} />} />
        </div>}
      </div>

      {on && createPortal(<div className="selbar hold-bar" role="toolbar" aria-label="Selected pictures">
        <span className="rbold">{picked.length} selected</span>
        {picked.length < seen.all.length && <button type="button" className="linkbtn" onClick={() => setIds(seen.all.map((p) => p._id))}>Select all {seen.all.length}</button>}
        <span className="right">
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
      {del.node}{asking}{toast}
    </>
  );
}
