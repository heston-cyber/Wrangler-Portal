// C-168, Sun Planner (Heston, Dec 23: "Approve, one sun planner"): where the shadows fall for a place, a day and a time,
// inside Scout tools. It opens on a saved view (?view=), a shoot (?shoot=) or a saved place (?place=); a spot itself
// never goes in the address. "It passes when a view saved on the computer opens the same for the crew."
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { errText } from "../../lib/errText";
import { savePictureTo } from "../../lib/pictures";
import { linkProps, navigate, useLocation } from "../../lib/router";
import { uploadToStorage } from "../docs/pages/common";
import { usePerms } from "../../lib/teamAccess";
import { Sep, TopBar } from "../../shell/Shell";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem, Modal, useConfirm, useToast } from "../../ui/kit";
import { Button, DialogHeader, ListRow, PageHeader, SectionHead, SkeletonRows } from "../../ui/wp";
import { MapRoom, MapView, type Handle, type Start } from "./MapView";
import { dayWords } from "./day";
import type { Point } from "./find";
import { startOf, useOpening } from "./opening";
import { Search, type SavedPlace } from "./Search";
import { clockAt } from "./words";
import "./sun.css";

type Saved = FunctionReturnType<typeof api.sunPlanner.views>[number];
type ShootLine = NonNullable<Saved["shoot"]>;
/** What the map on the page is: a saved view, the shoot it was opened from, or just a place. */
type On = { view: string | null; shoot: ShootLine | null };
const PAGE = "/production/sun", short = (d: string) => dayWords(d).replace(/^\w+, /, "");

