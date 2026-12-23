// C-166: the pieces the LUTs and recipes pages share: a picture through a recipe (large, or small on a card), choosing the
// picture recipes are shown on, and importing .cube files.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Shown } from "../../lib/pictures";
import { LutError } from "../../lib/look/cube";
import { drawer, type Drawer, type Made } from "../../lib/look/draw";
import { imageFor, madeFor, sendCube, usePicked, type LutRow, type Still } from "../../lib/look/library";
import { CHART, SKIN, cssOf, signalOf } from "../../lib/look/looks";
import { fxOf, shade, type Fx, type Off, type Recipe } from "../../lib/look/recipe";
import { Modal } from "../../ui/kit";
import { Button, DialogHeader, EmptyState } from "../../ui/wp";
import { errLine } from "../../ui/hold";
import { uploadToStorage } from "../docs/pages/common";
import { LibraryPages, Tile, UploadButton, useShown, useUpload, type Show } from "../pictures/shared";

const LARGE = 1800, SMALL = 480;
/** A recipe's bend is the lens's own when it doesn't say; a saved picture has no lens here, so that's none. */
export const lookOf = (r: Recipe, off: Off) => fxOf(r, off, "709", r.bend ?? 0);
const stillOf = (p: Shown): Still | null => (p.url ? { id: p._id, name: p.name, url: p.url, small: p.thumb ?? p.url } : null);

/** The picture recipes are shown on: the one that was chosen, else the newest. undefined: still looking; null: there are none. */
export function useStill(): [Still | null | undefined, (s: Still | null) => void] {
  const [picked, pick] = usePicked();
  const first = useQuery(api.pictures.library, picked ? "skip" : { cursor: null });
  const newest = first?.pictures.map(stillOf).find((s) => s);
  const stay = useMemo(() => newest, [newest?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return [picked ?? (first === undefined ? undefined : stay ?? null), pick];
}

/** The chart or the skin tones through a recipe: surfaces in even light, worked out here, not on the graphics chip. */
export function Patches({ kind, made, fx, ev }: { kind: "chart" | "skin"; made: Made; fx: Fx; ev: number }) {
  const colors = useMemo(() => { const on = shade(made, fx, ev, "sRGB"); return (kind === "chart" ? CHART : SKIN).map((h) => cssOf(on(signalOf("sRGB", h)))); }, [kind, made, fx, ev]);
  return <div className={`lut-patches ${kind}`} role="img" aria-label={kind === "chart" ? "Color chart through this recipe" : "Skin tones through this recipe"}>{colors.map((c, i) => <i key={i} style={{ background: c }} />)}</div>;
}

/** A picture through a recipe, redrawn as it changes. */
export function LookView({ still, made, fx, ev, onProblem }: { still: Still; made: Made; fx: Fx; ev: number; onProblem: (why: "picture" | "chip") => void }) {
  const room = useRef<HTMLDivElement>(null), chip = useRef<{ canvas: HTMLCanvasElement; d: Drawer; w: number; h: number } | null>(null);
  const [round, setRound] = useState(0), [ready, setReady] = useState(0), now = useRef(onProblem);
  now.current = onProblem;
  // The canvas is made here, not by React: a graphics context that has been given back can't be asked for again.
  useEffect(() => {
    const canvas = document.createElement("canvas"), d = drawer(canvas);
    if (!d) { now.current("chip"); return; }
    let on = true;
    const lost = (e: Event) => { e.preventDefault(); if (on) setRound((n) => n + 1); };
    canvas.addEventListener("webglcontextlost", lost); canvas.hidden = true; setReady(0); // black until the picture is here
    room.current?.append(canvas);
    void imageFor(still.url, LARGE).then((b) => { if (!on) return; d.picture(b); chip.current = { canvas, d, w: b.width, h: b.height }; setReady((n) => n + 1); }, () => { if (on) now.current("picture"); });
    return () => { on = false; canvas.removeEventListener("webglcontextlost", lost); chip.current = null; canvas.remove(); d.end(); };
  }, [still.url, round]);
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => { const c = chip.current; if (c) { c.d.draw(c.w, c.h, made, fx, ev); c.canvas.hidden = false; } });
    return () => cancelAnimationFrame(frame);
  }, [ready, made, fx, ev]);
  return <div ref={room} className="lut-canvas" role="img" aria-label={`${still.name} through this recipe`} aria-busy={!ready}>{!ready && <div className="wp-skel lut-wait" />}</div>;
}

