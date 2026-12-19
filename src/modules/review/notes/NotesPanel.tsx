// The Notes tab of the review page's side panel.
import { EmptyState } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { BrandImg } from "../../../ui/BrandImg";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { FrameClock } from "../player/useFramePlayer";
import { Menu, MenuItem, MenuSep } from "../../../ui/kit";
import { ago } from "../../../lib/format";
import { useShareArgs, useViewer } from "../../../lib/viewer";
import { errText } from "../../../lib/errText";
import { useAppHold, type ItemAction } from "../../../ui/hold";

export type NoteRow = FunctionReturnType<typeof api.notes.forVersion>[number];
export type NoteFilter = { status: "open" | "done" | "all"; kinds: { frame: boolean; range: boolean; general: boolean }; sort: "timecode" | "newest" };
export const defaultFilter: NoteFilter = { status: "all", kinds: { frame: true, range: true, general: true }, sort: "timecode" };

export const kindName = (k: NoteRow["kind"]) => (k === "frame" ? "Frame" : k === "range" ? "Range" : "Whole video");
export const kindColor = (k: NoteRow["kind"]) => (k === "frame" ? "var(--mk-frame)" : k === "range" ? "var(--mk-range)" : "var(--mk-video)");

// Re-render only when the set of notes under the playhead changes, not on every frame.
function useHereIds(clock: FrameClock, notes: NoteRow[]) {
  const key = () => {
    const f = clock.get();
    return notes.filter((n) => n.kind !== "general" && n.inFrame !== undefined && f >= n.inFrame && f <= (n.outFrame ?? n.inFrame)).map((n) => n._id).join(",");
  };
  return useSyncExternalStore(clock.subscribe, key);
}

export function NotesList({ notes, clock, tc, fromTc, filter, onJump, focusId, focusTick, onCopied, onSeekFrame }: {
  notes: NoteRow[] | undefined;
  clock: FrameClock;
  tc: (f: number) => string;
  fromTc?: (text: string) => number | null; // Dec 9: timecode (or a frame number) typed when moving a note
  filter: NoteFilter;
  onJump: (n: NoteRow) => void;
  focusId: string | null;
  focusTick: number;
  onCopied: (what: string) => void;
  onSeekFrame?: (frame: number) => void;
}) {
  const list = notes ?? [];
  const here = useHereIds(clock, list);
  const hereSet = useMemo(() => new Set(here.split(",")), [here]);
  const shown = list
    .filter((n) => (filter.status === "all" || n.status === filter.status) && filter.kinds[n.kind])
    .sort((a, b) => filter.sort === "newest" ? b.createdAt - a.createdAt : (a.inFrame ?? -1) - (b.inFrame ?? -1) || a.createdAt - b.createdAt);

  if (notes === undefined) return <p className="caption" style={{ padding: 12 }}>Loading notes…</p>;
  if (shown.length === 0) {
    return (
      <EmptyState icon="note" title={list.length === 0 ? "No notes yet." : "No notes match this filter."} body={list.length === 0 ? "Pause on a frame and write below, press D to draw, or I and O to mark a range." : undefined} />
    );
  }
  return <>{shown.map((n) => <NoteCard key={n._id} n={n} here={hereSet.has(n._id)} focused={focusId === n._id} focusTick={focusTick} tc={tc} fromTc={fromTc} onJump={onJump} onCopied={onCopied} onSeekFrame={onSeekFrame} />)}</>;
}