export default function SunPage() {
  const { search } = useLocation(), asked = useMemo(() => { const q = new URLSearchParams(search); return { view: q.get("view"), shoot: q.get("shoot"), place: q.get("place") }; }, [search]);
  const views = useQuery(api.sunPlanner.views, {}), list = useQuery(api.places.list, {}), from = useQuery(api.sunPlanner.shoot, asked.shoot ? { shootId: asked.shoot } : "skip");
  const area = useAction(api.sunPlanner.area), find = useAction(api.sunPlanner.find), saveView = useMutation(api.sunPlanner.saveView), rename = useMutation(api.sunPlanner.renameView), remove = useMutation(api.sunPlanner.deleteView);
  const [toast, show] = useToast(), [ask, asking] = useConfirm(), owner = usePerms().role === "owner";
  const { now, busy, error, open, close, setNow } = useOpening<On>(), handle = useRef<Handle>(null) as { current: Handle | null };
  const [changed, setChanged] = useState(false), [saving, setSaving] = useState(false), [snapping, setSnapping] = useState(false), [dialog, setDialog] = useState<"new" | "name" | null>(null), [looking, setLooking] = useState(false), [said, setSaid] = useState("");
  const places = useMemo<SavedPlace[]>(() => (list ?? []).flatMap((p) => (p.lat !== null && p.lng !== null ? [{ id: p._id, name: p.name, address: p.address, lat: p.lat, lng: p.lng }] : [])), [list]);
  const view = views?.find((v) => v.id === now?.on.view) ?? null, shoot = view ? view.shoot : now?.on.shoot ?? (from && !now ? from : null);

  const to = useCallback((p: Point, about: string, on: On, more: Partial<Start> = {}) => {
    setSaid(""); setChanged(false);
    return open(p, false, () => area({ lat: p.lat, lng: p.lng }), () => ({ spot: { lat: p.lat, lng: p.lng, about }, ...more }), on);
  }, [open, area]);

  // ---------- what the address asks for, once each
  const opened = useRef("");
  useEffect(() => {
    const key = asked.view ? `v:${asked.view}` : asked.shoot ? `s:${asked.shoot}` : asked.place ? `p:${asked.place}` : "";
    if (key === opened.current) return;
    if (asked.view) {
      if (!views) return;
      opened.current = key; const v = views.find((x) => x.id === asked.view);
      if (!v) { close(); setSaid("That view isn't here any more."); return; }
      setSaid(""); setChanged(false); void open(v.middle, true, () => area(v.middle), (a) => startOf(v, a), { view: v.id, shoot: v.shoot });
    } else if (asked.shoot) {
      if (from === undefined) return;
      opened.current = key;
      if (!from) { close(); setSaid("That shoot isn't here any more."); return; }
      const p = from.places.find((x) => x.lat !== null && x.lng !== null), [h, m] = (from.call || "15:30").split(":").map(Number);
      if (p) void to({ lat: p.lat!, lng: p.lng! }, p.name, { view: null, shoot: from }, { date: from.date, minute: h * 60 + (m || 0) });
      else close();
    } else if (asked.place) {
      if (!list) return;
      opened.current = key; const p = places.find((x) => x.id === asked.place);
      if (p) void to(p, p.name, { view: null, shoot: null }); else { close(); setSaid("That place has no spot on the map yet. Search for its address."); }
    } else { opened.current = key; close(); setSaid(""); setChanged(false); }
  }, [asked, views, from, list, places, open, close, to, area]);

  /** The address follows what's open, without opening it again. */
  const address = (id: string | null) => { opened.current = id ? `v:${id}` : ""; history.replaceState(null, "", id ? `${PAGE}?view=${id}` : PAGE); window.dispatchEvent(new Event("wr:navigate")); };

  const goTo = useCallback((p: Point, about: string) => {
    if (handle.current?.go(p, about)) return;
    const had = handle.current?.read(), s = from ?? null, on = { view: null, shoot: now ? now.on.shoot : s };
    // Somewhere else: the day, the hour and what's drawn stay; a saved view stays as it was saved.
    const [h, m] = (s?.call || "15:30").split(":").map(Number);
    void to(p, about, on, had ? { date: had.date, minute: had.minute, layers: had.layers } : s ? { date: s.date, minute: h * 60 + (m || 0) } : {}).then((ok) => { if (ok && now?.on.view) address(null); });
  }, [to, now, from]);
  const lookUp = useCallback(async (text: string) => {
    setLooking(true); setSaid("");
    try { const p = await find({ text }); if (p) goTo(p, text); else setSaid("No US street address like that. Try the number, street, city and state, or paste coordinates from a map."); } catch (e) { setSaid(errText(e)); } finally { setLooking(false); }
  }, [find, goTo]);
  useEffect(() => { if (said && now) show(said); }, [said, now, show]);

  const save = async (over: { id?: string; name: string; shootId?: string | null }) => {
    const drawn = handle.current?.read(); if (!drawn) return;
    setSaving(true);
    try {
      const { id } = await saveView({ ...drawn, ...over });
      setChanged(false); setDialog(null); show("Saved.");
      if (id !== now?.on.view) { setNow((x) => x && { ...x, on: { ...x.on, view: id } }); address(id); }
    } catch (e) { show(errText(e)); } finally { setSaving(false); }
  };
  // C-184: to the Gallery, and on the shoot when this is one's.
  const pictureUrl = useMutation(api.pictures.uploadUrl), pictureSave = useMutation(api.pictures.save);
  const snap = async () => {
    if (!handle.current || snapping) return;
    setSnapping(true);
    try {
      const { name, facts, at, ...p } = await handle.current.picture(view?.name);
      await savePictureTo(p, { tool: "planner" as const, name, facts, at }, { url: () => pictureUrl({}), put: uploadToStorage, save: (a) => pictureSave({ ...a, ...(shoot ? { to: { kind: "shoot" as const, id: shoot.id } } : {}) }) });
      show(shoot ? `Saved to the Gallery and ${shoot.name}.` : "Saved to the Gallery.");
    } catch (e) { show(errText(e)); } finally { setSnapping(false); }
  };
  const trash = async (v: Saved) => {
    if (!(await ask({ title: `Delete ${v.name}?`, body: v.shoot ? "It goes from the shoot too, so its crew can't open it any more." : "It goes for the whole team.", yes: "Delete", danger: true }))) return;
    try { await remove({ id: v.id }); show("Deleted."); if (now?.on.view === v.id) navigate(PAGE); } catch (e) { show(errText(e)); }
  };
  const more = (v: Saved) => (
    <Menu label={`${v.name} options`} align="end" trigger={(p) => <button {...p} type="button" className="icon-btn sm bare" aria-label={`${v.name} options`}><Icon name="more" size={16} /></button>}>
      <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => { setNaming(v); setDialog("name"); }}>Name and shoot</MenuItem>
      {(owner || v.mine) && <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void trash(v)}>Delete</MenuItem>}
    </Menu>
  );
  const [naming, setNaming] = useState<Saved | null>(null);

  const finder = (big: boolean) => <Search key={big ? `big${from?.id ?? ""}` : "small"} w={now?.area.w} places={places} busy={busy || looking} onPoint={goTo} onAddress={(t) => void lookUp(t)} start={big && from && !from.places.some((p) => p.lat !== null) ? from.places[0]?.address || from.location : ""} autoFocus={big} />;
  const waiting = busy || looking ? <div className="sun-wait" role="status"><span className="wp-spin" aria-hidden /><b>{looking ? "Looking up the address" : "Making the map"}</b>{!looking && <span>A new place takes up to about 30 seconds.</span>}</div>
    : error ? <div className="sun-wait" role="alert"><b>{error.text}</b><Button size="sm" onClick={error.again}>Try again</Button></div> : null;
  const forShoot = shoot && <a className="sun-for" {...linkProps(`/production/shoots/${shoot.id}`)}><Icon name="clapper" size={14} />{shoot.name} · {short(shoot.date)}</a>;

  return (
    <>
      <TopBar><a {...linkProps("/production/tools")}>Scout tools</a><Sep />{now ? <><a {...linkProps(PAGE)} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); if (location.search) navigate(PAGE); else close(); }}>Sun Planner</a>{view && <><Sep /><span className="here">{view.name}</span></>}</> : <span className="here">Sun Planner</span>}</TopBar>
      {now ? (
        <MapRoom>
          <MapView key={now.n} area={now.area} start={now.start} marks={shoot} title="Your spot" handle={handle} onTouch={() => setChanged(true)} show={show} search={finder(false)}
            lead={<div className="sun-view">
              {view ? <div className="sun-name"><b>{view.name}</b>{more(view)}</div> : null}
              {forShoot}
              {view && <small>{view.changedBy === view.by ? `Saved by ${view.by}` : `Saved by ${view.by}, changed by ${view.changedBy}`}{view.shoot ? ". Its booked crew can open it." : "."}</small>}
              <div className="sun-acts">
                {view && <Button size="sm" variant="primary" loading={saving && !dialog} disabled={!changed} onClick={() => void save({ id: view.id, name: view.name })}>{changed ? "Save" : "Saved"}</Button>}
                <Button size="sm" variant={view ? "secondary" : "primary"} onClick={() => setDialog("new")}>{view ? "Save as new" : "Save this view"}</Button>
                <Button size="sm" icon="image" loading={snapping} onClick={() => void snap()}>Save picture</Button>
              </div>
            </div>} />
          {waiting && <div className="sun-over">{waiting}</div>}
        </MapRoom>
      ) : (
        <div className="wp-page prod sun-start">
          <PageHeader title="Sun Planner" sub="See where the shadows fall at a place, on any day and at any hour. Save a view to a shoot and its booked crew can open it." />
          {from && <p className="sun-from"><Icon name="clapper" size={16} />Planning <b>{from.name}</b>, {dayWords(from.date)}{from.call ? `, call ${clockAt(from.call)}` : ""}</p>}
          <div className="sun-big-find">{finder(true)}{waiting}{!waiting && said && <p role="alert">{said}</p>}{!waiting && !said && <p className="hint">A saved place, a US street address, or coordinates copied from any map.</p>}</div>
          <div className="nl-two">
            <section aria-label="Saved views">
              <SectionHead label="Saved views" count={views?.length} />
              {views === undefined ? <SkeletonRows n={3} /> : !views.length ? <p className="secondary">None yet. Find a place, set the day and hour, then save it.</p>
                : views.map((v) => <ListRow key={v.id} lead={{ icon: "cloud-sun" }} title={v.name} meta={[`${short(v.date)}, ${clockAt(v.minute)}`, v.shoot?.name, v.by].filter(Boolean).join(" · ")} to={`${PAGE}?view=${v.id}`} action={more(v)} />)}
            </section>
            <section aria-label="Your places">
              <SectionHead label="Your places" count={list && places.length} />
              {list === undefined ? <SkeletonRows n={3} /> : !places.length ? <p className="secondary">Places you save with a spot on the map show up here.</p>
                : places.slice(0, 12).map((p) => <ListRow key={p.id} lead={{ icon: "map-pin" }} title={p.name} meta={p.address} to={`${PAGE}?place=${p.id}`} />)}
            </section>
          </div>
        </div>
      )}
      {dialog && <SaveDialog key={dialog} title={dialog === "new" ? "Save this view" : "Name and shoot"} name={dialog === "name" ? naming?.name ?? "" : view ? `${view.name} 2` : ""} shoot={dialog === "name" ? naming?.shoot ?? null : shoot} busy={saving} onClose={() => setDialog(null)}
        onSave={async (name, shootId) => {
          if (dialog === "new") return save({ name, shootId });
          setSaving(true);
          try { await rename({ id: naming!.id, name, shootId }); setDialog(null); show("Saved."); } catch (e) { show(errText(e)); } finally { setSaving(false); }
        }} />}
      {asking}{toast}
    </>
  );
}

