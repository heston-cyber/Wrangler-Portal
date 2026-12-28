// The Delivery page itself (C-095): a wide cover that fades into the page, the logo and a very large name over it, then
// the folders and files. The owner's page, the client's and a link's are all this one; the owner's passes `tools`, which
// add the ways to change it.
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem, MenuLabel, MenuSep, useContextMenu, useIsNarrow } from "../../ui/kit";
import { Button, IconButton } from "../../ui/wp";
import { bytesText } from "../../lib/download";
import { Pic, useDownloads, useView, Watermark } from "./files";
import { clock, countOf, filesUnder, insideText, KIND_NAME, kidsOf, pathOf, peeksOf, plural, rowsOf, sorted, sortedFolders, SORTS, tagOf, topPicks, under, type GFile, type GFolder, type GPage, type Kind, type Mark, type SortBy } from "./model";
import { Viewer, type Talking } from "./Viewer";

/** What's being dragged on the owner's page (the tree and the page both take it). */
export type Dragged = { files: string[] } | { folder: string };
export const drag: { now: Dragged | null } = { now: null };

export type Tools = {
  setTitle: (t: string) => void; setDescription: (t: string) => void;
  /** the menus on the cover and the logo */
  cover: React.ReactNode; logo: React.ReactNode;
  /** New folder, Add files */
  add: React.ReactNode;
  folderMenu: (f: GFolder) => React.ReactNode; fileMenu: (x: GFile) => React.ReactNode;
  /** for the files and folders ticked */
  many: (ids: string[], clear: () => void) => React.ReactNode;
  /** something dragged onto a folder, or in front of a file of the folder that's open */
  dropOn: (folder: string, d: Dragged) => void; dropBefore: (file: string, d: Dragged) => void;
  /** files from the computer */
  dropFiles: (files: File[], folder: string | null) => void;
  empty: React.ReactNode;
};

const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");

