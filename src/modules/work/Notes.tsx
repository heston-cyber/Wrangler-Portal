// WP Notes (M1, Dec 22): Manager › Notes. The list on the left, the note on the right; on a phone, the list and then the
// note. A note starts private (only its author sees it, not even the owner) and can be opened to the team. It saves as
// you type. S9 has no frame for it (Notes was planned after S9), so it's built from the kit and To-do lists.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { Editor } from "@tiptap/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { MAX_NOTE_FILE_BYTES, MAX_NOTE_TAGS, MAX_NOTE_TITLE, whole } from "../../../convex/lib/noteBody";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate } from "../../lib/router";
import { Menu, MenuGroup, MenuItem, useConfirm, useMenuClose, useToast } from "../../ui/kit";
import { Button, Card, EmptyState, PageHeader, SkeletonRows } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { changedAt, sections, uniqueNames, viewName, type NoteRow, type NoteView } from "../../lib/noteList";
import { NoteEditor, swapWords } from "./NoteEditor";
import { useNewNote } from "./NoteRows";

type Full = NonNullable<FunctionReturnType<typeof api.workNotes.get>>;
type Show = (m: string) => void;
const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const noteLink = (id: string) => `/work/notes?note=${id}`;
const isWide = () => window.innerWidth > 899;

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
  const note = useQuery(api.workNotes.get, { noteId });
  if (note === undefined) return <section className="nt-open" aria-label="Loading"><SkeletonRows n={5} /></section>;
  if (note === null) return <section className="nt-open"><EmptyState icon="note" title="This note isn't here." body="It may have been deleted, or it's someone's own." actions={<Button onClick={onGone}>All notes</Button>} /></section>;
  return <NoteSheet note={note} folders={folders} tags={tags} show={show} onGone={onGone} />;
}

type SaveState = "saved" | "saving" | "typing" | "error" | "conflict";

/** Words the server refused, for a note that was then closed. Kept in this tab only, until the note is opened again: the
 *  browser asks before closing the tab, and the list says which note it is. */
type Held = { title: string; body: string; rev: number; why: string };
const held = {
  notes: new Map<string, Held>(), listeners: new Set<() => void>(), ids: "",
  set(id: string, h: Held | null) { if (h) held.notes.set(id, h); else if (!held.notes.delete(id)) return; held.ids = [...held.notes.keys()].join(" "); held.listeners.forEach((f) => f()); },
  subscribe: (f: () => void) => { held.listeners.add(f); return () => { held.listeners.delete(f); }; },
};
if (typeof window !== "undefined") window.addEventListener("beforeunload", (e) => { if (held.notes.size) e.preventDefault(); });
const goneSaid = (e: unknown) => /isn't here any more/.test(errLine(e));

/** Saves the title and words as they're typed: one save at a time, each naming the version it was written on. If someone
 *  else saved in between, nothing is overwritten: the person is asked, and their words are kept until they answer. */
