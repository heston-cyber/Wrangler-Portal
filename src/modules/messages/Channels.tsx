// Messages (Figma "CH · Channels (Messages)": CH1 the list, CH8a nothing yet, CH9 and CH12 the client's, CH10 and CH11 on a
// desktop): a list of channels, the one that's open, and its info. `old` is what was written before channels: chats with
// leads, and project conversations from before; they open in the same place until they're moved in.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Avatar, Badge, Button, EmptyState, SkeletonRows, UnreadDot } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { useToast } from "../../ui/kit";
import { TopBar } from "../../shell/Shell";
import { linkProps, navigate, useLocation } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { ChannelIcon, Conversation, channelAt } from "./Conversation";
import { ChannelInfo, PANELS, type Panel } from "./ChannelInfo";
import { Find, NewDirect, NewProjectChannel, NewTeam } from "./StartChannel";
import { channelTitle, firstName, listTime, unstyled, type Side } from "./lib";
import "./channels.css";

type Row = FunctionReturnType<typeof api.channels.list>["channels"][number];
export type OldRow = { _id: string; title: string; sub: string; lastText: string; lastAt: number; unread: boolean; picture?: string | null };
/** Conversations that aren't channels: the sections they're listed in, and the one that's open. */
export type Old = { sections: Array<{ label: string; rows: OldRow[]; add?: () => void; addLabel?: string }>; pane: (threadId: string) => React.ReactNode; /** Told what's searched for: its rows then come back already found by their messages too. */ onFind?: (q: string) => void };

function ChannelRow({ c, side, on }: { c: Row; side: Side; on: boolean }) {
  const title = channelTitle(c, side === "owner"), group = c.kind === "project" || c.kind === "team", muted = c.alerts === "none";
  const who = c.lastMine ? "You: " : group && c.lastName ? `${firstName(c.lastName)}: ` : "";
  return (
    <a className={`ch-row${on ? " on" : ""}${c.unread && !muted ? " new" : ""}`} aria-current={on ? "page" : undefined} {...linkProps(channelAt(c._id))}>
      <ChannelIcon kind={c.kind} name={title} archived={c.archived} />
      <span className="txt"><b>{title}</b><small>{c.lastText ? `${who}${unstyled(c.lastText)}` : c.archived ? "Archived" : "No messages yet"}</small></span>
      <span className="meta">{c.lastAt && c.lastText ? <time>{listTime(c.lastAt)}</time> : null}
        {c.mention ? <span className="wp-badge" aria-label="You were mentioned">@</span> : muted ? <Icon name="volume-off" size={16} label="Muted" /> : <Badge n={c.unread} />}</span>
    </a>
  );
}
function Section({ label, add, addLabel, children }: { label: string; add?: () => void; addLabel?: string; children: React.ReactNode }) {
  return <section className="ch-sec"><header><h2 className="ch-label">{label}</h2>{add && <button type="button" className="icon-btn touch bare" aria-label={addLabel} title={addLabel} onClick={add}><Icon name="plus" size={16} /></button>}</header>{children}</section>;
}

/** On a phone the open conversation fills the screen above the keyboard: the browser says how tall that is. */
function useScreenHeight(on: boolean, box: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const v = window.visualViewport;
    if (!on || !v) return;
    const fit = () => {
      const typing = v.height < window.innerHeight - 80;
      box.current?.style.setProperty("--ch-h", `${Math.round(v.height)}px`);
      box.current?.toggleAttribute("data-typing", typing);
      if (typing) window.scrollTo(0, 0);
    };
    fit(); v.addEventListener("resize", fit);
    return () => v.removeEventListener("resize", fit);
  }, [on, box]);
}