export function Gallery({ page, folders, root = null, at, go, downloads, details = true, mark, talking, tools, top, open, onOpen }: {
  page: GPage; folders: GFolder[];
  /** the folder that is this page (a link to one folder); null: the whole delivery */
  root?: string | null;
  at: string | null; go: (folder: string | null) => void;
  downloads: boolean; details?: boolean; mark?: Mark | null; talking?: Talking; tools?: Tools;
  /** above the files: the renewal offer, a notice */
  top?: React.ReactNode;
  /** the file that's open in the viewer */
  open: string | null; onOpen: (file: string | null) => void;
}) {
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => { if (!toast) return; const t = window.setTimeout(() => setToast(null), 5000); return () => window.clearTimeout(t); }, [toast]);
  const save = useDownloads(setToast);
  const narrow = useIsNarrow();
  const [by, setBy] = useState<SortBy>("custom");
  const [kinds, setKinds] = useState<Set<Kind>>(new Set());
  const [own, setOwn] = useState<Partial<Pick<GPage, "layout" | "display" | "size">>>({}); // this person's own view, until they leave
  const [dropped, setDropped] = useState<Set<string>>(new Set()); // the list's folders that are open
  const [find, setFind] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [over, setOver] = useState<string | null>(null); // what a drag is over: a folder's or a file's id, or "page"
  const [openMenu, menuNode] = useContextMenu();
  const { layout, display, size } = { layout: own.layout ?? page.layout, display: own.display ?? page.display, size: own.size ?? page.size };

  const here = at && at !== root ? folders.find((f) => f._id === at) ?? null : null;
  const base = here?._id ?? root; // the folder whose insides show
  const path = pathOf(folders, here?._id ?? null, root);
  const q = (find ?? "").trim().toLowerCase();
  const below = useMemo(() => under(folders, base), [folders, base]);
  const has = useMemo(() => [...new Set(below.flatMap((f) => f.assets.map((x) => x.media)))], [below]);
  const keep = (x: GFile) => (!kinds.size || kinds.has(x.media)) && (!q || x.name.toLowerCase().includes(q));
  const wide = !!q || kinds.size > 0; // a search or a filter looks through the folders inside too
  const showFolders = kinds.size && !q ? [] : sortedFolders(q ? below.filter((f) => f._id !== base && f.title.toLowerCase().includes(q)) : kidsOf(folders, base), by);
  const showFiles = sorted((wide ? below.flatMap((f) => f.assets) : base ? folders.find((f) => f._id === base)?.assets ?? [] : []).filter(keep), by);
  const everything = filesUnder(folders, root, root);

  useEffect(() => { setPicked([]); setSelecting(false); setFind(null); setKinds(new Set()); }, [base]);
  useEffect(() => { setOwn((o) => ({ ...o, display: undefined })); }, [page.display]); // the owner changed how the page opens
  const rows = display === "list" ? rowsOf(folders, showFolders, showFiles, dropped, by) : null;
  const shownIds = rows ? rows.flatMap((r) => ("folder" in r ? [r.folder._id] : "file" in r ? [r.file._id] : [])) : [...showFolders.map((f) => f._id), ...showFiles.map((x) => x._id)];
  const chosen = picked.filter((id) => shownIds.includes(id));
  const taken = topPicks(folders, chosen);
  const fileOf = (id: string) => folders.flatMap((f) => f.assets).find((x) => x._id === id);
  const homeOf = (id: string) => folders.find((f) => f.assets.some((x) => x._id === id));
  const drop = (id: string) => setDropped((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const clear = () => { setPicked([]); setSelecting(false); };
  const toggle = (id: string, range?: boolean) => {
    setSelecting(true);
    setPicked((p) => {
      if (range && p.length) { // Shift: everything from the last one ticked to this one
        const a = shownIds.indexOf(p[p.length - 1]), b = shownIds.indexOf(id);
        if (a >= 0 && b >= 0) return [...new Set([...p.filter((x) => x !== id), ...shownIds.slice(Math.min(a, b), Math.max(a, b) + 1).filter((x) => x !== id), id])];
      }
      return p.includes(id) ? p.filter((x) => x !== id) : [...p, id];
    });
  };
  const takeFolder = (f: GFolder) => void save.many(filesUnder(folders, f._id, root), f.title);
  const takePicked = () => {
    const set = taken.flatMap((id) => {
      const f = folders.find((x) => x._id === id);
      if (f) return filesUnder(folders, f._id, root).map((x) => ({ ...x, dir: [f.title, ...x.dir] }));
      const x = fileOf(id);
      return x ? [{ file: x, dir: [] as string[] }] : [];
    });
    void save.many(set, here?.title ?? page.title).then(clear);
  };
  const fileActions = (x: GFile) => <>
    <MenuItem icon={<Icon name="eye" size={16} />} onSelect={() => onOpen(x._id)}>Open</MenuItem>
    {downloads && <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void save.one(x)}>Download</MenuItem>}
    {tools && <><MenuSep />{tools.fileMenu(x)}</>}
  </>;
  const folderActions = (f: GFolder) => <>
    <MenuItem icon={<Icon name="folder" size={16} />} onSelect={() => go(f._id)}>Open</MenuItem>
    {downloads && countOf(folders, f._id) > 0 && <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => takeFolder(f)}>Download folder</MenuItem>}
    {tools && <><MenuSep />{tools.folderMenu(f)}</>}
  </>;

  const dropProps = (id: string, on: (d: Dragged) => void, files?: (f: File[]) => void) => (tools ? {
    onDragOver: (e: React.DragEvent) => { if (drag.now || (files && hasFiles(e))) { e.preventDefault(); e.stopPropagation(); if (over !== id) setOver(id); } },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o === id ? null : o)); },
    onDrop: (e: React.DragEvent) => {
      if (!drag.now && !(files && hasFiles(e))) return;
      e.preventDefault(); e.stopPropagation(); setOver(null);
      if (drag.now) on(drag.now); else files?.([...e.dataTransfer.files]);
      drag.now = null;
    },
  } : {});
  const dragProps = (d: () => Dragged) => (tools && !narrow ? { draggable: true, onDragStart: (e: React.DragEvent) => { drag.now = d(); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", ""); }, onDragEnd: () => { drag.now = null; setOver(null); } } : {});

  /** Dropped on a file: in front of it, or into its folder when it came from another one (the list shows several). */
  const dropAt = (x: GFile, d: Dragged) => {
    const home = homeOf(x._id);
    if (home && "files" in d && !d.files.some((id) => home.assets.some((y) => y._id === id))) tools?.dropOn(home._id, d); else tools?.dropBefore(x._id, d);
  };
  const step = (depth?: number) => (depth === undefined ? undefined : ({ "--d": depth } as React.CSSProperties));
  const card = (x: GFile, depth?: number) => {
    const on = chosen.includes(x._id);
    return (
      <div key={x._id} className={`dv-file${on ? " on" : ""}${over === x._id ? " before" : ""}${depth ? " deep" : ""}`} data-kind={x.media} style={step(depth)}
        {...dragProps(() => ({ files: on ? chosen.filter((id) => !!fileOf(id)) : [x._id] }))} {...dropProps(x._id, (d) => dropAt(x, d))}
        onContextMenu={(e) => openMenu(e, fileActions(x), x.name)}>
        <button type="button" className="hit" onClick={(e) => (selecting || e.metaKey || e.ctrlKey ? toggle(x._id, e.shiftKey) : onOpen(x._id))} aria-label={selecting ? `${on ? "Unselect" : "Select"} ${x.name}` : `Open ${x.name}`} aria-pressed={selecting ? on : undefined} />
        <span className="shot">
          <Pic file={x} big />
          {display === "grid" && size !== "s" && x.thumb && <Watermark mark={mark} scale={0.35} />}
          {x.media === "video" && <span className="play" aria-hidden><Icon name="play" size={16} /></span>}
          {x.seconds ? <span className="len">{clock(x.seconds)}</span> : null}
          {x.published === false && <span className="new">New</span>}
        </span>
        <span className="t"><b title={x.name}>{x.name}</b><span className="tag">{tagOf(x.name)}</span><span className="s">{x.size ? bytesText(x.size) : " "}</span></span>
        {(downloads || tools) && <button type="button" className="tick" aria-label={`Select ${x.name}`} aria-pressed={on} onClick={(e) => { e.stopPropagation(); toggle(x._id, e.shiftKey); }}>{on && <Icon name="check" size={14} />}</button>}
        {!selecting && (downloads || tools) && <Menu align="end" label={x.name} trigger={(p) => <button type="button" className="more" aria-label={`Options for ${x.name}`} {...p}><Icon name="more" size={16} /></button>}>{fileActions(x)}</Menu>}
      </div>
    );
  };
  const folderCard = (f: GFolder) => {
    const on = chosen.includes(f._id), n = countOf(folders, f._id), sub = kidsOf(folders, f._id).length, pics = peeksOf(folders, f);
    return (
      <div key={f._id} className={`dv-folder${on ? " on" : ""}${over === f._id ? " into" : ""}`}
        {...dragProps(() => ({ folder: f._id }))} {...dropProps(f._id, (d) => tools?.dropOn(f._id, d), (list) => tools?.dropFiles(list, f._id))}
        onContextMenu={(e) => openMenu(e, folderActions(f), f.title)}>
        <button type="button" className="hit" onClick={(e) => (selecting ? toggle(f._id, e.shiftKey) : go(f._id))} aria-label={selecting ? `${on ? "Unselect" : "Select"} the folder ${f.title}` : `Open the folder ${f.title}`} />
        <span className="shape" aria-hidden><i className="back" />{pics.length > 0 && <span className={`peeks n${pics.length}`}>{pics.map((x, i) => <span key={x._id} className="peek"><Pic file={x} small={i > 0} /></span>)}</span>}<i className="front" /></span>
        <span className="t"><b title={f.title}>{f.title}</b><span className="s">{insideText(sub, n)}</span></span>
        {(downloads || tools) && <button type="button" className="tick" aria-label={`Select the folder ${f.title}`} aria-pressed={on} onClick={(e) => { e.stopPropagation(); toggle(f._id, e.shiftKey); }}>{on && <Icon name="check" size={14} />}</button>}
        {!selecting && (downloads || tools) && <Menu align="end" label={f.title} trigger={(p) => <button type="button" className="more" aria-label={`Options for the folder ${f.title}`} {...p}><Icon name="more" size={16} /></button>}>{folderActions(f)}</Menu>}
      </div>
    );
  };

  /** A folder in the list: a click drops it open where it is; "Open" in its menu still goes inside. */
  const folderRow = (f: GFolder, depth: number, isOpen: boolean) => {
    const on = chosen.includes(f._id);
    return (
      <div key={f._id} className={`dv-row${depth ? " deep" : ""}${isOpen ? " open" : ""}${on ? " on" : ""}${over === f._id ? " into" : ""}`} style={step(depth)}
        {...dragProps(() => ({ folder: f._id }))} {...dropProps(f._id, (d) => tools?.dropOn(f._id, d), (list) => tools?.dropFiles(list, f._id))}
        onContextMenu={(e) => openMenu(e, folderActions(f), f.title)}>
        <button type="button" className="hit" onClick={(e) => (selecting || e.metaKey || e.ctrlKey ? toggle(f._id, e.shiftKey) : drop(f._id))} aria-expanded={selecting ? undefined : isOpen} aria-pressed={selecting ? on : undefined} aria-label={selecting ? `${on ? "Unselect" : "Select"} the folder ${f.title}` : `${f.title}, ${insideText(kidsOf(folders, f._id).length, countOf(folders, f._id))}`} />
        <span className="tw" aria-hidden><Icon name="chevron-right" size={16} /></span>
        <Icon name="folder" size={20} />
        <span className="t"><b title={f.title}>{f.title}</b><span className="s">{insideText(kidsOf(folders, f._id).length, countOf(folders, f._id))}</span></span>
        {selecting && <button type="button" className="tw twist" aria-label={isOpen ? `Close ${f.title}` : `Open ${f.title}`} aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); drop(f._id); }} />}
        {(downloads || tools) && <button type="button" className="tick" aria-label={`Select the folder ${f.title}`} aria-pressed={on} onClick={(e) => { e.stopPropagation(); toggle(f._id, e.shiftKey); }}>{on && <Icon name="check" size={14} />}</button>}
        {!selecting && (downloads || tools) && <Menu align="end" label={f.title} trigger={(p) => <button type="button" className="more" aria-label={`Options for the folder ${f.title}`} {...p}><Icon name="more" size={16} /></button>}>{folderActions(f)}</Menu>}
      </div>
    );
  };

  const nothing = !showFolders.length && !showFiles.length;
  const canTick = (downloads || !!tools) && !nothing;
  return (
    <div className={`dv-page${over === "page" ? " dropping" : ""}`} {...dropProps("page", () => {}, (list) => tools?.dropFiles(list, here?._id ?? root))}>
      <Hero page={page} folders={kidsOf(folders, root).length} files={countOf(folders, root)} tools={tools} />
      <div className={`dv-bar${tools ? " mine" : ""}`}>
        <Menu label="Sort" trigger={(p) => <Button size="sm" className={`ctl${by === "custom" ? "" : " set"}`} aria-label="Sort" {...p}><Icon name="list-ordered" size={16} /><span className="w">{by === "custom" ? "Sort" : <><span className="dim">Sorted by</span> {SORTS.find(([k]) => k === by)![1]}</>}</span></Button>}>
          {SORTS.filter(([k]) => k !== "new" || below.some((f) => f.assets.some((x) => x.createdAt || x.at))).filter(([k]) => k !== "size" || below.some((f) => f.assets.some((x) => x.size))).map(([k, l]) => <MenuItem key={k} checked={by === k} onSelect={() => setBy(k)}>{l}</MenuItem>)}
        </Menu>
        {has.length > 1 && <Menu label="Filters" trigger={(p) => <Button size="sm" className={`ctl${kinds.size ? " set" : ""}`} aria-label="Filters" {...p}><Icon name="funnel" size={16} /><span className="w">{kinds.size > 1 ? `${kinds.size} filters` : kinds.size ? KIND_NAME[[...kinds][0]] : "Filters"}</span></Button>}>
          {(["video", "photo", "audio", "file"] as Kind[]).filter((k) => has.includes(k)).map((k) => <MenuItem key={k} keepOpen checked={kinds.has(k)} onSelect={() => setKinds((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; })}>{KIND_NAME[k]}</MenuItem>)}
          {kinds.size > 0 && <><MenuSep /><MenuItem onSelect={() => setKinds(new Set())}>Show everything</MenuItem></>}
        </Menu>}
        {canTick && !selecting && <Button size="sm" className="ctl" aria-label="Select" onClick={() => setSelecting(true)}><Icon name="check-circle" size={16} /><span className="w">Select</span></Button>}
        <span className="sp" />
        {tools?.add}
        <span className="dv-views" role="group" aria-label="View">{([["grid", "overview", "Folders as icons"], ["list", "rows", "Folders as a list"]] as const).map(([k, icon, l]) => <button key={k} type="button" aria-label={l} title={l} aria-pressed={display === k} onClick={() => setOwn({ ...own, display: k })}><Icon name={icon} size={16} /></button>)}</span>
        {!tools && display === "grid" && <Menu align="end" label="Display" trigger={(p) => <Button size="sm" className="ctl disp" aria-label="Display" {...p}><Icon name="sliders" size={16} /><span className="w">Display</span></Button>}>
          <MenuLabel>Card size</MenuLabel>
            {([["s", "Small"], ["m", "Medium"], ["l", "Large"]] as const).map(([k, l]) => <MenuItem key={k} keepOpen checked={size === k} onSelect={() => setOwn({ ...own, size: k })}>{l}</MenuItem>)}
            <MenuSep /><MenuLabel>Pictures</MenuLabel>
            <MenuItem keepOpen checked={layout === "fit"} onSelect={() => setOwn({ ...own, layout: "fit" })}>Show all of it</MenuItem>
            <MenuItem keepOpen checked={layout === "fill"} onSelect={() => setOwn({ ...own, layout: "fill" })}>Fill the card</MenuItem>
        </Menu>}
        {find === null ? <IconButton icon="search" label="Search" iconSize={16} className="sm" onClick={() => setFind("")} />
          : <span className="dv-find"><Icon name="search" size={16} /><input value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setFind(null); } }} placeholder={here ? `Search in ${here.title}` : "Search"} aria-label="Search the files" autoFocus /><button type="button" aria-label="Close the search" onClick={() => setFind(null)}><Icon name="close" size={14} /></button></span>}
      </div>
      {path.length > 0 && <nav className="dv-path" aria-label="Where you are">
        <button type="button" onClick={() => go(root)} aria-label={`${page.title}, the top`} {...dropProps("home", () => {})}><Icon name="home" size={16} /></button>
        {path.map((f, i) => <span key={f._id}><Icon name="chevron-right" size={14} />{i === path.length - 1 ? <b aria-current="page"><Icon name="folder" size={16} />{f.title}</b> : <button type="button" className={over === `p:${f._id}` ? "into" : ""} onClick={() => go(f._id)} {...dropProps(`p:${f._id}`, (d) => tools?.dropOn(f._id, d))}><Icon name="folder" size={16} />{f.title}</button>}</span>)}
        <span className="sp" />
        {downloads && here && countOf(folders, here._id) > 0 && <Button size="sm" className="ctl" disabled={save.busy} onClick={() => takeFolder(here)}><Icon name="download" size={16} />Download folder</Button>}
      </nav>}
      <div className="dv-body">
        {top}
        {rows ? rows.length > 0 && <div className={`dv-files as-list${rows.some((r) => "folder" in r) ? " tree" : ""}`}>{rows.map((r) => ("folder" in r ? folderRow(r.folder, r.depth, r.open) : "file" in r ? card(r.file, r.depth) : <p key={`e:${r.empty}`} className="dv-row deep none" style={step(r.depth)}>Empty</p>))}</div> : <>
          {showFolders.length > 0 && <div className={`dv-folders z-${size}`}>{showFolders.map(folderCard)}</div>}
          {showFiles.length > 0 && <div className={`dv-files as-grid z-${size} px-${layout}`}>{showFiles.map((x) => card(x))}</div>}</>}
        {nothing && (wide ? <p className="dv-none">Nothing here matches{q ? ` “${find!.trim()}”` : ""}.</p> : tools ? tools.empty : <p className="dv-none">{everything.length ? "This folder is empty." : "Nothing here yet."}</p>)}
      </div>
      {selecting && <div className="dv-picked" role="toolbar" aria-label="What's selected">
        <b>{chosen.length ? plural(chosen.length, "item") : "Tap what you want"}</b>
        <button type="button" className="txt" onClick={() => setPicked(chosen.length === shownIds.length ? [] : shownIds)}>{chosen.length === shownIds.length ? "Unselect all" : "Select all"}</button>
        <span className="sp" />
        {tools && chosen.length > 0 && tools.many(taken, clear)}
        {downloads && <Button size="sm" variant="primary" disabled={!chosen.length || save.busy} onClick={takePicked}><Icon name="download" size={16} />Download</Button>}
        <IconButton icon="close" label="Stop selecting" iconSize={16} className="sm" bare onClick={clear} />
      </div>}
      {open && <Viewer files={showFiles.some((x) => x._id === open) ? showFiles : sorted(homeOf(open)?.assets ?? [], by)} at={open} go={onOpen} mark={mark} details={details} talking={talking}
        download={downloads ? (x, versionId) => void save.one(x, versionId) : undefined} onClose={() => onOpen(null)} />}
      {menuNode}{save.node}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

