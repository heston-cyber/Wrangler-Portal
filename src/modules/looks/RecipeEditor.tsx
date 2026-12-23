// C-166: the phone's recipe editor, on the Mac and the website (RecipePage.tsx in the phone app). The picture on the left,
// every step on the right in the order it is done. What moves there moves in the picture; nothing is kept until Save.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps, navigate } from "../../lib/router";
import { PORTRAIT, cubesFrom, draftOf, keepDraft, newId, readRecipe, useMade, writeRecipe, type Library, type RecipeRow } from "../../lib/look/library";
import { LOOKS } from "../../lib/look/looks";
import { PLAIN, PROFILES, STRAIGHT, bendWord, curveAt, evWord, flip, hasLut, inUse, isStraight, lutWord, missing, profileName, sameRecipe, slopes, tintWord, wake, warmWord, works, type Effect, type Off, type Recipe } from "../../lib/look/recipe";
import { Sep, TopBar } from "../../shell/Shell";
import { useConfirm, useToast } from "../../ui/kit";
import { Button, EmptyState, Segmented, SkeletonRows, Toggle } from "../../ui/wp";
import { errLine } from "../../ui/hold";
import { NameDialog } from "../pictures/shared";
import { ImportButton, LookView, Patches, PickStill, lookOf, useImport, useStill } from "./shared";

const EMPTY = { main: null, base: null };
const pct = (v: number) => `${v}%`;

function Slide({ label, value, min, max, step = 1, word, onChange }: { label: string; value: number; min: number; max: number; step?: number; word: (v: number) => string; onChange: (v: number) => void }) {
  return <label className="lut-slide"><span>{label}</span><b>{word(value)}</b><input type="range" min={min} max={max} step={step} value={value} aria-valuetext={word(value)} onChange={(e) => onChange(Math.round(Number(e.target.value) * 10) / 10)} /></label>;
}

const W = 320, H = 170, EDGE = 14, NAMES = ["Black", "Shadows", "Middle", "Highlights", "White"];
const px = (x: number) => EDGE + x * (W - EDGE * 2), py = (y: number) => EDGE + (1 - y) * (H - EDGE * 2);
/** Five points from black to white. A press takes the nearest one, and only that one moves, up or down. */
export function Curve({ curve, onChange }: { curve: number[]; onChange: (c: number[]) => void }) {
  const held = useRef<{ i: number; y: number; from: number } | null>(null);
  const put = (i: number, v: number) => { const to = Math.round(Math.min(100, Math.max(0, v))); if (to !== curve[i]) onChange(curve.map((y, k) => (k === i ? to : y))); };
  const line = useMemo(() => { const y = curve.map((v) => v / 100), m = slopes(y); return Array.from({ length: 61 }, (_, i) => `${i ? "L" : "M"}${px(i / 60)} ${py(curveAt(y, i / 60, m))}`).join(""); }, [curve]);
  return (
    <svg className="lut-curve" viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Curve"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const box = e.currentTarget.getBoundingClientRect(), x = ((e.clientX - box.left) / box.width) * W, i = Math.min(4, Math.max(0, Math.round(((x - EDGE) / (W - EDGE * 2)) * 4)));
        e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId);
        e.currentTarget.querySelectorAll<SVGElement>("[role=slider]")[i]?.focus();
        held.current = { i, y: e.clientY, from: curve[i] };
      }}
      onPointerMove={(e) => { const h = held.current; if (!h) return; const tall = e.currentTarget.getBoundingClientRect().height * ((H - EDGE * 2) / H) || 1; put(h.i, h.from - ((e.clientY - h.y) / tall) * 100); }}
      onPointerUp={() => { held.current = null; }} onPointerCancel={() => { held.current = null; }}>
      <path className="grid" d={[1, 2, 3].map((i) => `M${px(i / 4)} ${EDGE}V${H - EDGE}M${EDGE} ${py(i / 4)}H${W - EDGE}`).join("")} />
      <path className="flat" d={`M${px(0)} ${py(0)}L${px(1)} ${py(1)}`} />
      <path className="line" d={line} />
      {curve.map((y, i) => <circle key={i} cx={px(i / 4)} cy={py(y / 100)} r={7} tabIndex={0} role="slider" aria-label={NAMES[i]} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(y)}
        onKeyDown={(e) => { const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key]; if (by) { e.preventDefault(); put(i, y + by * (e.shiftKey ? 10 : 1)); } }} />)}
    </svg>
  );
}

