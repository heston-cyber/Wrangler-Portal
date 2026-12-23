// Phase 5b step 1 (Nov 3): Production › Overview (760:637; Empty 763:519; Loading 763:1067; Long 763:1713; phone
// 769:6647, 771:8608, 771:8851) and Production › Shoots (763:2708). Step 3 added call sheets: the fourth tile, the Call
// sheets card, each shoot's sheet chip and button, "Needs a call sheet". Step 5: the Google Calendar card's Last synced
// and Sync now, and Production › Calendar (Calendar.tsx).
import { Suspense, useEffect, useState } from "react";
import { lazy } from "../../lib/lazy";
import { PIPELINE } from "../../shell/pipeline";
import { CreateMenu, PRODUCTION_CREATE } from "../home/CreateMenu";
import { canOpen, usePerms } from "../../lib/teamAccess";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button, ButtonLink, Card, DialogHeader, Divider, EmptyState, ListRow, PageHeader, PillTabs, SectionHead, SkeletonRows, StatusChip } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Modal, useToast } from "../../ui/kit";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { sheetBits } from "./sheetBits";
import { ShootDialog, clock, shootDay } from "../projects/Shoots";

const PartCalendar = lazy(() => import("./Calendar").then((m) => ({ default: m.PartCalendar })));

type Overview = NonNullable<ReturnType<typeof useQuery<typeof api.production.overview>>>;
type ShootRow = Overview["shoots"][number];
type Edit = Overview["edits"][number];

const day = (ymd: string, today: string) => (ymd === today ? "Today" : shootDay(ymd));
const dayLong = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const plural = (n: number, one: string, many = `${one}s`) => `${n === 1 ? one : many}`;
const shootTitle = (s: ShootRow) => (s.client ? `${s.project} · ${s.client}` : s.label);
const editMeta = (e: Edit) => [e.round ? `Round ${e.round}` : null, e.nextStep ?? (e.next ? `${e.next.label} ${shootDay(e.next.date).replace(/^\w+, /, "")}` : null)].filter(Boolean).join(" · ");

// Phase 5b step 5: the Google Calendar card's Last synced and Sync now.
function lastSynced(t: number | null) {
  if (!t) return "Not yet";
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? "Just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function SyncNow() {
  const sync = useAction(api.calendarSync.syncNow);
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  return <div className="prod-sync"><Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { const r = await sync({}); show(r.state === "ok" ? "Synced." : r.state === "disconnected" ? "Google disconnected. Reconnect Google." : r.state === "busy" ? "Already syncing." : "Google didn't answer. Try again in a minute."); } catch (e) { show(errText(e)); } finally { setBusy(false); } }}>Sync now</Button>{toast}</div>;
}

function Tile({ label, n, sub, to, link }: { label: string; n: number; sub: string; to: string; link: string }) {
  return (
    <div className="pov-stat prod-tile">
      <span className="lbl">{label}</span>
      <b>{n}</b>
      <span className="sub">{sub}</span>
      <a {...linkProps(to)} className="go">{link}<Icon name="arrow-right" size={14} /></a>
    </div>
  );
}

function ShootLine({ s, today, first, phone, onSheet }: { s: ShootRow; today: string; first: boolean; phone?: boolean; onSheet?: boolean }) {
  const b = sheetBits(s, today);
  return (
    <div className="wp-rowwrap">{!first && <Divider />}
      <ListRow className="ilead ovact" lead={{ icon: "video" }} to={`/production/shoots/${s._id}`} chevron
        title={shootTitle(s)}
        meta={[day(s.date, today), `Call ${clock(s.call)}`, s.location, onSheet && s.sheet ? `${s.sheet.people} on the sheet` : null, s.shotList ? `Shots ${s.shotList.done}/${s.shotList.total}` : null].filter(Boolean).join(" · ")}
        chip={b.chip} action={b.action}
        // Nov 16: the shoot's shot list, from its options (hold on a phone, right-click on a computer).
        menu={{ id: s._id, title: shootTitle(s), href: `/production/shoots/${s._id}`, actions: s.shotList
          ? [{ key: "checklist", label: "On-set shot list", run: () => navigate(`/production/shoots/${s._id}/shot-list`) }, { key: "shots", label: "Edit the shot list", run: () => navigate(`/production/shot-lists/${s.shotList!._id}`) }]
          : [] }} />
    </div>
  );
}

