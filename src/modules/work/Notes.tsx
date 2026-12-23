// WP Notes (M1, Dec 22): Manager › Notes. The list on the left, the note on the right; on a phone, the list and then the
// note. A note starts private (only its author sees it, not even the owner) and can be opened to the team. It saves as
// you type. S9 has no frame for it (Notes was planned after S9), so it's built from the kit and To-do lists.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { MAX_NOTE_TAGS } from "../../../convex/lib/noteBody";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate } from "../../lib/router";
import { Menu, MenuGroup, MenuItem, useConfirm, useToast } from "../../ui/kit";
import { Button, Card, EmptyState, PageHeader, SkeletonRows } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { usePicturesWindow } from "../pictures/shared";
import { changedAt, sections, uniqueNames, viewName, type NoteRow, type NoteView } from "../../lib/noteList";
import { NoteEditor } from "./NoteEditor";
import { held, useAutosave } from "./autosave";
import { FileList, HeldWords, LinkFacts, Pick, SaveWarning, TitleBox, isWide, useFiles, type Option } from "./sheet";
import { useNewNote } from "./NoteRows";

type Full = NonNullable<FunctionReturnType<typeof api.workNotes.get>>;
type Show = (m: string) => void;
const noteLink = (id: string) => `/work/notes?note=${id}`;

