// Marketing › Flow (D242; Heston, Dec 22): a list of steps to use every time (script, shoot, edit, caption). Starting one
// makes a task for each step, due before the day it should go up, and a post in the Planner to finish with.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { addDays, local } from "../../../../convex/lib/gcal";
import { STATUS_NAMES } from "../../../../convex/lib/posts";
import { linkProps, navigate } from "../../../lib/router";
import { changedAt } from "../../../lib/noteList";
import { usePerms } from "../../../lib/teamAccess";
import { useAutosave } from "../../../lib/useAutosave";
import { Menu, MenuItem, Modal, useConfirm, useToast } from "../../../ui/kit";
import { Button, ButtonLink, Card, Checkbox, DialogHeader, EmptyState, PageHeader, SkeletonRows, StatusChip, TextField } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import type { MarketingPageProps } from "../live";
import { Crumbs, HomePick, HomeTag, Part, Said, SaveTrouble, TitleBox, Unsaved, plural, type Home, type Show } from "../shared/parts";
import { STARTERS, dayText, newStep, type Step } from "./steps";

type Full = NonNullable<FunctionReturnType<typeof api.mktFlow.get>>;
type Run = NonNullable<FunctionReturnType<typeof api.mktFlow.run>>;
type List = FunctionReturnType<typeof api.mktFlow.list>;
type RunRow = List["runs"][number];
const PAGE = "/marketing/flow", NEEDS = "Starting a flow makes tasks, so it needs the Projects switch too. The owner can turn it on in Settings › Team.";

export default function Flow({ id, params }: MarketingPageProps) {
  const [toast, show] = useToast();
  return <>{id ? <Open key={id} id={id} show={show} /> : <Home_ ideaId={params.get("idea")} show={show} />}{toast}</>;
}

