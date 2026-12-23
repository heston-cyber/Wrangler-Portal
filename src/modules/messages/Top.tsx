// The top of a conversation (C-182): a glass bar with its name, which opens the quick settings; what's pinned under it; and,
// where the conversation starts, its name, its description and Add people.
import { useState } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { Icon, type IconName } from "../../ui/Icon";
import { Menu, MenuItem, MenuSep, MenuSub } from "../../ui/kit";
import { linkProps, navigate } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { ChannelIcon, channelAt, channelLine } from "./Conversation";
import { AddPeople, Describe } from "./StartChannel";
import { unstyled } from "./lib";

type Channel = NonNullable<FunctionReturnType<typeof api.channels.get>>;
type Info = FunctionReturnType<typeof api.channels.info> | undefined;
export type TopOf = NonNullable<FunctionReturnType<typeof api.channelTools.top>>;
export type Pin = TopOf["pins"][number];

export const pinLabel = (p: Pin) => (p.kind === "link" ? p.label : p.kind === "file" ? p.file.name : unstyled(p.text) || "Message");
export const pinIcon = (p: Pin): IconName => (p.kind === "link" ? "link" : p.kind === "file" ? (p.file.type.startsWith("image/") ? "image" : "document") : "pin");
export const ALERTS = [["usual", "The usual", "Usual"], ["all", "Every message", "All"], ["mentions", "Only when I'm named", "Named"], ["none", "Nothing", "Off"]] as const;
/** Where a pin leads: its message, or the address. */
export const pinLink = (p: Pin, channelId: string) => (p.kind === "link" ? { href: p.url, target: "_blank", rel: "noopener noreferrer" } : linkProps(channelAt(channelId, `&at=${p.seq}`)));

export function Bar({ c, info, top, title, at, infoOpen, say }: { c: Channel; info: Info; top: TopOf | null | undefined; title: string; at: number | null; infoOpen: boolean; say: (s: string) => void }) {
  const setAlerts = useMutation(api.channels.setAlerts);
  const [adding, setAdding] = useState(false);
  const group = c.kind === "project" || c.kind === "team", here = at ? `&at=${at}` : "";
  const to = (panel: string) => navigate(channelAt(c._id, `${here}&panel=${panel}`));
  const row = (icon: IconName, label: string, go: () => void, n?: number) => <MenuItem icon={<Icon name={icon} size={16} />} onSelect={go} kbd={n ? String(n) : undefined}>{label}</MenuItem>;
  return <div className="ch-over">
    <header className="ch-bar">
      <a className="ch-round ch-narrow" aria-label="Back to Messages" title="Back to Messages" {...linkProps("/messages")}><Icon name="arrow-left" size={20} /></a>
      <Menu label={`${title}: quick settings`} className="ch-glass ch-quick" trigger={(p) => <button {...p} type="button" className="ch-name"><ChannelIcon kind={c.kind} name={title} /><span className="txt"><b>{title}</b><small>{channelLine(c, c.shut === "archived", info?.people.length)}</small></span><Icon name="chevron-down" size={16} /></button>}>
        <div className="ch-tiles">
          {info?.canAdd && !info.archived && row("user-plus", "Add people", () => setAdding(true))}
          {row("search", "Search", () => to("search"))}
        </div>
        <MenuSep />
        {row("mail", "Messages", () => navigate(channelAt(c._id)))}
        {row("folder", "Files", () => to("files"), info?.files)}
        {top && (top.pins.length > 0 || top.canPin) && row("pin", "Pinned", () => to("pins"), top.pins.length)}
        {group && row("users", "Members", () => to("members"), info?.people.length)}
        <MenuSep />
        <MenuSub icon={<Icon name={c.alerts === "none" ? "volume-off" : "bell"} size={16} />} label="Notifications" value={ALERTS.find(([k]) => k === c.alerts)?.[2]}>
          {ALERTS.map(([k, word]) => <MenuItem key={k} checked={c.alerts === k} onSelect={() => void setAlerts({ channelId: c._id, alerts: k }).catch((e) => say(errText(e)))}>{word}</MenuItem>)}
        </MenuSub>
        {row("settings", "Settings and details", () => to("info"))}
      </Menu>
      <a className="ch-round" aria-label="Channel info" title="Channel info" aria-expanded={infoOpen} {...linkProps(channelAt(c._id, `${here}${infoOpen ? "" : "&panel=info"}`))}><Icon name="info" size={20} /></a>
    </header>
    {top && top.pins.length > 0 && <nav className="ch-pins" aria-label="Pinned">
      {top.pins.map((p) => <a key={p._id} {...pinLink(p, c._id)} title={pinLabel(p)}><Icon name={pinIcon(p)} size={14} /><span>{pinLabel(p)}</span></a>)}
      {top.canPin && <a className="ed" aria-label="Change what's pinned" title="Change what's pinned" {...linkProps(channelAt(c._id, `${here}&panel=pins`))}><Icon name="more" size={16} /></a>}
    </nav>}
    {adding && <AddPeople channelId={c._id} kind={c.kind} onClose={() => setAdding(false)} />}
  </div>;
}

/** Where a channel starts, for the person looking: crew who were added later start there too, so it doesn't say "first". */
export function Start({ c, info, top, title, side }: { c: Channel; info: Info; top: TopOf | null | undefined; title: string; side: string }) {
  const [open, setOpen] = useState<"about" | "add" | null>(null);
  const usual = c.kind === "project" ? (side === "client" ? "Everyone working on this project with you sees what you write here." : "The client's people and your team on this project all see what's written here.") : "Everyone in this channel sees what's written here. Clients never do.";
  const add = info?.canAdd && !info.archived;
  return <div className="ch-start">
    <h2>{title}</h2>
    {top?.about && <p className="about">{top.about}</p>}
    {top?.aboutOld && <p>This was written before the project moved to its client, so the client doesn't see it.</p>}
    <p>{usual}</p>
    {(top?.canDescribe || add) && <div className="acts">
      {top?.canDescribe && <button type="button" onClick={() => setOpen("about")}><Icon name="edit" size={20} />{top.about ? "Edit description" : "Add description"}</button>}
      {add && <button type="button" onClick={() => setOpen("add")}><Icon name="user-plus" size={20} />Add people</button>}
    </div>}
    {open === "about" && <Describe channelId={c._id} about={top?.about ?? ""} onClose={() => setOpen(null)} />}
    {open === "add" && <AddPeople channelId={c._id} kind={c.kind} onClose={() => setOpen(null)} />}
  </div>;
}
