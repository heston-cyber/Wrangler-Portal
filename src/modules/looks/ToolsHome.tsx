// Heston (Dec 23): "the production tools top level menu has its own dashboard when clicked as well". What the desktop's
// tools hold right now: the newest pictures, the recipes on one of them, the folders and the LUTs.
import { useCallback, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps } from "../../lib/router";
import { cubesFrom, readRecipe } from "../../lib/look/library";
import { inUse, missing } from "../../lib/look/recipe";
import { useToast } from "../../ui/kit";
import { ButtonLink } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Head, Landing, SideList } from "../landing/Landing";
import { PictureView, Tile, UploadButton, useUpload } from "../pictures/shared";
import { LookThumb, useStill } from "./shared";

const NEWEST = 8, SOME = 3, FEW = 6;

export default function ToolsHome() {
  const [toast, show] = useToast();
  const up = useUpload(show);
  const lib = useQuery(api.pictures.library, { cursor: null }), folders = useQuery(api.pictures.folders, {}), looks = useQuery(api.looks.list, {});
  const [still] = useStill(), [open, setOpen] = useState<string | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const pictures = (lib?.pictures ?? []).slice(0, NEWEST), cubes = cubesFrom(looks?.luts ?? []);
  const recipes = [...(looks?.recipes ?? [])].sort((a, b) => Number(b.star) - Number(a.star)).slice(0, SOME);

  return <>
    <Landing section="prodtools" title="Production tools" sub="Pictures from the phone's tools, the looks its Viewfinder uses, and a shoot's sun and shadows."
      action={<><UploadButton up={up} label="Upload pictures" /><ButtonLink variant="primary" icon="plus" to="/production/looks/new" iconEnd={false}>New recipe</ButtonLink></>} cards={[
        { to: "/production/pictures", title: "Pictures", line: "", icon: "image" },
        { to: "/production/looks", title: "LUTs and recipes", line: "", icon: "palette" },
        { to: "/production/sun", title: "Sun Planner", line: "", icon: "cloud-sun" },
      ]}>
      <div className="nl-two">
        <div className="nl-stackcol">
          <section aria-label="Newest pictures">
            <Head label="Newest pictures" to="/production/pictures" action="All pictures" />
            {lib && !pictures.length ? <p className="secondary">No pictures yet. Save a still in the phone&apos;s Viewfinder, Light Meter or Sun Tracker, or upload some here.</p>
              : <div className="pic-grid small">{pictures.map((p) => <Tile key={p._id} p={p} onOpen={() => setOpen(p._id)} />)}</div>}
          </section>
          <section aria-label="Recipes">
            <Head label="Recipes" count={looks?.recipes.length} to="/production/looks" action="LUTs and recipes" />
            {looks && !recipes.length ? <p className="secondary">No recipes yet. Start one from a LUT, or from one of WP&apos;s own looks.</p>
              : <div className="lut-grid">{recipes.map((r) => {
                const x = readRecipe(r.recipe), to = `/production/looks/${r.id}`;
                return (
                  <article key={r.id} className="lut-card">
                    <a className="lut-shot" {...linkProps(to)} aria-label={`Open ${r.name}`}>{still ? <LookThumb still={still} recipe={x} luts={looks!.luts} /> : <Icon name="palette" size={24} />}</a>
                    <div className="lut-line"><a className="t" {...linkProps(to)}><b>{r.name}</b><span>{missing(x, cubes) ? "Its LUT was deleted" : inUse(x, x.bend ?? 0, cubes).map((u) => (u.key === "lut" ? u.sub : u.name)).join(" · ") || "No changes"}</span></a></div>
                  </article>
                );
              })}</div>}
          </section>
        </div>
        <div className="nl-stackcol">
          {/* with none yet, the page's own words already say how to start */}
          {!!folders?.length && <SideList label="Folders" to="/production/pictures" action="See all" rows={folders.slice(0, FEW).map((f) => [f.name, <a key={f._id} {...linkProps(`/production/pictures/${f._id}`)}>{f.count}</a>])} />}
          {!!looks?.luts.length && <SideList label="LUTs" to="/production/looks" action="See all" rows={looks.luts.slice(0, FEW).map((l) => [l.name, `${l.points} points`])} />}
          <div className="nl-side"><Head label="On the phone" /><p className="secondary tools-phone">The Viewfinder, Light Meter and Sun Tracker use the camera, so they&apos;re in WP on the iPhone. What they save shows up here.</p></div>
        </div>
      </div>
    </Landing>
    {open && <PictureView all={lib?.pictures ?? []} id={open} onGo={setOpen} onClose={close} show={show} />}
    {toast}
  </>;
}