function EditLine({ e, first }: { e: Edit; first: boolean }) {
  return (
    <div className="wp-rowwrap">{!first && <Divider />}
      <ListRow className="ilead" lead={{ icon: "review" }} to={`/projects/${e._id}`} chevron title={e.label} meta={editMeta(e) || undefined}
        chip={<StatusChip tone={e.stage === "production" ? "accent" : "neutral"}>{e.stage === "production" ? "Production" : "Polish"}</StatusChip>} />
    </div>
  );
}

export function NewShoot({ onClose }: { onClose: () => void }) {
  const projects = useQuery(api.production.projectsForShoot, {});
  const [pid, setPid] = useState<string>("");
  const [picked, setPicked] = useState<{ _id: Id<"projects">; label: string; client: string | null } | null>(null);
  // D174: a shoot can be made on its own. "+ New project…" makes the project here (the same call Review's New project
  // uses, no video needed), then goes straight on to the shoot.
  const overview = useQuery(api.library.overview, pid === "__new" ? {} : "skip");
  const createProject = useMutation(api.library.createProject);
  const { perms, team } = usePerms();
  const mayStart = !team || !!perms.projects; // making a project needs the Projects switch, same as Review's
  const [name, setName] = useState(""), [client, setClient] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const data = useQuery(api.shoots.forProject, picked ? { projectId: picked._id } : "skip");
  const [toast, show] = useToast();
  useEffect(() => {
    const p = made ? projects?.find((x) => x._id === made) : null;
    if (p) setPicked(p);
  }, [made, projects]);
  const clients = [...new Set([...(overview?.clients ?? []), ...(overview?.projects ?? []).map((p) => p.client?.trim() ?? "").filter(Boolean)])].sort((a, b) => a.localeCompare(b));
  const next = async () => {
    if (pid !== "__new") { const p = projects?.find((x) => x._id === pid); if (p) setPicked(p); return; }
    setBusy(true); setErr(null);
    try { setMade(await createProject({ name, client: (perms.clients && client.trim()) || undefined })); }
    catch (e) { setErr(errText(e)); setBusy(false); }
  };
  if (picked && data) return <>{<ShootDialog projectId={picked._id} label={picked.label} data={data} shoot={null} client={picked.client} people={data.people} onClose={onClose} show={show} />}{toast}</>;
  return (
    <Modal onClose={onClose} label="New shoot" width={480}>
      <div className="crm-dialog">
        <DialogHeader eyebrow="Production" title="New shoot." body="Which project is it for?" onClose={onClose} />
        {projects === undefined ? <SkeletonRows n={2} />
          : <label className="wp-field"><span className="wp-field-label">Project</span>
            <select className="input" value={pid} onChange={(e) => setPid(e.target.value)}>
              <option value="">Choose a project</option>
              {projects.map((p) => <option key={p._id} value={p._id}>{p.client ? `${p.label} · ${p.client}` : p.label}</option>)}
              {mayStart && <option value="__new">+ New project…</option>}
            </select></label>}
        {pid === "__new" && <>
          <label className="wp-field"><span className="wp-field-label">Project name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Spring campaign" autoFocus /></label>
          {perms.clients && <label className="wp-field"><span className="wp-field-label">Client (optional)</span>
            <input className="input" value={client} onChange={(e) => setClient(e.target.value)} placeholder="Floor Trader" list="shoot-clients" />
            <datalist id="shoot-clients">{clients.map((c) => <option key={c} value={c} />)}</datalist></label>}
        </>}
        {err && <p className="wp-field-error" role="alert">{err}</p>}
        <div className="dfoot">
          <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
          <Button variant="primary" loading={busy || !!made} disabled={!pid || (pid === "__new" && !name.trim())} onClick={next}>Next</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Nov 17 (Heston): Production is the hub: one card per stage, in order, each opening its overview. */
function StageCards({ o }: { o: { tiles: { week: number; edits: number }; callSheets: { notSent: number } } | null }) {
  const { perms, team, role } = usePerms();
  const rows = PIPELINE.filter((s) => canOpen(s.to, perms, team, role));
  const line: Record<string, string> = {
    "/creative": "Docs, boards, locations, brand kits",
    "/production/pre-pro": o ? (o.callSheets.notSent ? `${o.callSheets.notSent} ${plural(o.callSheets.notSent, "call sheet")} not sent` : "Shot lists, call sheets, crew") : "Shot lists, call sheets, crew",
    "/production/prin-pro": o ? (o.tiles.week ? `${o.tiles.week} ${plural(o.tiles.week, "shoot")} this week` : "No shoots this week") : "Shoots and gear",
    "/production/post-pro": o ? (o.tiles.edits ? `${o.tiles.edits} ${plural(o.tiles.edits, "live edit")}` : "No live edits") : "Review and cuts",
    "/delivery": "Final files for clients",
  };
  if (rows.length < 2) return null;
  return (
    <nav className="prod-stages" aria-label="Stages">
      {rows.map((s, i) => (
        <a key={s.to} className="prod-stage glass" {...linkProps(s.to)}>
          <span className="n">{i + 1}</span>
          <Icon name={s.icon} size={20} />
          <b>{s.name}</b>
          <span className="secondary wp-small">{line[s.to]}</span>
        </a>
      ))}
    </nav>
  );
}

export default function ProductionOverview() {
  const o = useQuery(api.production.overview, {});
  const [adding, setAdding] = useState(false);
  const empty = o && o.shootsTotal === 0 && o.edits.length === 0;
  return (
    <>
      <TopBar><span className="secondary">Production</span><Sep /><span className="here">Overview</span></TopBar>
      <div className="wp-page pov prod">
        <PageHeader title="Production." sub="The whole pipeline: creative planning, pre-pro, the shoot, post and delivery." actions={<CreateMenu items={PRODUCTION_CREATE} />} />
        <StageCards o={o ?? null} />
        {o === undefined ? <>
          <div className="pov-stats prod-tiles">{[0, 1, 2, 3].map((i) => <div key={i} className="pov-stat prod-tile"><SkeletonRows n={1} /></div>)}</div>
          <Card label="Loading"><SkeletonRows n={4} /></Card>
        </>
          : o === null ? null
          : empty ? <EmptyState icon="video" title="Nothing in production yet"
              body="Shoots and live edits show up here once a project has a shoot date or reaches Production. You can also connect Google Calendar to see your own events next to them."
              actions={<><Button variant="primary" onClick={() => setAdding(true)}>New shoot</Button>{!o.calendar && <ButtonLink to="/settings/calendar" iconEnd={false}>Connect Google Calendar</ButtonLink>}</>} />
          : <>
            <div className="pov-stats prod-tiles">
              <Tile label="Today" n={o.tiles.today} sub={o.tiles.todayFirst ? `${plural(o.tiles.today, "shoot")} · ${o.tiles.todayFirst.client ?? o.tiles.todayFirst.project}` : "no shoots"}
                to={o.tiles.todayFirst ? `/projects/${o.tiles.todayFirst.projectId}` : "/production/shoots?show=today"} link={o.tiles.todayFirst ? "Open shoot" : "See shoots"} />
              <Tile label="This week" n={o.tiles.week} sub={`${plural(o.tiles.week, "shoot")}${o.tiles.weekNoSheet ? `, ${o.tiles.weekNoSheet} without a call sheet` : ""}`} to="/production/shoots" link="See shoots" />
              <Tile label="Live edits" n={o.tiles.edits} sub="in Production or Polish" to="/review" link="See edits" />
              <Tile label="Call sheets" n={o.callSheets.notSent} sub="not sent yet" to="/production/call-sheets" link={o.callSheets.notSent ? "Write them" : "See them"} />
            </div>
            <div className="pov-cols">
              <div className="col">
                <Card label="Shoots" head={<SectionHead label="Shoots" count={o.shootsTotal || undefined} action={<ButtonLink size="sm" variant="ghost" to="/production/shoots" iconEnd={false}>See all</ButtonLink>} />}>
                  {o.shoots.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "video" }} title="No shoots coming up." action={<Button size="sm" onClick={() => setAdding(true)}>New shoot</Button>} />
                    : o.shoots.map((s, i) => <ShootLine key={s._id} s={s} today={o.today} first={i === 0} />)}
                </Card>
                <Card label="Live edits" head={<SectionHead label="Live edits" count={o.edits.length || undefined} action={<ButtonLink size="sm" variant="ghost" to="/review" iconEnd={false}>See all</ButtonLink>} />}>
                  {o.edits.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "review" }} title="No projects in Production or Polish." />
                    : o.edits.map((e, i) => <EditLine key={e._id} e={e} first={i === 0} />)}
                </Card>
              </div>
              <div className="col">
                <Card label="This week" head={<SectionHead label="This week" />}>
                  {o.week.length === 0 ? <p className="pj-pad secondary">Nothing on this week.</p>
                    : <dl className="pov-paid prod-week">{o.week.map((w, i) => <div key={i} style={{ display: "contents" }}><dt>{dayLong(w.date)}</dt><dd><a {...linkProps(`/projects/${w.projectId}`)}>{w.text}</a></dd></div>)}</dl>}
                </Card>
                <Card label="Google Calendar" head={<SectionHead label="Google Calendar" action={<ButtonLink size="sm" variant="ghost" to="/production/calendar" iconEnd={false}>Open calendar</ButtonLink>} />}>
                  {o.calendar ? <><dl className="pov-paid prod-week">
                    <dt>{o.calendar.disconnected ? "Disconnected" : o.calendar.error ? "Needs reconnecting" : "Connected"}</dt><dd>{o.calendar.email}</dd>
                    {o.calendar.calendar && <><dt>Shoots go on</dt><dd>{o.calendar.calendar}</dd></>}
                    <dt>Last synced</dt><dd>{lastSynced(o.calendar.lastSyncedAt)}</dd>
                  </dl>{!o.calendar.disconnected ? <SyncNow /> : <div className="prod-sync"><ButtonLink size="sm" to="/production/calendar" iconEnd={false}>Reconnect Google</ButtonLink></div>}</>
                    : <ListRow className="ilead quiet" lead={{ icon: "calendar" }} title="Not connected." meta="See your own events next to your shoots." action={<ButtonLink size="sm" to="/settings/calendar" iconEnd={false}>Connect</ButtonLink>} />}
                </Card>
                <Card label="Call sheets" head={<SectionHead label="Call sheets" action={<ButtonLink size="sm" variant="ghost" to="/production/call-sheets" iconEnd={false}>All call sheets</ButtonLink>} />}>
                  <dl className="pov-paid prod-week">
                    <dt>Not sent</dt><dd>{o.callSheets.notSent}</dd><dt>Sent this week</dt><dd>{o.callSheets.sentWeek}</dd>
                    <dt>Saved templates</dt><dd><a {...linkProps("/production/call-sheets?tab=templates")}>{o.callSheets.templates}</a></dd>
                  </dl>
                </Card>
              </div>
            </div>
          </>}
      </div>
      {adding && <NewShoot onClose={() => setAdding(false)} />}
    </>
  );
}