export function NotesPage({ noteId }: { noteId: string | null }) {
  const all = useQuery(api.workNotes.list, {});
  const [toast, show] = useToast();
  const add = useNewNote(show);
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState("");
  const [view, setView] = useState<NoteView>({ by: "all" });
  useEffect(() => { const h = window.setTimeout(() => setAsked(typed.trim()), 250); return () => clearTimeout(h); }, [typed]);
  const found = useQuery(api.workNotes.search, asked ? { text: asked } : "skip");
  const searching = !!asked;
  // The last results stay up while the next ones load.
  const lastFound = useRef<NoteRow[]>([]);
  if (found) lastFound.current = found;
  const [wide, setWide] = useState(isWide);
  useEffect(() => { const f = () => setWide(isWide()); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  // On a wide screen the newest note is open to start with; it stays that one while the list re-sorts under it.
  const [start, setStart] = useState<string | null>(null);
  const first = all?.notes[0]?._id ?? null;
  useEffect(() => { if (!noteId && !start && first) setStart(first); }, [noteId, start, first]);
  const open = noteId ?? (wide && all?.notes.some((n) => n._id === start) ? start : null);
  const folders = useMemo(() => uniqueNames((all?.notes ?? []).map((n) => n.folder)), [all]);
  const tags = useMemo(() => uniqueNames((all?.notes ?? []).flatMap((n) => n.tags)), [all]);
  const groups = sections(searching ? found ?? lastFound.current : all?.notes ?? [], view, searching);
  const gone = useCallback(() => { setStart(null); navigate("/work/notes"); }, []);
  const newNote = () => void add.start(view.by === "folder" ? { folder: view.name } : {});
  const title = all?.notes.find((n) => n._id === open)?.title;

  const unsaved = useSyncExternalStore(held.subscribe, () => held.ids).split(" ");
  const line = (n: NoteRow) => (
    <a key={n._id} {...linkProps(noteLink(n._id))} className={`nt-row${n._id === open ? " on" : ""}`} aria-current={n._id === open ? "true" : undefined}>
      <span className="top"><b>{n.title || "Untitled"}</b>{n.private && <Icon name="lock" size={14} label="Only you see this note" />}</span>
      <span className="sub">{unsaved.includes(n._id) ? <span className="bad">Not saved</span> : <time>{changedAt(n.updatedAt)}</time>}<span>{n.snippet || (n.files ? "Files only" : "No words yet")}</span></span>
    </a>
  );
  return (
    <>
      <TopBar><span>Manager</span><Sep />{noteId ? <><a {...linkProps("/work/notes")}>Notes</a><Sep /><span className="here">{title || "Untitled"}</span></> : <span className="here">Notes</span>}</TopBar>
      <div className={`wp-page td-page nt-page${noteId ? " reading" : ""}`}>
        <PageHeader eyebrow="Manager" title="Notes" sub="Write things down, link them to a client or project, and turn a line into a task." actions={<Button variant="primary" icon="plus" loading={add.busy} onClick={newNote}>New note</Button>} />
        {all === undefined ? <Card label="Loading"><SkeletonRows n={4} /></Card> : !all.notes.length && !noteId ? (
          <div className="wp-tablecard glass"><EmptyState icon="note" title="No notes yet." body="A new note is only yours until you share it with your team." actions={<Button variant="primary" loading={add.busy} onClick={newNote}>New note</Button>} /></div>
        ) : (
          <div className="td-two nt-two">
            <nav className="nt-list" aria-label="Notes">
              <label className="nt-find"><Icon name="search" size={16} /><input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search notes" aria-label="Search notes" maxLength={200} /></label>
              <Menu label="Which notes" trigger={(p) => <button {...p} type="button" className="nt-view">{viewName(view)}<Icon name="chevron-down" size={14} /></button>}>
                <MenuItem icon={<Icon name="note" size={16} />} checked={view.by === "all"} onSelect={() => setView({ by: "all" })}>All notes</MenuItem>
                <MenuItem icon={<Icon name="lock" size={16} />} checked={view.by === "private"} onSelect={() => setView({ by: "private" })}>Only me</MenuItem>
                <MenuItem icon={<Icon name="users" size={16} />} checked={view.by === "team"} onSelect={() => setView({ by: "team" })}>Team</MenuItem>
                {folders.length > 0 && <hr className="sep" />}
                {folders.length > 0 && <MenuGroup icon={<Icon name="folder" size={16} />} label="Folders" value={view.by === "folder" ? view.name : undefined}>
                  {folders.map((f) => <MenuItem key={f} icon={<Icon name="folder" size={16} />} checked={view.by === "folder" && view.name === f} onSelect={() => setView({ by: "folder", name: f })}>{f}</MenuItem>)}
                </MenuGroup>}
                {tags.length > 0 && <hr className="sep" />}
                {tags.length > 0 && <MenuGroup label="Tags" value={view.by === "tag" ? `#${view.name}` : undefined}>
                  {tags.map((t) => <MenuItem key={t} checked={view.by === "tag" && view.name === t} onSelect={() => setView({ by: "tag", name: t })}>#{t}</MenuItem>)}
                </MenuGroup>}
              </Menu>
              {groups.map((g) => <div key={g.label ?? "all"} className="nt-group">{g.label && <span className="td-cap">{g.label}</span>}{g.notes.map(line)}</div>)}
              {!groups.length && <p className="nt-none">{searching ? (found === undefined ? "Searching…" : `Nothing found for “${asked}”.`) : "No notes here."}</p>}
              {!searching && all.more && <p className="nt-none">Older notes aren't listed. Search finds them.</p>}
            </nav>
            {open ? <OpenNote key={open} noteId={open} folders={folders} tags={tags} show={show} onGone={gone} /> : wide && <div className="nt-pick"><p>Pick a note, or start a new one.</p></div>}
          </div>
        )}
      </div>
      {toast}
    </>
  );
}

function OpenNote({ noteId, folders, tags, show, onGone }: { noteId: string; folders: string[]; tags: string[]; show: Show; onGone: () => void }) {
  const note = useQuery(api.workNotes.get, { noteId }), create = useMutation(api.workNotes.create);
  if (note === undefined) return <section className="nt-open" aria-label="Loading"><SkeletonRows n={5} /></section>;
  if (note === null) return <section className="nt-open"><HeldWords id={noteId} what="note" show={show} copy={(title, body) => create({ title, body })} kept={(id) => navigate(noteLink(id))} /><EmptyState icon="note" title="This note isn't here." body="It may have been deleted, or it's someone's own." actions={<Button onClick={onGone}>All notes</Button>} /></section>;
  return <NoteSheet note={note} folders={folders} tags={tags} show={show} onGone={onGone} />;
}

function NoteSheet({ note, folders, tags, show, onGone }: { note: Full; folders: string[]; tags: string[]; show: Show; onGone: () => void }) {
  const update = useMutation(api.workNotes.update), removeNote = useMutation(api.workNotes.remove), toTask = useMutation(api.workNotes.makeTask);
  const attachUrl = useMutation(api.workNotes.attachUrl), attach = useMutation(api.workNotes.attach), detach = useMutation(api.workNotes.detach);
  const save = useMutation(api.workNotes.save), create = useMutation(api.workNotes.create);
  const noteId = note._id as string;
  const s = useAutosave(note, { what: "note", save: (rev, title, body) => save({ noteId, rev, title, body }), copy: (title, body) => create({ title, body }) }, show);
  const [ask, confirmNode] = useConfirm();
  const pictures = usePicturesWindow({ kind: "note", id: noteId, where: s.title || "this note", show }); // C-153
  const f = useFiles({ s, what: "note", list: note.fileList, show, attachUrl: () => attachUrl({ noteId }), attach: (x) => attach({ noteId, ...x }) });
  const up = (p: Omit<Parameters<typeof update>[0], "noteId">, done?: string) => void update({ noteId, ...p }).then(() => { if (done) show(done); }, (e) => show(errLine(e)));

  const tasks = useMemo(() => new Map(note.tasks.map((t) => [t._id as string, t])), [note.tasks]);
  const makeTask = async (text: string) => {
    if (note.private && !(await ask({ title: "Make this line a task?", body: "This note stays private. The task's words show to everyone on your team who sees Tasks.", yes: "Make task" }))) return null;
    try { const id = await toTask({ noteId, text }); show("It's a task now, in All tasks."); return id as string; } catch (e) { show(errLine(e)); return null; }
  };
  const remove = async () => {
    if (!(await ask({ title: `Delete ${note.title || "this note"}?`, body: `Its words${note.fileList.length ? ", pictures and files" : ""} are deleted for good.${note.tasks.length ? " Tasks made from it stay." : ""}`, yes: "Delete", danger: true }))) return;
    const back = s.drop();
    try { await removeNote({ noteId }); show("Deleted."); onGone(); } catch (e) { back(); show(errLine(e)); }
  };
  const files = note.fileList.filter((f) => !f.inline);
  const said = { saved: `Changed ${changedAt(note.updatedAt)}${note.editedBy && note.editedBy !== note.by ? ` by ${note.editedBy}` : ""}`, saving: "Saving…", typing: "Saving…", error: "Not saved", conflict: "Not saved" }[s.state];

  return (
    <section className="nt-open" aria-label={note.title || "Untitled"}>
      <a className="wp-setback nt-back" {...linkProps("/work/notes")}><Icon name="arrow-left" size={20} />Notes</a>
      <header className="nt-head">
        <span className={`nt-said${s.state === "error" || s.state === "conflict" ? " bad" : ""}`} role="status">{note.mine ? "" : `${note.by} · `}{said}</span>
        <span className="sp" />
        {note.mine ? (
          <Menu label="Who sees it" align="end" trigger={(p) => <button {...p} type="button" className="td-home nt-who"><Icon name={note.private ? "lock" : "users"} size={14} /><span>{note.private ? "Only me" : "Team"}</span><Icon name="chevron-down" size={14} /></button>}>
            <MenuItem icon={<Icon name="lock" size={16} />} checked={note.private} onSelect={() => { if (!note.private) up({ private: true }, files.length ? "Only you see it now. A file someone already opened can stay open for them." : "Only you see it now."); }}>Only me</MenuItem>
            <MenuItem icon={<Icon name="users" size={16} />} checked={!note.private} onSelect={() => { if (note.private) up({ private: false }, "Your team sees it now."); }}>Team: everyone with Notes</MenuItem>
          </Menu>
        ) : <span className="td-home nt-who still"><Icon name="users" size={14} /><span>Team</span></span>}
        <button type="button" className={`nt-tool${note.pinned ? " on" : ""}`} aria-pressed={note.pinned} aria-label={note.pinned ? "Unpin" : "Pin to the top"} title={note.pinned ? "Unpin" : "Pin to the top"} onClick={() => up({ pinned: !note.pinned })}><Icon name="bookmark-plus" size={16} /></button>
        <Menu label="Note options" align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label="Note options"><Icon name="more" size={16} /></button>}>
          <MenuItem icon={<Icon name="bookmark-plus" size={16} />} onSelect={() => up({ pinned: !note.pinned })}>{note.pinned ? "Unpin" : "Pin to the top"}</MenuItem>
          <MenuItem icon={<Icon name="link" size={16} />} onSelect={() => void navigator.clipboard.writeText(`${location.origin}${noteLink(noteId)}`).then(() => show(note.private ? "Copied. Only you can open it while the note is private." : "Copied. It opens for your team."), () => show("The link couldn't be copied."))}>Copy link</MenuItem>
          {pictures.has && <MenuItem icon={<Icon name="image" size={16} />} onSelect={pictures.open}>Pictures</MenuItem>}
          {note.canDelete && <><hr className="sep" /><MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void remove()}>Delete</MenuItem></>}
        </Menu>
      </header>
      <SaveWarning s={s} what="note" ask={ask} show={show} kept={(id) => { show("Yours is kept as a new note. Add any pictures again."); navigate(noteLink(id)); }} />
      <TitleBox s={s} focus={!note.title && !note.snippet && note.mine && isWide()} />
      <NoteFacts note={note} folders={folders} tags={tags} up={up} />
      <NoteEditor body={s.body} pictures={f.pictures} tasks={tasks} makeTask={note.canMakeTask ? makeTask : undefined}
        onReady={(e) => { s.editor.current = e; }} onChange={s.onWords} onFiles={(files, inline) => void f.add(files, inline)} />
      <FileList files={files} busy={f.busy} what="note" ask={ask} show={show} detach={(fileId) => detach({ noteId, fileId })} />
      {confirmNode}{pictures.node}
    </section>
  );
}

const useNoteChoices = () => useQuery(api.workNotes.choices, {});
/** Under the title: the client, project, folder and tags. */
function NoteFacts({ note, folders, tags, up }: { note: Full; folders: string[]; tags: string[]; up: (p: { clientId?: string | null; projectId?: string | null; folder?: string | null; tags?: string[] }) => void }) {
  const named = (names: string[]): Option[] => names.map((n) => ({ id: n, name: n }));
  const has = (t: string) => note.tags.some((x) => x.toLowerCase() === t.toLowerCase());
  const flip = (t: string) => up({ tags: has(t) ? note.tags.filter((x) => x.toLowerCase() !== t.toLowerCase()) : [...note.tags, t] });
  return (
    <div className="nt-facts" role="group" aria-label="About this note">
      <LinkFacts on={note} choices={useNoteChoices} tab="notes" set={up} />
      <Pick label="Folder" icon="layers" on={!!note.folder} options={named(folders)} picked={(o) => o.name === note.folder} onPick={(o) => up({ folder: o.name })} make={{ say: "Find or add a folder", max: 60, go: (n) => up({ folder: n }) }} clear={note.folder ? { say: "No folder", go: () => up({ folder: null }) } : undefined}>{note.folder ?? "Folder"}</Pick>
      <Pick label="Tags" on={note.tags.length > 0} keepOpen options={named(uniqueNames([...note.tags, ...tags]))} picked={(o) => has(o.name)} onPick={(o) => flip(o.name)} make={note.tags.length < MAX_NOTE_TAGS ? { say: "Find or add a tag", max: 30, go: (n) => { const t = n.replace(/^#+/, "").trim(); if (t && !has(t)) flip(t); } } : undefined}>{note.tags.length ? note.tags.map((t) => `#${t}`).join(" ") : "# Tags"}</Pick>
    </div>
  );
}
