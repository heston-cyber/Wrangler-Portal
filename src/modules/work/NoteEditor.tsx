// WP Notes (M1): the note's editor. Tiptap with headings, bold, italic, underline, strikethrough, lists, checkboxes,
// links and pictures. Its own editor on purpose: the contract builder's RichEditor leaves most of these off, and
// src/ui/NotesEditor.tsx is the project, client and vendor pages' notes. What it may store is decided on the server
// (convex/lib/noteBody.ts), so a new kind of block has to be added there too.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { EditorContent, Node, NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState, type Editor, type NodeViewProps } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Icon, type IconName } from "../../ui/Icon";
import { Menu, MenuItem, useMenuClose } from "../../ui/kit";
import { linkProps } from "../../lib/router";
import { linkFrom, mayLink } from "../../lib/noteList";
import { EditorState, TextSelection } from "@tiptap/pm/state";

export type NoteTask = { _id: string; title: string; done: boolean };
type Shared = {
  /** This note's files by id, for the pictures in the words. */
  pictures: Map<string, string | null>;
  tasks: Map<string, NoteTask>;
  /** Makes a checkbox line a task and returns its id (null: they said no, or it didn't work). Missing: no Tasks here. */
  makeTask?: (text: string) => Promise<string | null>;
};
const NoteShared = createContext<Shared>({ pictures: new Map(), tasks: new Map() });

function Picture({ node, selected }: NodeViewProps) {
  const { pictures } = useContext(NoteShared);
  const url = pictures.get(String(node.attrs.fileId ?? ""));
  return (
    <NodeViewWrapper className={`nt-pic${selected ? " on" : ""}`} data-drag-handle>
      {url ? <img src={url} alt={String(node.attrs.alt ?? "")} draggable={false} /> : <span className="gone"><Icon name="image" size={16} />{url === undefined ? "This picture is in another note. Add it here from its file." : "This picture isn't here any more."}</span>}
    </NodeViewWrapper>
  );
}
const NoteImage = Node.create({
  name: "noteImage", group: "block", atom: true, draggable: true,
  addAttributes: () => ({
    fileId: { default: null, parseHTML: (e: HTMLElement) => e.getAttribute("data-note-file"), renderHTML: (a: Record<string, unknown>) => ({ "data-note-file": a.fileId }) },
    alt: { default: "" },
  }),
  // Only this note's own pictures come back from a copy and paste; an <img> from anywhere else is left out.
  parseHTML: () => [{ tag: "img[data-note-file]" }],
  renderHTML: ({ HTMLAttributes }) => ["img", HTMLAttributes],
  addNodeView: () => ReactNodeViewRenderer(Picture),
});

/** A checkbox line, with its task beside it: Make task, or a way to the task it became. */
function CheckLine({ node, updateAttributes, editor, selectionInside }: NodeViewProps & { selectionInside?: boolean }) {
  const { tasks, makeTask } = useContext(NoteShared);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const id = node.attrs.taskId as string | null, task = id ? tasks.get(id) : undefined;
  const words = (node.firstChild?.textContent ?? "").trim();
  const make = async () => {
    if (!makeTask || busy) return;
    setBusy(true);
    try { const t = await makeTask(words); if (t) { setMade(t); updateAttributes({ taskId: t }); } } finally { setBusy(false); }
  };
  return (
    <NodeViewWrapper className={`nt-check${node.attrs.checked ? " done" : ""}${selectionInside ? " here" : ""}`}>
      <label contentEditable={false}><input type="checkbox" checked={!!node.attrs.checked} aria-label={words || "Checkbox"} onChange={(e) => updateAttributes({ checked: e.target.checked })} /><i aria-hidden><Icon name="check" size={14} /></i></label>
      <NodeViewContent className="words" />
      <span className="task" contentEditable={false}>
        {task || (id && id === made) ? <a {...linkProps(`/work/all?task=${id}`)} title={task ? `Open the task: ${task.title}` : "Open the task"}><Icon name="flag" size={14} />{task?.done ? "Task done" : "Task"}</a>
          : makeTask && words && editor.isEditable ? <button type="button" className="make" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void make()}>{busy ? "Making…" : "Make task"}</button> : null}
      </span>
    </NodeViewWrapper>
  );
}
const NoteTaskItem = TaskItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      // The task made from this line. Never copied: a line pasted or split off is a line of its own.
      taskId: { default: null, keepOnSplit: false, rendered: false, parseHTML: () => null },
    };
  },
  addNodeView: () => ReactNodeViewRenderer(CheckLine, { as: "li" }),
}).configure({ nested: true });