type Show = "upcoming" | "today" | "past" | "needs";

/** List or the calendar (C-174, Dec 23: the main calendar in place, with only the shoots and the calendar they go on). */
const SHOOTS_VIEW = "wp.shoots.view";
const keptView = () => { try { return localStorage.getItem(SHOOTS_VIEW); } catch { return null; } };

export function ProductionShoots() {
  const d = useQuery(api.production.shoots, {});
  const first = new URLSearchParams(location.search).get("show");
  const [show, setShow] = useState<Show>(first === "today" || first === "past" || first === "needs" ? first : "upcoming");
  const [adding, setAdding] = useState(false);
  const [view, setViewRaw] = useState<"list" | "calendar">(() => { const v = new URLSearchParams(location.search).get("view") ?? keptView(); return v === "calendar" ? v : "list"; });
  const setView = (v: "list" | "calendar") => { setViewRaw(v); try { localStorage.setItem(SHOOTS_VIEW, v); } catch { /* not kept */ } };
  const rows = !d ? [] : show === "past" ? d.past : show === "today" ? d.upcoming.filter((s) => s.date === d.today) : show === "needs" ? d.upcoming.filter((s) => s.sheet?.state !== "sent") : d.upcoming;
  return (
    <>
      <TopBar><span className="here">Shoots</span></TopBar>
      <div className="wp-page prod">
        <PageHeader title="Shoots" sub="Every shoot, with its call sheet." actions={<>
          <div className="mg-views" role="group" aria-label="View">{([["list", "List", "check"], ["calendar", "Calendar", "calendar"]] as const).map(([k, label, icon]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}><Icon name={icon} size={14} /><span>{label}</span></button>)}</div>
          <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New shoot</Button>
        </>} />
        {view === "calendar" ? <Suspense fallback={<Card label="Loading"><SkeletonRows n={4} /></Card>}><PartCalendar part="shoots" /></Suspense> : d === undefined ? <Card label="Loading"><SkeletonRows n={4} /></Card> : d === null ? null : <>
          <PillTabs label="Which shoots" value={show} onChange={setShow} items={[
            { key: "upcoming", label: "Upcoming", count: d.upcoming.length },
            { key: "today", label: "Today", count: d.upcoming.filter((s) => s.date === d.today).length },
            { key: "past", label: "Past", count: d.pastTotal },
            { key: "needs", label: "Needs a call sheet", count: d.needsSheet },
          ]} />
          {rows.length === 0 ? <EmptyState icon="video" title={show === "past" ? "No past shoots." : show === "today" ? "No shoots today." : show === "needs" ? "Every shoot coming up has its call sheet." : "No shoots coming up."}
              actions={show === "past" ? undefined : <Button variant="primary" onClick={() => setAdding(true)}>New shoot</Button>} />
            : <div className="nl-table" style={{ "--cols": "minmax(0,1.3fr) minmax(0,1fr) 110px 90px minmax(0,1.2fr) 90px minmax(0,1.4fr) 100px" } as React.CSSProperties}>
                <div className="nl-th"><span>Shoot</span><span>Client</span><span>Date</span><span>Call</span><span>Where</span><span>On the sheet</span><span>Call sheet</span><span /></div>
                {rows.map((s) => { const b = sheetBits(s, d.today); return (
                  <div key={s._id} className="nl-tr">
                    <a className="nl-main" {...linkProps(`/production/shoots/${s._id}`)}><b>{s.project ?? s.label}</b></a>
                    <span className="secondary">{s.client ?? "—"}</span>
                    <span className="secondary">{day(s.date, d.today)}</span>
                    <span className="secondary">{clock(s.call)}</span>
                    <span className="secondary nl-clip">{s.location || "—"}</span>
                    <span className="secondary">{s.sheet ? s.sheet.people : "—"}</span>
                    <span>{b.chip}</span>
                    <span className="nl-act">{b.action}</span>
                  </div>); })}
              </div>}
        </>}
      </div>
      {adding && <NewShoot onClose={() => setAdding(false)} />}
    </>
  );
}