function Step({ name, now, on, onSwitch, children }: { name: string; now: string; on?: boolean; onSwitch?: () => void; children: React.ReactNode }) {
  return (
    <section className={`lut-step${on === false ? " off" : ""}`} aria-label={name}>
      <header><h2>{name}</h2><span className="now">{now}</span>{onSwitch && <Toggle checked={on !== false} onChange={onSwitch} label={`${name} on`} />}</header>
      {children}
    </section>
  );
}

export default function RecipeEditor({ id, lut }: { id: string; /** "Use in a recipe" on a LUT. */ lut?: string | null }) {
  const all = useQuery(api.looks.list, {});
  const row = all?.recipes.find((r) => r.id === id) ?? null;
  if (all === undefined) return <><Bar name="" /><div className="wp-page prod"><SkeletonRows n={5} /></div></>;
  if (id !== "new" && !row) return <><Bar name="" /><div className="wp-page prod"><EmptyState icon="palette" title="This recipe isn't here any more." body="It was deleted, or it belongs to another business." actions={<Button onClick={() => navigate("/production/looks")}>All recipes</Button>} /></div></>;
  return <Editor all={all} row={row} lut={lut ?? null} />;
}
const Bar = ({ name }: { name: string }) => <TopBar><a {...linkProps("/production/tools")}>Production tools</a><Sep /><a {...linkProps("/production/looks")}>LUTs and recipes</a>{name && <><Sep /><span className="here">{name}</span></>}</TopBar>;