function useAutosave(note: Full, show: Show) {
  const save = useMutation(api.workNotes.save), create = useMutation(api.workNotes.create);
  const id = note._id as string;
  const [kept] = useState(() => held.notes.get(id) ?? null);
  const [title, setTitle] = useState(kept?.title ?? note.title);
  const [state, setState] = useState<SaveState>(kept ? "error" : "saved");
  const [why, setWhy] = useState(kept?.why ?? "");
  const [copying, setCopying] = useState(false);
  const ed = useRef<Editor | null>(null);
  const latest = useRef(note); latest.current = note;
  // base: the words as they were opened, until something is typed (doc).
  const w = useRef({ title: kept?.title ?? note.title, base: kept?.body ?? note.body, doc: null as Editor["state"]["doc"] | null, rev: kept?.rev ?? note.rev, dirty: !!kept, busy: false, stuck: false, here: true, deleted: false, timer: 0 }).current;
  const words = () => (w.doc ? JSON.stringify(w.doc.toJSON()) : w.base);

  /** Puts someone else's newer version on screen, when nothing of ours is waiting. */
  const catchUp = () => {
    const n = latest.current;
    if (w.dirty || w.busy || w.stuck || w.deleted || n.rev <= w.rev) return;
    w.rev = n.rev; w.title = n.title; w.base = n.body; w.doc = null;
    setTitle(n.title);
    if (ed.current && !ed.current.isDestroyed) swapWords(ed.current, n.body);
  };
  /** Ours, kept as a new note of our own, in one step (so words the server refuses leave no empty note). */
  const copy = () => create({ title: `${whole(w.title || "Untitled", MAX_NOTE_TITLE - 13)} (my version)`, body: words() });
  const hold = (reason: string) => { held.set(id, { title: w.title, body: words(), rev: w.rev, why: reason }); show(`“${w.title || "Untitled"}” isn't saved. Your words are still in it: open it again before you close this tab.`); };
  const run = async () => {
    window.clearTimeout(w.timer);
    if (w.busy || w.stuck || w.deleted || !w.dirty) return;
    w.busy = true;
    if (w.here) setState("saving");
    try {
      do {
        w.dirty = false;
        const r = await save({ noteId: id, rev: w.rev, title: w.title, body: words() });
        if (r.conflict) { w.stuck = true; w.dirty = true; break; }
        w.rev = r.rev;
        held.set(id, null);
      } while (w.dirty && !w.here && !w.deleted);
      if (w.stuck && !w.here && !w.deleted) { await copy(); held.set(id, null); show("Someone else changed that note too, so yours is kept as a new note."); }
      if (w.here) setState(w.stuck ? "conflict" : w.dirty ? "typing" : "saved");
      if (w.here && w.dirty && !w.stuck) later();
    } catch (e) {
      w.dirty = true;
      const reason = errLine(e);
      setWhy(reason);
      if (w.deleted) { /* it was being deleted: nothing to keep */ }
      else if (w.here) setState("error");
      else if (goneSaid(e)) await copy().then(() => show("That note was deleted while you were writing, so your words are kept as a new note."), () => hold(reason));
      else hold(reason);
    } finally { w.busy = false; if (w.here) catchUp(); }
  };
  const later = () => { window.clearTimeout(w.timer); w.timer = window.setTimeout(() => void run(), 700); };
  const touched = () => { if (w.deleted) return; w.dirty = true; if (!w.stuck) { if (!w.busy) setState("typing"); later(); } };

  useEffect(() => { catchUp(); }, [note.rev]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    w.here = true;
    held.set(id, null); // it's on screen again
    // Leaving the page or the app: save now; if a save is still on its way, the browser asks before closing.
    const hide = () => { if (document.visibilityState === "hidden") void run(); };
    const leave = (e: BeforeUnloadEvent) => { if (w.dirty || w.busy) { void run(); e.preventDefault(); } };
    document.addEventListener("visibilitychange", hide); window.addEventListener("beforeunload", leave);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("beforeunload", leave); w.here = false; w.stuck = false; void run(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    title, state, why, copying, editor: ed, body: w.base,
    /** Is this note still the one on screen? */
    here: () => w.here,
    onTitle: (t: string) => { w.title = t; setTitle(t); touched(); },
    onWords: (e: Editor) => { w.doc = e.state.doc; touched(); },
    retry: () => void run(),
    /** The note is being deleted: nothing more is saved or kept. Answers with a way back, for when the delete doesn't work. */
    drop: () => { window.clearTimeout(w.timer); w.deleted = true; return () => { w.deleted = false; if (w.dirty) later(); }; },
    useTheirs: () => { w.stuck = false; w.dirty = false; setState("saved"); catchUp(); },
    /** Nothing can be typed while the copy is made, and it's made once. */
    mineAsNew: async () => {
      if (copying) return null;
      setCopying(true); ed.current?.setEditable(false, false);
      try { const made = await copy(); w.stuck = false; w.dirty = false; setState("saved"); catchUp(); return made as string; }
      finally { setCopying(false); if (ed.current && !ed.current.isDestroyed) ed.current.setEditable(true, false); }
    },
  };
}

function NoteSheet({ note, folders, tags, show, onGone }: { note: Full; folders: string[]; tags: string[]; show: Show; onGone: () => void }) {
  const update = useMutation(api.workNotes.update), removeNote = useMutation(api.workNotes.remove), toTask = useMutation(api.workNotes.makeTask);
  const attachUrl = useMutation(api.workNotes.attachUrl), attach = useMutation(api.workNotes.attach), detach = useMutation(api.workNotes.detach);
  const s = useAutosave(note, show);
  const [ask, confirmNode] = useConfirm();
  const [busy, setBusy] = useState(false);
  // A picture shows as soon as it's up, before the note's own list of files arrives.
  const [fresh, setFresh] = useState<Record<string, string | null>>({});
  const noteId = note._id as string;
  const up = (p: Omit<Parameters<typeof update>[0], "noteId">, done?: string) => void update({ noteId, ...p }).then(() => { if (done) show(done); }, (e) => show(errLine(e)));

  const pictures = useMemo(() => new Map<string, string | null>([...Object.entries(fresh), ...note.fileList.map((f) => [f.id, f.url ?? null] as const)]), [fresh, note.fileList]);
  const tasks = useMemo(() => new Map(note.tasks.map((t) => [t._id as string, t])), [note.tasks]);
  const addFiles = async (files: File[], inline: boolean) => {
    if (busy) { show("One moment, the last file is still uploading."); return; }
    setBusy(true);
    try {
      for (const f of files) {
        if (f.size > MAX_NOTE_FILE_BYTES) { show(`${f.name} is over 25 MB.`); continue; }
        const r = await fetch(await attachUrl({ noteId }), { method: "POST", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
        if (!r.ok) { show("The file didn't upload. Try again."); continue; }
        const { storageId } = (await r.json()) as { storageId: Id<"_storage"> };
        const asPicture = inline && s.here(); // the note was left while it uploaded: it goes under Files, not into words nobody has open
        const got = await attach({ noteId, storageId, name: f.name, inline: asPicture });
        if ("error" in got) { show(got.error); continue; }
        if (inline && !s.here()) { show(`You left the note while ${f.name} was uploading. ${asPicture ? "Add it again there." : "It's under Files there."}`); continue; }
        if (inline) {
          setFresh((x) => ({ ...x, [got.id]: got.url }));
          s.editor.current?.chain().focus().insertContent({ type: "noteImage", attrs: { fileId: got.id, alt: f.name.replace(/\.[^.]+$/, "") } }).run();
        }
      }
    } catch (e) { show(errLine(e)); } finally { setBusy(false); }
  };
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
          {note.canDelete && <><hr className="sep" /><MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void remove()}>Delete</MenuItem></>}
        </Menu>
      </header>
      {s.state === "error" && <div className="nt-warn" role="alert"><p>{s.why} Your words are still here, but not saved.</p><Button size="sm" onClick={s.retry}>Try again</Button></div>}
      {s.state === "conflict" && <div className="nt-warn" role="alert"><p>Someone else changed this note while you were writing. Yours isn't saved yet.</p>
        <Button size="sm" loading={s.copying} onClick={() => void s.mineAsNew().then((id) => { if (!id) return; show("Yours is kept as a new note. Add any pictures again."); navigate(noteLink(id)); }, (e) => show(errLine(e)))}>Keep mine as a new note</Button>
        <Button size="sm" variant="ghost" onClick={async () => { if (await ask({ title: "Use their version?", body: "What you wrote since your last save is thrown away.", yes: "Use theirs", danger: true })) s.useTheirs(); }}>Use theirs</Button></div>}
      <textarea className="nt-title" rows={1} value={s.title} readOnly={s.copying} maxLength={MAX_NOTE_TITLE} placeholder="Untitled" aria-label="Title" autoFocus={!note.title && !note.snippet && note.mine && isWide()}
        ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }}
        onChange={(e) => s.onTitle(e.target.value.replace(/\n/g, " "))} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); const ed = s.editor.current; if (ed) { ed.commands.setTextSelection(1); ed.view.focus(); } } }} />
      <NoteFacts note={note} folders={folders} tags={tags} up={up} />
      <NoteEditor body={s.body} pictures={pictures} tasks={tasks} makeTask={note.canMakeTask ? makeTask : undefined}
        onReady={(e) => { s.editor.current = e; }} onChange={s.onWords} onFiles={(f, inline) => void addFiles(f, inline)} />
      {(files.length > 0 || busy) && <div className="mg-sec nt-files"><h3>Files</h3>
        {files.map((f) => <div key={f.id} className="mg-file"><Icon name="document" size={16} />{f.url ? <a className="nm" href={f.url} target="_blank" rel="noreferrer">{f.name}</a> : <span className="nm">{f.name}</span>}<span className="by">{sizeText(f.size)} · {f.by}</span>
          <button type="button" className="icon-btn sm" aria-label={`Remove ${f.name}`} onClick={async () => { if (await ask({ title: `Remove ${f.name}?`, body: "The file is deleted from the note.", yes: "Remove", danger: true })) void detach({ noteId, fileId: f.id }).catch((e) => show(errLine(e))); }}><Icon name="close" size={14} /></button></div>)}
        {busy && <p className="nt-none">Uploading…</p>}
      </div>}
      {confirmNode}
    </section>
  );
}

