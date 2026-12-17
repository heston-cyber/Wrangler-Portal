// The notes editor: lines of text, headings and checklists. Built for a project's notes (Heston, Dec 14); since Dec 17
// a client's and a vendor's About use it too ("the same flexible ability to write under the client a description").
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./Icon";
import { errLine } from "./hold";

const newId = () => Math.random().toString(36).slice(2, 10);

// ---------- a line of text that grows with what's typed ----------
export function Grow({ value, onChange, className, placeholder, onKeyDown, onBlur, inputRef, label, readOnly }: {
  value: string; onChange?: (v: string, el: HTMLTextAreaElement) => void; className?: string; placeholder?: string; label: string; readOnly?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void; onBlur?: () => void; inputRef?: (el: HTMLTextAreaElement | null) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }, [value]);
  return <textarea ref={(el) => { ref.current = el; inputRef?.(el); }} rows={1} className={className} value={value} placeholder={placeholder} aria-label={label} readOnly={readOnly}
    onChange={(e) => onChange?.(e.target.value, e.target)} onKeyDown={onKeyDown} onBlur={onBlur} />;
}

export type Block = { id: string; type: "text" | "h" | "check"; text: string; done?: boolean };
const SLASH: Array<{ type: Block["type"]; label: string; icon: IconName; words: string }> = [
  { type: "text", label: "Text", icon: "note", words: "text paragraph" },
  { type: "h", label: "Heading", icon: "layers", words: "heading title h" },
  { type: "check", label: "Checklist", icon: "check", words: "checklist todo to-do check box" },
];

/** Lines of text, headings and checklists, saved 0.7 s after typing stops (and when focus leaves). Type / for the menu,
 *  "# " for a heading, "[] " for a checklist line. */
