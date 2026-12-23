// C-168: Sun Planner's search. Coordinates, a saved place, a name on the map that's open, or a US street address.
import { useId, useMemo, useState } from "react";
import { Icon, type IconName } from "../../ui/Icon";
import type { Place } from "./engine/place";
import { onMap, pointIn, type Point } from "./find";

export type SavedPlace = { id: string; name: string; address: string; lat: number; lng: number };
type Hit = { key: string; icon: IconName; name: string; sub: string; go: () => void };

export function Search({ w, places, busy, onPoint, onAddress, start = "", autoFocus }: {
  /** The map that's open, whose streets and buildings can be found by name. */ w?: Place | null; places: SavedPlace[]; busy: boolean;
  onPoint: (p: Point, about: string) => void; onAddress: (text: string) => void; start?: string; autoFocus?: boolean;
}) {
  const [text, setText] = useState(start), [open, setOpen] = useState(false), [on, setOn] = useState(0), id = useId();
  const hits = useMemo(() => {
    const t = text.trim(), out: Hit[] = []; if (!t) return out;
    const p = pointIn(t), q = t.toLowerCase();
    if (p) return [{ key: "point", icon: "map-pin", name: `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`, sub: "Coordinates", go: () => onPoint(p, "") } as Hit];
    for (const x of places.filter((x) => `${x.name} ${x.address}`.toLowerCase().includes(q)).slice(0, 4)) out.push({ key: x.id, icon: "star", name: x.name, sub: x.address || "Your places", go: () => onPoint(x, x.name) });
    if (w) for (const m of onMap(w, t, 5)) out.push({ key: `${m.kind}${m.name}`, icon: m.kind === "Street" ? "location" : "map-pin", name: m.name, sub: `${m.kind} on this map`, go: () => onPoint({ lat: w.lat + m.y / 111_195, lng: w.lng + m.x / (111_320 * Math.cos((w.lat * Math.PI) / 180)) }, m.name) });
    if (t.length > 4) out.push({ key: "address", icon: "search", name: t, sub: "Look up this address", go: () => onAddress(t) });
    return out;
  }, [text, w, places, onPoint, onAddress]);
  const pick = (h?: Hit) => { if (!h || busy) return; setOpen(false); h.go(); }, shown = open && hits.length > 0;
  return (
    <form className="sun-search" role="search" onSubmit={(e) => { e.preventDefault(); pick(hits[on] ?? hits[0]); }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
      <label><Icon name="search" size={16} />
        <input value={text} autoFocus={autoFocus} placeholder="US address, saved place or coordinates" aria-label="Find a place" autoComplete="off" spellCheck={false} role="combobox" aria-expanded={shown} aria-controls={id} aria-autocomplete="list" aria-activedescendant={shown ? `${id}-${on}` : undefined}
          onChange={(e) => { setText(e.target.value); setOpen(true); setOn(0); }} onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); setOn((i) => (hits.length ? (i + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length : 0)); }
            if (e.key === "Escape" && shown) { e.preventDefault(); setOpen(false); }
          }} />
        {text && <button type="button" className="icon-btn sm bare" aria-label="Clear" onClick={() => { setText(""); setOpen(false); }}><Icon name="close" size={14} /></button>}
      </label>
      {shown && <ul id={id} role="listbox" aria-label="Places found">{hits.map((h, i) => <li key={h.key} id={`${id}-${i}`} role="option" aria-selected={i === on} onPointerDown={(e) => e.preventDefault()} onPointerEnter={() => setOn(i)} onClick={() => pick(h)}><Icon name={h.icon} size={16} /><span><b>{h.name}</b><small>{h.sub}</small></span></li>)}</ul>}
    </form>
  );
}