type Option = { id: string; name: string };
/** A menu to pick from (or type into): the business's clients or projects, or a list of folders or tags. `make` lets a new name be typed in. */
function Pick({ label, icon, on, options, picked, onPick, make, clear, keepOpen, children }: {
  label: string; icon?: IconName; on: boolean; options: Option[] | "clients" | "projects"; picked: (o: Option) => boolean; onPick: (o: Option) => void; make?: { say: string; max: number; go: (name: string) => void };
  clear?: { say: string; go: () => void }; keepOpen?: boolean; children: React.ReactNode;
}) {
  return (
    <Menu label={label} trigger={(p) => <button {...p} type="button" className={`nt-fact${on ? " set" : ""}`}>{icon && <Icon name={icon} size={14} />}<span>{children}</span></button>}>
      <PickList {...{ label, options, picked, onPick, make, clear, keepOpen }} />
    </Menu>
  );
}
function PickList({ label, options, picked, onPick, make, clear, keepOpen }: Omit<Parameters<typeof Pick>[0], "icon" | "on" | "children">) {
  const [t, setT] = useState("");
  const close = useMenuClose();
  const q = t.trim().toLowerCase();
  // The clients and projects are asked for only while a menu of them is open.
  const c = useQuery(api.workNotes.choices, typeof options === "string" ? {} : "skip");
  const all: Option[] | undefined = typeof options === "string" ? c && (c[options] ?? []).map((x) => ({ id: x._id, name: x.name })) : options;
  const shown = (all ?? []).filter((o) => o.name.toLowerCase().includes(q)).slice(0, 40);
  const exact = all?.find((o) => o.name.toLowerCase() === q);
  const enter = () => { if (!q) return; const o = exact ?? (make ? null : shown[0]); if (o) onPick(o); else if (make) make.go(t.trim()); else return; setT(""); if (!keepOpen) close(); };
  return (
    <>
      <div className="mg-menufield"><input className="input sm" autoFocus={isWide()} value={t} maxLength={make?.max ?? 100} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); enter(); } }} placeholder={make?.say ?? "Search"} aria-label={make?.say ?? `Search: ${label}`} /></div>
      <div className="nt-options">
        {shown.map((o) => <MenuItem key={o.id} keepOpen={keepOpen} checked={picked(o)} onSelect={() => onPick(o)}>{o.name}</MenuItem>)}
        {!shown.length && !make && <p className="nt-none">{!all ? "Loading…" : q ? "Nothing by that name." : "None yet."}</p>}
        {make && q && !exact && <MenuItem keepOpen={keepOpen} icon={<Icon name="plus" size={16} />} onSelect={enter}>{t.trim()}</MenuItem>}
      </div>
      {clear && <><hr className="sep" /><MenuItem icon={<Icon name="close" size={16} />} onSelect={clear.go}>{clear.say}</MenuItem></>}
    </>
  );
}

