// The small windows of Messages: a new team channel (CH5), a new message, a project's channel, a lead, adding people to a
// channel, and picking a cut or a delivery to share.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Avatar, Button, DialogHeader, SkeletonRows, TextField } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { Modal } from "../../ui/kit";
import { navigate } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { roleWord, type Person } from "./lib";

/** Runs one save: its button waits, and what went wrong is said in the window. */
function useSave() {
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => { if (busy) return; setBusy(true); setErr(null); try { await f(); } catch (e) { setErr(errText(e)); setBusy(false); } };
  return { busy, err, run };
}
export const Find = ({ q, setQ, what }: { q: string; setQ: (q: string) => void; what: string }) => <label className="ch-find"><Icon name="search" size={16} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${what}`} aria-label={`Search ${what}`} /></label>;
const has = (q: string, ...words: string[]) => words.join(" ").toLowerCase().includes(q.trim().toLowerCase());

function People({ list, picked, onPick }: { list: Person[]; picked: string[]; onPick: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  return <>
    {list.length > 8 && <Find q={q} setQ={setQ} what="people" />}
    <div className="ch-choose" role="group" aria-label="People">{list.filter((p) => has(q, p.name, p.role)).map((p) => {
      const on = picked.includes(p.id);
      return <button key={p.id} type="button" role="checkbox" aria-checked={on} aria-label={p.name} className="ch-person" onClick={() => onPick(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}>
        <Avatar name={p.name} size={40} two /><span className="txt"><b>{p.name}</b><small>{roleWord(p.role)}</small></span><Icon name={on ? "check-circle" : "circle"} size={20} className={on ? "ch-tick on" : "ch-tick"} /></button>;
    })}</div>
  </>;
}

/** New channel (CH5). The owners are always in one, so they aren't on the list; clients never are. */
export function NewTeam({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const d = useQuery(api.channels.people, {});
  const make = useMutation(api.channels.createTeam);
  const [name, setName] = useState(""), [picked, setPicked] = useState<string[]>([]);
  const { busy, err, run } = useSave();
  const list = (d?.people ?? []).filter((p) => p.role !== "Client" && p.role !== "Owner");
  return (
    <Modal onClose={onClose} label="New channel" width={520}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(async () => onMade(await make({ name, people: picked as Id<"memberships">[] }))); }}>
        <DialogHeader title="New channel" body="Team channels are invite-only. Clients never see them." onClose={onClose} />
        <TextField label="Name" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} />
        <div className="ch-group"><span className="wp-field-label">Add people</span>{d === undefined ? <SkeletonRows n={3} /> : list.length ? <People list={list} picked={picked} onPick={setPicked} /> : <p className="ch-quiet">Nobody on your team or crew has a login yet. You can add people later.</p>}</div>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!name.trim()}>Create channel</Button></div>
      </form>
    </Modal>
  );
}

/** Add people: the team and crew for a team channel; the crew booked on it for a project's. */
export function AddPeople({ channelId, kind, onClose }: { channelId: Id<"channels">; kind: string; onClose: () => void }) {
  const d = useQuery(api.channels.people, { channelId });
  const add = useMutation(api.channels.addPeople);
  const [picked, setPicked] = useState<string[]>([]);
  const { busy, err, run } = useSave();
  return (
    <Modal onClose={onClose} label="Add people" width={520}>
      <div className="crm-dialog">
        <DialogHeader title="Add people" body={kind === "project" ? "Crew booked on this project can be added. They see what's written from now on. Your team and the client's people are in already." : "They see everything already written in this channel."} onClose={onClose} />
        {d === undefined ? <SkeletonRows n={3} /> : d.people.length ? <People list={d.people} picked={picked} onPick={setPicked} /> : <p className="ch-quiet">{kind === "project" ? "No crew to add. Someone who has accepted a booking on this project shows up here." : "Everyone who can be added is in this channel."}</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!picked.length} onClick={() => void run(async () => { await add({ channelId, people: picked as Id<"memberships">[] }); onClose(); })}>{picked.length > 1 ? `Add ${picked.length} people` : "Add"}</Button></div>
      </div>
    </Modal>
  );
}

type Choice = { key: string; name: string; small?: string; icon?: IconName; go: () => Promise<unknown> | void };
/** One list to pick from; picking does it. */
function Pick({ title, body, what, none, list, onClose }: { title: string; body: string; what: string; none: string; list: Choice[] | undefined; onClose: () => void }) {
  const [q, setQ] = useState("");
  const { busy, err, run } = useSave();
  const found = (list ?? []).filter((x) => has(q, x.name, x.small ?? ""));
  return (
    <Modal onClose={onClose} label={title} width={520}>
      <div className="crm-dialog">
        <DialogHeader title={title} body={body} onClose={onClose} />
        {list === undefined ? <SkeletonRows n={4} /> : list.length === 0 ? <p className="ch-quiet">{none}</p> : <>
          {list.length > 8 && <Find q={q} setQ={setQ} what={what} />}
          <div className="ch-choose">{found.map((x) => <button key={x.key} type="button" className="ch-person" disabled={busy} onClick={() => void run(async () => { await x.go(); })}>
            {x.icon ? <span className="ch-av" aria-hidden><Icon name={x.icon} size={20} /></span> : <Avatar name={x.name} size={40} two />}<span className="txt"><b>{x.name}</b>{x.small && <small>{x.small}</small>}</span></button>)}
          {!found.length && <p className="ch-quiet">Nothing found for “{q.trim()}”.</p>}</div>
        </>}
        {err && <p className="error" role="alert">{err}</p>}
      </div>
    </Modal>
  );
}
type Start = { businessId?: Id<"businesses">; onClose: () => void; onMade: (id: string) => void };
/** `crew`: a vendor, who writes only to the team, so nothing is said about clients. */
export function NewDirect({ businessId, crew, onClose, onMade }: Start & { crew: boolean }) {
  const d = useQuery(api.channels.people, businessId ? { businessId } : {});
  const open = useMutation(api.channels.openDirect);
  return <Pick title="New message" body={`Only the two of you see it.${crew ? "" : " A message to a client is also seen by whoever on your team looks after clients."}`} what="people" none="Nobody to write to yet." onClose={onClose}
    list={d?.people.map((p) => ({ key: p.id, name: p.name, small: roleWord(p.role), go: async () => onMade(await open({ person: p.id, ...(businessId ? { businessId } : {}) })) }))} />;
}
/** A project whose channel nobody has opened yet. */
export function NewProjectChannel({ have, onClose, onMade }: Start & { have: string[] }) {
  const d = useQuery(api.channels.people, {});
  const open = useMutation(api.channels.openProject);
  return <Pick title="Project channel" body="One for each project. Everyone who can open the project here is in it, the client's people too." what="projects" none="Every open project has its channel." onClose={onClose}
    list={d?.projects.filter((p) => !have.includes(p._id)).map((p) => ({ key: p._id, name: p.name, icon: "folder", go: async () => onMade(await open({ projectId: p._id })) }))} />;
}
export function NewLead({ onClose }: { onClose: () => void }) {
  const o = useQuery(api.messages.startOptions, {});
  const start = useMutation(api.messages.start);
  return <Pick title="Write to a lead" body="They read it and reply from a link in their email. No login needed." what="leads" none="No open leads with an email address." onClose={onClose}
    list={o?.leads.map((x) => ({ key: x._id, name: x.title, small: x.sub, go: async () => { const id = await start({ dealId: x._id }); onClose(); navigate(`/messages?thread=${id}`); } }))} />;
}

/** Link from Review or Delivery: this project's cuts and its delivery, or, between the team, any cut. */
export function PickLink({ projectId, canReview, canDeliver, onClose, onPick }: { projectId: string | null; canReview: boolean; canDeliver: boolean; onClose: () => void; onPick: (l: { label: string; path: string }) => void }) {
  const lib = useQuery(api.library.overview, canReview ? {} : "skip");
  const cuts = (lib?.videos ?? []).filter((x) => !projectId || x.projectId === projectId);
  const list: Choice[] = [
    ...(projectId && canDeliver ? [{ key: "delivery", name: "Delivery", small: "This project's finished files", icon: "package" as const, go: () => onPick({ label: "Delivery", path: `/delivery/${projectId}` }) }] : []),
    ...cuts.map((x) => ({ key: x._id, name: x.title, small: "Review", icon: "review" as const, go: () => onPick({ label: x.title, path: `/v/${x._id}` }) })),
  ];
  return <Pick title="Link from Review or Delivery" body="It opens for people who can already see it. A link doesn't share it with anyone new." what="cuts" none="Nothing to link yet." onClose={onClose} list={canReview && lib === undefined ? undefined : list} />;
}

export function RenameChannel({ channelId, name: was, onClose }: { channelId: Id<"channels">; name: string; onClose: () => void }) {
  const update = useMutation(api.channels.update);
  const [name, setName] = useState(was);
  const { busy, err, run } = useSave();
  return (
    <Modal onClose={onClose} label="Rename channel" width={420}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(async () => { await update({ channelId, name }); onClose(); }); }}>
        <DialogHeader title="Rename channel" onClose={onClose} />
        <TextField label="Name" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!name.trim() || name.trim() === was}>Save</Button></div>
      </form>
    </Modal>
  );
}

/** What a channel is for, in the words of whoever runs it (C-182). Everyone in it sees it. */
export function Describe({ channelId, about: was, onClose }: { channelId: Id<"channels">; about: string; onClose: () => void }) {
  const save = useMutation(api.channelTools.describe);
  const [about, setAbout] = useState(was);
  const { busy, err, run } = useSave();
  return (
    <Modal onClose={onClose} label="Description" width={420}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void run(async () => { await save({ channelId, about }); onClose(); }); }}>
        <DialogHeader title="Description" body="Everyone in the channel sees it." onClose={onClose} />
        <textarea className="input ch-about" rows={4} maxLength={500} autoFocus value={about} aria-label="Description" placeholder="What this channel is for" onChange={(e) => setAbout(e.target.value)} />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={about.trim() === was.trim()}>Save</Button></div>
      </form>
    </Modal>
  );
}