/** The cover, the logo, the name, who made it and a few words. */
function Hero({ page, folders, files, tools }: { page: GPage; folders: number; files: number; tools?: Tools }) {
  const { url } = useView(page.coverFile, undefined, !!page.coverFile); // the small picture first, then the large one over it
  const [bad, setBad] = useState<string | null>(null);
  const [badLogo, setBadLogo] = useState<string | null>(null);
  const covers = [page.cover, url].filter((x): x is string => !!x && x !== bad);
  const logo = page.logo && page.logo !== badLogo ? page.logo : null;
  return (
    <header className={`dv-hero${covers.length ? " pic" : ""}`}>
      {covers.length > 0 && <div className="bg" aria-hidden>{covers.map((src) => <img key={src} src={src} alt="" onError={() => setBad(src)} />)}</div>}
      {tools && <div className="hedit">{tools.cover}</div>}
      <div className="in">
        {(logo || tools) && <div className={`logo${logo ? "" : " none"}`}>{logo && <img src={logo} alt="" onError={() => setBadLogo(logo)} />}{tools?.logo}</div>}
        {tools ? <Words as="h1" value={page.title} max={80} label="The page's name" onSave={tools.setTitle} /> : <h1>{page.title}</h1>}
        <p className="by">{page.by && <>Created by <b>{page.by}</b><i aria-hidden>•</i></>}{folders ? plural(folders, "folder") : plural(files, "file")}</p>
        {tools ? <Words as="p" value={page.description ?? ""} max={1000} label="A description" placeholder="Add a description…" onSave={tools.setDescription} /> : page.description ? <p className="about">{page.description}</p> : null}
      </div>
    </header>
  );
}

