// C-166 (Heston, Dec 23): "Keep on the Mac: editor and importer for luts and recipes". The page with both: recipes, each
// shown on one of the team's pictures, and the .cube LUTs they're made with. The same ones are in the phone's Viewfinder.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps, navigate } from "../../lib/router";
import { cubesFrom, newId, readRecipe, type LutRow, type RecipeRow } from "../../lib/look/library";
import { TARGETS } from "../../lib/look/looks";
import { PLAIN, inUse, missing } from "../../lib/look/recipe";
import { usePerms } from "../../lib/teamAccess";
import { Sep, TopBar } from "../../shell/Shell";
import { Menu, MenuItem, useConfirm, useToast } from "../../ui/kit";
import { Button, EmptyState, PageHeader, SectionHead, SkeletonRows } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { NameDialog } from "../pictures/shared";
import { ImportButton, LookThumb, PickStill, useImport, useStill } from "./shared";

const large = (b: number) => (b < 1_000_000 ? `${Math.max(1, Math.round(b / 1000))} KB` : `${(b / 1_000_000).toFixed(1)} MB`);

export default function Looks() {
  const all = useQuery(api.looks.list, {});
  const [toast, show] = useToast();
  const [ask, asking] = useConfirm();
  const owner = usePerms().role === "owner";
  const up = useImport(show);
  const [still, pick] = useStill(), [picking, setPicking] = useState(false), [naming, setNaming] = useState<{ r: RecipeRow } | { l: LutRow } | null>(null), [over, setOver] = useState(false);
  const save = useMutation(api.looks.saveRecipe), star = useMutation(api.looks.starRecipe), removeRecipe = useMutation(api.looks.removeRecipe), changeLut = useMutation(api.looks.changeLut), removeLut = useMutation(api.looks.removeLut);
  const say = (go: Promise<unknown>, done?: string) => void go.then(() => { if (done) show(done); }, (e) => show(errLine(e)));
  const cubes = cubesFrom(all?.luts ?? []), recipes = [...(all?.recipes ?? [])].sort((a, b) => Number(b.star) - Number(a.star)); // favorites first, then the last changed
  const nothing = !!all && !all.recipes.length && !all.luts.length;
  const users = (l: LutRow) => (all?.recipes ?? []).filter((r) => { const x = readRecipe(r.recipe); return x.lut === l.id || x.second === l.id; });

  return (
    <>
      <TopBar><a {...linkProps("/production/shoots")}>Shoots</a><Sep /><span className="here">LUTs and recipes</span></TopBar>
      <div className={`wp-page prod lut-page${over ? " over" : ""}`} onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
        onDrop={(e) => { setOver(false); if (e.dataTransfer.files.length) { e.preventDefault(); void up.send(e.dataTransfer.files); } }}>
        <PageHeader title="LUTs and recipes" sub="Looks for the phone's Viewfinder. Import .cube LUTs, build recipes with them, and see them on your own pictures. Only your team sees them."
          actions={<><Button variant="primary" icon="plus" onClick={() => navigate("/production/looks/new")}>New recipe</Button><ImportButton up={up} /></>} />
        {all === undefined ? <SkeletonRows n={4} /> : nothing ? <EmptyState icon="palette" title="No LUTs or recipes yet." body="Import a .cube file, or start a recipe from one of WP's own looks." actions={<><Button variant="primary" icon="plus" onClick={() => navigate("/production/looks/new")}>New recipe</Button><ImportButton up={up} /></>} /> : <>
          <section aria-label="Recipes">
            <SectionHead label="Recipes" count={recipes.length} action={still !== undefined && <Button size="sm" variant="ghost" icon="image" onClick={() => setPicking(true)}>{still ? "Change the picture" : "Choose a picture"}</Button>} />
            {!recipes.length ? <p className="lut-none">No recipes yet. Start one from a LUT below, or from one of WP&apos;s own looks.</p> : <div className="lut-grid">{recipes.map((r) => {
              const x = readRecipe(r.recipe), used = inUse(x, x.bend ?? 0, cubes), to = `/production/looks/${r.id}`;
              return (
                <article key={r.id} className="lut-card">
                  <a className="lut-shot" {...linkProps(to)} aria-label={`Open ${r.name}`}>{still ? <LookThumb still={still} recipe={x} luts={all.luts} /> : <Icon name="palette" size={24} />}</a>
                  <div className="lut-line">
                    <a className="t" {...linkProps(to)}><b>{r.name}</b><span>{missing(x, cubes) ? "Its LUT was deleted" : used.map((u) => (u.key === "lut" ? u.sub : u.name)).join(" · ") || "No changes"}</span></a>
                    <button type="button" className={`icon-btn sm bare${r.star ? " on" : ""}`} aria-pressed={r.star} aria-label={r.star ? `${r.name} is a favorite` : `Make ${r.name} a favorite`} title={r.star ? "Not a favorite" : "Favorite"} onClick={() => say(star({ id: r.id, on: !r.star }))}><Icon name="star" size={16} /></button>
                    <Menu label={`${r.name} options`} align="end" trigger={(p) => <button {...p} type="button" className="icon-btn sm bare" aria-label={`${r.name} options`}><Icon name="more" size={16} /></button>}>
                      <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setNaming({ r })}>Rename</MenuItem>
                      <MenuItem icon={<Icon name="duplicate" size={16} />} onSelect={() => say(save({ id: newId("rx-"), name: `${r.name.slice(0, 55)} copy`, recipe: r.recipe, at: Date.now() }), "Copied.")}>Make a copy</MenuItem>
                      {(owner || r.mine) && <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={async () => { if (await ask({ title: `Delete ${r.name}?`, body: "It goes from the phones it's on too. The LUTs in it stay." })) say(removeRecipe({ id: r.id }), "Deleted."); }}>Delete</MenuItem>}
                    </Menu>
                  </div>
                </article>
              );
            })}</div>}
          </section>
          <section aria-label="LUTs">
            <SectionHead label="LUTs" count={all.luts.length} />
            {!all.luts.length ? <p className="lut-none">No LUTs yet. Import a .cube file, or drop one here.</p> : <div className="lut-luts">{all.luts.map((l) => {
              const by = users(l);
              return (
                <div key={l.id} className="lut-lut">
                  <span className="lut-shot">{still ? <LookThumb still={still} recipe={{ ...PLAIN, lut: l.id, log: l.made }} luts={all.luts} /> : <Icon name="swatch" size={20} />}</span>
                  <span className="t"><b>{l.name}</b><span>{`${l.points} points · ${large(l.size)} · ${by.length ? `in ${by.length} recipe${by.length === 1 ? "" : "s"}` : "not in a recipe"}`}</span></span>
                  <label className="lut-made"><span>Made for</span><select className="input" value={l.made ?? ""} onChange={(e) => say(changeLut({ id: l.id, made: e.target.value || null, at: Date.now() }))}>
                    <option value="">Not set</option>{TARGETS.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                  </select></label>
                  <Button size="sm" onClick={() => navigate(`/production/looks/new?lut=${l.id}`)}>Use in a recipe</Button>
                  <Menu label={`${l.name} options`} align="end" trigger={(p) => <button {...p} type="button" className="icon-btn sm bare" aria-label={`${l.name} options`}><Icon name="more" size={16} /></button>}>
                    <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setNaming({ l })}>Rename</MenuItem>
                    {(owner || l.mine) && <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={async () => { if (await ask({ title: `Delete ${l.name}?`, body: by.length ? `${by.map((r) => r.name).slice(0, 3).join(", ")}${by.length > 3 ? ` and ${by.length - 3} more` : ""} will lose this LUT, here and on the phone.` : "It goes from the phones it's on too." })) say(removeLut({ id: l.id }), "Deleted."); }}>Delete</MenuItem>}
                  </Menu>
                </div>
              );
            })}</div>}
          </section>
        </>}
      </div>
      {picking && <PickStill now={still?.id ?? null} onPick={pick} onClose={() => setPicking(false)} show={show} />}
      {naming && <NameDialog title={"r" in naming ? "Rename the recipe" : "Rename the LUT"} value={"r" in naming ? naming.r.name : naming.l.name} yes="Save" onClose={() => setNaming(null)} onSave={async (name) => {
        try { if ("r" in naming) await save({ id: naming.r.id, name, recipe: naming.r.recipe, at: Date.now() }); else await changeLut({ id: naming.l.id, name, at: Date.now() }); setNaming(null); } catch (e) { show(errLine(e)); }
      }} />}
      {asking}{toast}
    </>
  );
}