const extensions = () => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] }, code: false, codeBlock: false,
    link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https", protocols: ["mailto"], isAllowedUri: (url) => mayLink(url ?? ""), HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } },
  }),
  TaskList, NoteTaskItem, NoteImage,
];

export function NoteEditor({ label = "Note", body, onReady, onChange, onFiles, pictures, tasks, makeTask }: {
  /** The note's body (Tiptap JSON). Read once: a change from somewhere else is put in with the editor (onReady). */
  label?: string; body: string; onReady: (e: Editor) => void; onChange: (e: Editor) => void;
  /** Files picked, dropped or pasted. `inline`: pictures that go in the words, at the cursor. */
  onFiles: (files: File[], inline: boolean) => void;
} & Shared) {
  const files = useRef(onFiles), change = useRef(onChange);
  files.current = onFiles; change.current = onChange;
  const [first] = useState(() => { try { return JSON.parse(body); } catch { return undefined; } });
  const editor = useEditor({
    extensions: extensions(), content: first,
    editorProps: {
      attributes: { class: "nt-words", role: "textbox", "aria-multiline": "true", "aria-label": label },
      handlePaste: (_v, e) => { const f = [...(e.clipboardData?.files ?? [])]; if (!f.length || e.clipboardData?.getData("text/plain")) return false; take(f); return true; },
      handleDrop: (v, e, _s, moved) => {
        const f = [...(e.dataTransfer?.files ?? [])];
        if (moved || !f.length) return false;
        const at = v.posAtCoords({ left: e.clientX, top: e.clientY });
        if (at) editorRef.current?.commands.setTextSelection(at.pos);
        take(f); return true;
      },
      // Ctrl or Command and a click opens a link; a plain click puts the cursor in it.
      handleClick: (_v, _p, e) => { const a = (e.target as HTMLElement).closest?.("a[href]"); if (!a || !(e.metaKey || e.ctrlKey)) return false; const to = linkFrom(a.getAttribute("href") ?? ""); if (to) window.open(to, "_blank", "noopener,noreferrer"); return true; },
      // A pasted link without its start ("www.…") is made whole; one that can't be a link leaves its words.
      transformPastedHTML: (html) => { const d = new DOMParser().parseFromString(html, "text/html"); for (const a of d.querySelectorAll("a[href]")) { const to = linkFrom(a.getAttribute("href") ?? ""); if (to) a.setAttribute("href", to); else a.removeAttribute("href"); } return d.body.innerHTML; },
    },
    onUpdate: ({ editor: e }) => change.current(e),
  });
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const take = (f: File[]) => { const pics = f.filter(isPicture), rest = f.filter((x) => !isPicture(x)); if (pics.length) files.current(pics, true); if (rest.length) files.current(rest, false); };
  useEffect(() => { if (editor) onReady(editor); }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!editor) return null;
  return (
    <NoteShared.Provider value={{ pictures, tasks, makeTask }}>
      <Toolbar editor={editor} onFiles={(f, inline) => files.current(f, inline)} />
      <EditorContent editor={editor} className="nt-body" />
    </NoteShared.Provider>
  );
}
/** Puts someone else's version of the words in the editor, keeping the cursor about where it was. It starts a new undo
 *  history: undo must never bring back (and save) what was here before their change. */
export function swapWords(e: Editor, body: string) {
  const doc = e.schema.nodeFromJSON(JSON.parse(body)), at = Math.min(e.state.selection.from, doc.content.size);
  e.view.updateState(EditorState.create({ doc, plugins: e.state.plugins, selection: TextSelection.near(doc.resolve(at)) }));
  e.view.dispatch(e.state.tr.setMeta("addToHistory", false)); // the toolbar listens for these
}
/** The kinds a browser can show in the words (convex/workNotes.ts takes the same ones). Any other picture is a file. */
const isPicture = (f: File) => /^image\/(png|jpeg|gif|webp|avif)$/.test(f.type);

