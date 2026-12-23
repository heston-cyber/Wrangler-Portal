// Emoji on a message (C-192): point at a message on a computer, hold it on a touch screen, pick one. The count sits under
// the message; pressing it adds or takes back your own.
import { useState } from "react";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem, useMenuClose } from "../../ui/kit";
import { EMOJI, QUICK, findEmoji } from "./emoji";

export type Reaction = { emoji: string; n: number; mine: boolean; names: string[] };
const plain = (e: string) => e.replace(/\uFE0F/g, "");
/** Whether this person has put this emoji on the message already. */
export const mineIn = (rs: Reaction[], e: string) => rs.some((r) => r.mine && plain(r.emoji) === plain(e));
/** "You, Maya and 2 others". */
export function whoReacted(r: Reaction) {
  const names = [...(r.mine ? ["You"] : []), ...r.names].slice(0, 4), more = r.n - names.length;
  return more > 0 ? `${names.join(", ")} and ${more} ${more === 1 ? "other" : "others"}` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
}

export function EmojiPicker({ onPick }: { onPick: (e: string) => void }) {
  const close = useMenuClose();
  const [q, setQ] = useState("");
  const pick = (e: string) => { close(); onPick(e); };
  const row = (list: Array<{ e: string; words: string }>) => <div className="grid">{list.map((x) => <button key={x.e} type="button" title={x.words.split(" ")[0]} aria-label={x.words} onClick={() => pick(x.e)}>{x.e}</button>)}</div>;
  const found = q.trim() ? findEmoji(q) : null;
  return <div className="ch-emoji">
    <label className="ch-find"><Icon name="search" size={16} /><input type="search" value={q} autoFocus={typeof matchMedia === "undefined" || !matchMedia("(pointer: coarse)").matches} placeholder="Search emoji" aria-label="Search emoji" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && found?.[0]) { e.preventDefault(); pick(found[0].e); } }} /></label>
    <div className="all">{found ? found.length ? row(found) : <p>Nothing found for “{q.trim()}”.</p> : EMOJI.map((k) => <section key={k.label}><h4>{k.label}</h4>{row(k.list)}</section>)}</div>
  </div>;
}
export function EmojiButton({ onPick, className, label = "Add a reaction", side = "top" }: { onPick: (e: string) => void; className?: string; label?: string; side?: "top" | "bottom" }) {
  return <Menu label={label} side={side} align="start" className="ch-glass" trigger={(p) => <button {...p} type="button" className={className} aria-label={label} title={label}><Icon name="smile" size={16} /></button>}><EmojiPicker onPick={onPick} /></Menu>;
}

type On = (emoji: string, on: boolean) => void;
/** The few used most, in a row: at the top of what holding a message opens. */
export function QuickRow({ rs, onReact }: { rs: Reaction[]; onReact: On }) {
  return <div className="ch-quickrow">{[...QUICK, "👀", "🔥"].map((e) => <MenuItem key={e} onSelect={() => onReact(e, !mineIn(rs, e))}>{e}</MenuItem>)}</div>;
}
/** What shows beside a message while it's pointed at. */
export function Tools({ rs, onReact, pinned, onPin }: { rs: Reaction[]; onReact?: On; pinned: boolean; onPin?: () => void }) {
  return <div className="ch-tools" role="group" aria-label="React to this message">
    {onReact && <>{QUICK.slice(0, 3).map((e) => <button key={e} type="button" aria-label={`React with ${e}`} aria-pressed={mineIn(rs, e)} onClick={() => onReact(e, !mineIn(rs, e))}>{e}</button>)}
    <EmojiButton onPick={(e) => onReact(e, true)} /></>}
    {onPin && <button type="button" aria-label={pinned ? "Unpin" : "Pin to the top"} title={pinned ? "Unpin" : "Pin to the top"} aria-pressed={pinned} onClick={onPin}><Icon name="pin" size={16} /></button>}
  </div>;
}
export function Reactions({ rs, onReact }: { rs: Reaction[]; onReact?: On }) {
  if (!rs.length) return null;
  return <div className="ch-reacts">
    {rs.map((r) => <button key={r.emoji} type="button" className={r.mine ? "mine" : ""} disabled={!onReact} aria-pressed={r.mine} title={whoReacted(r)} aria-label={`${r.emoji} ${r.n}, ${whoReacted(r)}`} onClick={() => onReact?.(r.emoji, !r.mine)}><span>{r.emoji}</span>{r.n}</button>)}
    {onReact && <EmojiButton className="more" onPick={(e) => onReact(e, true)} />}
  </div>;
}
