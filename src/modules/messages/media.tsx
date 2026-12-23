// What's shared in a conversation, as it's shown there (C-181): pictures and videos by a small picture that opens over the
// whole screen, an address by its card, and every other file by its kind's own mark.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../ui/Icon";
import { mb } from "./lib";

export type SentFile = { name: string; size: number; type: string; url: string | null; thumb: string | null; w: number | null; h: number | null; secs: number | null };
export type Card = { url: string; site: string; title: string; text: string | null; image: string | null };

const HERE = /^image\/(jpeg|png|webp|gif|avif)$/i; // what every browser draws
export const kindOf = (f: { type: string }) => (/^image\/(?!svg)/i.test(f.type) ? "picture" : /^video\//i.test(f.type) ? "video" : /^audio\//i.test(f.type) ? "sound" : "file") as "picture" | "video" | "sound" | "file";
export const clock = (s: number) => { const n = Math.round(s), h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), two = (x: number) => String(x).padStart(2, "0"); return `${h ? `${h}:${two(m)}` : m}:${two(n % 60)}`; };

/** The mark of a file's kind: a page in that kind's color with its letters. Drawn here, nobody's logo. */
const MARKS: Array<[RegExp, string, string]> = [
  [/^pdf$/, "PDF", "#d93025"], [/^(xlsx?|xlsm|numbers|ods)$/, "XLS", "#1e7e45"], [/^(csv|tsv)$/, "CSV", "#1e7e45"], [/^(docx?|pages|odt|rtf)$/, "DOC", "#2b5fc0"],
  [/^(pptx?|key|odp)$/, "PPT", "#c9501c"], [/^(zip|rar|7z|tar|gz|dmg)$/, "ZIP", "#7a6a52"], [/^(txt|md|log)$/, "TXT", "#6b6b70"], [/^(mp3|wav|m4a|aac|aiff?|flac|ogg|caf)$/, "AUD", "#8a3ffc"],
  [/^(mp4|mov|m4v|mkv|webm|avi|mxf|braw|r3d)$/, "VID", "#0f7285"], [/^(jpe?g|png|webp|gif|heic|heif|tiff?|avif|svg|dng|cr[23]|arw|nef)$/, "IMG", "#0f7285"], [/^(psd|psb)$/, "PSD", "#1266a8"], [/^(ai|eps)$/, "AI", "#a85a00"], [/^(aep|aet)$/, "AEP", "#5b3fa8"],
  [/^(prproj|drp|drt|fcpxml|xml|edl|aaf|otio)$/, "EDL", "#5b3fa8"], [/^(cube|look|3dl)$/, "LUT", "#b0256e"], [/^(srt|vtt)$/, "SUB", "#6b6b70"], [/^(ttf|otf|woff2?)$/, "FONT", "#6b6b70"], [/^(ics)$/, "CAL", "#d93025"], [/^(vcf)$/, "VCF", "#6b6b70"],
];
export function markOf(name: string): { label: string; color: string } {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "", m = MARKS.find(([x]) => x.test(ext));
  return m ? { label: m[1], color: m[2] } : { label: ext.slice(0, 4).toUpperCase() || "FILE", color: "#6b6b70" };
}
export function FileMark({ name, big }: { name: string; big?: boolean }) {
  const { label, color } = markOf(name);
  return <svg className={`ch-mark${big ? " big" : ""}`} viewBox="0 0 32 40" aria-hidden focusable="false">
    <path d="M4 0h17l11 11v25a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z" fill={color} /><path d="M21 0l11 11h-7a4 4 0 0 1-4-4Z" fill="#fff" fillOpacity=".38" />
    <text x="16" y="30" textAnchor="middle" fill="#fff" fontSize={label.length > 3 ? 9 : 11} fontWeight="700" letterSpacing=".2">{label}</text>
  </svg>;
}

/** Addresses are given again every ten minutes; the one that's on screen stays until it stops working. */
function useSteady(url: string | null) {
  const [src, set] = useState(url), tried = useRef<string | null>(null);
  if (!src && url) set(url);
  return [src, () => { if (url && url !== src && tried.current !== url) { tried.current = url; set(url); return true; } return false; }] as const;
}
/** Its shape, before it has loaded, so nothing moves when it does; never so tall or so wide that it's a stripe. */
const shape = (w: number | null, h: number | null) => { const r = w && h ? w / h : 4 / 3; return Math.min(2.4, Math.max(0.6, r)); };