function Toolbar({ editor, onFiles }: { editor: Editor; onFiles: (f: File[], inline: boolean) => void }) {
  const pic = useRef<HTMLInputElement>(null), any = useRef<HTMLInputElement>(null);
  const s = useEditorState({ editor, selector: ({ editor: e }) => ({
    bold: e.isActive("bold"), italic: e.isActive("italic"), underline: e.isActive("underline"), strike: e.isActive("strike"),
    bullets: e.isActive("bulletList"), numbers: e.isActive("orderedList"), checks: e.isActive("taskList"),
    level: [1, 2, 3].find((l) => e.isActive("heading", { level: l })) ?? 0, link: (e.getAttributes("link").href as string | undefined) ?? "", undo: e.can().undo(), redo: e.can().redo(), empty: e.isEmpty,
  }) });
  const run = () => editor.chain().focus();
  const btn = (on: boolean | null, label: string, icon: IconName, go: () => void, off = false) => (
    <button type="button" className={`nt-tool${on ? " on" : ""}`} aria-label={label} title={label} {...(on === null ? {} : { "aria-pressed": on })} disabled={off} onMouseDown={(e) => e.preventDefault()} onClick={go}><Icon name={icon} size={16} /></button>
  );
  const pick = (r: React.RefObject<HTMLInputElement | null>, inline: boolean) => { const f = [...(r.current?.files ?? [])]; if (r.current) r.current.value = ""; if (f.length) onFiles(f, inline); };
  return (
    <div className="nt-bar" role="toolbar" aria-label="Text format">
      <Menu label="Text style" trigger={(p) => <button {...p} type="button" className="nt-tool wide" onMouseDown={(e) => e.preventDefault()}>{s.level ? `Heading ${s.level}` : "Text"}<Icon name="chevron-down" size={14} /></button>}>
        <MenuItem checked={!s.level} onSelect={() => run().setParagraph().run()}>Text</MenuItem>
        {([1, 2, 3] as const).map((l) => <MenuItem key={l} checked={s.level === l} onSelect={() => run().setHeading({ level: l }).run()}>Heading {l}</MenuItem>)}
      </Menu>
      <i className="cut" aria-hidden />
      {btn(s.bold, "Bold", "bold", () => run().toggleBold().run())}
      {btn(s.italic, "Italic", "italic", () => run().toggleItalic().run())}
      {btn(s.underline, "Underline", "underline", () => run().toggleUnderline().run())}
      {btn(s.strike, "Strikethrough", "strikethrough", () => run().toggleStrike().run())}
      <i className="cut" aria-hidden />
      {btn(s.bullets, "Bulleted list", "list", () => run().toggleBulletList().run())}
      {btn(s.numbers, "Numbered list", "list-ordered", () => run().toggleOrderedList().run())}
      {btn(s.checks, "Checkboxes", "check-circle", () => run().toggleTaskList().run())}
      <i className="cut" aria-hidden />
      <LinkTool editor={editor} href={s.link} />
      {btn(null, "Add a picture", "image", () => pic.current?.click())}
      {btn(null, "Attach a file", "upload", () => any.current?.click())}
      <i className="cut" aria-hidden />
      {btn(null, "Undo", "undo", () => run().undo().run(), !s.undo)}
      {btn(null, "Redo", "redo", () => run().redo().run(), !s.redo)}
      <input ref={pic} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" multiple hidden onChange={() => pick(pic, true)} />
      <input ref={any} type="file" multiple hidden onChange={() => pick(any, false)} />
    </div>
  );
}

function LinkTool({ editor, href }: { editor: Editor; href: string }) {
  return (
    <Menu label="Link" trigger={(p) => <button {...p} type="button" className={`nt-tool${href ? " on" : ""}`} aria-label="Link" title="Link" onMouseDown={(e) => e.preventDefault()}><Icon name="link" size={16} /></button>}>
      <LinkForm editor={editor} href={href} />
      {href && <MenuItem icon={<Icon name="external" size={16} />} onSelect={() => { const to = linkFrom(href); if (to) window.open(to, "_blank", "noopener,noreferrer"); }}>Open the link</MenuItem>}
      {href && <MenuItem icon={<Icon name="close" size={16} />} onSelect={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}>Remove the link</MenuItem>}
    </Menu>
  );
}
function LinkForm({ editor, href }: { editor: Editor; href: string }) {
  const [t, setT] = useState(href);
  const [no, setNo] = useState(false);
  const close = useMenuClose();
  const put = () => {
    const to = linkFrom(t);
    if (!to) { setNo(true); return; }
    const c = editor.chain().focus();
    if (!href && editor.state.selection.empty) c.insertContent({ type: "text", text: t.trim(), marks: [{ type: "link", attrs: { href: to } }] }).run();
    else c.extendMarkRange("link").setLink({ href: to }).run();
    close();
  };
  return (
    <div className="nt-linkform">
      <div className="mg-menufield"><input className="input sm" autoFocus value={t} onChange={(e) => { setT(e.target.value); setNo(false); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); put(); } }} placeholder="Paste a link" aria-label="Link address" aria-invalid={no} inputMode="url" /><button type="button" className="btn sm" onClick={put}>{href ? "Change" : "Add"}</button></div>
      {no && <p className="nt-no" role="alert">That isn't a web or email address.</p>}
    </div>
  );
}
