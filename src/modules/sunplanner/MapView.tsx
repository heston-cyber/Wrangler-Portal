// C-168, Sun Planner's map and everything on it: the spot's sun, the day's times, what's drawn, and the hour and the day
// to slide. The team's page and the crew's page both show this. It keeps nothing itself: what's on it now is asked for
// through `handle` when a view is saved. Design: the approved preview (Heston, Dec 23), in WP's own colors and parts.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { chunkSafe } from "../../lib/chunkReload";
import { DateInput } from "../../ui/pickers";
import { Segmented, Toggle } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { aboutArea, type Area } from "./area";
import { dayAt, dayOfYear, dayWords, daysIn, marksOn, times, track, type Marks } from "./day";
import type { Cam } from "./engine/camera";
import { lightThrough, type Spot, type Stretch } from "./engine/light";
import { groundAt } from "./engine/place";
import type { Shown, SunMap } from "./engine/scene";
import { shotOf, type Shot } from "./shot";
import { placeOnMap } from "./find";
import { photosOf } from "./photo";
import { addDays, clock, compassLong, dateAt, daylightWords, minutesAt, momentOf, sunAt, turn, zoneName, type Point } from "./sun";

const MIN = 60_000, WIDE = 860, WHOLE_DAY = 12_000, PERSON = 6;
export const LAYERS: Shown = { look: "streets", detailed: true, trees: true, seasons: true, path: true, beam: true, hold: true };
export type Start = { spot: Point & { /** Over the ground, in meters: a roof. */ up?: number; about?: string }; date?: string; minute?: number; camera?: Cam; layers?: Shown };
/** What a view keeps (convex/lib/sunShape.ts). */
export type Drawn = Point & { up: number; about?: string; middle: Point; date: string; minute: number; camera: Cam; layers: Shown };
export type Handle = { read: () => Drawn; /** Puts the pin there. False: it isn't on this map. */ go: (p: Point, about: string) => boolean; /** The map as a picture (C-184), with `title` or the spot's own name on it. */ picture: (title?: string) => Promise<Shot & { name: string; facts: string[]; at: number }> };
type Sheet = "spot" | "sun" | "map";
type Problem = "no3d" | "load" | null;

const SHEETS: Array<{ key: Sheet; label: string; icon: IconName }> = [{ key: "spot", label: "Spot", icon: "map-pin" }, { key: "sun", label: "Sun", icon: "cloud-sun" }, { key: "map", label: "Map", icon: "layers" }];
const SWITCHES: Array<{ key: "path" | "hold" | "beam" | "trees" | "seasons"; label: string }> = [
  { key: "path", label: "Sun path and compass" }, { key: "hold", label: "Keep the path on my spot" }, { key: "beam", label: "Sun beam" }, { key: "trees", label: "Trees" }, { key: "seasons", label: "Trees change with the season" },
];
const LIGHT = { sun: "In the sun", branches: "Sun through bare branches", shade: "In the shade" } as const;

function Rows({ rows }: { rows: Array<{ label: string; value: string; now?: boolean }> }) {
  return <dl className="sun-rows">{rows.map((r, i) => <div key={r.label + i} className={r.now ? "now" : undefined}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>;
}

/** The room the map fills. On a phone it's fixed under the page's own top row, however tall that is; inside the iPhone app
 *  there's no such row, and it runs up behind the app's bar. */
export function MapRoom({ children }: { children: ReactNode }) {
  const room = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = room.current, bar = el?.previousElementSibling;
    if (!el || !bar) return;
    const fit = () => { const r = bar.getBoundingClientRect(); el.style.setProperty("--page-top", `${r.height ? Math.max(0, Math.round(r.bottom)) : 0}px`); el.toggleAttribute("data-bare", !r.height); };
    const seen = new ResizeObserver(fit); seen.observe(bar); fit(); window.addEventListener("resize", fit);
    return () => { seen.disconnect(); window.removeEventListener("resize", fit); };
  }, []);
  return <div className="sun-wrap" ref={room}>{children}</div>;
}