function NoteCard({ n, here, focused, focusTick, tc, fromTc, onJump, onCopied, onSeekFrame }: { n: NoteRow; here: boolean; focused: boolean; focusTick: number; tc: (f: number) => string; fromTc?: (text: string) => number | null; onJump: (n: NoteRow) => void; onCopied: (what: string) => void; onSeekFrame?: (frame: number) => void }) {
  const setStatus = useMutation(api.notes.setStatus);
  const setVisibility = useMutation(api.notes.setVisibility);
  const setReplyHidden = useMutation(api.notes.setReplyHidden);
  const replyM = useMutation(api.notes.reply);
  const removeM = useMutation(api.notes.remove);
  const editM = useMutation(api.notes.editText);
  const moveM = useMutation(api.notes.editRange); // Dec 9: move a note's frame or range
  const shareArgs = useShareArgs();
  const { can } = useViewer();
  const owner = can === "owner";
  const canComment = can !== "view";
  const mine = owner || !!n.mine;
  const shared = n.visibility === "shared";
  const reply = (a: { noteId: typeof n._id; text: string }) => replyM({ ...a, ...shareArgs });
  const remove = (a: { noteId: typeof n._id }) => removeM({ ...a, ...shareArgs });
  const editText = (a: { noteId: typeof n._id; text: string }) => editM({ ...a, ...shareArgs });
  const [replying, setReplying] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(n.text);
  // Dec 9 (Heston): a note's frame or range can be changed while editing it (text notes; one with a drawing or a voice
  // note stays on the frames it was made on).
  const movable = !!fromTc && n.kind !== "general" && !n.drawing && !n.voice;
  const [inText, setInText] = useState("");
  const [outText, setOutText] = useState("");
  const [moveErr, setMoveErr] = useState<string | null>(null);
  const startEdit = () => { setDraft(n.text); setInText(n.inFrame !== undefined && n.inFrame !== null ? tc(n.inFrame) : ""); setOutText(n.kind === "range" && n.outFrame !== undefined && n.outFrame !== null ? tc(n.outFrame) : ""); setMoveErr(null); setEditing(true); };
  const saveEdit = async () => {
    setMoveErr(null);
    try {
      if (movable) {
        const a = fromTc!(inText), b = n.kind === "range" ? fromTc!(outText) : null;
        if (a === null || a < 0 || (n.kind === "range" && (b === null || b < 0))) { setMoveErr("Type a timecode like 01:00:12:05, or a frame number."); return; }
        if (a !== n.inFrame || (n.kind === "range" && b !== n.outFrame)) await moveM({ noteId: n._id, inFrame: a, ...(n.kind === "range" ? { outFrame: b as number } : {}), ...shareArgs });
      }
      if (draft !== n.text) await editText({ noteId: n._id, text: draft });
      setEditing(false);
    } catch (e) { setMoveErr(errText(e)); }
  };
  const ref = useRef<HTMLElement>(null);
  // Picked from the bar, a link or a jump: bring it into view (again on every pick).
  useEffect(() => {
    if (!focused) return;
    const el = ref.current;
    if (!el) return;
    // Phones pin the player at the top: scroll the page so the note lands just below it.
    const pinned = document.querySelector(".pinned");
    const scroller = el.closest(".main") as HTMLElement | null;
    if (pinned && scroller && getComputedStyle(pinned).position === "sticky") {
      const top = pinned.getBoundingClientRect().bottom + 8;
      const r = el.getBoundingClientRect();
      if (r.top < top || r.bottom > window.innerHeight) scroller.scrollBy({ top: r.top - top, behavior: "smooth" });
    } else {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [focused, focusTick]);

  const when = n.kind === "general" ? "Whole video" : n.kind === "range" ? `${tc(n.inFrame!)} → ${tc(n.outFrame!)}` : tc(n.inFrame!);
  const len = n.kind === "range" ? n.outFrame! - n.inFrame! + 1 : 0;
  const copy = (text: string, what: string) => { void navigator.clipboard?.writeText(text).then(() => onCopied(what), () => onCopied("Couldn't copy")); };
  // C-017 (Dec 19, Heston: "Any item in the app can be held down for quick actions"): in the iPhone app a held note
  // offers what its buttons and its ⋯ menu do, each only where they already show.
  const acts: ItemAction[] = [];
  if (owner) acts.push({ key: "done", label: n.status === "done" ? "Open again" : "Mark done", icon: <Icon name="check" size={16} />, run: () => setStatus({ noteId: n._id, status: n.status === "done" ? "open" : "done" }) });
  if (canComment) acts.push({ key: "reply", label: "Reply", icon: <Icon name="reply" size={16} />, run: () => setReplying(true) });
  if (n.kind !== "general") acts.push({ key: "jump", label: "Go to frame", icon: <Icon name="play" size={16} />, run: () => onJump(n) });
  if (n.kind !== "general") acts.push({ key: "copytc", label: "Copy timecode", icon: <Icon name="copy" size={16} />, run: () => copy(when, "Timecode copied") });
  acts.push({ key: "copy", label: "Copy note", icon: <Icon name="copy" size={16} />, run: () => copy(`${when} — ${n.text}`, "Note copied") });
  if (owner) acts.push({ key: "vis", label: shared ? "Make private" : "Share with clients", icon: <Icon name={shared ? "eye-off" : "eye"} size={16} />, run: () => setVisibility({ noteId: n._id, visibility: shared ? "private" : "shared" }) });
  if (mine && canComment) acts.push({ key: "edit", label: "Edit", icon: <Icon name="edit" size={16} />, run: startEdit });
  if (mine && canComment) acts.push({ key: "delete", label: "Delete", icon: <Icon name="trash" size={16} />, danger: true, confirm: { title: "Delete this note?", yes: "Delete" }, run: () => remove({ noteId: n._id }), done: "Note deleted." });
  const hold = useAppHold({ id: n._id, title: n.kind === "general" ? "Note" : `Note at ${when}`, actions: acts });

  return (
    <article ref={ref} {...hold} className={`note${focused ? " focus" : here ? " here" : ""}${n.status === "done" ? " done" : ""}`}
      onClick={(e) => { if (n.kind !== "general" && !(e.target as HTMLElement).closest("button, a, textarea, input, form")) onJump(n); }}>
      {/* Altar II card pattern: red label, bold value, grey outlined detail boxes */}
      <div className="rlabel">
        <span className="dot" style={{ background: kindColor(n.kind) }} />
        {n.kind === "general" ? "Note" : kindName(n.kind)} · {n.authorName}{n.authorKind === "client" ? " (client)" : ""} · {ago(n.createdAt)}
      </div>
      {/* Compact (Heston, Oct 29): the timecode and its tags share one line, wrapping when there isn't room. */}
      <div className="nline">
      {n.kind === "general"
        ? <div className="rbold">Whole video</div>
        : (
          <button className="rbold jump" onClick={() => onJump(n)} title="Jump here">
            {tc(n.inFrame!)}
            {n.kind === "range" && <span className="out">→ {tc(n.outFrame!)}</span>}
          </button>
        )}
      <div className="rtags">
        {n.kind === "frame" && <span className="rtag">1 frame</span>}
        {n.kind === "range" && <span className="rtag">{len} frames</span>}
        {n.drawing ? <span className="rtag">Drawing</span> : null}
        {n.voice ? <span className="rtag"><Icon name="mic" size={14} style={{ marginRight: 4, verticalAlign: -1 }} />Voice · {secondsText(n.voice.durationMs)}</span> : null}
        {n.replies.length > 0 && <span className="rtag">{n.replies.length} {n.replies.length === 1 ? "reply" : "replies"}</span>}
        {n.status === "done" && <span className="rtag">Done</span>}
        {owner && (shared ? <span className="rtag shared"><Icon name="eye" size={14} style={{ marginRight: 4, verticalAlign: -1 }} />Shared</span> : <span className="rtag"><Icon name="eye-off" size={14} style={{ marginRight: 4, verticalAlign: -1 }} />Private</span>)}
      </div>
      </div>

      {editing ? (
        <div className="edit">
          <textarea className="input" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void saveEdit(); } if (e.key === "Escape") { setDraft(n.text); setEditing(false); } }} />
          {movable && <div className="note-move">
            <label><span>{n.kind === "range" ? "Start" : "Frame"}</span><input className="input sm" value={inText} onChange={(e) => setInText(e.target.value)} aria-label={n.kind === "range" ? "Range start" : "Frame"} spellCheck={false} /></label>
            {n.kind === "range" && <label><span>End</span><input className="input sm" value={outText} onChange={(e) => setOutText(e.target.value)} aria-label="Range end" spellCheck={false} /></label>}
          </div>}
          {moveErr && <p className="note-move-err" role="alert">{moveErr}</p>}
          <div className="row">
            <button className="btn primary sm" onClick={() => void saveEdit()}>Save</button>
            <button className="btn sm" onClick={() => { setDraft(n.text); setEditing(false); }}>Cancel</button>
          </div>
        </div>
      ) : n.text ? <div className="ntext">{n.text}</div> : null}

      {n.voice && (
        <div className="nvoice">
          {n.voiceUrl && <audio src={n.voiceUrl} controls preload="none" />}
          {n.voice.pointers.length > 0 && (
            <div className="pointers">
              {n.voice.pointers.map((p) => (
                <button key={`${p.i}-${p.f}`} className="pointer" onClick={() => onSeekFrame?.(p.f)} title={`Jump to ${tc(p.f)}`}>
                  {p.still ? <img src={p.still} alt={`Frame when you said “${p.word}”`} loading="lazy" /> : <span className="noimg" />}
                  <span className="pl">“{p.word}” · {tc(p.f)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Heston (Oct 29): plain frame stills stay in the backend (Claude reads them); the card shows a still only when
          it carries a drawing. */}
      {n.drawing && n.still && (
        <div className="nstill">
          <a href={n.still} target="_blank" rel="noreferrer"><img src={n.still} alt="Frame with drawing" loading="lazy" /></a>
        </div>
      )}

      {n.replies.map((r) => (
        <div key={r._id} className={`reply${r.hidden ? " hidden" : ""}`}>
          <span className="rh">{r.authorName}{r.authorKind === "client" ? " (client)" : ""} · {ago(r.createdAt)}{owner && r.hidden && <> · <button className="linkbtn" onClick={() => void setReplyHidden({ replyId: r._id, hidden: false })} title="Only you can see this reply. Show it to the people this video is shared with.">private · show</button></>}{owner && !r.hidden && r.authorName === "Claude" && <> · <button className="linkbtn" onClick={() => void setReplyHidden({ replyId: r._id, hidden: true })}>hide</button></>}</span>
          <div className="ntext">{r.text}</div>
        </div>
      ))}
      {replying && (
        <form className="edit" onSubmit={async (e) => { e.preventDefault(); if (!replyText.trim()) return; await reply({ noteId: n._id, text: replyText }); setReplyText(""); setReplying(false); }}>
          <textarea className="input" value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder="Reply…" autoFocus
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } if (e.key === "Escape") setReplying(false); }} />
          <div className="row">
            <button className="btn primary sm" type="submit">Reply</button>
            <button className="btn sm" type="button" onClick={() => setReplying(false)}>Cancel</button>
          </div>
        </form>
      )}

      {confirming ? (
        <div className="nfoot">
          <span style={{ fontSize: 12.5 }}>Delete this note?</span>
          <span className="right">
            <button className="btn danger sm" onClick={() => void remove({ noteId: n._id })}>Delete</button>
            <button className="btn sm" onClick={() => setConfirming(false)}>Keep</button>
          </span>
        </div>
      ) : (
        <div className="nfoot">
          {owner ? (
            <button className={`donepill${n.status === "done" ? " is" : ""}`} onClick={() => void setStatus({ noteId: n._id, status: n.status === "done" ? "open" : "done" })}
              aria-pressed={n.status === "done"}>
              <Icon name="check" size={14} />{n.status === "done" ? "Done" : "Mark done"}
            </button>
          ) : n.status === "done" ? <span className="donepill is" aria-label="Marked done"><Icon name="check" size={14} />Done</span> : <span />}
          <span className="right">
            {!replying && canComment && <button className="icon-btn" onClick={() => setReplying(true)} aria-label="Reply" title="Reply"><Icon name="reply" size={16} /></button>}
            <Menu align="end" label="Note options" trigger={(p) => <button {...p} className="icon-btn" aria-label="Note options"><Icon name="more" size={16} /></button>}>
              {n.kind !== "general" && <MenuItem icon={<Icon name="copy" size={16} />} onSelect={() => copy(when, "Timecode copied")}>Copy timecode</MenuItem>}
              <MenuItem icon={<Icon name="copy" size={16} />} onSelect={() => copy(`${when} — ${n.text}`, "Note copied")}>Copy note</MenuItem>
              {owner && <MenuItem icon={shared ? <Icon name="eye-off" size={16} /> : <Icon name="eye" size={16} />} onSelect={() => void setVisibility({ noteId: n._id, visibility: shared ? "private" : "shared" })}>{shared ? "Make private" : "Share with clients"}</MenuItem>}
              {mine && canComment && <MenuItem icon={<Icon name="edit" size={16} />} onSelect={startEdit}>Edit</MenuItem>}
              {mine && canComment && <MenuSep />}
              {mine && canComment && <MenuItem icon={<Icon name="trash" size={16} />} danger onSelect={() => setConfirming(true)}>Delete</MenuItem>}
            </Menu>
          </span>
        </div>
      )}
    </article>
  );
}

export const secondsText = (ms: number) => { const t = Math.round(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