/** Words typed right on the page: Enter or a click away saves, Escape puts them back. */
function Words({ as, value, max, label, placeholder, onSave }: { as: "h1" | "p"; value: string; max: number; label: string; placeholder?: string; onSave: (t: string) => void }) {
  const [text, setText] = useState(value);
  const box = useRef<HTMLTextAreaElement>(null);
  const typing = useRef(false);
  useEffect(() => { if (!typing.current) setText(value); }, [value]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; };
    fit();
    void document.fonts?.ready.then(fit);
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [text]);
  const field = <textarea ref={box} rows={1} className="words" value={text} maxLength={max} placeholder={placeholder} aria-label={label} spellCheck={false}
    onFocus={() => { typing.current = true; }} onChange={(e) => setText(as === "h1" ? e.target.value.replace(/\n/g, " ") : e.target.value)}
    onKeyDown={(e) => { if (e.key === "Enter" && (as === "h1" || !e.shiftKey)) { e.preventDefault(); e.currentTarget.blur(); } if (e.key === "Escape") { e.stopPropagation(); setText(value); window.setTimeout(() => box.current?.blur(), 0); } }}
    onBlur={() => { typing.current = false; const t = text.trim(); if (t !== value.trim()) onSave(t); if (as === "h1" && !t) setText(value); }} />;
  return as === "h1" ? <h1>{field}</h1> : <div className="about">{field}</div>;
}