// One hidden canvas draws every card, one after another.
let small: { canvas: HTMLCanvasElement; d: Drawer } | null | undefined, line: Promise<unknown> = Promise.resolve(), on = "";
function drawSmall(into: HTMLCanvasElement, url: string, r: Recipe, luts: readonly LutRow[]): Promise<void> {
  const run = async () => {
    if (!into.isConnected) return;
    const [b, { made }] = await Promise.all([imageFor(url, SMALL), madeFor(r, {}, luts)]);
    if (small === undefined) {
      const canvas = document.createElement("canvas"), d = drawer(canvas);
      small = d ? { canvas, d } : null; on = "";
      canvas.addEventListener("webglcontextlost", () => { small = undefined; });
    }
    if (!small) throw new Error("no chip");
    if (on !== url) { small.d.picture(b); on = url; }
    const { fx, ev } = lookOf(r, {});
    small.d.draw(b.width, b.height, made, fx, ev);
    into.width = b.width; into.height = b.height;
    into.getContext("2d")?.drawImage(small.canvas, 0, 0);
  };
  const mine = line.then(run);
  line = mine.catch(() => undefined);
  return mine;
}
/** The chosen picture through a recipe, small. Drawn once it's on screen. */
export function LookThumb({ still, recipe, luts }: { still: Still; recipe: Recipe; luts: readonly LutRow[] }) {
  const canvas = useRef<HTMLCanvasElement>(null), [seen, setSeen] = useState(false), [plain, setPlain] = useState(false);
  const key = `${still.small} ${JSON.stringify(recipe)} ${luts.map((l) => l.url).join()}`;
  useEffect(() => {
    const el = canvas.current; if (!el) return;
    if (typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => { if (seen && canvas.current) drawSmall(canvas.current, still.small, recipe, luts).then(() => setPlain(false), () => setPlain(true)); }, [seen, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{plain && <img src={still.small} alt="" />}<canvas ref={canvas} hidden={plain} aria-hidden /></>;
}

export function PickStill({ now, onPick, onClose, show }: { now: string | null; onPick: (s: Still) => void; onClose: () => void; show: Show }) {
  const [pages, setPages] = useState(1), seen = useShown(), up = useUpload(show);
  const first = useQuery(api.pictures.library, { cursor: null });
  return (
    <Modal onClose={onClose} label="Choose a picture" width={860}>
      <DialogHeader title="Choose a picture" body="Recipes are shown on it here. The picture itself isn't changed." onClose={onClose} />
      <div className="lut-pick">
        <UploadButton up={up} label="Upload a still" />
        {first?.pictures.length === 0 ? <EmptyState icon="image" title="No pictures yet." body="Upload a still, or save one in the phone's Viewfinder." /> : <div className="lkp-list pic-pick"><div className="pic-grid small">
          <LibraryPages which={{}} pages={pages} onMore={() => setPages(pages + 1)} onShown={seen.put} render={(p) => <Tile key={p._id} p={p} picked={p._id === now} onOpen={() => { const s = stillOf(p); if (s) { onPick(s); onClose(); } }} />} />
        </div></div>}
      </div>
    </Modal>
  );
}

/** Importing .cube files, one after another. Gives back the ids of the ones that came in. */
export function useImport(show: Show) {
  const url = useMutation(api.looks.uploadUrl), save = useMutation(api.looks.saveLut);
  const [busy, setBusy] = useState<string | null>(null);
  const send = async (list: Iterable<File> | null): Promise<string[]> => {
    const files = [...(list ?? [])], ids: string[] = [];
    if (!files.length || busy) return ids;
    let why: string | null = null;
    for (const [i, f] of files.entries()) {
      setBusy(files.length > 1 ? `Importing ${i + 1} of ${files.length}…` : "Importing…");
      try { ids.push(await sendCube(f, { url: () => url({}), put: uploadToStorage, save })); } catch (e) { why ??= e instanceof LutError ? e.message : errLine(e); }
    }
    setBusy(null);
    show(why ? (files.length > 1 ? `Imported ${ids.length} of ${files.length}. ${why}` : why) : ids.length === 1 ? "Imported." : `Imported ${ids.length} LUTs.`);
    return ids;
  };
  return { send, busy };
}
export function ImportButton({ up, onDone, variant, size, label = "Import LUTs", many = true }: { up: ReturnType<typeof useImport>; onDone?: (ids: string[]) => void; variant?: "primary" | "ghost"; size?: "sm"; label?: string; many?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <Button variant={variant} size={size} icon="import" disabled={!!up.busy} onClick={() => input.current?.click()}>{up.busy ?? label}</Button>
    <input ref={input} type="file" accept=".cube" multiple={many} hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; void up.send(f).then((ids) => { if (ids.length) onDone?.(ids); }); }} />
  </>;
}
