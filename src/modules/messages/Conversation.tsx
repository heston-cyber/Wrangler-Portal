// One channel (Figma "CH · Channels (Messages)": CH2 and CH10 a project's, CH4 a direct message, CH7 archived, CH12 the
// client's; CH3a the @ picker, CH3b what can be attached). The newest messages, earlier ones on asking, and the box to
// write in. Opening it reads it.
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Avatar, Button, ButtonLink, EmptyState, SkeletonRows } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem } from "../../ui/kit";
import { linkProps, navigate } from "../../lib/router";
import { usePerms } from "../../lib/teamAccess";
import { errText } from "../docs/pages/common";
import { PickLink } from "./StartChannel";
import { URL_IN, addFiles, channelTitle, dayOf, dayWord, firstName, hm, mb, mentionDone, mentionMatches, mentionName, mentionPieces, mentionTyped, mentionedIn, nameList, openPath, roleWord, type Person, type Side } from "./lib";

type Channel = NonNullable<FunctionReturnType<typeof api.channels.get>>;
type Msg = Channel["messages"][number];
type Info = FunctionReturnType<typeof api.channels.info> | undefined;
export type ShareLink = { label: string; path: string };
export const channelAt = (id: string, more = "") => `/messages?channel=${id}${more}`;

const FRESH_MS = 10 * 60_000;
/** A number that changes every ten minutes, and when someone comes back to the tab after that: file links last ten to
 *  twenty, so a page that sends it is asked again before they run out. */