// Heston (Nov 4, 21:01): each stage of Production has its own overview, opened from the stage's name in the menu.
// Built from the pages' own data (no new reads): what's waiting in the stage, and a link to each of its pages.
type StageKey = "pre-pro" | "prin-pro" | "post-pro";
const STAGE_NAME: Record<StageKey, string> = { "pre-pro": "Pre-production", "prin-pro": "Principal production", "post-pro": "Post-production" }; // page titles in full (Nov 17); the menu keeps the short names
const STAGE_SUB: Record<StageKey, string> = {
  "pre-pro": "Planning: shot lists, call sheets, the crew you book and their briefings.",
  "prin-pro": "Shooting: the shoots, their releases and packing lists, and the gear.",
  "post-pro": "Editing: cuts out for review, notes to look at and who's watching.",
};
const shortDate = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

export function ProductionStage({ stage }: { stage: StageKey }) {
  return (
    <>
      <TopBar><a {...linkProps("/production")}>Production</a><Sep /><span className="here">{STAGE_NAME[stage]}</span></TopBar>
      <div className="wp-page prod">
        <PageHeader title={`${STAGE_NAME[stage]}.`} sub={STAGE_SUB[stage]} />
        {stage === "pre-pro" ? <PrePro /> : stage === "prin-pro" ? <PrinPro /> : <PostPro />}
      </div>
    </>
  );
}