function Editor({ all, row, lut }: { all: Library; row: RecipeRow | null; lut: string | null }) {
  const [toast, show] = useToast(), [ask, asking] = useConfirm();
  const cubes = cubesFrom(all.luts), draft = row?.id ?? "new";
  const kept = useMemo<Recipe>(() => { if (row) return readRecipe(row.recipe); const l = all.luts.find((x) => x.id === lut); return l ? { ...PLAIN, lut: l.id, log: l.made } : PLAIN; }, [row?.recipe, lut]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mine, setMine] = useState<Recipe | null>(() => (lut ? null : draftOf(draft) ?? null)), [off, setOff] = useState<Off>({});
  const r = mine ?? kept, dirty = !!mine && !sameRecipe(mine, kept);
  useEffect(() => { keepDraft(draft, dirty ? mine : null); }, [draft, dirty, mine]);
  const began = useRef<{ at: number; id: string } | null>(null); // the recipe as it was when the changing started
  if (!dirty) began.current = row && { at: row.at, id: row.id };
  const change = (part: Partial<Recipe>, e?: Effect) => { setMine((m) => ({ ...(m ?? kept), ...part })); if (e) setOff((o) => wake(o, e)); };

  const [still, pick] = useStill(), [picking, setPicking] = useState(false), [what, setWhat] = useState<"picture" | "portrait" | "chart" | "skin">("picture"), [problem, setProblem] = useState<"picture" | "chip" | null>(null);
  const { made, without, busy } = useMade(r, off, all.luts);
  const { fx, ev } = useMemo(() => lookOf(r, off), [r, off]);
  const wanted = what === "picture" && still === null ? "portrait" : what, sight = wanted === "portrait" ? PORTRAIT : still; // no pictures yet: the portrait
  useEffect(() => setProblem((p) => (p === "picture" ? null : p)), [sight?.url]);
  const shown = problem && (wanted === "picture" || wanted === "portrait") ? "chart" : wanted;

  const up = useImport(show), saveRecipe = useMutation(api.looks.saveRecipe), changeLut = useMutation(api.looks.changeLut);
  const [naming, setNaming] = useState(false), [saving, setSaving] = useState(false);
  const bend = r.bend ?? 0, now = inUse(r, bend, cubes).map((e) => e.key), gone = missing(r, cubes);
  const step = (e: Effect) => ({ on: works(off, e), onSwitch: () => setOff(flip(off, e, now)) });
  const setCube = (which: "lut" | "second", to: string | null) => { const c = all.luts.find((l) => l.id === to); change({ [which]: to, own: null, ...(c?.made && which === "lut" ? { log: c.made } : {}) }, "lut"); };
  // As on the phone: the profile is remembered for the LUT that's on it.
  const setLog = (v: string) => { const log = v || null; change({ log }); if (r.lut && log !== "709" && cubes.some((c) => c.id === r.lut)) void changeLut({ id: r.lut, made: log }).catch((e) => show(errLine(e))); };
  const save = async (id: string, name: string) => {
    if (row && id === row.id && began.current && row.at > began.current.at && !(await ask({ title: "Save over the other change?", body: `${row.changedBy} changed this recipe while you were working on it. Saving puts yours in its place. To keep both, use Save as new.`, yes: "Save mine" }))) return;
    setSaving(true);
    try {
      const said = await saveRecipe({ id, ...(id === row?.id ? {} : { name }), recipe: writeRecipe(r, row?.recipe) });
      if (!said.kept) { show("This recipe was deleted just now. Use Save as new to keep yours."); return; }
      keepDraft(draft, null); setMine(null); setNaming(false); show("Saved.");
      if (id !== row?.id) { history.replaceState(null, "", `/production/looks/${id}`); window.dispatchEvent(new Event("wr:navigate")); }
    } catch (e) { show(errLine(e)); } finally { setSaving(false); }
  };
  const lutOptions = <><option value="">None</option>{all.luts.length > 0 && <optgroup label="Your LUTs">{all.luts.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</optgroup>}</>;
  const lost = (id: string | null) => id && !cubes.some((c) => c.id === id) && <option value={id}>A deleted LUT</option>;

  return (
    <>
      <Bar name={row?.name ?? "New recipe"} />
      <div className="wp-page prod lut-edit">
        <div className="lut-stage">
          <div className="lut-head"><h1>{row?.name ?? "New recipe"}</h1>{dirty && <span>Not saved yet</span>}<span className="sp" />
            {dirty && <Button size="sm" variant="ghost" onClick={async () => { if (await ask({ title: row ? "Undo your changes?" : "Start over?", body: row ? "The recipe goes back to how it was last saved." : "What you set here is thrown away.", yes: row ? "Undo changes" : "Start over" })) setMine(null); }}>{row ? "Undo changes" : "Start over"}</Button>}
            {row && <Button size="sm" onClick={() => setNaming(true)} disabled={saving}>Save as new</Button>}
            <Button size="sm" variant="primary" loading={saving && !naming} disabled={!!row && !dirty} onClick={() => (row ? void save(row.id, row.name) : setNaming(true))}>Save</Button>
          </div>
          <div className="lut-picture" aria-busy={busy}>
            {shown === "chart" || shown === "skin" ? <Patches kind={shown} made={made ?? EMPTY} fx={fx} ev={ev} /> : !sight || !made ? <div className="wp-skel lut-wait" /> : <LookView still={sight} made={made} fx={fx} ev={ev} onProblem={setProblem} />}
          </div>
          <div className="lut-under">
            <Segmented label="Show" value={shown} onChange={(k) => { if (k !== "picture") { if (k === "portrait" && problem === "picture") setProblem(null); setWhat(k); } else if (still && problem !== "chip") { setProblem(null); setWhat(k); } else setPicking(true); }} items={[{ key: "picture", label: "Picture" }, { key: "portrait", label: "Portrait" }, { key: "chart", label: "Color chart" }, { key: "skin", label: "Skin tones" }]} />
            <button type="button" className={`btn sm${off.all ? " primary" : ""}`} aria-pressed={!!off.all} onClick={() => setOff(flip(off, "all", now))}>{off.all ? "Effects are off" : "See without"}</button>
            <span className="sp" />
            <Button size="sm" variant="ghost" icon="image" onClick={() => setPicking(true)}>{still ? "Change the picture" : "Choose a picture"}</Button>
          </div>
          {problem === "chip" ? <p className="lut-say">This browser can&apos;t draw pictures through a recipe, so you see the color chart. The recipe works the same.</p>
            : problem === "picture" ? <p className="lut-say">That picture couldn&apos;t be opened, so you see the color chart. Choose another one.</p>
            : still === null && shown === "portrait" && <p className="lut-say">There are no pictures yet, so you see WP&apos;s test portrait. Upload a still to see the recipe on your own.</p>}
          {gone ? <p className="lut-say">A LUT in this recipe was deleted. You see it without that one; pick another, or save it as it is.</p> : without && !off.all && !off.lut && <p className="lut-say">The LUT&apos;s file couldn&apos;t be read just now, so you see the recipe without it.</p>}
        </div>
        <div className="lut-steps">
          <Step name="Exposure" now={evWord(r.ev)} {...step("ev")}><Slide label="On the light, before any color" value={r.ev} min={-3} max={3} step={0.1} word={evWord} onChange={(v) => change({ ev: v }, "ev")} /></Step>
          <Step name="Log profile" now={profileName(r.log)}>
            <select className="input" aria-label="Log profile" value={r.log ?? ""} onChange={(e) => setLog(e.target.value)}>{PROFILES.map((p) => <option key={p.key ?? ""} value={p.key ?? ""}>{p.name}</option>)}</select>
            <p>What the LUT expects to be given. Pick the log it was made for.</p>
          </Step>
          <Step name="LUT" now={lutWord(r, cubes) || (gone ? "Deleted" : "None")} {...step("lut")}>
            <label className="lut-row"><span>First LUT</span><select className="input" value={r.own ? `own:${r.own}` : r.lut ?? ""} onChange={(e) => { const v = e.target.value; if (v.startsWith("own:")) change({ own: v.slice(4), lut: null, second: null }, "lut"); else setCube("lut", v || null); }}>
              {lutOptions}{lost(r.lut)}<optgroup label="WP's own looks">{LOOKS.map((l) => <option key={l.key} value={`own:${l.key}`}>{l.name}</option>)}</optgroup>
            </select></label>
            {!r.own && <label className="lut-row"><span>Second, on top</span><select className="input" value={r.second ?? ""} onChange={(e) => setCube("second", e.target.value || null)}>{lutOptions}{lost(r.second)}</select></label>}
            {hasLut(r) && <Slide label="Strength" value={r.mix} min={1} max={100} word={pct} onChange={(v) => change({ mix: v }, "lut")} />}
            <div><ImportButton up={up} size="sm" label="Import a LUT" many={false} onDone={([one]) => { if (one) setCube(r.lut ? "second" : "lut", one); }} /></div>
          </Step>
          <Step name="Warmth and tint" now={r.warm || r.tint ? "On" : "None"} {...step("color")}>
            <Slide label="Warmth" value={r.warm} min={-100} max={100} word={warmWord} onChange={(v) => change({ warm: v }, "color")} />
            <Slide label="Tint" value={r.tint} min={-100} max={100} word={tintWord} onChange={(v) => change({ tint: v }, "color")} />
          </Step>
          <Step name="Curve" now={isStraight(r.curve) ? "Straight" : "Yours"} {...step("curve")}>
            <Curve curve={r.curve} onChange={(curve) => change({ curve }, "curve")} />
            <p>Drag the points up or down. Dark parts are on the left.</p>
            {!isStraight(r.curve) && <div><Button size="sm" icon="undo" onClick={() => change({ curve: STRAIGHT }, "curve")}>Straighten</Button></div>}
          </Step>
          <Step name="Distortion" now={r.bend === null ? "From the lens" : bendWord(bend)} {...step("bend")}>
            <Slide label="Shape" value={bend} min={-100} max={100} word={bendWord} onChange={(v) => change({ bend: v }, "bend")} />
            {r.bend === null ? <p>The phone sets this for the lens in use. Move the slider to set your own for this recipe.</p> : <div><Button size="sm" icon="undo" onClick={() => change({ bend: null }, "bend")}>Leave to the lens</Button></div>}
          </Step>
          <Step name="Vignette" now={r.vignette ? pct(r.vignette) : "None"} {...step("vignette")}>
            <Slide label="Strength" value={r.vignette} min={0} max={100} word={pct} onChange={(v) => change({ vignette: v }, "vignette")} />
            <Slide label="Feather" value={r.feather} min={0} max={100} word={pct} onChange={(v) => change({ feather: v }, "vignette")} />
          </Step>
          <Step name="Grain" now={r.grain ? pct(r.grain) : "None"} {...step("grain")}>
            <Slide label="Amount" value={r.grain} min={0} max={100} word={pct} onChange={(v) => change({ grain: v }, "grain")} />
            <Slide label="Size" value={r.size} min={1} max={100} word={String} onChange={(v) => change({ size: v }, "grain")} />
            <Slide label="Roughness" value={r.rough} min={0} max={100} word={String} onChange={(v) => change({ rough: v }, "grain")} />
          </Step>
        </div>
      </div>
      {picking && <PickStill now={still?.id ?? null} onPick={(s) => { pick(s); setWhat("picture"); }} onClose={() => setPicking(false)} show={show} />}
      {naming && <NameDialog title={row ? "Save as a new recipe" : "Name the recipe"} value={row ? `${row.name.slice(0, 55)} copy` : ""} yes="Save" onClose={() => setNaming(false)} onSave={(name) => save(newId("rx-"), name)} />}
      {asking}{toast}
    </>
  );
}
