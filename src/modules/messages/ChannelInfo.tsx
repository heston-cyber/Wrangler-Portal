// Channel info (Figma CH6 and CH11): mute, the files shared in it, who is in it, and what whoever runs it can change.
// Beside the conversation when there's room, in its place when there isn't. Dec 23 (C-182): its members, what's pinned to
// its top and a search of what was said each have their own page here, opened from the quick settings.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Avatar, Button, SkeletonRows, TextField, Toggle } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { Menu, MenuItem, useConfirm, useToast } from "../../ui/kit";
import { linkProps, navigate } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { AddPeople, Describe, Find, RenameChannel } from "./StartChannel";
import { Back, ChannelIcon, channelAt, channelLine, useFresh, useKept } from "./Conversation";
import { FileMark } from "./media";
import { pinIcon, pinLabel, pinLink } from "./Top";
import { channelTitle, dayWord, firstName, hm, mb, openPath, roleWord, unstyled, type Side } from "./lib";

type Info = NonNullable<FunctionReturnType<typeof api.channels.info>>;
type Member = Info["people"][number];
export const PANELS = { info: "Channel info", members: "Members", files: "Files", pins: "Pinned", search: "Search" } as const;
export type Panel = keyof typeof PANELS;

export function ChannelInfo({ info, side, businessId, panel, at }: { info: Info | undefined; side: Side; businessId?: Id<"businesses">; panel: Panel; at: number | null }) {
  if (!info) return <aside className="ch-info" aria-label="Channel info"><Back>Messages</Back><SkeletonRows n={4} /></aside>;
  const title = channelTitle(info, side === "owner"), here = at ? `&at=${at}` : ""; // back to the same place in it
  const main = panel === "info";
  return (
    <aside className="ch-info" aria-label={panel === "files" ? "Files in this channel" : PANELS[panel]}>
      <Back to={channelAt(info._id, here)}>{title}</Back>
      <header className="ch-top">
        <ChannelIcon kind={info.kind} name={title} />
        <span className="txt"><h2>{main ? title : PANELS[panel]}</h2><small>{main ? channelLine(info, info.archived, info.people.length) : title}</small></span>
        <a className="icon-btn touch bare ch-close" aria-label="Close" title="Close" {...linkProps(channelAt(info._id, here))}><Icon name="close" size={20} /></a>
      </header>
      {panel === "files" ? <Files channelId={info._id} side={side} projectId={info.projectId} /> : panel === "pins" ? <Pins channelId={info._id} /> : panel === "search" ? <Search channelId={info._id} />
        : <Main info={info} side={side} businessId={businessId} here={here} membersOnly={panel === "members"} />}
    </aside>
  );
}