function PrePro() {
  const o = useQuery(api.production.overview, {});
  const bookings = useQuery(api.bookings.list, {});
  const briefings = useQuery(api.briefings.list, {});
  if (o === undefined || bookings === undefined || briefings === undefined) return <Card label="Loading"><SkeletonRows n={4} /></Card>;
  if (!o || !bookings || !briefings) return null;
  const offered = bookings.filter((b) => b.state === "offered");
  const upcoming = bookings.filter((b) => b.state === "accepted" && b.end >= o.today);
  const drafts = briefings.filter((b) => b.state === "draft");
  return (
    <>
      <div className="pov-stats prod-tiles">
        <Tile label="Waiting on vendors" n={offered.length} sub={`${plural(offered.length, "booking")} not answered yet`} to="/vendors/bookings" link="See bookings" />
        <Tile label="Crew booked" n={upcoming.length} sub="accepted, coming up" to="/vendors/bookings" link="See bookings" />
        <Tile label="Briefings" n={drafts.length} sub={`${plural(drafts.length, "draft")} not shared yet`} to="/vendors/briefings" link={drafts.length ? "Finish them" : "See them"} />
        <Tile label="Call sheets" n={o.callSheets.notSent} sub="not sent yet" to="/production/call-sheets" link={o.callSheets.notSent ? "Write them" : "See them"} />
      </div>
      <div className="pov-cols">
        <div className="col">
          <Card label="Waiting on vendors" head={<SectionHead label="Waiting on vendors" count={offered.length || undefined} action={<ButtonLink size="sm" variant="ghost" to="/vendors/bookings" iconEnd={false}>All bookings</ButtonLink>} />}>
            {offered.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "user" }} title="No booking is waiting for an answer." />
              : offered.slice(0, 6).map((b, i) => <div key={b._id} className="wp-rowwrap">{i > 0 && <Divider />}<ListRow className="ilead" lead={{ icon: "user" }} to={`/vendors/bookings/${b._id}`} chevron title={`${b.vendor} · ${b.role}`} meta={`${b.project} · ${shortDate(b.start)}${b.end !== b.start ? ` – ${shortDate(b.end)}` : ""}`} chip={<StatusChip tone="warning">Offered</StatusChip>} /></div>)}
          </Card>
          <Card label="Briefings not shared" head={<SectionHead label="Briefings not shared" count={drafts.length || undefined} action={<ButtonLink size="sm" variant="ghost" to="/vendors/briefings" iconEnd={false}>All briefings</ButtonLink>} />}>
            {drafts.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "note" }} title="Every briefing has been shared." />
              : drafts.slice(0, 6).map((b, i) => <div key={b._id} className="wp-rowwrap">{i > 0 && <Divider />}<ListRow className="ilead" lead={{ icon: "note" }} to={`/vendors/briefings/${b._id}`} chevron title={b.title} meta={[b.kindName, b.project].filter(Boolean).join(" · ")} chip={<StatusChip tone="neutral">Draft</StatusChip>} /></div>)}
          </Card>
        </div>
        <div className="col">
          <Card label="Pre-pro pages" head={<SectionHead label="Pages" />}>
            {[["/projects", "Projects", "folder", "Every project, its cuts, documents and dates"], ["/vendors/bookings", "Bookings", "user", "The crew you've booked"], ["/vendors/briefings", "Briefings", "note", "Shoot and edit briefs"], ["/production/call-sheets", "Call sheets", "document", "Who, where and when, for each shoot"]].map(([to, t, icon, m], i) => (
              <div key={to} className="wp-rowwrap">{i > 0 && <Divider />}<ListRow className="ilead" lead={{ icon: icon as "folder" }} to={to} chevron title={t} meta={m} /></div>))}
          </Card>
        </div>
      </div>
    </>
  );
}