/** Under the title: the client, project, folder and tags. */
function NoteFacts({ note, folders, tags, up }: { note: Full; folders: string[]; tags: string[]; up: (p: { clientId?: string | null; projectId?: string | null; folder?: string | null; tags?: string[] }) => void }) {
  const named = (names: string[]): Option[] => names.map((n) => ({ id: n, name: n }));
  const has = (t: string) => note.tags.some((x) => x.toLowerCase() === t.toLowerCase());
  const flip = (t: string) => up({ tags: has(t) ? note.tags.filter((x) => x.toLowerCase() !== t.toLowerCase()) : [...note.tags, t] });
  return (
    <div className="nt-facts" role="group" aria-label="About this note">
      {note.canClient && <span className="pair"><Pick label="Client" icon="building" on={!!note.client} options="clients" picked={(o) => o.id === note.client?._id} onPick={(o) => up({ clientId: o.id })} clear={note.client ? { say: "No client", go: () => up({ clientId: null }) } : undefined}>{note.client?.name ?? "Client"}</Pick>
        {note.client && <a className="go" {...linkProps(`/clients/${note.client._id}?tab=notes`)} aria-label={`Open ${note.client.name}`} title={`Open ${note.client.name}`}><Icon name="arrow-up-right" size={14} /></a>}</span>}
      {note.canProject && <span className="pair"><Pick label="Project" icon="folder" on={!!note.project} options="projects" picked={(o) => o.id === note.project?._id} onPick={(o) => up({ projectId: o.id })} clear={note.project ? { say: "No project", go: () => up({ projectId: null }) } : undefined}>{note.project?.name ?? "Project"}</Pick>
        {note.project && <a className="go" {...linkProps(`/projects/${note.project._id}`)} aria-label={`Open ${note.project.name}`} title={`Open ${note.project.name}`}><Icon name="arrow-up-right" size={14} /></a>}</span>}
      <Pick label="Folder" icon="layers" on={!!note.folder} options={named(folders)} picked={(o) => o.name === note.folder} onPick={(o) => up({ folder: o.name })} make={{ say: "Find or add a folder", max: 60, go: (n) => up({ folder: n }) }} clear={note.folder ? { say: "No folder", go: () => up({ folder: null }) } : undefined}>{note.folder ?? "Folder"}</Pick>
      <Pick label="Tags" on={note.tags.length > 0} keepOpen options={named(uniqueNames([...note.tags, ...tags]))} picked={(o) => has(o.name)} onPick={(o) => flip(o.name)} make={note.tags.length < MAX_NOTE_TAGS ? { say: "Find or add a tag", max: 30, go: (n) => { const t = n.replace(/^#+/, "").trim(); if (t && !has(t)) flip(t); } } : undefined}>{note.tags.length ? note.tags.map((t) => `#${t}`).join(" ") : "# Tags"}</Pick>
    </div>
  );
}