export function useFresh() {
  const [n, set] = useState(() => Math.floor(Date.now() / FRESH_MS));
  useEffect(() => {
    const look = () => set(Math.floor(Date.now() / FRESH_MS));
    const t = window.setInterval(look, 20_000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, []);
  return n;
}
/** The last answer, while the same question is being asked again. */
export function useKept<T>(v: T | undefined, question: string): T | undefined {
  const kept = useRef<{ question: string; v: T } | null>(null);
  if (v !== undefined) kept.current = { question, v };
  return v !== undefined ? v : kept.current?.question === question ? kept.current.v : undefined;
}
function useSeen() {
  const [on, set] = useState(() => document.visibilityState === "visible");
  useEffect(() => { const f = () => set(document.visibilityState === "visible"); document.addEventListener("visibilitychange", f); return () => document.removeEventListener("visibilitychange", f); }, []);
  return on;
}

// ---------- messages ----------

function Words({ m, people }: { m: Msg; people: Person[] }) {
  const named = people.filter((p) => m.mentions.includes(p.id as Id<"memberships">));
  return <p>{mentionPieces(m.text, people).map((x, i) => (x.id && named.some((p) => p.id === x.id) ? <b key={i} className="ch-at">{x.text}</b>
    : x.text.split(URL_IN).map((s, j) => (j % 2 ? <a key={`${i}.${j}`} href={s} target="_blank" rel="noopener noreferrer">{s}</a> : s))))}</p>;
}
const Message = memo(function Message({ m, people, side, projectId, lit }: { m: Msg; people: Person[]; side: Side; projectId: string | null; lit: boolean }) {
  const role = people.find((p) => p.id === m.by.id)?.role;
  const to = m.link && openPath(m.link.path, side, projectId);
  return (
    <div className={`ch-msg${m.mine ? " mine" : ""}${m.mentionsMe ? " forme" : ""}${lit ? " lit" : ""}`} data-seq={m.seq}>
      <div className="who"><b>{m.by.name}{role && !m.mine && !/^(Owner|Client)$/.test(role) ? ` · ${role}` : ""}</b><time>{hm(m.at)}</time></div>
      <div className="bubble" {...(m.text ? { "data-hold-item": `${m.by.name}, ${hm(m.at)}`, "data-hold-copy": m.text } : {})}>
        {m.text && <Words m={m} people={people} />}
        {m.files.map((f, i) => <a key={i} className="ch-file" href={f.url ?? undefined} target="_blank" rel="noopener noreferrer" download={f.name}><Icon name={f.type.startsWith("image/") ? "image" : "document"} size={16} /><span>{f.name} · {mb(f.size)}</span></a>)}
        {m.link && (to ? <a className="ch-file" {...linkProps(to)}><Icon name="link" size={16} /><span>{m.link.label}</span></a> : <span className="ch-file"><Icon name="link" size={16} /><span>{m.link.label}</span></span>)}
      </div>
    </div>
  );
});
type Shown = { people: Person[]; side: Side; projectId: string | null; lit?: number };
function Messages({ list, after, ...s }: Shown & { list: Msg[]; after?: number }) {
  return <>{list.map((m, i) => {
    const prev = i ? list[i - 1].at : after;
    return <Fragment key={m._id}>{(prev === undefined || dayOf(prev) !== dayOf(m.at)) && <div className="ch-day">{dayWord(m.at)}</div>}<Message m={m} people={s.people} side={s.side} projectId={s.projectId} lit={s.lit === m.seq} /></Fragment>;
  })}</>;
}
/** The messages before number `before`, and a way to the ones before those. What's on screen stays where it is. */
function Earlier({ channelId, before, fresh, onEnd, box, ...s }: Shown & { channelId: string; before: number; fresh: number; onEnd: (at: number | undefined) => void; box: React.RefObject<HTMLDivElement> }) {
  const p = useKept(useQuery(api.channels.get, { channelId, before, fresh }), channelId);
  const [more, setMore] = useState(false), [after, setAfter] = useState<number>();
  const loaded = !!p, end = p?.messages.at(-1)?.at;
  const low = useRef<number | null>(null); // how far from the end they were, up to the moment these are drawn
  if ((!loaded || low.current === null) && box.current) low.current = box.current.scrollHeight - box.current.scrollTop;
  useLayoutEffect(() => { if (loaded && box.current) box.current.scrollTop = box.current.scrollHeight - (low.current ?? 0); }, [loaded, box]);
  useEffect(() => { onEnd(end); }, [end, onEnd]);
  if (!p) return p === null ? null : <SkeletonRows n={2} label="Loading earlier messages" />;
  return <>
    {p.more && (more ? <Earlier {...s} channelId={channelId} before={p.messages[0].seq} fresh={fresh} box={box} onEnd={setAfter} /> : <button type="button" className="ch-more" onClick={() => setMore(true)}>Show earlier messages</button>)}
    <Messages {...s} list={p.messages} after={more ? after : undefined} />
  </>;
}

// ---------- the channel ----------

export function ChannelIcon({ kind, name, archived }: { kind: string; name: string; archived?: boolean }) {
  return kind === "project" || kind === "team" ? <span className="ch-av" aria-hidden><Icon name={archived ? "archive" : kind === "team" ? "lock" : "folder"} size={20} /></span> : <span className="ch-av person"><Avatar name={name} size={40} two /></span>;
}
/** "Project channel · 5 members", "Editor · Direct message". */
export function channelLine(c: { kind: string; sub: string }, shut: boolean, members: number | undefined) {
  if (c.kind === "project" || c.kind === "team") {
    if (shut) return c.kind === "project" ? "Archived project · read-only" : "Archived channel · read-only";
    return `${c.kind === "project" ? "Project" : "Team"} channel${members ? ` · ${members} ${members === 1 ? "member" : "members"}` : ""}`;
  }
  return [c.sub, "Direct message"].filter(Boolean).join(" · ");
}

export function Conversation({ channelId, side, at, info, infoOpen }: { channelId: string; side: Side; at: number | null; info: Info; infoOpen: boolean }) {
  const fresh = useFresh(), seen = useSeen();
  const c = useKept(useQuery(api.channels.get, { channelId, ...(at ? { at } : {}), fresh }), String(at));
  const read = useMutation(api.channels.read);
  const [earlier, setEarlier] = useState(false), [after, setAfter] = useState<number>();
  const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), stuck = useRef(true), top = useRef(0);
  const [low, setLow] = useState<boolean | null>(null); // whether the newest message is on screen (not when scrolled up, nor under the info)
  const people = useMemo<Person[]>(() => info?.people ?? [], [info]);
  const loaded = !!c, last = c && !c.newer ? c.seq : undefined;
  const look = useCallback(() => {
    const b = box.current;
    if (!b || !b.clientHeight) { setLow(false); return; }
    stuck.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60; top.current = b.scrollTop;
    setLow(stuck.current);
  }, []);
  const bottom = useCallback(() => { stuck.current = true; if (box.current) box.current.scrollTop = box.current.scrollHeight; look(); }, [look]);
  // Sent from a page of older messages: go to the newest, where it is. Nothing to do when they've gone to another channel.
  const newer = !!c?.newer;
  const sent = useCallback(() => { if (!box.current) return; if (newer) navigate(channelAt(channelId)); else bottom(); }, [newer, channelId, bottom]);
  // At the end, it stays at the end: a new message, a longer box to write in or a smaller window all keep the last one in view.
  useLayoutEffect(() => {
    if (!loaded || !box.current || !inner.current) return;
    const one = at ? box.current.querySelector<HTMLElement>(`[data-seq="${at}"]`) : null;
    if (one) { stuck.current = false; box.current.scrollTop = one.offsetTop - box.current.clientHeight / 3; look(); } else bottom();
    if (typeof ResizeObserver === "undefined") return;
    let hidden = false;
    const ro = new ResizeObserver(() => {
      const b = box.current;
      if (!b) return;
      if (stuck.current && b.clientHeight) bottom(); else if (hidden && b.clientHeight) b.scrollTop = top.current; // back from under the info
      hidden = !b.clientHeight; look();
    });
    ro.observe(inner.current); ro.observe(box.current);
    return () => ro.disconnect();
  }, [loaded, at, bottom, look]);
  useEffect(() => { if (last !== undefined && seen && low) void read({ channelId: channelId as Id<"channels">, seq: last }).catch(() => undefined); }, [last, seen, low, channelId, read]);

  if (c === undefined) return <section className="ch-talk" aria-label="Conversation"><Back /><SkeletonRows n={4} label="Loading messages" /></section>;
  if (c === null) return <section className="ch-talk ch-pick" aria-label="Conversation"><Back /><EmptyState icon="lock" title="This conversation isn't here." body="It may have been closed, or you were taken out of it." actions={<ButtonLink to="/messages">All messages</ButtonLink>} /></section>;
  const title = channelTitle(c, side === "owner"), group = c.kind === "project" || c.kind === "team";
  const shown = { people, side, projectId: c.projectId };
  return (
    <section className="ch-talk" aria-label={`Conversation: ${title}`}>
      <Back />
      <header className="ch-top">
        <ChannelIcon kind={c.kind} name={title} />
        <span className="txt"><b>{title}</b><small>{channelLine(c, c.shut === "archived", info?.people.length)}</small></span>
        {group && <a className="icon-btn touch bare" aria-label="Channel info" title="Channel info" aria-expanded={infoOpen} {...linkProps(channelAt(channelId, `${at ? `&at=${at}` : ""}${infoOpen ? "" : "&panel=info"}`))}><Icon name="info" size={20} /></a>}
      </header>
      <div className="ch-scroll" ref={box} tabIndex={0} role="log" aria-label="Messages" onScroll={look}>
        <div className="ch-list" ref={inner}>
          {c.more && (earlier ? <Earlier {...shown} channelId={channelId} before={c.messages[0].seq} fresh={fresh} box={box} onEnd={setAfter} /> : <button type="button" className="ch-more" onClick={() => setEarlier(true)}>Show earlier messages</button>)}
          {c.messages.length === 0 && <div className="ch-none"><b>No messages yet</b>{c.canWrite && <span>{c.kind === "project" ? side === "client" ? "Everyone working on this project with you sees what you write here." : "The client's people and your team on this project all see what's written here." : c.kind === "team" ? "Everyone in this channel sees what's written here. Clients never do." : "Write the first one below."}</span>}</div>}
          <Messages {...shown} list={c.messages} after={earlier ? after : undefined} lit={at ?? undefined} />
          {c.seenBy.length > 0 && <div className="ch-seen">{group ? "Seen" : "Read"} by {nameList(c.seenBy)}{c.seenAt ? ` · ${hm(c.seenAt)}` : ""}</div>}
        </div>
      </div>
      {c.newer ? <a className="ch-latest" {...linkProps(channelAt(channelId))}>Go to the latest messages<Icon name="arrow-down" size={16} /></a>
        : low === false && c.seq > c.readSeq && <button type="button" className="ch-latest" onClick={bottom}>New messages<Icon name="arrow-down" size={16} /></button>}
      {c.canWrite ? <Composer c={c} people={people} ready={!!info} side={side} onSent={sent} />
        : <p className="ch-shut"><Icon name={c.shut === "archived" ? "archive" : "user-x"} size={20} /><span>{c.shut === "left" ? "They aren't here any more. You can read and download, but not send." : `This ${c.kind === "project" ? "project" : "channel"} is archived. You can read and download, but not send.`}</span></p>}
    </section>
  );
}
/** On a phone, or a narrow window, the way back to the list. */
export const Back = ({ to = "/messages", children = "Messages" }: { to?: string; children?: React.ReactNode }) => <a className="ch-back" {...linkProps(to)}><Icon name="arrow-left" size={20} />{children}</a>;

// ---------- the box to write in ----------

/** What's written and not sent, by person and channel, while this tab is open. It's kept outside the page, so looking at
 *  another channel loses nothing, and a message still going up shows as that on coming back. */
type Draft = { text: string; files: File[]; link: ShareLink | null; busy: boolean; err: string | null };
const EMPTY: Draft = { text: "", files: [], link: null, busy: false, err: null };
const drafts = new Map<string, Draft>(), watching = new Set<() => void>();
const watch = (f: () => void) => { watching.add(f); return () => { watching.delete(f); }; };
const draftOf = (key: string) => drafts.get(key) ?? EMPTY;
function change(key: string, d: Partial<Draft>) {
  const next = { ...draftOf(key), ...d };
  if (next.text || next.files.length || next.link || next.busy || next.err) drafts.set(key, next); else drafts.delete(key);
  for (const f of watching) f();
}

function Composer({ c, people, ready, side, onSent }: { c: Channel; people: Person[]; ready: boolean; side: Side; onSent: () => void }) {
  const post = useMutation(api.channels.post), upUrl = useMutation(api.channels.uploadUrl);
  const { perms } = usePerms();
  const mine = `${c.me}:${c._id}`;
  const { text, files, link, busy, err } = useSyncExternalStore(watch, () => draftOf(mine));
  const [linking, setLinking] = useState(false);
  const [typed, setTyped] = useState<{ from: number; typed: string } | null>(null), [on, setOn] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null), any = useRef<HTMLInputElement>(null), media = useRef<HTMLInputElement>(null), camera = useRef<HTMLInputElement>(null);
  const others = useMemo(() => people.filter((p) => p.id !== c.me), [people, c.me]);
  const group = c.kind === "project" || c.kind === "team";
  const found = typed && group ? mentionMatches(typed.typed, others) : [];
  const look = (el: HTMLTextAreaElement) => { const t = mentionTyped(el.value, el.selectionStart); setTyped(t && !mentionDone(t.typed, people) ? t : null); setOn(0); };
  const pick = (p: Person) => {
    if (!typed) return;
    const name = `@${mentionName(p, people)} `, to = typed.from + name.length;
    change(mine, { text: text.slice(0, typed.from) + name + text.slice(typed.from + 1 + typed.typed.length) }); setTyped(null);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(to, to); });
  };
  const add = (list: FileList | File[] | null) => { const r = addFiles(files, Array.from(list ?? [])); change(mine, { files: r.files, err: r.error }); };
  // A name typed before it's known who is here would go as plain words.
  const some = (!!text.trim() || files.length > 0 || !!link) && (ready || !text.includes("@"));
  const send = async () => {
    if (draftOf(mine).busy || !some) return;
    change(mine, { busy: true, err: null });
    try {
      const up = [];
      for (const f of files) {
        const r = await fetch(await upUrl({ channelId: c._id }), { method: "POST", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
        if (!r.ok) throw new Error("A file didn't upload. Try again.");
        up.push({ storageId: ((await r.json()) as { storageId: Id<"_storage"> }).storageId, name: f.name });
      }
      const mentions = mentionedIn(text, others).slice(0, 20) as Id<"memberships">[];
      const r = await post({ channelId: c._id, text, ...(up.length ? { files: up } : {}), ...(link ? { link } : {}), ...(mentions.length ? { mentions } : {}) });
      if (r?.error) { change(mine, { busy: false, err: r.error }); return; }
      // Only what went is cleared: anything added while a file was going up is for the next one.
      const now = draftOf(mine);
      change(mine, { busy: false, text: now.text.startsWith(text) ? now.text.slice(text.length) : now.text, files: now.files.filter((f) => !files.includes(f)), link: now.link === link ? null : now.link });
      setTyped(null); onSent();
    } catch (e) { change(mine, { busy: false, err: errText(e) }); } finally { box.current?.focus(); }
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (found.length) {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) { e.preventDefault(); setOn((on + step + found.length) % found.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(found[on] ?? found[0]); return; }
      if (e.key === "Escape") { e.preventDefault(); setTyped(null); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
  };
  // Cuts and deliveries are the business's to share, in a project's channel or between its own people (never by its job number).
  const canLink = side === "owner" && c.kind !== "client" && (perms.review || perms.projects);
  const touch = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  const input = (ref: React.RefObject<HTMLInputElement>, more: React.InputHTMLAttributes<HTMLInputElement> & { capture?: "environment" }) => <input ref={ref} type="file" hidden onChange={(e) => { add(e.target.files); e.target.value = ""; }} {...more} />;
  const clip = { className: "icon-btn touch bare ch-attach", "aria-label": "Add to message", title: "Add to message" };
  return (
    <div className="ch-compose">
      {found.length > 0 && <div className="ch-names" role="listbox" id="ch-names" aria-label="People to mention">{found.map((p, i) => (
        <button key={p.id} id={`ch-n${i}`} type="button" role="option" aria-selected={i === on} className={i === on ? "on" : ""} onPointerEnter={() => setOn(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
          <Avatar name={p.name} size={32} two /><span>{p.name}</span><small>{roleWord(p.role)}</small>
        </button>))}</div>}
      {(files.length > 0 || link) && <div className="ch-pending">
        {files.map((f, i) => <span key={i} className="ch-file"><Icon name={f.type.startsWith("image/") ? "image" : "document"} size={16} /><span>{f.name} · {mb(f.size)}</span><button type="button" aria-label={`Remove ${f.name}`} disabled={busy} onClick={() => change(mine, { files: files.filter((_, j) => j !== i) })}><Icon name="close" size={14} /></button></span>)}
        {link && <span className="ch-file"><Icon name="link" size={16} /><span>{link.label}</span><button type="button" aria-label={`Remove ${link.label}`} disabled={busy} onClick={() => change(mine, { link: null })}><Icon name="close" size={14} /></button></span>}
      </div>}
      {err && <p className="error" role="alert">{err}</p>}
      <div className="row">
        {input(any, { multiple: true })}{input(media, { multiple: true, accept: "image/*,video/*" })}{input(camera, { accept: "image/*", capture: "environment" })}
        {canLink || touch ? <Menu label="Add to message" side="top" trigger={(p) => <button {...p} type="button" {...clip}><Icon name="upload" size={20} /></button>}>
          <MenuItem icon={<Icon name="image" size={16} />} onSelect={() => media.current?.click()}>Photo or video</MenuItem>
          <MenuItem icon={<Icon name="document" size={16} />} onSelect={() => any.current?.click()}>File, up to 25 MB</MenuItem>
          {canLink && <MenuItem icon={<Icon name="link" size={16} />} onSelect={() => setLinking(true)}>Link from Review or Delivery</MenuItem>}
          {touch && <MenuItem icon={<Icon name="camera" size={16} />} onSelect={() => camera.current?.click()}>Take a photo</MenuItem>}
        </Menu> : <button type="button" {...clip} onClick={() => any.current?.click()}><Icon name="upload" size={20} /></button>}
        <textarea ref={box} className="input" rows={1} maxLength={5000} value={text} placeholder={`Message ${group ? "the channel" : c.kind === "direct" || side === "owner" ? firstName(c.title) : c.title}`} aria-label="Write a message"
          aria-autocomplete="list" aria-controls={found.length ? "ch-names" : undefined} aria-activedescendant={found.length ? `ch-n${on}` : undefined}
          onChange={(e) => { change(mine, { text: e.target.value }); look(e.target); }} onSelect={(e) => look(e.currentTarget)} onBlur={() => setTyped(null)} onKeyDown={key}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); add(e.clipboardData.files); } }} />
        <Button variant="primary" loading={busy} disabled={!some} onClick={() => void send()}>Send</Button>
      </div>
      {linking && <PickLink projectId={c.projectId} canReview={perms.review} canDeliver={perms.projects} onClose={() => setLinking(false)} onPick={(l) => { change(mine, { link: l }); setLinking(false); }} />}
    </div>
  );
}