export function MapView({ area, start, marks = null, lead, search, title, onTouch, handle, show }: {
  area: Area; start: Start; /** The shoot's hours, on its own day. */ marks?: Marks | null;
  /** Above the spot: the saved view's name and its buttons. */ lead?: React.ReactNode; search?: React.ReactNode; title: string;
  /** Something a view keeps was changed. */ onTouch?: () => void; handle?: { current: Handle | null }; show: (s: string) => void;
}) {
  const { w, zone, source } = area;
  const box = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null), deck = useRef<HTMLElement>(null), needle = useRef<SVGSVGElement>(null), tags = useRef<HTMLDivElement>(null), map = useRef<SunMap | null>(null);
  const [first] = useState(() => {
    const at = placeOnMap(w, start.spot), now = Date.now(), date = start.date ?? dateAt(now, zone), d = dayAt(w, date, zone, marks);
    const lit = d.sunrise !== null && d.sunset !== null && now > d.sunrise && now < d.sunset;
    return { spot: [at.x, at.y, groundAt(w, at.x, at.y) + (start.spot.up ?? 0)] as Spot, date, minute: start.minute ?? (lit ? minutesAt(now, zone) : 15.5 * 60), camera: start.camera ?? { x: at.x, y: at.y, dist: 300, az: 320, tilt: 54 } };
  });
  const [spot, setSpot] = useState(first.spot), [about, setAbout] = useState(start.spot.about ?? ""), [date, setDate] = useState(first.date), [minute, setMinute] = useState(first.minute), [shown, setShown] = useState<Shown>({ ...LAYERS, ...start.layers, ...(source.scan ? {} : { detailed: true }) });
  const [ready, setReady] = useState(false), [problem, setProblem] = useState<Problem>(null), [tries, setTries] = useState(0), [flat, setFlat] = useState(false), [wide, setWide] = useState(true), [sheet, setSheet] = useState<Sheet | null>(null), [playing, setPlaying] = useState(false), [stretches, setStretches] = useState<Stretch[] | null>(null), [photo, setPhoto] = useState<ImageBitmap | "loading" | "failed" | null>(null);

  const day = useMemo(() => dayAt(w, date, zone, marks), [w, date, zone, marks]);
  const at = Math.min(day.end, Math.max(day.start, momentOf(date, minute, zone))), sun = useMemo(() => sunAt(w, at), [w, at]);
  const lit: [number, number] | null = day.sunrise !== null && day.sunset !== null && day.sunset > day.sunrise ? [day.sunrise, day.sunset] : day.kind === "up" ? [day.from, day.to] : null;

  // What the engine's own callbacks and the saving read: always the newest.
  const now = useRef({ spot, about, date, at, shown, wide, sheet, onTouch }); now.current = { spot, about, date, at, shown, wide, sheet, onTouch };
  const touch = () => now.current.onTouch?.();
  /** How much of the map the sheet or the sliders cover at the bottom, sliding when a sheet opens. */
  const gap = useRef<number | null>(null);

  const drawn = useCallback((cam: Cam, labels: Record<string, [number, number] | null>) => {
    for (const el of tags.current?.children ?? []) {
      const e = el as HTMLElement, p = labels[e.dataset.tag!]; e.hidden = !p; if (!p) continue;
      e.style.transform = `translate(${p[0]}px,${p[1]}px) translate(-50%,-50%)`;
    }
    if (needle.current) needle.current.style.transform = `rotate(${-cam.az}deg)`;
    setFlat(cam.tilt < 8);
  }, []);
  const pin = useCallback((p: Spot, name: string) => { setSpot(p); setAbout(name); touch(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- the engine: loaded only here, drawn on a canvas of its own
  useEffect(() => {
    let gone = false, m: SunMap | null = null; const holder = stage.current!; setReady(false); setProblem(null);
    void (async () => {
      let Engine: typeof SunMap;
      try { Engine = (await chunkSafe(import("./engine/scene"))).SunMap; } catch { if (!gone) setProblem("load"); return; }
      await new Promise((r) => setTimeout(r, 20)); // lets the page draw before the map is built
      if (gone) return;
      const canvas = document.createElement("canvas"); canvas.tabIndex = 0; canvas.setAttribute("role", "application");
      canvas.setAttribute("aria-label", "3D map. Drag or use the arrow keys to move, scroll, pinch or press plus and minus to zoom, drag with the right mouse button or press Q and E to turn. Press the ground or a roof to see that spot's sun.");
      holder.replaceChildren(canvas);
      let from = "";
      try {
        m = new Engine(canvas, {
          free: () => {
            const n = now.current, b = box.current, d = deck.current, p = panel.current; if (!b || !d) return { left: 0, bottom: 0, top: 0 };
            if (n.wide) return { left: p ? p.offsetLeft + p.offsetWidth : 0, bottom: b.clientHeight - d.offsetTop, top: 0 };
            return { left: 0, bottom: gap.current ?? b.clientHeight - d.offsetTop, top: 64 };
          },
          onPick: pin,
          onDraw: (cam, labels) => { const k = [cam.x, cam.y, cam.dist, cam.az, cam.tilt].map((v) => v.toFixed(2)).join(); if (from && k !== from) touch(); from = k; drawn(cam, labels); },
        });
        const n = now.current; m.show(n.shown); m.setPlace(w, first.camera); m.setDay(n.date, zone); m.setMoment(n.at); m.setSpot(n.spot);
      } catch { m?.dispose(); m = null; canvas.remove(); if (!gone) setProblem("no3d"); return; }
      map.current = m; setReady(true);
    })();
    return () => { gone = true; map.current = null; m?.dispose(); holder.replaceChildren(); };
  }, [w, zone, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { map.current?.setDay(date, zone); }, [date, zone]);
  useEffect(() => { map.current?.setMoment(at); }, [at]);
  useEffect(() => { map.current?.show(shown); }, [shown]);
  useEffect(() => { map.current?.setSpot(spot); }, [spot]);
  // The aerial photo is asked for only when someone picks it: a quick one comes in about 2 seconds and a sharper one after it. The streets stay until then.
  const aerial = shown.look === "aerial" && !!source.scan;
  useEffect(() => {
    if (!aerial) return;
    const stop = new AbortController(); setPhoto("loading");
    void photosOf(w, stop.signal, setPhoto);
    return () => { stop.abort(); setPhoto(null); };
  }, [w, aerial]);
  useEffect(() => { if (ready) map.current?.setPhoto(typeof photo === "string" ? null : photo); }, [photo, ready]);
  useEffect(() => { const b = box.current!; const o = new ResizeObserver(() => { setWide(b.clientWidth >= WIDE); map.current?.draw(); }); o.observe(b); return () => o.disconnect(); }, []);

  // The spot's sun through the day: every wall and tree on the way, so it waits until the sliding stops.
  useEffect(() => {
    if (!ready) return; setStretches(null);
    const t = setTimeout(() => { const s = map.current?.solid; if (s && lit) setStretches(lightThrough(w, s, spot, lit[0], lit[1], { trees: shown.trees, seasons: shown.seasons, doy: dayOfYear(date) })); }, 80);
    return () => clearTimeout(t);
  }, [ready, w, spot, date, shown.detailed, shown.trees, shown.seasons]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!handle) return;
    handle.current = {
      read: () => {
        const n = now.current, s = n.spot, cam = map.current?.cam ?? first.camera, lng = w.lng + s[0] / (111_320 * Math.cos((w.lat * Math.PI) / 180));
        return { lat: w.lat + s[1] / 111_195, lng: ((lng + 540) % 360) - 180, up: Math.round((s[2] - groundAt(w, s[0], s[1])) * 100) / 100, ...(n.about ? { about: n.about } : {}), middle: { lat: w.lat, lng: w.lng }, date: n.date, minute: Math.floor(minutesAt(n.at, zone)), camera: { ...cam }, layers: { ...n.shown } };
      },
      picture: async (named) => {
        const n = now.current, m = map.current; if (!m) throw new Error("The map isn't drawn yet. Try again in a moment.");
        const s = sunAt(w, n.at), name = named || n.about || title, when = `${dayWords(dateAt(n.at, zone))}, ${clock(n.at, zone)}`, facts = [when, s.high > 0 ? `Sun ${Math.round(turn(s.az)) % 360}° ${compassLong(s.az)}, ${Math.round(s.high)}° high` : "The sun is down"];
        return { ...(await shotOf(m, { title: name, line: facts.join("  ·  "), credit: `© OpenStreetMap contributors, Overture Maps Foundation${source.scan ? `, USGS${n.shown.look === "aerial" ? " aerial photo" : ""}` : ". Trees: Meta, WRI"}` })), name, facts, at: n.at };
      },
      go: (p, name) => { const q = placeOnMap(w, p); if (!q.on) return false; pin([q.x, q.y, groundAt(w, q.x, q.y)], name); map.current?.fly({ x: q.x, y: q.y, dist: Math.min(map.current.cam.dist, 320) }, 420); return true; },
    };
    return () => { handle.current = null; };
  }, [w, zone, handle]); // eslint-disable-line react-hooks/exhaustive-deps

  // On a phone the map slides up when a sheet covers its lower half.
  useEffect(() => {
    const b = box.current, d = deck.current, p = panel.current; if (!b || !d || wide) { gap.current = null; map.current?.draw(); return; }
    const to = b.clientHeight - (sheet && p ? p.offsetTop : d.offsetTop), from = gap.current ?? to, t0 = performance.now(), quick = matchMedia("(prefers-reduced-motion: reduce)").matches; let raf = 0;
    const go = (t: number) => { const k = quick ? 1 : Math.min(1, Math.max(0, (t - t0) / 260)); gap.current = from + (to - from) * (1 - (1 - k) ** 3); map.current?.draw(); if (k < 1) raf = requestAnimationFrame(go); };
    raf = requestAnimationFrame(go); return () => cancelAnimationFrame(raf);
  }, [sheet, wide, ready]);
  useEffect(() => { if (!sheet) return; const on = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) setSheet(null); }; addEventListener("keydown", on); return () => removeEventListener("keydown", on); }, [sheet]);

  /** The whole day in about 12 seconds, from sunrise. */
  useEffect(() => {
    if (!playing || !lit) return;
    let t = now.current.at >= lit[1] - 10 * MIN || now.current.at < lit[0] ? lit[0] : now.current.at, was = performance.now(), raf = 0;
    const go = (n: number) => { t += Math.min(120, n - was) * ((lit[1] - lit[0]) / WHOLE_DAY); was = n; if (t >= lit[1]) { setMinute(minutesAt(lit[1], zone)); setPlaying(false); return; } setMinute(minutesAt(t, zone)); raf = requestAnimationFrame(go); };
    raf = requestAnimationFrame(go); touch(); return () => cancelAnimationFrame(raf);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps

  const goDay = (d: string) => { setPlaying(false); setDate(d); touch(); };
  const goNow = () => {
    setPlaying(false); const t = Date.now(), d = dateAt(t, zone); setDate(d); setMinute(minutesAt(t, zone)); touch();
    const x = dayAt(w, d, zone, marks); if (t < x.start || t > x.end) show("It's dark there now, so this is the nearest light.");
  };
  const set = (part: Partial<Shown>) => { setShown((s) => ({ ...s, ...part })); touch(); };
  const hour = clock(at, zone), hours = marksOn(marks, date, zone), year = date.slice(0, 4), open = (k: Sheet) => wide || sheet === k;
  const elsewhere = useMemo(() => { try { return new Date(at).toLocaleString("en-US", { timeZone: zone }) !== new Date(at).toLocaleString("en-US"); } catch { return true; } }, [at, zone]);

  // ---------- the spot
  const full = stretches?.filter((s) => s.light === "sun") ?? [], thin = stretches?.filter((s) => s.light === "branches") ?? [], sum = (l: Stretch[]) => l.reduce((n, s) => n + s.to - s.from, 0), pct = (t: number) => (lit ? ((t - lit[0]) / (lit[1] - lit[0])) * 100 : 0);
  const down = !lit || at < lit[0] || at > lit[1], here = stretches?.find((s) => at >= s.from && at < s.to) ?? stretches?.at(-1);
  const word = down ? "The sun is down" : here ? LIGHT[here.light] : "Working it out";
  const long = full.filter((s) => s.to - s.from >= 10 * MIN), shadow = sun.high > 0.5 ? PERSON / Math.tan((sun.high * Math.PI) / 180) : null;

  return (
    <div className={`sun-box${wide ? " wide" : ""}${sheet ? " open" : ""}`} ref={box}>
      <div className="sun-stage" ref={stage} />
      <div className="sun-tags" ref={tags} aria-hidden="true">{["N", "E", "S", "W"].map((t) => <span key={t} data-tag={t} hidden>{t}</span>)}<span data-tag="sun" className={`at${sun.high > 0 ? "" : " down"}`} hidden>{hour}</span></div>

      {search && <div className="sun-find">{search}</div>}

      <div className="sun-side" role="group" aria-label="Map view">
        <button type="button" onClick={() => map.current?.fly({ az: 0 })} aria-label="Turn north up" title="Turn north up"><svg ref={needle} viewBox="0 0 24 24" width="20" height="20" aria-hidden><path d="M12 3 7.5 13h9z" fill="var(--accent)" /><path d="M12 21 7.5 13h9z" fill="currentColor" opacity=".55" /></svg></button>
        <button type="button" onClick={() => map.current?.fly({ tilt: flat ? 50 : 0 })} aria-label={flat ? "Tilt the view" : "Look straight down"} title={flat ? "Tilt the view" : "Look straight down"}>{flat ? "3D" : "2D"}</button>
        <button type="button" onClick={() => map.current?.fly({ dist: map.current.cam.dist * 0.66 }, 200)} aria-label="Closer" title="Closer"><Icon name="plus" size={20} /></button>
        <button type="button" onClick={() => map.current?.fly({ dist: map.current.cam.dist * 1.5 }, 200)} aria-label="Farther" title="Farther"><Icon name="minus" size={20} /></button>
      </div>

      <aside className="sun-panel" ref={panel} id="sun-panel" aria-label="Sun details" hidden={!wide && !sheet}>
        {!wide && <button type="button" className="icon-btn sun-shut" aria-label="Close" onClick={() => setSheet(null)}><Icon name="close" size={20} /></button>}
        {open("spot") && <section aria-label="Spot">
          {lead}
          <h2>{about || title}</h2>
          <p role="status">{word}{down || !here ? "" : ` at ${hour}`}</p>
          {stretches && lit && <>
            <div className="sun-light" role="img" aria-label={`Full sun: ${long.length ? long.map((s) => `${clock(s.from, zone)} to ${clock(s.to, zone)}`).join(", ") : "none"}`}>
              {stretches.filter((s) => s.light !== "shade").map((s) => <i key={s.from} className={s.light} style={{ left: `${pct(s.from)}%`, width: `${pct(s.to) - pct(s.from)}%` }} />)}
              {!down && <u style={{ left: `${Math.min(99.4, pct(at))}%` }} />}
            </div>
            <div className="sun-ends"><span>{clock(lit[0], zone)}</span><span>{clock(lit[1], zone)}</span></div>
            <h3>Full sun: {daylightWords(sum(full))}</h3>
            <Rows rows={[...(long.length ? long.map((s) => ({ label: `${clock(s.from, zone)} to ${clock(s.to, zone)}`, value: daylightWords(s.to - s.from), now: at >= s.from && at < s.to })) : [{ label: sum(full) ? "Less than 10 minutes at a time" : "No full sun on this day", value: "" }]), ...(sum(thin) ? [{ label: "Through bare branches", value: daylightWords(sum(thin)) }] : [])]} />
          </>}
          <p className="hint">Press the ground or a roof to move the spot.</p>
        </section>}
        {open("sun") && <section aria-label="Sun">
          <h2>Sun</h2>
          <div className="sun-big">
            <div><b>{Math.round(turn(sun.az)) % 360}°</b><span>{compassLong(sun.az)}</span></div>
            <div><b>{Math.round(sun.high)}°</b><span>{sun.high < 0 ? "Below horizon" : "Above horizon"}</span></div>
            <div><b>{shadow ? `${shadow > 200 ? "200+" : Math.round(shadow)} ft` : "–"}</b><span>{PERSON} ft person&apos;s shadow</span></div>
          </div>
          {times(day, zone, at).map((g) => <div key={g.title}><h3>{g.title}</h3><Rows rows={g.rows} /></div>)}
        </section>}
        {open("map") && <section aria-label="Map">
          <h2>Map</h2>
          {source.scan && <><h3>Buildings</h3><Segmented label="Buildings" value={shown.detailed ? "real" : "plain"} onChange={(k) => set({ detailed: k === "real" })} items={[{ key: "real", label: "Detailed" }, { key: "plain", label: "Standard" }]} />
            <p>{shown.detailed ? "Real roofs from the laser scan." : "Plain blocks at each building's height."}</p></>}
          <h3>Ground</h3><Segmented label="Ground" value={shown.look === "aerial" && !source.scan ? "streets" : shown.look} onChange={(look) => set({ look })} items={[{ key: "streets" as const, label: "Streets" }, { key: "outdoor" as const, label: "Outdoor" }, ...(source.scan ? [{ key: "aerial" as const, label: "Aerial" }] : [])]} />
          {aerial && <p role="status">{photo === "failed" ? "The aerial photo didn't come. Pick Streets, then Aerial to try again." : photo === "loading" ? "Getting the aerial photo from USGS." : "USGS's aerial photo. It can be older than the buildings, and it can get sharper after a minute."}</p>}
          <h3>On the map</h3>
          <div className="sun-switches">{SWITCHES.map((s) => <div key={s.key}><span>{s.label}</span><Toggle checked={shown[s.key]} onChange={(on) => set({ [s.key]: on })} label={s.label} /></div>)}</div>
          <h3>About this map</h3>
          {aboutArea(area).map((l) => <p key={l}>{l}</p>)}
        </section>}
      </aside>

      <footer className="sun-deck" ref={deck} aria-label="Day and time">
        <div className="sun-when">
          <div className="sun-clock"><b>{hour.split(" ")[0]}</b><span>{hour.split(" ")[1] ?? ""}</span>{elsewhere && <small>{zoneName(zone)}</small>}</div>
          <DateInput className="input" aria-label="Day" value={date} required onChange={(e) => e.target.value && goDay(e.target.value)} />
          <button type="button" className="btn sm" onClick={goNow}>Now</button>
          <button type="button" className="icon-btn" disabled={!lit} aria-label={playing ? "Pause" : "Play the day"} title={playing ? "Pause" : "Play the day"} onClick={() => setPlaying((p) => !p)}><Icon name={playing ? "pause" : "play"} size={20} /></button>
        </div>
        {hours.length > 0 && <div className="sun-marks">{hours.map((m) => <span key={m.label} style={{ left: `${((m.at - day.start) / (day.end - day.start)) * 100}%` }} className={m.at > (day.start + day.end) / 2 ? "late" : undefined}>{m.label} {clock(m.at, zone)}</span>)}</div>}
        <label className="sun-slide"><i style={{ background: track(day) }} aria-hidden /><input type="range" aria-label="Time of day" min={0} max={Math.round((day.end - day.start) / MIN)} step={1} value={Math.round((at - day.start) / MIN)} aria-valuetext={hour} onChange={(e) => { setPlaying(false); setMinute(minutesAt(Math.min(day.end, day.start + Number(e.target.value) * MIN), zone)); touch(); }} /></label>
        <div className="sun-ends">{day.kind === "usual" ? <><span>Sunrise {clock(day.sunrise, zone)}</span><span>Highest {clock(day.highest.at, zone)}</span><span>Sunset {clock(day.sunset, zone)}</span></> : <span>{day.kind === "up" ? "The sun doesn't set on this day" : "The sun doesn't rise on this day"}</span>}</div>
        <label className="sun-slide thin"><i aria-hidden /><input type="range" aria-label="Day of the year" min={1} max={daysIn(year)} step={1} value={dayOfYear(date)} aria-valuetext={dayWords(date)} onChange={(e) => goDay(addDays(`${year}-01-01`, Number(e.target.value) - 1))} /></label>
        <div className="sun-ends" aria-hidden><span>Jan</span><span>Mar</span><span>May</span><span>Jul</span><span>Sep</span><span>Nov</span><span>Dec</span></div>
        {!wide && <div className="sun-tabs">{SHEETS.map((s) => <button key={s.key} type="button" aria-expanded={sheet === s.key} aria-controls="sun-panel" className={sheet === s.key ? "on" : undefined} onClick={() => setSheet((x) => (x === s.key ? null : s.key))}><Icon name={s.icon} size={16} />{s.label}</button>)}</div>}
      </footer>

      <p className="sun-credit"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>, <a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noopener noreferrer">Overture Maps Foundation</a>{source.scan ? <>, <a href="https://www.usgs.gov/3d-elevation-program" target="_blank" rel="noopener noreferrer">USGS</a>{source.date && `. Scan: ${dayWords(source.date).replace(/^\w+, /, "")}`}</> : ". Trees: Meta, WRI. No laser scan here yet"}</p>

      {(!ready || problem) && <div className="sun-over" role={problem ? "alert" : "status"}>
        {problem === "no3d" ? <><b>This browser can&apos;t draw the 3D map.</b><p>Sun Planner needs 3D graphics (WebGL). Try the newest Chrome or Safari, or turn on graphics acceleration in this browser&apos;s settings. The day&apos;s sun times beside the map still work.</p></>
          : problem === "load" ? <><b>The map didn&apos;t load.</b><button type="button" className="btn" onClick={() => setTries((n) => n + 1)}>Try again</button></> : <><span className="wp-spin" aria-hidden /><b>Building the map</b></>}
      </div>}
    </div>
  );
}