function SaveDialog({ title, name: was, shoot, busy, onClose, onSave }: { title: string; name: string; shoot: ShootLine | null; busy: boolean; onClose: () => void; onSave: (name: string, shootId: string | null) => Promise<void> }) {
  const all = useQuery(api.sunPlanner.shoots, {}), [name, setName] = useState(was), [on, setOn] = useState<string>(shoot?.id ?? "");
  const shoots = shoot && !all?.some((s) => s.id === shoot.id) ? [shoot, ...(all ?? [])] : all ?? [];
  return (
    <Modal onClose={onClose} label={title} width={440}><form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void onSave(name.trim(), on || null); }}>
      <DialogHeader title={title} onClose={onClose} />
      <label className="wp-field"><span className="wp-field-label">Name</span><input className="input" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} placeholder="Rooftop at call time" /></label>
      <label className="wp-field"><span className="wp-field-label">Shoot</span><select className="input" value={on} disabled={!all} onChange={(e) => setOn(e.target.value)}><option value="">No shoot</option>{shoots.map((s) => <option key={s.id} value={s.id}>{s.name} · {short(s.date)}</option>)}</select></label>
      <p className="hint">{on ? "Everyone booked on this shoot can open the view." : "Only your team sees it."}</p>
      <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" type="submit" loading={busy} disabled={!name.trim() || !all}>Save</Button></div>
    </form></Modal>
  );
}
