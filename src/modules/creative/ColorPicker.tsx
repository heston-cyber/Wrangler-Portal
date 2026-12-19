// Dec 19 (C-030, Heston: "Custom color picker in the canvas needs added"): the canvas Style panel's own colour picker.
// The browser's colour input does nothing in the iPhone app's page view, so this one is drawn by the page: a
// saturation/brightness field, a hue bar, a hex box and the colours used lately. Everything works by touch (pointer
// events, touch-action none) and by keyboard (arrow keys on the field, the hue bar is a range input). The colour is only
// applied on "Use colour", so dragging never floods the board's history or saves.
import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui/wp";

export type Hsv = { h: number; s: number; v: number };

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

/** "#RRGGBB" (or "RRGGBB", any case) → HSV with h 0–360, s and v 0–1. Anything else → null. */
export function hexToHsv(hex: string): Hsv | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

/** HSV → "#RRGGBB" (upper case, as the canvas saves colours). */
export function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return "#" + [f(5), f(3), f(1)].map((x) => Math.round(clamp(x) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** "#abc", "abc", "#AABBCC" or "aabbcc" → "#AABBCC"; anything else → null. */
export function cleanHex(t: string): string | null {
  let x = t.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(x)) x = x.split("").map((c) => c + c).join("");
  return /^[0-9a-f]{6}$/i.test(x) ? `#${x.toUpperCase()}` : null;
}

const RECENT_KEY = "wp.cv.recent";
const RECENT_MAX = 6;
export function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.map((x) => (typeof x === "string" ? cleanHex(x) : null)).filter((x): x is string => !!x).slice(0, RECENT_MAX) : [];
  } catch { return []; }
}
/** Puts a colour first in the recent list (no repeats, at most six) and returns the new list. */
export function addRecent(hex: string, list = readRecent()): string[] {
  const c = cleanHex(hex); if (!c) return list;
  const next = [c, ...list.filter((x) => x !== c)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode: keep it for this visit */ }
  return next;
}

export function ColorPicker({ value, label, onUse, onCancel }: { value: string; label: string; onUse: (hex: string) => void; onCancel: () => void }) {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value) ?? { h: 0, s: 0, v: 0.8 });
  const hex = hsvToHex(hsv);
  const [text, setText] = useState(hex);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const field = useRef<HTMLDivElement>(null);
  const acts = useRef<HTMLDivElement>(null);
  // On a phone the Style sheet is short: bring the whole picker, down to Use colour, into view when it opens.
  useEffect(() => { acts.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, []);
  // The hex box follows the field and hue bar, except while someone is typing a colour that isn't finished yet.
  useEffect(() => { setText((t) => (cleanHex(t) === hex ? t : hex)); }, [hex]);

  const fromPoint = (x: number, y: number) => {
    const r = field.current!.getBoundingClientRect();
    setHsv((c) => ({ ...c, s: clamp((x - r.left) / r.width), v: 1 - clamp((y - r.top) / r.height) }));
  };
  const use = (c: string) => { setRecent(addRecent(c)); onUse(c); };
  const hueHex = hsvToHex({ h: hsv.h, s: 1, v: 1 });

  return (
    <div className="cv-picker" role="group" aria-label={label}>
      <div ref={field} className="cv-pick-field" style={{ backgroundColor: hueHex }}
        role="slider" tabIndex={0} aria-label="Saturation and brightness"
        aria-valuetext={`Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
        onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); fromPoint(e.clientX, e.clientY); }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) fromPoint(e.clientX, e.clientY); }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 0.1 : 0.02;
          const d = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] } as Record<string, [number, number]>)[e.key];
          if (!d) return;
          e.preventDefault();
          setHsv((c) => ({ ...c, s: clamp(c.s + d[0]), v: clamp(c.v + d[1]) }));
        }}>
        <i className="cv-pick-dot" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hex }} />
      </div>
      <input className="cv-pick-hue" type="range" min={0} max={359} step={1} value={Math.round(hsv.h)} aria-label="Hue"
        onChange={(e) => setHsv((c) => ({ ...c, h: Number(e.target.value) }))} />
      <div className="cv-pick-row">
        <span className="cv-pick-now" style={{ background: hex }} aria-hidden />
        <input className="input sm cv-pick-hex" value={text} maxLength={7} spellCheck={false} autoCapitalize="characters" autoComplete="off" aria-label="Hex colour"
          onChange={(e) => { setText(e.target.value); const c = cleanHex(e.target.value); if (c) setHsv(hexToHsv(c)!); }}
          onBlur={() => setText(hex)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const c = cleanHex(text); if (c) use(c); } }} />
      </div>
      {recent.length > 0 && <div className="cv-row cv-pick-recent" aria-label="Recent colours">
        {recent.map((c) => <button key={c} type="button" className={`cv-sw${c === hex ? " on" : ""}`} style={{ background: c }} aria-label={`Recent ${c}`} onClick={() => { setHsv(hexToHsv(c)!); setText(c); }} />)}
      </div>}
      <div ref={acts} className="cv-pick-acts">
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" onClick={() => use(hex)}>Use colour</Button>
      </div>
    </div>
  );
}
