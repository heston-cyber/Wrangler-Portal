// The setup tracker (Heston, Dec 23: "the setup steps should keep a little setup step tracker Ui icon on the page/app at all
// top right corner until setup steps are completed. then it goes away. when the icon is hovered over it expands to show
// the next steps with links to take them to it. completed steps get marked through"). Figma "SU2 · Setup tracker",
// frames 1379:175367 to 1379:176905 and 1380:893. Pointing at it opens the list; a click (or a tap) keeps it open until
// another click on it, a click outside, or Escape.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { countText, isOver, openOnMac, useLoginTick, useTrack, useTrackBiz, type Track, type TrackStep } from "../lib/setupTrack";
import { linkProps } from "../lib/router";
import { Icon } from "./Icon";
import { swallowNextClick } from "./kit";

/** How long "All set up" stays before the tracker goes away for good. */
export const BYE_MS = 4000;

export function SetupTracker({ side, phone }: { side: "owner" | "client" | "vendor"; phone?: boolean }) {
  const t = useTrack(side === "vendor");
  useLoginTick(t);
  if (!t) return null;
  const left = t.steps.some((s) => !isOver(s));
  if (!left) return <AllSet t={t} vendor={side === "vendor"} phone={phone} />;
  return <Tracker t={t} title={side === "owner" ? "Set up WP" : "Set up your portal"} vendor={side === "vendor"} phone={phone} />;
}

/** The last step is done: "All set up" for a moment, then gone. Someone who was set up already never sees it. */
function AllSet({ t, vendor, phone }: { t: Track; vendor: boolean; phone?: boolean }) {
  const which = useTrackBiz(vendor), finish = useMutation(api.setupTrack.finish);
  useEffect(() => {
    const timer = setTimeout(() => { if (which !== "skip") void finish(which).catch(() => undefined); }, t.seen ? BYE_MS : 0);
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!t.seen) return null;
  return (
    <span className={`sut-wrap${phone ? " phone" : ""}`} role="status">
      <span className="sut-pill all"><Icon name="check-circle" size={16} /><span className="n">All set up<i className="sut-bar"><i style={{ width: "100%" }} /></i></span></span>
    </span>
  );
}

function Tracker({ t, title, vendor, phone }: { t: Track; title: string; vendor: boolean; phone?: boolean }) {
  const [open, setOpen] = useState<"" | "hover" | "pinned">("");
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(), byKey = useRef(false);
  const wait = (f: () => void, ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(f, ms); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { const x = e.target as Node; if (pop.current?.contains(x) || btn.current?.contains(x)) return; swallowNextClick(); setOpen(""); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (pop.current?.contains(document.activeElement)) btn.current?.focus();
      setOpen("");
    };
    const moved = () => setOpen(""); // the list is placed by the pill, which has moved
    if (open === "pinned") window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", moved);
    if (byKey.current) { byKey.current = false; pop.current?.querySelector<HTMLElement>("a, button")?.focus(); }
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key, true); window.removeEventListener("resize", moved); };
  }, [open]);
  const mouse = (e: React.PointerEvent) => e.pointerType === "mouse"; // a tap also "enters", and would open it before its own click
  const enter = (e: React.PointerEvent) => { if (!mouse(e)) return; if (open === "") wait(() => setOpen((o) => o || "hover"), 120); else clearTimeout(timer.current); };
  const leave = (e: React.PointerEvent) => { if (mouse(e)) wait(() => setOpen((o) => (o === "hover" ? "" : o)), 260); };
  const at = btn.current?.getBoundingClientRect();
  const todo = t.steps.filter((s) => !isOver(s)), over = t.steps.filter(isOver), pct = `${(100 * t.done) / t.total}%`;
  return (
    <span className={`sut-wrap${phone ? " phone" : ""}`} onPointerEnter={enter} onPointerLeave={leave}>
      <button ref={btn} type="button" className={`sut-pill${open ? " on" : ""}`} aria-label={`${title}: ${countText(t)}`} aria-expanded={!!open} aria-haspopup="dialog"
        onClick={(e) => { clearTimeout(timer.current); byKey.current = e.detail === 0 && open !== "pinned"; setOpen((o) => (o === "pinned" ? "" : "pinned")); }}>
        <Icon name="shot-list" size={16} />
        <span className="n">{t.done}/{t.total}<i className="sut-bar"><i style={{ width: pct }} /></i></span>
      </button>
      {open && at && createPortal(
        <div ref={pop} className={`sut-pop${phone ? " phone" : ""}`} role="dialog" aria-label={title} onPointerEnter={enter} onPointerLeave={leave}
          onBlur={(e) => { const to = e.relatedTarget as Node | null; if (to && !pop.current?.contains(to) && !btn.current?.contains(to)) setOpen(""); }}
          style={{ top: Math.round(at.bottom + 8), maxHeight: `calc(100dvh - ${Math.round(at.bottom + 24)}px)`, ...(phone ? {} : { right: Math.max(12, Math.round(window.innerWidth - at.right)) }) }}>
          <div className="sut-head"><b>{title}</b><span>{countText(t)}</span></div>
          <div className="sut-bar big" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={t.total} aria-valuenow={t.done}><i style={{ width: pct }} /></div>
          <ul>{todo.map((s, i) => <Todo key={s.key} s={s} first={i === 0} vendor={vendor} close={() => setOpen("")} />)}</ul>
          {over.length > 0 && <><hr /><ul>{over.map((s) => (
            <li key={s.key} className={`sut-row over${s.done ? "" : " skipped"}`}><Icon name="check-circle" size={16} /><s>{s.title}</s>
              {s.done ? <span className="sr-only">Done</span> : <span className="sut-skipped">Skipped</span>}</li>))}</ul></>}
        </div>, document.body)}
    </span>
  );
}

function Todo({ s, first, vendor, close }: { s: TrackStep; first: boolean; vendor: boolean; close: () => void }) {
  const me = useQuery(api.users.me), which = useTrackBiz(vendor), skip = useMutation(api.setupTrack.skip);
  const here = openOnMac(s.key, me), link = linkProps(s.to);
  return (
    <li className={`sut-row${first ? " first" : ""}`} data-trail-start>
      <span className="sut-dot" aria-hidden />
      <a href={s.to} onClick={(e) => { if (here) { e.preventDefault(); here(); } else link.onClick(e); if (e.defaultPrevented) close(); }}>
        <span className="t">{s.title}</span>{first && s.sub && <span className="s">{s.sub}</span>}
      </a>
      {s.canSkip && <button type="button" className="sut-skip" aria-label={`Skip: ${s.title}`} onClick={() => { if (which !== "skip") void skip({ ...which, key: s.key }).catch(() => undefined); }}>Skip</button>}
      <Icon name="chevron-right" size={16} className="chev" />
    </li>
  );
}