function Tile({ f, onOpen }: { f: SentFile; onOpen: () => void }) {
  const video = kindOf(f) === "video", r = shape(f.w, f.h);
  const [src, again] = useSteady(f.thumb ?? (video || HERE.test(f.type) ? f.url : null)), [bad, setBad] = useState(false);
  const fail = () => { if (!again()) setBad(true); };
  return (
    <button type="button" className="ch-pic" style={{ aspectRatio: String(r), width: Math.round(Math.min(280, 260 * r)) }} aria-label={`Open ${f.name}`} onClick={onOpen}>
      {!src || bad ? <span className="none"><FileMark name={f.name} big /><small>{f.name}</small></span>
        : video && !f.thumb ? <video src={`${src}#t=0.5`} preload="metadata" muted playsInline tabIndex={-1} onError={fail} />
          : <img src={src} alt={f.name} loading="lazy" decoding="async" draggable={false} onError={fail} />}
      {video && <span className="play" aria-hidden><Icon name="play" size={20} /></span>}
      {video && f.secs ? <span className="secs">{clock(f.secs)}</span> : null}
    </button>
  );
}
export function Sent({ files, onLook }: { files: SentFile[]; onLook: (f: SentFile) => void }) {
  const seen = files.filter((f) => /picture|video/.test(kindOf(f))), rest = files.filter((f) => !/picture|video/.test(kindOf(f)));
  return <>
    {seen.length > 0 && <div className="ch-pics">{seen.map((f, i) => <Tile key={i} f={f} onOpen={() => onLook(f)} />)}</div>}
    {rest.map((f, i) => (kindOf(f) === "sound" ? <div key={i} className="ch-sound"><span><FileMark name={f.name} /><b>{f.name}</b></span><Sound f={f} /></div>
      : <a key={i} className="ch-doc" href={f.url ?? undefined} target="_blank" rel="noopener noreferrer" download={f.name}><FileMark name={f.name} /><span><b>{f.name}</b><small>{mb(f.size)}</small></span><Icon name="download" size={16} /></a>))}
  </>;
}
function Sound({ f }: { f: SentFile }) {
  const [src, again] = useSteady(f.url);
  return <audio src={src ?? undefined} controls preload="none" aria-label={f.name} onError={() => void again()} />;
}

/** What an address in a message leads to. The words and the picture are the other site's; the name under them is where it
 *  really goes, as the server found it. */
export function LinkCard({ p }: { p: Card }) {
  const [src, again] = useSteady(p.image), [bad, setBad] = useState(false);
  return <a className="ch-link" href={/^https:\/\//i.test(p.url) ? p.url : undefined} target="_blank" rel="noopener noreferrer">
    <span className="txt"><b>{p.title}</b>{p.text && <span>{p.text}</span>}<small><Icon name="globe" size={14} />{p.site}</small></span>
    {src && !bad && <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => { if (!again()) setBad(true); }} />}
  </a>;
}

/** One picture or video over the whole screen, and the others sent with it. */
export function Look({ files, at, onClose }: { files: SentFile[]; at: number; onClose: () => void }) {
  const [i, setI] = useState(at), f = files[i], box = useRef<HTMLDivElement>(null), from = useRef<number | null>(null);
  const step = (n: number) => { if (files[i + n]) setI(i + n); };
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null, scroll = document.body.style.overflow;
    box.current?.focus(); document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = scroll; was?.focus?.(); };
  }, []);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      if (e.key === "Tab") { // it stays inside
        const all = [...box.current!.querySelectorAll<HTMLElement>("a[href], button, video")], n = all.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey ? n <= 0 : n === all.length - 1) { e.preventDefault(); all.at(e.shiftKey ? -1 : 0)?.focus(); }
      }
      if ((e.target as HTMLElement).tagName === "VIDEO") return; // the arrows move through the video then
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  });
  if (!f) return null;
  return createPortal(
    <div className="ch-look" role="dialog" aria-modal="true" aria-label={f.name} ref={box} tabIndex={-1}>
      <header><span className="t"><b>{f.name}</b><small>{[files.length > 1 && `${i + 1} of ${files.length}`, mb(f.size), f.secs && clock(f.secs)].filter(Boolean).join(" · ")}</small></span>
        {f.url && <a href={f.url} download={f.name} target="_blank" rel="noopener noreferrer" aria-label="Download" title="Download"><Icon name="download" size={20} /></a>}
        <button type="button" aria-label="Close" title="Close" onClick={onClose}><Icon name="close" size={20} /></button></header>
      <div className="mid" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
        onTouchStart={(e) => { from.current = e.touches.length === 1 ? e.touches[0].clientX : null; }}
        onTouchEnd={(e) => { if (from.current === null) return; const dx = e.changedTouches[0].clientX - from.current; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); }}>
        <Big key={i} f={f} />
        {i > 0 && <button type="button" className="nav l" aria-label="Previous" onClick={() => step(-1)}><Icon name="chevron-left" size={24} /></button>}
        {i < files.length - 1 && <button type="button" className="nav r" aria-label="Next" onClick={() => step(1)}><Icon name="chevron-right" size={24} /></button>}
      </div>
    </div>, document.body);
}
function Big({ f }: { f: SentFile }) {
  const [src, again] = useSteady(f.url), [bad, setBad] = useState(false);
  const fail = () => { if (!again()) setBad(true); };
  if (bad || !src) return f.thumb ? <figure><img src={f.thumb} alt={f.name} /><figcaption>This is its small picture. This browser can't open the full one; download it to see it.</figcaption></figure>
    : <div className="cant"><FileMark name={f.name} big /><p>This browser can't open it. Download it to see it.</p></div>;
  return kindOf(f) === "video" ? <video src={src} poster={f.thumb ?? undefined} controls autoPlay playsInline onError={fail} /> : <img src={src} alt={f.name} onError={fail} />;
}