function PrinPro() {
  const o = useQuery(api.production.overview, {});
  const gear = useQuery(api.gear.list, {});
  if (o === undefined || gear === undefined) return <Card label="Loading"><SkeletonRows n={4} /></Card>;
  if (!o || !gear) return null;
  const attention = gear.items.filter((g) => g.status === "in_repair" || g.due);
  return (
    <>
      <div className="pov-stats prod-tiles">
        <Tile label="Today" n={o.tiles.today} sub={o.tiles.todayFirst ? `${plural(o.tiles.today, "shoot")} · ${o.tiles.todayFirst.client ?? o.tiles.todayFirst.project}` : "no shoots"} to="/production/shoots?show=today" link="See shoots" />
        <Tile label="This week" n={o.tiles.week} sub={`${plural(o.tiles.week, "shoot")}${o.tiles.weekNoSheet ? `, ${o.tiles.weekNoSheet} without a call sheet` : ""}`} to="/production/shoots" link="See shoots" />
        <Tile label="Gear in repair" n={gear.tiles.inRepair} sub={gear.tiles.inRepair ? `${plural(gear.tiles.inRepair, "item")} away` : "nothing away"} to="/production/gear" link="See gear" />
        <Tile label="Maintenance due" n={gear.tiles.due} sub={gear.tiles.due ? "on or past the date" : "all up to date"} to="/production/gear" link="See gear" />
      </div>
      <div className="pov-cols">
        <div className="col">
          <Card label="Shoots" head={<SectionHead label="Shoots coming up" count={o.shootsTotal || undefined} action={<ButtonLink size="sm" variant="ghost" to="/production/shoots" iconEnd={false}>See all</ButtonLink>} />}>
            {o.shoots.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "video" }} title="No shoots coming up." />
              : o.shoots.map((s, i) => <ShootLine key={s._id} s={s} today={o.today} first={i === 0} />)}
          </Card>
        </div>
        <div className="col">
          <Card label="Gear to look at" head={<SectionHead label="Gear to look at" count={attention.length || undefined} action={<ButtonLink size="sm" variant="ghost" to="/production/gear" iconEnd={false}>All gear</ButtonLink>} />}>
            {attention.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "check-circle" }} title="Nothing in repair or due." />
              : attention.slice(0, 6).map((g, i) => <div key={g._id} className="wp-rowwrap">{i > 0 && <Divider />}<ListRow className="ilead" lead={{ icon: "video" }} to={`/production/gear/${g._id}`} chevron title={g.name} chip={g.status === "in_repair" ? <StatusChip tone="warning">In repair</StatusChip> : <StatusChip tone="warning">Maintenance due</StatusChip>} /></div>)}
          </Card>
          <Card label="Google Calendar" head={<SectionHead label="Calendar" action={<ButtonLink size="sm" variant="ghost" to="/production/calendar" iconEnd={false}>Open calendar</ButtonLink>} />}>
            <ListRow className="ilead" lead={{ icon: "calendar" }} to="/production/calendar" chevron title={o.calendar ? (o.calendar.calendar ?? o.calendar.email) : "Not connected"} meta={o.calendar ? `Last synced ${lastSynced(o.calendar.lastSyncedAt)}` : "Connect Google Calendar in Settings › Calendar"} />
          </Card>
        </div>
      </div>
    </>
  );
}

