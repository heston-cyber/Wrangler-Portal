// Phase 2 Part A (Oct 29): the owner's project page (S5 · Phase 2 › P2 / Owner / Project): header with the client,
// tags and actions; tabs Overview · Cuts · Documents · Delivery (Invoices arrive with Part B). Overview holds the
// stage bar, next step, cuts with their rounds, key dates, rounds, documents, final delivery and people.
import { Suspense, useState } from "react";
import { lazy } from "../../lib/lazy";
import { ProjectHome } from "./ProjectHome";
import { errLine } from "../../ui/hold";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button, ButtonLink, Card, Checkbox, EmptyState, ListRow, SectionHead, Segmented, SkeletonRows, StatusChip, Tabs, TextArea, TextField } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem, MenuLabel, Modal, useConfirm, useToast } from "../../ui/kit";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate } from "../../lib/router";
import { ShareDialog } from "../review/Share";
import { errText } from "../docs/pages/common";
import Projects from "../review/Projects";
import { ProjectInvoices } from "../payments/InvoicesPage";
import { LedgerTab } from "../crm/Ledger";
import { CrewCard } from "../vendors/Bookings";
import { DownloadsCard } from "../delivery/Delivery";
import { ShotListCard } from "../production/ShotLists";
import { ShootsCard } from "./Shoots";
import { RequestsCard } from "./Requests";
import { FootageCard } from "./Footage";
import { projectTabsFor, usePerms } from "../../lib/teamAccess";
import { LinkedNotes } from "../work/NoteRows";
import { PicturesOn, useHasPictures } from "../pictures/shared";
import { LinkedMeetings } from "../work/MeetingRows";
import { MoveProjectDialog } from "./Homes";
const ProjectTasks = lazy(() => import("../work/Work").then((m) => ({ default: m.ProjectTasks }))); // 5m (D197)
import { stageName, type Stage, bytes, openFileLink } from "./common";
import { copyAsk } from "../../lib/download";
import { DateInput, TimeInput } from "../../ui/pickers";
import { beforesLeft, centralNote } from "../../lib/myTime";
import { BEFORES, beforeLabel } from "../../../convex/lib/tasks";