function Main({ info, side, businessId, here, membersOnly }: { info: Info; side: Side; businessId?: Id<"businesses">; here: string; membersOnly: boolean }) {
  const top = useQuery(api.channelTools.top, membersOnly ? "skip" : { channelId: info._id });
  const setAlerts = useMutation(api.channels.setAlerts), update = useMutation(api.channels.update), leave = useMutation(api.channels.leave);
  const removePerson = useMutation(api.channels.removePerson), openDirect = useMutation(api.channels.openDirect);
  const reach = useQuery(api.channels.people, side === "client" ? "skip" : businessId ? { businessId } : {});
  const [ask, dialog] = useConfirm();
  const [toast, show] = useToast();
  const [open, setOpen] = useState<"add" | "rename" | "about" | null>(null);
  const run = async (f: () => Promise<unknown>, said?: string) => { try { await f(); if (said) show(said); } catch (e) { show(errText(e)); } };
  const channelId = info._id, projectId = info.projectId, what = info.kind === "project" ? "project channel" : "channel";
  // Only people who were added can be taken out: a project's team and client are in it because they're on the project.
  const removable = (p: Member) => !p.me && (info.kind === "team" ? info.canEdit && p.role !== "Owner" : info.canAdd && p.role === "Crew");
  const option = (icon: IconName, label: string, onClick: () => void, end?: React.ReactNode) => <button type="button" className="ch-opt" onClick={onClick}><Icon name={icon} size={20} /><span>{label}</span>{end}</button>;
  return <>
    {membersOnly ? <div className="ch-opts">{info.canAdd && !info.archived && option("user-plus", "Add people", () => setOpen("add"), <Icon name="chevron-right" size={16} />)}</div> : <div className="ch-opts">
      {top?.about && <p className="ch-aboutline">{top.about}</p>}
      <label className="ch-opt"><Icon name="volume-off" size={20} /><span>Mute channel</span><Toggle label="Mute channel" checked={info.alerts === "none"} onChange={(on) => void run(() => setAlerts({ channelId, alerts: on ? "none" : "usual" }))} /></label>
      {top?.canDescribe && option("edit", top.about ? "Edit description" : "Add description", () => setOpen("about"))}
      {option("search", "Search messages", () => navigate(channelAt(channelId, `${here}&panel=search`)))}
      {top && (top.pins.length > 0 || top.canPin) && option("pin", "Pinned", () => navigate(channelAt(channelId, `${here}&panel=pins`)), <small>{top.pins.length}</small>)}
      {option("folder", "Files", () => navigate(channelAt(channelId, `${here}&panel=files`)), <small>{info.files}</small>)}
      {info.canAdd && !info.archived && option("user-plus", "Add people", () => setOpen("add"), <Icon name="chevron-right" size={16} />)}
      {projectId && side !== "vendor" && <a className="ch-opt" {...linkProps(`/projects/${projectId}`)}><Icon name="arrow-up-right" size={20} /><span>Open project</span></a>}
      {info.canEdit && option("edit", "Rename channel", () => setOpen("rename"))}
      {info.canEdit && option("archive", info.archived ? "Bring back channel" : "Archive channel", () => void (async () => {
        if (info.archived || await ask({ title: "Archive this channel?", body: "Everyone in it can still read it and download its files. Nobody can write in it until you bring it back.", yes: "Archive", danger: false })) await run(() => update({ channelId, archived: !info.archived }));
      })())}
      {info.canLeave && option("sign-out", "Leave channel", () => void (async () => {
        if (await ask({ title: `Leave this ${what}?`, body: "You won't see it any more. Someone who runs it can add you again.", yes: "Leave" })) await run(async () => { await leave({ channelId }); navigate("/messages"); });
      })())}
    </div>}
    {!membersOnly && <h3 className="ch-label">Members</h3>}
    <ul className="ch-members">{info.people.map((p) => {
      const write = !p.me && !!reach?.people.some((x) => x.id === p.id), out = removable(p);
      return <li key={p.id}><Avatar name={p.name} size={40} two /><span className="txt"><b>{p.name}</b><small>{p.me ? `${p.role} · you` : roleWord(p.role)}</small></span>
        {(write || out) && <Menu label={`${p.name}`} align="end" trigger={(t) => <button {...t} type="button" className="icon-btn touch bare" aria-label={`More for ${p.name}`}><Icon name="more" size={20} /></button>}>
          {write && <MenuItem icon={<Icon name="mail" size={16} />} onSelect={() => void run(async () => navigate(channelAt(await openDirect({ person: p.id, ...(businessId ? { businessId } : {}) }))))}>Message {firstName(p.name)}</MenuItem>}
          {out && <MenuItem icon={<Icon name="user-x" size={16} />} danger onSelect={() => void (async () => { if (await ask({ title: `Remove ${p.name}?`, body: `They won't be able to open this ${what} or its files any more.`, yes: "Remove" })) await run(() => removePerson({ channelId, person: p.id }), `${p.name} was removed.`); })()}>Remove from channel</MenuItem>}
        </Menu>}
      </li>;
    })}</ul>
    {open === "add" && <AddPeople channelId={channelId} kind={info.kind} onClose={() => setOpen(null)} />}
    {open === "about" && <Describe channelId={channelId} about={top?.about ?? ""} onClose={() => setOpen(null)} />}
    {open === "rename" && <RenameChannel channelId={channelId} name={info.title} onClose={() => setOpen(null)} />}
    {dialog}{toast}
  </>;
}