export function ChannelsPage({ side, businessId, business, old }: { side: Side; businessId?: Id<"businesses">; business?: string; old?: Old }) {
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  const sel = q.get("channel"), thread = sel ? null : q.get("thread"), at = Number(q.get("at")) || null, panel = q.get("panel");
  const biz = businessId ? { businessId } : {};
  const d = useQuery(api.channels.list, side === "vendor" && !businessId ? "skip" : biz);
  const info = useQuery(api.channels.info, sel ? { channelId: sel } : "skip");
  const mine = useQuery(api.channels.people, side === "client" ? {} : "skip"); // a client's projects with no channel yet
  const openDirect = useMutation(api.channels.openDirect);
  const [making, setMaking] = useState<"team" | "project" | "direct" | null>(null);
  const [toast, show] = useToast();
  const [find, setFind] = useState("");
  const page = useRef<HTMLDivElement>(null);
  const isOpen = !!sel || !!thread, infoOpen = !!sel && !!panel && panel in PANELS;
  useScreenHeight(isOpen, page);

  const rows = d?.channels ?? [], of = (...kinds: string[]) => rows.filter((c) => kinds.includes(c.kind));
  const projects = of("project"), team = of("team"), direct = of("direct", "client");
  const have = projects.flatMap((c) => (c.projectId ? [c.projectId as string] : []));
  const made = (id: string) => { setMaking(null); navigate(channelAt(id)); };
  const writeToBusiness = async () => { try { made(await openDirect({})); } catch (e) { show(errText(e)); } };
  const addProject = side === "owner" || (side === "client" && mine?.projects.some((p) => !have.includes(p._id))) ? () => setMaking("project") : undefined;
  const addDirect = side === "client" ? (mine?.business && !direct.length ? () => void writeToBusiness() : undefined) : () => setMaking("direct");
  const addTeam = d?.canMake ? () => setMaking("team") : undefined;
  const words = find.trim().toLowerCase(), hit = (...x: Array<string | null>) => !words || x.join(" ").toLowerCase().includes(words);
  const list = (cs: Row[]) => cs.filter((c) => hit(c.sub, c.title, c.lastText)).map((c) => <ChannelRow key={c._id} c={c} side={side} on={c._id === sel} />);
  const oldRows = (old?.sections ?? []).map((s) => (old?.onFind ? s : { ...s, rows: s.rows.filter((r) => hit(r.title, r.sub, r.lastText)) })).filter((s) => s.rows.length || s.add);
  const count = rows.length + (old?.sections.reduce((n, s) => n + s.rows.length, 0) ?? 0);
  const nothing = !!d && !count && !words;
  const sub = side === "owner" ? "Projects, team channels and direct messages." : `Channels and messages with ${business ?? "the business"}.`;
  const first = addTeam ? <Button variant="primary" onClick={addTeam}>Create channel</Button> : addDirect ? <Button variant="primary" onClick={addDirect}>{side === "client" ? `Message ${business ?? "the business"}` : "New message"}</Button> : undefined;

  return (
    <>
      <TopBar><span className="here">Messages</span></TopBar>
      <div ref={page} className={`ch-page${isOpen ? " open" : ""}${infoOpen ? " with-info" : ""}`}>
        <nav className="ch-side" aria-label="Conversations">
          <header className="ch-head"><h1>Messages</h1><p>{sub}</p></header>
          {(count > 8 || find) && <Find q={find} setQ={(x) => { setFind(x); old?.onFind?.(x.trim()); }} what="messages" />}
          {d === undefined ? <SkeletonRows n={6} label="Loading conversations" /> : <>
            {(projects.length > 0 || addProject) && <Section label="Projects" add={addProject} addLabel="Open a project's channel">{list(projects)}</Section>}
            {(team.length > 0 || addTeam) && <Section label="Team channels" add={addTeam} addLabel="New channel">{list(team)}</Section>}
            {(direct.length > 0 || addDirect) && <Section label="Direct messages" add={addDirect} addLabel="New message">{list(direct)}</Section>}
            {oldRows.map((s) => <Section key={s.label} label={s.label} add={s.add} addLabel={s.addLabel}>{s.rows.map((r) => (
              <a key={r._id} className={`ch-row${r._id === thread ? " on" : ""}${r.unread ? " new" : ""}`} aria-current={r._id === thread ? "page" : undefined} {...linkProps(`/messages?thread=${r._id}`)}>
                <span className="ch-av person"><Avatar name={r.title} size={40} two src={r.picture} /></span>
                <span className="txt"><b>{r.title}</b><small>{[r.sub !== r.title && r.sub, r.lastText].filter(Boolean).join(" · ") || "No messages yet"}</small></span>
                <span className="meta"><time>{listTime(r.lastAt)}</time>{r.unread && <UnreadDot />}</span>
              </a>))}</Section>)}
          </>}
        </nav>
        {sel ? <>
          <Conversation key={sel} channelId={sel} side={side} at={at} info={info} infoOpen={infoOpen} />
          {infoOpen && info !== null && <ChannelInfo info={info} side={side} businessId={businessId} panel={panel as Panel} at={at} />}
        </> : thread && old ? <div className="ch-talk ch-old">{old.pane(thread)}</div>
          : <section className="ch-talk ch-pick" aria-label="Conversation">{nothing
            ? <EmptyState icon="mail" title="No messages yet" body={side === "owner" ? addTeam ? "Each project can have its own channel. You can also start a team channel or message someone directly." : "You can message someone on the team directly." : `Write to ${business ?? "the business"}, or wait for them to write to you.`} actions={first} />
            : d && <EmptyState icon="mail" title="Pick a conversation." />}</section>}
      </div>
      {making === "team" && <NewTeam onClose={() => setMaking(null)} onMade={made} />}
      {making === "project" && <NewProjectChannel have={have} onClose={() => setMaking(null)} onMade={made} />}
      {making === "direct" && <NewDirect businessId={businessId} crew={side === "vendor"} onClose={() => setMaking(null)} onMade={made} />}
      {toast}
    </>
  );
}
