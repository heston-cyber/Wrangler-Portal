// C-088 (Heston, Dec 22): the Mac app's download status. A small download icon appears in the top bar with the first
// download, ringed by its progress. Pointing at it shows the status, laid out like Finder's copy window; a click keeps
// it open until another click on the icon, a click outside, or Escape. C-119: a finished file has "Reveal in Finder", and
// "Clear" takes the finished ones off the list.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { swallowNextClick } from "./kit";
import { cancelDownload, canReveal, clearFinished, overall, reveal, rowText, showsDownloads, useDownloads, type DownloadRow } from "../lib/downloads";

export function DownloadsButton() {
  return showsDownloads() ? <Status /> : null;
}

function Status() {
  const rows = useDownloads();
  const [open, setOpen] = useState<"" | "hover" | "pinned">("");
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const wait = (f: () => void, ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(f, ms); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const none = rows.length === 0;
  useEffect(() => { if (none) setOpen(""); }, [none]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { const t = e.target as Node; if (pop.current?.contains(t) || btn.current?.contains(t)) return; swallowNextClick(); setOpen(""); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(""); } };
    if (open === "pinned") window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key, true); };
  }, [open]);
  if (none) return null;
  const on = rows.filter((r) => r.state === "downloading").length;
  const part = overall(rows), C = 2 * Math.PI * 13;
  const label = on ? `Downloads: ${on} in progress${part !== null ? `, ${Math.round(part * 100)}%` : ""}` : "Downloads: finished";
  const enter = () => { if (open === "") wait(() => setOpen((o) => o || "hover"), 120); else clearTimeout(timer.current); };
  const leave = () => wait(() => setOpen((o) => (o === "hover" ? "" : o)), 260);
  const at = btn.current?.getBoundingClientRect();
  return (
    <span className="dls-wrap" onMouseEnter={enter} onMouseLeave={leave}>
      <button ref={btn} type="button" className={`dls-btn${open ? " on" : ""}`} aria-label={label} aria-expanded={!!open} aria-haspopup="dialog" onClick={() => { clearTimeout(timer.current); setOpen((o) => (o === "pinned" ? "" : "pinned")); }}>
        <svg className={`dls-ring${on && part === null ? " spin" : ""}`} viewBox="0 0 30 30" width="30" height="30" aria-hidden>
          <circle cx="15" cy="15" r="13" className="track" />
          <circle cx="15" cy="15" r="13" className="bar" strokeDasharray={C} strokeDashoffset={C * (1 - (part ?? 0.25))} />
        </svg>
        <Icon name="arrow-down" size={14} />
      </button>
      {open && at && createPortal(
        <div ref={pop} className="dls-pop" role="dialog" aria-label="Downloads" onMouseEnter={enter} onMouseLeave={leave}
          style={{ top: Math.round(at.bottom + 8), right: Math.max(12, Math.round(window.innerWidth - at.right - 40)) }}>
          {rows.map((r) => <Row key={r.id} r={r} />)}
          {canReveal() && on < rows.length && <div className="dls-foot"><button type="button" className="dls-act" onClick={clearFinished}>Clear</button></div>}
        </div>, document.body)}
    </span>
  );
}

function Row({ r }: { r: DownloadRow }) {
  const going = r.state === "downloading";
  const { title, line } = rowText(r);
  const [gone, setGone] = useState(false);
  const pct = r.state === "done" ? 100 : r.total ? Math.min(100, (100 * r.received) / r.total) : null;
  return (
    <div className={`dls-row ${r.state}`}>
      <span className="ico" aria-hidden><Icon name={/\.zip$/i.test(r.name) ? "folder" : /\.(mp4|mov|m4v|mxf|mkv|avi|webm)$/i.test(r.name) ? "video" : "document"} size={24} /></span>
      <span className="what">
        <span className="t" title={r.name}>{title}</span>
        {going && (
          <span className="line">
            <span className={`bar${pct === null || !r.received ? " wait" : ""}`} role="progressbar" aria-label={r.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null ? undefined : Math.round(pct)}><i style={pct === null ? undefined : { width: `${pct}%` }} /></span>
            <button type="button" className="x" aria-label={`Stop downloading ${r.name}`} onClick={() => cancelDownload(r.id)}><Icon name="close" size={14} /></button>
          </span>
        )}
        <span className="s" role={gone ? "status" : undefined}>{gone ? "It’s been moved or deleted." : line}</span>
      </span>
      {!gone && canReveal(r) && <button type="button" className="dls-act" aria-label={`Reveal ${r.name} in Finder`} onClick={() => { void reveal(r.id).then((ok) => { if (!ok) setGone(true); }); }}>Reveal in Finder</button>}
    </div>
  );
}