type Page = NonNullable<ReturnType<typeof useQuery<typeof api.projects.page>>>;
export type ProjectTab = "overview" | "tasks" | "cuts" | "documents" | "invoices" | "shoots" | "forms" | "notes" | "meetings" | "pictures" | "delivery" | "ledger";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------- dialogs ----------
function MoveStage({ page, to, post: post0, onClose, show }: { page: Page; to: Stage; post: boolean; onClose: () => void; show: (m: string) => void }) {
  const setStage = useMutation(api.projects.setStage);
  const [post, setPost] = useState(post0 && !!page.client);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const client = page.client?.name ?? "The client";
  return (
    <Modal onClose={onClose} label={`Move to ${stageName(to)}`} width={560}>
      <form style={{ display: "grid", gap: 18 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try {
          const r = await setStage({ projectId: page._id, stage: to, post, note: note.trim() || undefined });
          show(post ? (r.posted ? `Moved to ${stageName(to)} and posted to ${plural(r.posted, "Inbox", "Inboxes")}.` : `Moved to ${stageName(to)}. No one at ${client} has portal access yet.`) : `Moved to ${stageName(to)}.`);
          onClose();
        } catch (err) { setError(errText(err)); setBusy(false); }
      }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">{page.label}</span>
            <h2 className="headline">Move to {stageName(to)}?</h2>
            <p className="secondary" style={{ margin: 0 }}>{page.client ? `${client} sees the new stage on the project page.` : "This project has no client yet."}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        {page.client && <Checkbox checked={post} onChange={setPost} label={`Post it to ${client}'s Inbox`} hint={`"Stage moved to ${stageName(to)}"`} />}
        {post && <TextArea label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={400} placeholder="Final files are next. The final invoice comes with them." />}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot">
          <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
          <Button variant="primary" type="submit" loading={busy}>Move to {stageName(to)}</Button>
        </div>
      </form>
    </Modal>
  );
}

function RoundsDialog({ page, onClose, show }: { page: Page; onClose: () => void; show: (m: string) => void }) {
  const setRounds = useMutation(api.projects.setRounds);
  const inherited = page.rounds.client ?? page.rounds.business;
  const inheritedText = inherited === 0 ? "off" : String(inherited);
  const fromName = page.rounds.client !== null ? `${page.client?.name ?? "the client"}'s setting` : "your business setting";
  const [mode, setMode] = useState<"inherit" | "custom" | "off">(page.rounds.project === 0 ? "off" : page.rounds.project ? "custom" : "inherit");
  const [n, setN] = useState(String(page.rounds.project || inherited || 2));
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} label="Rounds included" width={560}>
      <form style={{ display: "grid", gap: 18 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try {
          const num = Number(n);
          if (mode === "custom" && (!Number.isFinite(num) || num < 1)) throw new Error("Rounds per video: 1 or more.");
          await setRounds({ projectId: page._id, rounds: mode === "custom" ? num : mode === "off" ? 0 : null });
          show(mode === "custom" ? `${plural(Math.round(num), "round", "rounds")} per video on this project.` : mode === "off" ? "Rounds are off for this project." : `Back to ${fromName} (${inheritedText}).`);
          onClose();
        } catch (err) { setError(errText(err)); setBusy(false); }
      }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">{page.label}</span>
            <h2 className="headline">Rounds included.</h2>
            <p className="secondary" style={{ margin: 0 }}>{page.rounds.businessOff ? "Rounds are off for your whole business (Settings › Business)." : `Each version is a round. Starts from ${fromName}.`}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <Segmented label="Rounds" value={mode} onChange={setMode} items={[{ key: "inherit", label: `Use ${page.rounds.client !== null ? "client" : "business"} setting (${inheritedText})` }, { key: "custom", label: "Custom" }, { key: "off", label: "Off" }]} />
        {mode === "custom" && <TextField label="Rounds per video" type="number" min={1} max={20} value={n} onChange={(e) => setN(e.target.value)} autoFocus />}
        {mode === "off" && <p className="secondary" style={{ margin: 0 }}>No round chips, no last-round notice and no change-order prompt on this project.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot">
          <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
          <Button variant="primary" type="submit" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function NextStepDialog({ page, onClose, show }: { page: Page; onClose: () => void; show: (m: string) => void }) {
  const save = useMutation(api.projects.setNextStep);
  const [text, setText] = useState(page.nextStep ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} label="Next step" width={560}>
      <form style={{ display: "grid", gap: 18 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try { await save({ projectId: page._id, text }); show("Next step saved."); onClose(); } catch (err) { setError(errText(err)); setBusy(false); }
      }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">{page.label}</span>
            <h2 className="headline">Next step.</h2>
            <p className="secondary" style={{ margin: 0 }}>{page.client ? `${page.client.name} sees it on their project page.` : "Shown on the project page."}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <TextField label="Next step" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="Notes on Harbor Coffee 30s v2 by Nov 4." autoFocus />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot">
          <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
          <Button variant="primary" type="submit" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

type DateRow = { id: string | null; label: string; date: string; time: string | null; before: number[] };
const blank = (label = ""): DateRow => ({ id: null, label, date: "", time: null, before: [] });
/** C-091: my own reminders before a key date. They need its time to count back from. */
function DateReminders({ row, onChange }: { row: DateRow; onChange: (before: number[]) => void }) {
  const can = beforesLeft(row.date, row.time).map((b) => b.before);
  const n = row.before.length;
  return (
    <Menu label="Remind me" align="end" trigger={(p) => <button type="button" className={`icon-btn${n ? " on" : ""}`} aria-label={`Remind me before ${row.label || "this date"}${n ? ` (${n} set)` : ""}`} title={n ? row.before.map(beforeLabel).join(", ") : "Remind me"} {...p}><Icon name="bell" size={16} /></button>}>
      <MenuLabel>Remind me</MenuLabel>
      {!row.date || !row.time ? <p className="mg-menuhint">Give the date a time first.</p>
        : BEFORES.map((m) => <MenuItem key={m} keepOpen checked={row.before.includes(m)} disabled={!row.before.includes(m) && !can.includes(m)} onSelect={() => onChange(row.before.includes(m) ? row.before.filter((x) => x !== m) : [...row.before, m].sort((a, b) => a - b))}>{beforeLabel(m)}</MenuItem>)}
    </Menu>
  );
}

function KeyDatesDialog({ page, onClose, show }: { page: Page; onClose: () => void; show: (m: string) => void }) {
  const save = useMutation(api.projects.setKeyDates);
  const [rows, setRows] = useState<DateRow[]>(page.keyDates.length ? page.keyDates.map((d) => ({ ...d })) : ["Kickoff", "Shoot", "First cut", "Final due"].map(blank));
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const set = (i: number, to: Partial<DateRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...to } : x)));
  return (
    <Modal onClose={onClose} label="Key dates" width={600}>
      <form style={{ display: "grid", gap: 18 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try { await save({ projectId: page._id, dates: rows.filter((r) => r.date).map((r) => ({ id: r.id, label: r.label, date: r.date, time: r.time, before: r.time ? r.before : [] })) }); show("Key dates saved."); onClose(); } catch (err) { setError(errText(err)); setBusy(false); }
      }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">{page.label}</span>
            <h2 className="headline">Key dates.</h2>
            <p className="secondary" style={{ margin: 0 }}>Shown on the project page, in date order. Leave a date empty to drop it. A time is optional{centralNote() ? ", in Central time," : ""} and lets you set a reminder before it; reminders are only yours.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <div className="pj-dates">
          {rows.map((r, i) => (
            <div className="row" key={i}>
              <input className="input" aria-label="Name" value={r.label} maxLength={40} onChange={(e) => set(i, { label: e.target.value })} placeholder="Name" />
              <DateInput className="input" aria-label={`${r.label || "Date"}: date`} value={r.date} onChange={(e) => set(i, { date: e.target.value })} />
              <TimeInput className="input" aria-label={`${r.label || "Date"}: time`} placeholder="Time" value={r.time ?? ""} onChange={(e) => set(i, { time: e.target.value || null })} />
              <DateReminders row={r} onChange={(before) => set(i, { before })} />
              <button type="button" className="icon-btn" aria-label="Remove" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>
            </div>
          ))}
          {rows.length < 12 && <Button size="sm" variant="ghost" icon="plus" onClick={() => setRows((x) => [...x, blank()])}>Add a date</Button>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot">
          <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
          <Button variant="primary" type="submit" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function AddFiles({ page, onClose, show }: { page: Page; onClose: () => void; show: (m: string) => void }) {
  const add = useMutation(api.projects.addDeliveryFile);
  const list = useAction(api.projects.dropboxFiles);
  const [dbx, setDbx] = useState<{ path: string; name: string; size: number }[] | null | "error">(null);
  const [dbxErr, setDbxErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const have = new Set(page.delivery.files.map((f) => f.name));
  const loadDropbox = async () => {
    setLoading(true); setDbxErr(null);
    try { setDbx(await list({ projectId: page._id })); } catch (e) { setDbx("error"); setDbxErr(errText(e)); } finally { setLoading(false); }
  };
  const addOne = async (file: Parameters<typeof add>[0]["file"], label: string) => {
    try { await add({ projectId: page._id, file }); show(`Added ${label}.`); } catch (e) { show(errText(e)); }
  };
  const versions = page.videos.filter((x) => x.latest && x.latest.status === "ready");
  return (
    <Modal onClose={onClose} label="Add final files" width={640}>
      <div style={{ display: "grid", gap: 18 }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">{page.label}</span>
            <h2 className="headline">Add final files.</h2>
            <p className="secondary" style={{ margin: 0 }}>{page.client?.name ?? "The client"} can download them once the final files are unlocked.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <section className="pj-addsec">
          <span className="wp-eyebrow">From Dropbox</span>
          {!page.dropbox ? <p className="secondary">This project has no Dropbox folder. Files in its folder under Apps/Wrangler Review show here.</p>
            : dbx === null ? <Button size="sm" loading={loading} onClick={() => void loadDropbox()}>Show the project's Dropbox files</Button>
            : dbx === "error" ? <p className="error">{dbxErr}</p>
            : dbx.length === 0 ? <p className="secondary">No video, audio, image or zip files in the project's folder.</p>
            : <div className="pj-picklist">{dbx.map((f) => (
              <div className="pj-pick" key={f.path}>
                <span className="txt"><b>{f.name}</b><span>{f.path} · {bytes(f.size)}</span></span>
                <Button size="sm" disabled={have.has(f.name)} onClick={() => void addOne({ kind: "dropbox", path: f.path, name: f.name, size: f.size }, f.name)}>{have.has(f.name) ? "Added" : "Add"}</Button>
              </div>
            ))}</div>}
        </section>
        <section className="pj-addsec">
          <span className="wp-eyebrow">From this project's cuts</span>
          {versions.length === 0 ? <p className="secondary">No finished cuts yet.</p> : (
            <div className="pj-picklist">{versions.map((x) => (
              <div className="pj-pick" key={x._id}>
                <span className="txt"><b>{x.title} · v{x.latest!.number}</b><span>The file Download saves (the render, or its largest MP4 copy)</span></span>
                <Button size="sm" onClick={() => void addOne({ kind: "version", versionId: x.latest!.versionId }, `${x.title} v${x.latest!.number}`)}>Add</Button>
              </div>
            ))}</div>
          )}
        </section>
        <div className="dfoot"><Button variant="primary" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}

// ---------- sub-pages ----------
function Delivery({ page, show, onAddFiles }: { page: Page; show: (m: string) => void; onAddFiles: () => void }) {
  const { perms } = usePerms();
  const setDelivery = useMutation(api.projects.setDelivery);
  const remove = useMutation(api.projects.removeDeliveryFile);
  const link = useAction(api.projects.deliveryLink);
  const [confirm, confirmDialog] = useConfirm();
  const [days, setDays] = useState<string | null>(null);
  const client = page.client?.name ?? "the client";
  const d = page.delivery;
  const until = d.expiresAt ? new Date(d.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;
  const unlock = async () => {
    if (!(await confirm({ title: `Unlock the final files for ${client}?`, body: `They can download them for ${plural(d.linkDays, "day", "days")}${page.client ? ", and get a \"Final files ready\" item in their Inbox" : ""}. Once Payments is set up, a paid final invoice does this by itself.`, yes: "Unlock", danger: false }))) return;
    try { const r = await setDelivery({ projectId: page._id, unlocked: true }); show(r.posted ? `Unlocked. ${plural(r.posted, "person was", "people were")} told.` : "Unlocked."); } catch (e) { show(errText(e)); }
  };
  return (
    <div className="pj-delivery">
      <section className={`glass wp-notice pj-lock${d.open ? " open" : ""}`}>
        <Icon name={d.open ? "download" : "lock"} size={20} />
        <div className="txt">
          <b>{d.open ? `Open for ${client} until ${until}` : d.unlockedAt ? `The links for ${client} expired on ${until}` : `Locked for ${client}`}</b>
          <span>{d.open ? "They download each file from their project page. Links work until the date above." : "Unlock when you're ready: they get expiring download links to the files below. Once Payments is set up, a paid final invoice unlocks them by itself."}</span>
        </div>
        <span className="acts">
          {d.open ? <Button size="sm" onClick={() => void setDelivery({ projectId: page._id, unlocked: false }).then(() => show("Locked again."))}>Lock again</Button>
            : <Button size="sm" variant="primary" disabled={!d.files.length} onClick={() => void unlock()} title={d.files.length ? undefined : "Add the final files first"}>{d.unlockedAt ? "Unlock again" : "Unlock now"}</Button>}
        </span>
      </section>
      <Card label="Final files" head={<SectionHead label="Final files" count={d.files.length} action={<Button size="sm" onClick={onAddFiles}>Add files</Button>} />}>
        {d.files.length === 0 ? <ListRow className="ilead quiet" lead={{ icon: "video" }} title="No final files yet. Add them from Dropbox or from the project's cuts." />
          : d.files.map((f) => (
            <ListRow key={f._id} lead={{ icon: "video" }} title={f.name} meta={f.note ?? undefined}
              trailing={f.size ? <span className="secondary">{bytes(f.size)}</span> : undefined}
              action={<span className="pj-filebtns">
                <button type="button" className="icon-btn" aria-label={`Download ${f.name}`} title="Download (your copy)" onClick={() => void openFileLink(() => link({ fileId: f._id }), (e) => show(errText(e)), (name) => confirm(copyAsk(name)))}><Icon name="download" size={16} /></button>
                <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => void remove({ fileId: f._id })}><Icon name="close" size={16} /></button>
              </span>} />
          ))}
      </Card>
      <DownloadsCard projectId={page._id} />
      <Card label="Links" head={<SectionHead label="Links" />}>
        <dl className="cp-see pj-links">
          <dt>Link lasts</dt>
          <dd>{days === null ? <>{plural(d.linkDays, "day", "days")} after unlock <button type="button" className="linkbtn" onClick={() => setDays(String(d.linkDays))}>Change<Icon name="edit" size={14} /></button></> : (
            <span className="pj-days"><input className="input sm" type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Days" autoFocus /> days
              <Button size="sm" variant="primary" onClick={() => void setDelivery({ projectId: page._id, linkDays: Number(days) || 7 }).then(() => { setDays(null); show("Saved."); })}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => setDays(null)}>Cancel</Button></span>
          )}</dd>
          <dt>Dropbox files</dt><dd>A fresh Dropbox link on every click (each lasts about 4 hours)</dd>
        </dl>
      </Card>
      {perms.payments && <FootageCard projectId={page._id} show={show} />}
      {confirmDialog}
    </div>
  );
}

function Documents({ page }: { page: Page }) {
  if (!page.documents.length) return <EmptyState icon="document" title={`No documents sent to ${page.client?.name ?? "this client"} yet.`} actions={<ButtonLink to="/sign/new">New document</ButtonLink>} />;
  return (
    <Card label="Documents">
      {page.documents.map((d) => (
        <ListRow key={d._id} to={`/sign/d/${d._id}`} lead={{ icon: "document" }} title={<><span className="secondary">{d.label}</span> {d.title}</>} chevron
          meta={d.completedAt ? `Signed ${new Date(d.completedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : d.sentAt ? `Sent ${new Date(d.sentAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : undefined}
          chip={d.status === "completed" ? <StatusChip tone="success">Signed</StatusChip> : d.status === "voided" ? <StatusChip tone="neutral">Cancelled</StatusChip> : <StatusChip tone="warning">To sign</StatusChip>} />
      ))}
    </Card>
  );
}

// ---------- the page ----------
// D248 step 6 (Dec 14): the project page is one page (ProjectHome.tsx, S9 1236:155501). Its full views are sub-pages
// (?tab=…), each with the project's tab row and a way back.
const SUB_LABEL: Partial<Record<ProjectTab, string>> = { shoots: "Shoots", forms: "Forms", notes: "Notes", meetings: "Meetings", pictures: "Pictures" };
export default function ProjectPage({ projectId, tab }: { projectId: Id<"projects">; tab: ProjectTab }) {
  const page = useQuery(api.projects.page, { projectId });
  const setDone = useMutation(api.projects.setDone); // D248: Mark done / Open again
  const [toast, show] = useToast();
  const [moving, setMoving] = useState<Stage | null>(null);
  const [homeMove, setHomeMove] = useState(false);
  const [dialog, setDialog] = useState<"rounds" | "next" | "dates" | "files" | "share" | null>(null);
  const hasPictures = useHasPictures(); // C-153
  const { perms } = usePerms(); // Phase 5e: a team member's tabs and cards follow their switches
  const pay = useQuery(api.payments.settings, perms.payments ? {} : "skip");
  const payOn = !!pay?.stripe && perms.payments; // Phase 2 Part B: the Invoices tab once Stripe is connected
  const setTab = (k: ProjectTab) => navigate(`/projects/${projectId}${k === "overview" ? "" : `?tab=${k}`}`);
  if (page === undefined) return <><TopBar><a {...linkProps("/projects")}>Projects</a></TopBar><div className="wp-page"><Card label="Loading"><SkeletonRows n={4} /></Card></div></>;
  if (page === null) return <><TopBar><a {...linkProps("/projects")}>Projects</a></TopBar><div className="wp-page"><EmptyState icon="folder" title="This project doesn't exist any more." actions={<ButtonLink to="/projects">All projects</ButtonLink>} /></div></>;
  const base = projectTabsFor(perms, !!pay?.stripe);
  const tabs: { key: ProjectTab; label: string; count?: number }[] = [
    ...base.map((t) => ({ ...t, label: t.key === "overview" ? "Project" : t.label, ...(t.key === "cuts" ? { count: page.videos.length } : t.key === "documents" ? { count: page.documents.length } : {}) })),
  ];
  const at = tabs.findIndex((t) => t.key === "invoices" || t.key === "delivery");
  const extra = [...(perms.shoots ? [{ key: "shoots" as const, label: "Shoots" }] : []), { key: "forms" as const, label: "Forms" }, ...(perms.notes && perms.projects ? [{ key: "notes" as const, label: "Notes" }] : []), ...(perms.meetings && perms.projects ? [{ key: "meetings" as const, label: "Meetings" }] : []), ...(hasPictures && perms.projects ? [{ key: "pictures" as const, label: "Pictures" }] : [])];
  tabs.splice(at < 0 ? tabs.length : at, 0, ...extra);
  const sub = tab !== "overview";
  const here = sub ? (tabs.find((t) => t.key === tab)?.label ?? SUB_LABEL[tab] ?? "") : null;
  return (
    <>
      <TopBar right={<>
        <Button size="sm" variant="ghost" icon="users" onClick={() => setDialog("share")}>Share</Button>
        {page.client && <ButtonLink size="sm" variant="ghost" icon="mail" to={`/sent/new?client=${page.client._id}`}>Post a note</ButtonLink>}
        <Menu align="end" label="Project options" trigger={(p) => <button {...p} className="icon-btn" aria-label="Project options"><Icon name="more" size={20} /></button>}>
          <MenuItem icon={<Icon name="calendar" size={16} />} onSelect={() => setDialog("dates")}>Key dates…</MenuItem>
          <MenuItem icon={<Icon name="stage" size={16} />} onSelect={() => setDialog("rounds")}>Rounds included…</MenuItem>
          <MenuItem icon={<Icon name="flag" size={16} />} onSelect={() => setDialog("next")}>Next step…</MenuItem>
          <MenuItem icon={<Icon name="video" size={16} />} onSelect={() => setTab("cuts")}>Cuts, upload and share</MenuItem>
          {perms.clients && <MenuItem icon={<Icon name="building" size={16} />} onSelect={() => setHomeMove(true)}>{page.client ? "Move to another client…" : "Move to a client…"}</MenuItem>}
          {perms.clients && perms.value && <MenuItem icon={<Icon name="chart" size={16} />} onSelect={() => setTab("ledger")}>Ledger</MenuItem>}
          {perms.projects && <MenuItem icon={<Icon name={page.doneAt ? "repeat" : "check"} size={16} />} onSelect={() => void setDone({ projectId, done: !page.doneAt }).then(() => show(page.doneAt ? "The project is open again." : "Marked done. It's under Done in Projects, and out of the Clients menu."), (e) => show(errLine(e)))}>{page.doneAt ? "Open again" : "Mark done"}</MenuItem>}
        </Menu>
      </>}>
        <a {...linkProps("/projects")}>Projects</a><Sep />
        {sub ? <><a {...linkProps(`/projects/${projectId}`)}>{page.label}</a><Sep /><span className="here">{here}</span></> : <span className="here">{page.label}</span>}
      </TopBar>
      <div className={`wp-page cp pj${sub ? "" : " pjn-page"}`}>
        {!sub && <ProjectHome page={page} show={show} onMove={setMoving} onDialog={setDialog} onHome={perms.clients ? () => setHomeMove(true) : undefined} goTab={setTab} onAddFiles={() => setDialog("files")} payOn={payOn} />}
        {sub && <>
          <a className="wp-setback" {...linkProps(`/projects/${projectId}`)}><Icon name="arrow-left" size={20} />{page.label}</a>
          <header className="pj-head pjn-subhead"><h1 className="wp-h2" title={page.label}>{page.label}</h1></header>
          <div className="ws-tabs cp-tabs"><Tabs label="Project" value={tab} onChange={setTab} items={tabs} /></div>
        </>}
        {tab === "tasks" && perms.projects && <Suspense fallback={null}><ProjectTasks projectId={projectId} show={show} /></Suspense>}
        {tab === "cuts" && <div className="pj-cutsTab"><Projects projectId={projectId} embedded /></div>}
        {tab === "documents" && <Documents page={page} />}
        {tab === "invoices" && payOn && <ProjectInvoices projectId={projectId} clientId={page.client?._id ?? null} />}
        {tab === "shoots" && perms.shoots && <div className="pjn-cards"><ShootsCard projectId={page._id} client={page.client?.name ?? null} label={page.label} /><ShotListCard projectId={page._id} />{perms.production && <CrewCard projectId={page._id} />}</div>}
        {tab === "forms" && <div className="pjn-cards"><RequestsCard projectId={page._id} client={page.client?.name ?? null} label={page.label} /></div>}
        {tab === "pictures" && perms.projects && <PicturesOn kind="project" id={projectId} where={page.label} show={show} />}
        {tab === "notes" && perms.notes && perms.projects && <LinkedNotes at={{ projectId }} where={page.label} show={show} />}
        {tab === "meetings" && perms.meetings && perms.projects && <LinkedMeetings at={{ projectId }} where={page.label} />}
        {tab === "delivery" && <Delivery page={page} show={show} onAddFiles={() => setDialog("files")} />}
        {tab === "ledger" && perms.clients && perms.value && <LedgerTab projectId={projectId} show={show} />}
      </div>
      {homeMove && <MoveProjectDialog projectId={projectId} onClose={() => setHomeMove(false)} show={show} />}
      {moving && <MoveStage page={page} to={moving} post onClose={() => setMoving(null)} show={show} />}
      {dialog === "rounds" && <RoundsDialog page={page} onClose={() => setDialog(null)} show={show} />}
      {dialog === "next" && <NextStepDialog page={page} onClose={() => setDialog(null)} show={show} />}
      {dialog === "dates" && <KeyDatesDialog page={page} onClose={() => setDialog(null)} show={show} />}
      {dialog === "files" && <AddFiles page={page} onClose={() => setDialog(null)} show={show} />}
      {dialog === "share" && <ShareDialog target={{ kind: "project", projectId }} label={page.label} onClose={() => setDialog(null)} show={show} />}
      {toast}
    </>
  );
}