function Home_({ ideaId, show }: { ideaId: string | null; show: Show }) {
  const [shown, setShown] = useState(20), live = useQuery(api.mktFlow.list, { show: shown }), last = useRef(live);
  useEffect(() => { if (live) last.current = live; }, [live]);
  const got = live ?? last.current; // the ones already here stay while more load
  const create = useMutation(api.mktFlow.create), { perms } = usePerms();
  const [busy, setBusy] = useState(false), [start, setStart] = useState<{ flowId?: string } | null>(null);
  const make = async (s?: (typeof STARTERS)[number]) => { if (busy) return; setBusy(true); try { navigate(`${PAGE}/${await create({ name: s?.name ?? "", ...(s ? { steps: s.steps } : {}) })}`); } catch (e) { show(errLine(e)); setBusy(false); } };
  const open = start || (ideaId && got) ? { flowId: start?.flowId } : null;
  const close = () => { setStart(null); if (ideaId) navigate(PAGE); };
  const running = got?.runs.filter((r) => r.done < r.of || r.post && r.post.status !== "posted") ?? [], finished = got?.runs.filter((r) => !running.includes(r)) ?? [];
  const begin = (flowId?: string) => (perms.projects ? setStart({ flowId }) : show(NEEDS));
  return (
    <>
      <Crumbs page="Flow" to={PAGE} />
      <div className="wp-page mk-page">
        <PageHeader eyebrow="Marketing" title="Flow" sub="The steps of making something, from an idea to a post." actions={<><NewFlow busy={busy} onPick={(s) => void make(s)} />{!!got?.flows.length && <Button variant="primary" icon="plus" onClick={() => begin()}>Start one</Button>}</>} />
        {got === undefined ? <Card label="Loading"><SkeletonRows n={4} /></Card> : (
          <>
            {got.runs.length > 0 && <Part title="In progress" note={running.length ? undefined : "Nothing right now."}><Runs rows={running} /></Part>}
            <Part title="Your flows" note={got.flows.length ? "Start the same steps as often as you like." : undefined}>
              {got.flows.length ? <div className="mk-grid">{got.flows.map((f) => (
                <div key={f._id} className="mk-card"><span className="in"><span className="top"><b><a {...linkProps(`${PAGE}/${f._id}`)}>{f.name}</a></b><Unsaved id={f._id} /></span><p>{f.steps.join(", ") || "No steps yet"}</p>
                  <span className="foot"><span>{plural(f.steps.length, "step")}</span><span className="sp" />{f.steps.length > 0 && <Button size="sm" onClick={() => begin(f._id)}>Start</Button>}</span></span></div>
              ))}</div> : (
                <div className="wp-tablecard glass"><EmptyState icon="layers" title="No flows yet." body="Pick one to begin with and change its steps to how you work." actions={<>{STARTERS.map((s) => <Button key={s.name} loading={busy} onClick={() => void make(s)}>{s.name}</Button>)}</>} /></div>
              )}
            </Part>
            {finished.length > 0 && <Part title="Finished"><Runs rows={finished} /></Part>}
            {got.more && (shown < 60 ? <div><Button size="sm" loading={live === undefined} onClick={() => setShown(shown + 20)}>Show older ones</Button></div> : <p className="mk-none">Older ones aren't listed. Take finished ones off to see them.</p>)}
          </>
        )}
      </div>
      {open && got && (perms.projects ? <StartDialog flows={got.flows} flowId={open.flowId} ideaId={ideaId} onClose={close} show={show} /> : <Modal onClose={close} label="Start a flow" width={440}><div className="mk-dlg"><DialogHeader eyebrow="Flow" title="Start a flow" body={NEEDS} onClose={close} /></div></Modal>)}
    </>
  );
}
function NewFlow({ busy, onPick }: { busy: boolean; onPick: (s?: (typeof STARTERS)[number]) => void }) {
  return <Menu label="New flow" align="end" trigger={(p) => <Button {...p} loading={busy} icon="layers">New flow</Button>}><MenuItem onSelect={() => onPick()}>Empty</MenuItem><hr className="sep" />{STARTERS.map((s) => <MenuItem key={s.name} onSelect={() => onPick(s)}>{s.name}</MenuItem>)}</Menu>;
}
const Runs = ({ rows }: { rows: RunRow[] }) => (
  <div className="mk-rows">{rows.map((r) => (
    <a key={r._id} className="mk-row plain" {...linkProps(`${PAGE}/${r._id}`)}>
      <span style={{ minWidth: 0 }}><b>{r.title}</b><p>{r.next ? `Next: ${r.next}` : r.post ? r.post.status === "posted" ? "Posted" : "Ready to finish in the Planner" : r.of ? "Every step is done" : "Its tasks were deleted"}</p>
        <span className="foot"><span>{r.flowName}</span><HomeTag home={r.home} />{r.post?.day && <span>Goes up {dayText(r.post.day)}</span>}</span></span>
      <span className="end"><Progress done={r.done} of={r.of} /></span>
    </a>
  ))}</div>
);
const Progress = ({ done, of }: { done: number; of: number }) => <span className="mk-prog" role="img" aria-label={`${done} of ${of} done`}><i><u style={{ width: `${of ? (done / of) * 100 : 0}%` }} /></i>{done}/{of}</span>;

// ---------- starting one ----------

function StartDialog({ flows, flowId, ideaId, onClose, show }: { flows: List["flows"]; flowId?: string; ideaId: string | null; onClose: () => void; show: Show }) {
  const start = useMutation(api.mktFlow.start), create = useMutation(api.mktFlow.create);
  const idea = useQuery(api.mktIdeas.get, ideaId ? { ideaId } : "skip"), people = useQuery(api.work.people, {});
  // With no flow of your own yet, the ready-made ones are offered, and the one you pick is kept as yours.
  const options = flows.length ? flows.filter((f) => f.steps.length).map((f) => ({ id: f._id as string, name: f.name })) : STARTERS.map((s) => ({ id: s.name, name: s.name }));
  const [pick, setPick] = useState(flowId ?? options[0]?.id ?? ""), [title, setTitle] = useState<string | null>(null), [day, setDay] = useState(""), [to, setTo] = useState(""), [home, setHome] = useState<Home | undefined>(undefined);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(""), [made, setMade] = useState<Record<string, string>>({});
  const starter = STARTERS.find((s) => s.name === pick), kept = useQuery(api.mktFlow.get, starter || !pick ? "skip" : { flowId: pick });
  const steps: Step[] = starter?.steps ?? kept?.steps ?? [], today = local(Date.now()).date;
  const name = title ?? idea?.name ?? "", at = home === undefined ? idea?.home ?? null : home, ready = !!pick && !!name.trim() && !(ideaId && idea === undefined);
  const go = async () => {
    if (!ready || busy) return;
    setBusy(true); setErr("");
    try {
      let id = made[pick] ?? pick;
      if (starter && !made[pick]) { id = await create({ name: starter.name, steps: starter.steps }); setMade((m) => ({ ...m, [pick]: id })); }
      const run = await start({ flowId: id, title: name, ...(idea ? { ideaId: idea._id } : {}), ...(at ? { home: { type: at.type, id: at.id } } : {}), ...(day ? { day } : {}), ...(to ? { assignee: to } : {}) });
      show("Started."); navigate(`${PAGE}/${run}`);
    } catch (e) { setErr(errLine(e)); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Start a flow" width={520}>
      <form className="mk-dlg" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <DialogHeader eyebrow="Flow" title="Start a flow" body="Makes a task for each step, and a post in your Planner to finish with." onClose={onClose} />
        {ideaId && idea === null && <p className="error" role="alert">That idea isn't here any more. You can still start from nothing.</p>}
        <TextField label="What you're making" value={name} maxLength={120} autoFocus={window.innerWidth > 899 && !ideaId} placeholder="Rooftop at dusk, one long take" onChange={(e) => setTitle(e.target.value)} />
        <div className="mk-two">
          <label className="wp-field"><span className="wp-field-label">Flow</span><select className="input" value={pick} onChange={(e) => setPick(e.target.value)}>{options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
          <TextField label="Goes up on (optional)" type="date" min={today} value={day} onChange={(e) => setDay(e.target.value)} />
          <label className="wp-field"><span className="wp-field-label">Give the tasks to</span><select className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Nobody yet</option>{people?.team.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}</select></label>
          <div className="wp-field"><span className="wp-field-label">For</span><HomePick home={at} onPick={setHome} /></div>
        </div>
        {steps.length > 0 && <ol className="mk-plan">{steps.map((s) => { const due = day && s.days !== undefined ? addDays(day, -s.days) : null; return <li key={s.id}><span>{s.title}</span><em>{due ? `due ${dayText(due < today ? today : due)}` : ""}</em></li>; })}<li><span>Finish the post in the Planner</span><em>{day ? dayText(day) : ""}</em></li></ol>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!ready}>{steps.length ? `Start with ${plural(steps.length, "task")}` : "Start"}</Button></div>
      </form>
    </Modal>
  );
}

// ---------- one of them: the steps, or something in progress ----------

function Open({ id, show }: { id: string; show: Show }) {
  const flow = useQuery(api.mktFlow.get, { flowId: id }), run = useQuery(api.mktFlow.run, { runId: id });
  if (flow) return <Steps f={flow} show={show} />;
  if (run) return <OpenRun r={run} show={show} />;
  return <><Crumbs page="Flow" to={PAGE} here="" /><div className="wp-page mk-page">{flow === undefined || run === undefined ? <SkeletonRows n={6} /> : <EmptyState icon="layers" title="This isn't here." body="It may have been deleted." actions={<Button onClick={() => navigate(PAGE)}>All flows</Button>} />}</div></>;
}

function OpenRun({ r, show }: { r: Run; show: Show }) {
  const done = useMutation(api.work.done), again = useMutation(api.mktFlow.makePost), remove = useMutation(api.mktFlow.removeRun);
  const [ask, confirmNode] = useConfirm();
  const say = (e: unknown) => show(errLine(e));
  const all = r.of > 0 && r.done === r.of;
  const del = async () => { if (await ask({ title: `Take ${r.title} off this page?`, body: "Its tasks and its post stay where they are.", yes: "Take it off" })) try { await remove({ runId: r._id }); show("Taken off."); navigate(PAGE); } catch (e) { say(e); } };
  return (
    <>
      <Crumbs page="Flow" to={PAGE} here={r.title} />
      <div className="wp-page mk-page reading"><section className="mk-open" style={{ maxWidth: 760 }} aria-label={r.title}>
        <a className="wp-setback nt-back" {...linkProps(PAGE)}><Icon name="arrow-left" size={20} />Flow</a>
        <header className="nt-head"><span className="nt-said">{r.flowName}, started {changedAt(r.createdAt)}</span><span className="sp" /><Progress done={r.done} of={r.of} />
          <Menu label="More" align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label="More"><Icon name="more" size={16} /></button>}>
            {r.flowId && <MenuItem icon={<Icon name="layers" size={16} />} onSelect={() => navigate(`${PAGE}/${r.flowId}`)}>Open the flow</MenuItem>}
            <MenuItem icon={<Icon name="close" size={16} />} onSelect={() => void del()}>Take it off this page</MenuItem>
          </Menu></header>
        <h1 className="mk-h1">{r.title}</h1>
        <div className="mk-line"><HomeTag home={r.home} />{r.idea && <a className="mk-tag" {...linkProps(`/marketing/ideas/${r.idea._id}`)}><Icon name="star" size={14} /><span>From the idea {r.idea.name}</span></a>}</div>
        <Part title="Steps" note={r.steps.some((s) => s.taskId) ? "Each one is a task, in Tasks too." : undefined}>
          <ul className="mk-steps">{r.steps.map((s) => (
            <li key={s.id} className={s.done ? "done" : undefined}>
              {s.taskId ? <Checkbox checked={s.done} label={<span className="nm">{s.title}</span>} onChange={(on) => void done({ taskId: s.taskId!, done: on }).catch(say)} /> : <span className="nm"><Icon name={s.done ? "check" : "minus"} size={16} />{s.title}</span>}
              <span className="by">{s.gone ? "Task deleted" : [s.who, s.due && !s.done ? `due ${dayText(s.due)}` : null, s.doing ? "Started" : null].filter(Boolean).join(" · ")}</span>
              {s.taskId && <a className="nt-tool" {...linkProps(`/work/all?task=${s.taskId}`)} aria-label={`Open the task ${s.title}`} title="Open the task"><Icon name="arrow-up-right" size={14} /></a>}
            </li>
          ))}</ul>
        </Part>
        <Part title="The post" note={all && r.post && r.post.status !== "posted" ? "Every step is done. Add the video and caption, and it's ready to go." : undefined}>
          {r.post ? <div className="mk-brand"><b>{r.post.title || "Untitled post"}</b><StatusChip tone={r.post.status === "posted" ? "success" : "neutral"}>{STATUS_NAMES[r.post.status]}</StatusChip>{r.post.day && <span className="secondary">{dayText(r.post.day)}</span>}<span className="sp" /><ButtonLink to={`/marketing/planner/${r.post._id}`} variant={all && r.post.status !== "posted" ? "primary" : "secondary"} size="sm">Open in the Planner</ButtonLink></div>
            : <div className="mk-brand"><span className="secondary">The post was deleted in the Planner.</span><span className="sp" /><Button size="sm" onClick={() => void again({ runId: r._id }).then(() => show("It's in the Planner again."), say)}>Make it again</Button></div>}
        </Part>
      </section></div>
      {confirmNode}
    </>
  );
}

type Words = { name: string; steps: Step[] };
function Steps({ f, show }: { f: Full; show: Show }) {
  const save = useMutation(api.mktFlow.save), create = useMutation(api.mktFlow.create), remove = useMutation(api.mktFlow.remove), { perms } = usePerms();
  const [ask, confirmNode] = useConfirm();
  const [starting, setStarting] = useState(false), [focus, setFocus] = useState<string | null>(null);
  const s = useAutosave<Words>({
    id: f._id, value: { name: f.name, steps: f.steps }, rev: f.rev, save: (v, rev) => save({ flowId: f._id, rev, ...v }),
    asNew: (v) => create({ name: `${v.name.slice(0, 100) || "Flow"} (my version)`, steps: v.steps }), called: (v) => v.name, say: show,
  });
  const v = s.value, put = (id: string, p: Partial<Step>) => s.set({ steps: v.steps.map((x) => (x.id === id ? { ...x, ...p } : x)) });
  const add = (after?: number) => { if (v.steps.length >= 30) { show("A flow holds up to 30 steps."); return; } const n = newStep(), at = after === undefined ? v.steps.length : after + 1; s.set({ steps: [...v.steps.slice(0, at), n, ...v.steps.slice(at)] }); setFocus(n.id); };
  const move = (i: number, by: number) => { const next = [...v.steps], [x] = next.splice(i, 1); next.splice(i + by, 0, x!); s.set({ steps: next }); };
  const del = async () => { if (!(await ask({ title: `Delete ${v.name || "this flow"}?`, body: "Anything already started from it keeps its tasks and its post.", yes: "Delete", danger: true }))) return; const back = s.drop(); try { await remove({ flowId: f._id }); show("Deleted."); navigate(PAGE); } catch (e) { back(); show(errLine(e)); } };
  useEffect(() => { if (focus) document.getElementById(`step-${focus}`)?.focus(); }, [focus]);
  const named = v.steps.filter((x) => x.title.trim());
  return (
    <>
      <Crumbs page="Flow" to={PAGE} here={v.name || "Untitled"} />
      <div className="wp-page mk-page reading"><section className="mk-open" style={{ maxWidth: 760 }} aria-label={v.name || "Flow"}>
        <a className="wp-setback nt-back" {...linkProps(PAGE)}><Icon name="arrow-left" size={20} />Flow</a>
        <header className="nt-head"><Said state={s.state} at={f.updatedAt} /><span className="sp" />
          <Button size="sm" variant="primary" disabled={!named.length || s.state !== "saved"} onClick={() => (perms.projects ? setStarting(true) : show(NEEDS))}>Start it</Button>
          <Menu label="Flow options" align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label="Flow options"><Icon name="more" size={16} /></button>}>
            <MenuItem icon={<Icon name="copy" size={16} />} onSelect={() => void create({ name: `${v.name.slice(0, 110)} copy`, steps: v.steps }).then((id) => { show("Copied."); navigate(`${PAGE}/${id}`); }, (e) => show(errLine(e)))}>Copy</MenuItem>
            <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void del()}>Delete</MenuItem>
          </Menu></header>
        <SaveTrouble s={s} ask={ask} what="flow" />
        <TitleBox value={v.name} onChange={(name) => s.set({ name })} label="Name" placeholder="Name this flow" autoFocus={!f.steps.length && window.innerWidth > 899} />
        <Part title="Steps" note="Each becomes a task when you start it. Days count back from the day it goes up.">
          <ol className="mk-edit">{v.steps.map((x, i) => (
            <li key={x.id}>
              <span className="n">{i + 1}</span>
              <span className="wd"><input id={`step-${x.id}`} className="nm" value={x.title} maxLength={200} placeholder="What needs doing" aria-label={`Step ${i + 1}`} onChange={(e) => put(x.id, { title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(i); } }} />
                <textarea rows={1} value={x.note ?? ""} maxLength={2000} placeholder="Note for the task (optional)" aria-label={`Note for step ${i + 1}`} ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }} onChange={(e) => put(x.id, { note: e.target.value })} /></span>
              <label className="dy"><input type="number" inputMode="numeric" min={0} max={365} value={x.days ?? ""} aria-label={`Days before for step ${i + 1}`} onChange={(e) => put(x.id, { days: e.target.value === "" ? undefined : Math.min(365, Math.max(0, Math.round(Number(e.target.value)) || 0)) })} /><span>days before</span></label>
              <Menu label={`Step ${i + 1}`} align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label={`Options for step ${i + 1}`}><Icon name="more" size={16} /></button>}>
                <MenuItem icon={<Icon name="arrow-up" size={16} />} disabled={i === 0} onSelect={() => move(i, -1)}>Move up</MenuItem>
                <MenuItem icon={<Icon name="arrow-down" size={16} />} disabled={i === v.steps.length - 1} onSelect={() => move(i, 1)}>Move down</MenuItem>
                <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => s.set({ steps: v.steps.filter((y) => y.id !== x.id) })}>Remove</MenuItem>
              </Menu>
            </li>
          ))}<li className="end"><span className="n"><Icon name="note" size={14} /></span><span className="wd"><b>Finish the post in the Planner</b></span></li></ol>
          <span><Button size="sm" icon="plus" onClick={() => add()}>Add a step</Button></span>
        </Part>
      </section></div>
      {starting && <StartDialog flows={[{ _id: f._id, name: v.name || "Untitled flow", steps: named.map((x) => x.title), updatedAt: f.updatedAt }]} flowId={f._id} ideaId={null} onClose={() => setStarting(false)} show={show} />}
      {confirmNode}
    </>
  );
}