function PostPro() {
  const r = useQuery(api.overviews.review, {});
  const o = useQuery(api.production.overview, {});
  if (r === undefined || o === undefined) return <Card label="Loading"><SkeletonRows n={4} /></Card>;
  if (!r || !o) return null;
  return (
    <>
      <div className="pov-stats prod-tiles">
        <Tile label="Live edits" n={o.tiles.edits} sub="in Production or Polish" to="/review/overview" link="See edits" />
        <Tile label="Waiting on clients" n={r.tiles.waiting} sub={`${plural(r.tiles.waiting, "cut")} out for review`} to="/review/overview" link="Open Review" />
        <Tile label="New notes" n={r.tiles.notes} sub="to look at" to="/activity" link="Open notes" />
        <Tile label="Delivered" n={r.tiles.delivered} sub="this month" to="/projects" link="See projects" />
      </div>
      <div className="pov-cols">
        <div className="col">
          <Card label="Live edits" head={<SectionHead label="Live edits" count={o.edits.length || undefined} action={<ButtonLink size="sm" variant="ghost" to="/review/overview" iconEnd={false}>Open Review</ButtonLink>} />}>
            {o.edits.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "review" }} title="No projects in Production or Polish." />
              : o.edits.map((e, i) => <EditLine key={e._id} e={e} first={i === 0} />)}
          </Card>
        </div>
        <div className="col">
          <Card label="Post-pro pages" head={<SectionHead label="Pages" />}>
            {[["/review/overview", "Review", "review", "Cuts, notes and who's watching"], ["/activity", "Activity", "activity", "Views, notes and versions as they happen"]].map(([to, t, icon, m], i) => (
              <div key={to} className="wp-rowwrap">{i > 0 && <Divider />}<ListRow className="ilead" lead={{ icon: icon as "review" }} to={to} chevron title={t} meta={m} /></div>))}
          </Card>
        </div>
      </div>
    </>
  );
}