function Files({ channelId, side, projectId }: { channelId: string; side: Side; projectId: string | null }) {
  const list = useKept(useQuery(api.channels.files, { channelId, fresh: useFresh() }), channelId);
  if (list === undefined) return <SkeletonRows n={4} label="Loading files" />;
  if (!list?.length) return <p className="ch-quiet">Files and links shared in this channel show up here.</p>;
  return <ul className="ch-files">{list.flatMap((m) => {
    const from = `${firstName(m.name)} · ${dayWord(m.at)}, ${hm(m.at)}`, to = m.link && openPath(m.link.path, side, projectId);
    const where = <a className="ch-where" {...linkProps(channelAt(channelId, `&at=${m.seq}`))}>Show message</a>;
    return [
      ...m.files.map((f, i) => <li key={`${m.seq}.${i}`}><FileMark name={f.name} /><span className="txt"><a href={f.url ?? undefined} target="_blank" rel="noopener noreferrer" download={f.name}>{f.name}</a><small>{mb(f.size)} · {from}</small>{where}</span></li>),
      ...(m.link ? [<li key={`${m.seq}.l`}><Icon name="link" size={20} /><span className="txt">{to ? <a {...linkProps(to)}>{m.link.label}</a> : <b>{m.link.label}</b>}<small>{from}</small>{where}</span></li>] : []),
    ];
  })}</ul>;
}

/** What's pinned to the top, and for whoever runs the channel, taking it off and pinning an address. A message is pinned
 *  from the message itself. */
function Pins({ channelId }: { channelId: Id<"channels"> }) {
  const top = useKept(useQuery(api.channelTools.top, { channelId, fresh: useFresh() }), channelId);
  const pin = useMutation(api.channelTools.pin), unpin = useMutation(api.channelTools.unpin);
  const [url, setUrl] = useState(""), [label, setLabel] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await f(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); } };
  if (top === undefined) return <SkeletonRows n={3} label="Loading what's pinned" />;
  if (!top) return null;
  return <>
    {top.pins.length ? <ul className="ch-files">{top.pins.map((p) => <li key={p._id}>{p.kind === "file" ? <FileMark name={p.file.name} /> : <Icon name={pinIcon(p)} size={20} />}
      <span className="txt"><a {...pinLink(p, channelId)}>{pinLabel(p)}</a><small>{p.kind === "link" ? p.url.replace(/^https:\/\/(www\.)?/, "").slice(0, 60) : firstName(p.name)}</small></span>
      {top.canPin && <button type="button" className="icon-btn touch bare" aria-label={`Unpin ${pinLabel(p).slice(0, 60)}`} title="Unpin" disabled={busy} onClick={() => void run(() => unpin({ channelId, pinId: p._id }))}><Icon name="close" size={16} /></button>}</li>)}</ul>
      : <p className="ch-quiet">Nothing is pinned yet.</p>}
    {top.canPin && <form className="ch-pinform" onSubmit={(e) => { e.preventDefault(); if (url.trim()) void run(async () => { await pin({ channelId, link: { url, ...(label.trim() ? { label } : {}) } }); setUrl(""); setLabel(""); }); }}>
      <h3 className="ch-label">Pin a link</h3>
      <TextField label="Address" value={url} maxLength={2000} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
      <TextField label="Name (optional)" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
      <Button type="submit" disabled={busy || !url.trim()}>Pin to the top</Button>
      <p className="ch-quiet">To pin a message or its file, point at the message, or hold it on a phone, and pick the pin.</p>
    </form>}
    {err && <p className="error" role="alert">{err}</p>}
  </>;
}

/** What was said here, by its words, and files by their names. */
function Search({ channelId }: { channelId: string }) {
  const [q, setQ] = useState(""), [text, setText] = useState("");
  useEffect(() => { const t = window.setTimeout(() => setText(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const ask = text.length > 1, r = useQuery(api.channelTools.search, ask ? { channelId, text } : "skip");
  return <>
    <Find q={q} setQ={setQ} what="this conversation" />
    {!ask ? <p className="ch-quiet ch-hint">Words in a message, or a file's name.</p> : r === undefined ? <SkeletonRows n={4} label="Searching" /> : !r.found.length ? <p className="ch-quiet ch-hint">Nothing found for “{text}”.</p>
      : <ul className="ch-files ch-found">{r.found.map((m) => <li key={m.seq}><a {...linkProps(channelAt(channelId, `&at=${m.seq}&panel=search`))}><b>{m.mine ? "You" : m.name}</b><small>{dayWord(m.at)}, {hm(m.at)}</small><span>{unstyled(m.text) || m.files.join(", ")}</span></a></li>)}</ul>}
  </>;
}