export function NotesEditor({ value, editable, show, onSave, placeholder = "Type / for a heading or checklist", className, label = "Notes" }: {
  value: Block[] | null; editable: boolean; show: (m: string) => void; onSave: (blocks: Block[]) => Promise<unknown>; placeholder?: string; className?: string; label?: string;
}) {
  const [blocks, setBlocks] = useState<Block[]>(() => (value ?? []).map((b) => ({ ...b })));
  const latest = useRef(blocks); latest.current = blocks;
  const dirty = useRef(false), timer = useRef<number | undefined>(undefined), wrap = useRef<HTMLDivElement | null>(null);
  const refs = useRef(new Map<string, HTMLTextAreaElement>());
  const [focus, setFocus] = useState<{ id: string; at: number } | null>(null);
  const [slash, setSlash] = useState<string | null>(null);
  const server = JSON.stringify(value ?? []);
  useEffect(() => { if (!dirty.current && !wrap.current?.contains(document.activeElement)) setBlocks((value ?? []).map((b) => ({ ...b }))); }, [server]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!focus) return;
    const el = refs.current.get(focus.id);
    if (el) { el.focus(); const at = Math.min(focus.at, el.value.length); el.setSelectionRange(at, at); }
    setFocus(null);
  }, [focus]);
  const flush = () => {
    window.clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    const keep = latest.current.filter((b) => b.text.trim() || b.type === "check" && b.done).map((b) => ({ id: b.id, type: b.type, text: b.text.slice(0, 2000), ...(b.type === "check" ? { done: !!b.done } : {}) }));
    onSave(keep.slice(0, 300)).catch((e) => { dirty.current = true; show(errLine(e)); });
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (next: Block[]) => { setBlocks(next); latest.current = next; dirty.current = true; window.clearTimeout(timer.current); timer.current = window.setTimeout(flush, 700); };

  const shown: Block[] = blocks.length ? blocks : [{ id: "first", type: "text", text: "" }];
  if (!editable && !blocks.some((b) => b.text.trim())) return null;
  const at = (id: string) => shown.findIndex((b) => b.id === id);
  const put = (i: number, b: Partial<Block>) => commit(shown.map((x, j) => (j === i ? { ...x, ...b } : x)));
  const pick = (id: string, type: Block["type"]) => { const i = at(id); setSlash(null); put(i, { type, text: shown[i]!.text.replace(/^\/\S*/, ""), ...(type === "check" ? { done: false } : {}) }); setFocus({ id, at: 0 }); };
  const slashMatches = (b: Block) => { const q = b.text.slice(1).toLowerCase(); return SLASH.filter((s) => !q || s.words.includes(q)); };

  const onChange = (id: string, v: string) => {
    const i = at(id), b = shown[i]!;
    if (b.type === "text" && /^#{1,3} /.test(v)) { put(i, { type: "h", text: v.replace(/^#{1,3} /, "") }); return; }
    if (b.type === "text" && /^(\[\]|\[ \]|- \[ \]) /.test(v)) { put(i, { type: "check", done: false, text: v.replace(/^(\[\]|\[ \]|- \[ \]) /, "") }); return; }
    setSlash(v.startsWith("/") && !v.includes(" ") ? id : null);
    put(i, { text: v });
  };
  const onKey = (id: string, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget, i = at(id), b = shown[i]!;
    if (e.nativeEvent.isComposing) return;
    if (slash === id) {
      if (e.key === "Escape") { e.preventDefault(); setSlash(null); return; }
      if (e.key === "Enter") { e.preventDefault(); const m = slashMatches(b)[0]; if (m) pick(id, m.type); else setSlash(null); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (b.type === "check" && !b.text) { put(i, { type: "text", done: undefined }); return; } // Enter on an empty checklist line ends the list
      const before = el.value.slice(0, el.selectionStart), after = el.value.slice(el.selectionEnd);
      const nb: Block = { id: newId(), type: b.type === "check" ? "check" : "text", text: after, ...(b.type === "check" ? { done: false } : {}) };
      commit([...shown.slice(0, i), { ...b, text: before }, nb, ...shown.slice(i + 1)]);
      setFocus({ id: nb.id, at: 0 });
      return;
    }
    if (e.key === "Backspace" && el.selectionStart === 0 && el.selectionEnd === 0) {
      if (b.type !== "text") { e.preventDefault(); put(i, { type: "text", done: undefined }); return; }
      if (i > 0) { e.preventDefault(); const prev = shown[i - 1]!; commit([...shown.slice(0, i - 1), { ...prev, text: prev.text + b.text }, ...shown.slice(i + 1)]); setFocus({ id: prev.id, at: prev.text.length }); }
      return;
    }
    if (e.key === "ArrowUp" && el.selectionStart === 0 && i > 0) { e.preventDefault(); setFocus({ id: shown[i - 1]!.id, at: Infinity }); }
    if (e.key === "ArrowDown" && el.selectionStart === el.value.length && i < shown.length - 1) { e.preventDefault(); setFocus({ id: shown[i + 1]!.id, at: 0 }); }
  };
  return (
    <div className={className ? `pjn-notes ${className}` : "pjn-notes"} ref={wrap} aria-label={label} role="group" onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget as Node)) { setSlash(null); flush(); } }}>
      {shown.map((b, i) => (
        <div key={b.id} className={`pjn-block t-${b.type}${b.done ? " done" : ""}`}>
          {b.type === "check" && <button type="button" className={`pjn-box${b.done ? " on" : ""}`} aria-pressed={!!b.done} aria-label={b.done ? "Mark not done" : "Mark done"} disabled={!editable} onClick={() => put(i, { done: !b.done })}>{b.done && <Icon name="check" size={14} plain />}</button>}
          <Grow label={b.type === "h" ? "Heading" : b.type === "check" ? "Checklist item" : label} value={b.text} readOnly={!editable}
            inputRef={(el) => { if (el) refs.current.set(b.id, el); else refs.current.delete(b.id); }}
            placeholder={shown.length === 1 && i === 0 ? placeholder : b.type === "h" ? "Heading" : b.type === "check" ? "To-do" : undefined}
            onChange={(v) => onChange(b.id, v)} onKeyDown={(e) => onKey(b.id, e)} />
          {slash === b.id && (
            <div className="pjn-slash" role="listbox" aria-label="Turn into">
              {slashMatches(b).length ? slashMatches(b).map((s, k) => (
                <button key={s.type} type="button" role="option" aria-selected={k === 0} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(b.id, s.type)}><Icon name={s.icon} size={16} />{s.label}</button>
              )) : <span className="none">No match. Images, tables and embeds come later.</span>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

