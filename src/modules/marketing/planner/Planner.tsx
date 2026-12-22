// Marketing › Planner (MK2, Dec 22; Figma D1 to D3 and P1, light and dark): every post from idea to posted, as a board or
// a list. /marketing/planner is this page; /marketing/planner/<id> is one post (Editor.tsx). The rules a post follows are
// convex/lib/posts.ts, so a card that can't be dropped somewhere says why without asking the server.
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { PLATFORMS, PLATFORM_NAMES, STATUSES, STATUS_NAMES, type Platform, type Status } from "../../../../convex/lib/posts";
import { Avatar, Button, DialogHeader, IconButton, PageHeader, SkeletonRows, TextArea, TextField } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Menu, MenuItem, Modal, useIsNarrow } from "../../../ui/kit";
import { errLine, type ItemSpec } from "../../../ui/hold";
import { DragScope, Holdable, dropZone, useActToast, type ActToast } from "../../../ui/holdDrag";
import { Sep, TopBar } from "../../../shell/Shell";
import { linkProps, navigate } from "../../../lib/router";
import { placeKey } from "../../../lib/place";
import type { MarketingPageProps } from "../live";
import { Marks, Pic, StatusTag, dayText, formatsText, nameOf, needs, overdue, postHref, today, weekEnds, whenText, type Board, type Row } from "./parts";
import { PostPage } from "./Editor";
import { PostedDialog } from "./PostedDialog";
import "./planner.css";

type View = "board" | "list";
const VIEW = "wp.planner.view";
const savedView = (): View => { try { return localStorage.getItem(placeKey(VIEW)) === "list" ? "list" : "board"; } catch { return "board"; } };

export default function Planner({ id }: MarketingPageProps) {
  const [toast, say] = useActToast(); // here, so a line about a post you just left still shows
  return <>{id ? <PostPage key={id} id={id} say={say} /> : <Posts say={say} />}{toast}</>;
}

/** The months a filter offers: three back, this one and the next six. */
function months(): { key: string; name: string }[] {
  const [y, m] = today().split("-").map(Number) as [number, number];
  return Array.from({ length: 10 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + i - 3, 1, 12));
    return { key: d.toISOString().slice(0, 7), name: d.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", ...(d.getUTCFullYear() === y ? {} : { year: "numeric" }) }) };
  });
}

function Posts({ say }: { say: (t: ActToast) => void }) {
  const narrow = useIsNarrow();
  const [month, setMonth] = useState<string | null>(null), [platform, setPlatform] = useState<Platform | null>(null), [status, setStatus] = useState<Status | null>(null);
  const [picked, setView] = useState<View>(savedView);
  const [adding, setAdding] = useState(false);
  const board = useQuery(api.posts.list, month ? { month } : {});
  const view: View = narrow ? "list" : picked;
  const choose = (v: View) => { setView(v); try { localStorage.setItem(placeKey(VIEW), v); } catch { /* not kept */ } };
  const items = usePostActions(board, say);
  const posts = useMemo(() => (board?.posts ?? []).filter((p) =>
    (!platform || p.places.some((x) => x.platform === platform))
    && (!month || (p.status === "posted" ? true : p.day ? p.day.startsWith(month) : false))), [board, platform, month]);
  const all = months();
  const filters = (
    <>
      <Pill label="Platform" text={platform ? PLATFORM_NAMES[platform] : "All platforms"} on={!!platform}>
        <MenuItem checked={!platform} onSelect={() => setPlatform(null)}>All platforms</MenuItem>
        {PLATFORMS.map((p) => <MenuItem key={p} checked={platform === p} onSelect={() => setPlatform(p)}>{PLATFORM_NAMES[p]}</MenuItem>)}
      </Pill>
      {!narrow && view === "list" && <Pill label="Status" text={status ? STATUS_NAMES[status] : "All statuses"} on={!!status}>
        <MenuItem checked={!status} onSelect={() => setStatus(null)}>All statuses</MenuItem>
        {STATUSES.map((s) => <MenuItem key={s} checked={status === s} onSelect={() => setStatus(s)}>{STATUS_NAMES[s]}</MenuItem>)}
      </Pill>}
      <Pill label="Month" icon="calendar" text={month ? all.find((m) => m.key === month)!.name : "Any date"} on={!!month}>
        <MenuItem checked={!month} onSelect={() => setMonth(null)}>Any date</MenuItem>
        {all.map((m) => <MenuItem key={m.key} checked={month === m.key} onSelect={() => setMonth(m.key)}>{m.name}</MenuItem>)}
      </Pill>
    </>
  );
  const empty = board && !board.posts.length && !month;
  return (
    <>
      <TopBar><a {...linkProps("/marketing")}>Marketing</a><Sep /><span className="here">Planner</span></TopBar>
      <div className="wp-page mkp">
        <PageHeader title="Planner" sub="Every post from idea to posted, for Instagram, TikTok and YouTube." actions={<>
          {board?.owner && <ApprovalMenu off={board.approvalOff} say={say} />}
          <Button variant="primary" icon="plus" size="sm" onClick={() => setAdding(true)}>New post</Button>
        </>} />
        {board === undefined ? <SkeletonRows n={5} label="Loading posts" /> : empty ? <First onNew={() => setAdding(true)} /> : (
          <>
            {!narrow && (
              <div className="mkp-bar">
                <div className="mkp-views" role="tablist" aria-label="View">
                  {(["board", "list"] as const).map((v) => <button key={v} type="button" role="tab" className="wp-utab" aria-selected={view === v} onClick={() => choose(v)}>{v === "board" ? "Board" : "List"}</button>)}
                </div>
                <div className="mkp-filters">{filters}</div>
              </div>
            )}
            {view === "board" ? <BoardView posts={posts} board={board} items={items} onNew={() => setAdding(true)} />
              : <ListView posts={posts} board={board} items={items} status={status} setStatus={setStatus} narrow={narrow} filters={filters} />}
            {board.more && <p className="mkp-more">Only the newest posts are shown here. Pick a month to see the rest.</p>}
          </>
        )}
      </div>
      {adding && <NewPost onClose={() => setAdding(false)} />}
      {items.node}
    </>
  );
}

function Pill({ label, text, icon, on, children }: { label: string; text: string; icon?: "calendar"; on: boolean; children: React.ReactNode }) {
  return <Menu label={label} align="end" trigger={(p) => <button type="button" className={`mkp-pill${on ? " on" : ""}`} aria-label={`${label}: ${text}`} {...p}>{icon && <Icon name={icon} size={14} />}{text}<Icon name="chevron-down" size={14} /></button>}>{children}</Menu>;
}

/** The owner's choice for the whole business (MK-D3). */
function ApprovalMenu({ off, say }: { off: boolean; say: (t: ActToast) => void }) {
  const set = useMutation(api.posts.setApproval);
  return (
    <Menu label="Planner options" align="end" trigger={(p) => <IconButton icon="more" label="Planner options" {...p} />}>
      <MenuItem checked={!off} onSelect={() => void set({ skip: !off }).then((r) => say({ text: off ? `Posts need your approval again.${r.waiting ? ` ${r.waiting === 1 ? "One you hadn't approved is" : `${r.waiting} you hadn't approved are`} back in Ready for review.` : ""}` : "Posts can be scheduled without your approval." }), (e) => say({ text: errLine(e) }))}>Posts need my approval</MenuItem>
    </Menu>
  );
}

// ---------- what can be done to a card or a row ----------
function usePostActions(board: Board | undefined, say: (t: ActToast) => void) {
  const setStatus = useMutation(api.posts.setStatus), duplicate = useMutation(api.posts.duplicate), remove = useMutation(api.posts.remove);
  const [posted, setPosted] = useState<Row | null>(null);
  const move = async (id: string, to: Status) => {
    const p = board?.posts.find((x) => x._id === id);
    if (!p || p.status === to) return;
    if (to === "posted" && (p.status === "approved" || p.status === "scheduled" || board?.approvalOff)) { setPosted(p); return; }
    const from = p.status;
    try {
      await setStatus({ postId: id, status: to, seen: p.stamp });
      say({ text: `Moved to ${STATUS_NAMES[to]}.`, ...(from === "idea" || from === "drafting" || from === "review" ? { acts: [{ label: "Undo", run: () => void setStatus({ postId: id, status: from }).catch((e) => say({ text: errLine(e) })) }] } : {}) });
    } catch (e) { say({ text: errLine(e) }); }
  };
  const spec = (p: Row): ItemSpec => ({
    id: p._id, title: nameOf(p), href: postHref(p._id), noShare: true,
    actions: [
      ...(p.status === "posted" ? [] : [{ key: "move", label: "Move to…", icon: <Icon name="layers" size={16} />, run: (v?: Record<string, string>) => move(p._id, (v?.to ?? p.status) as Status),
        form: { title: () => "Move to…", yes: () => "Move", fields: [{ key: "to", label: "Status", type: "choice" as const, value: p.status, options: STATUSES.map((s) => ({ value: s, label: STATUS_NAMES[s] })) }] } }]),
      { key: "copy", label: "Duplicate", icon: <Icon name="duplicate" size={16} />, run: async () => { const id = await duplicate({ postId: p._id }); navigate(postHref(id)); } },
      { key: "delete", label: "Delete", danger: true, icon: <Icon name="trash" size={16} />, bulk: "Delete", done: "Deleted.", run: () => remove({ postId: p._id }),
        confirm: { title: `Delete “${nameOf(p)}”?`, body: p.posted.length ? "It leaves the Planner. What's already online stays online." : "It leaves the Planner. Anything from Review or Dropbox stays where it is.", yes: "Delete" } },
    ],
  });
  return { move, spec, node: posted && <PostedDialog post={posted} onClose={() => setPosted(null)} onDone={(t) => say({ text: t })} /> };
}
type Items = ReturnType<typeof usePostActions>;

// ---------- board ----------
function BoardView({ posts, board, items, onNew }: { posts: Row[]; board: Board; items: Items; onNew: () => void }) {
  return (
    <DragScope group="posts" onDrop={(id, at) => void items.move(id, at.zone as Status)}>
      <div className="mkp-board">
        {STATUSES.map((s) => {
          const list = posts.filter((p) => p.status === s).sort((a, b) => (s === "posted" ? (b.postedAt ?? 0) - (a.postedAt ?? 0) : key(a).localeCompare(key(b)) || b.updatedAt - a.updatedAt));
          return (
            <section key={s} className="mkp-col" aria-label={STATUS_NAMES[s]} {...dropZone("posts", s)}>
              <h2><StatusTag status={s} /><span className="n">{list.length}</span></h2>
              {list.map((p) => <PostCard key={p._id} p={p} owner={board.owner} spec={items.spec(p)} />)}
              {s === "idea" && <button type="button" className="mkp-new" onClick={onNew}><Icon name="plus" size={14} />New idea</button>}
            </section>
          );
        })}
      </div>
    </DragScope>
  );
}
const key = (p: Row) => (p.day ? `${p.day} ${p.time ?? "24:00"}` : "9999");

function PostCard({ p, owner, spec }: { p: Row; owner: boolean; spec: ItemSpec }) {
  const need = needs(p, owner), late = overdue(p), formats = formatsText(p);
  const line = need ?? (p.status === "review" ? "Waiting on approval" : p.status === "posted" ? `Live on ${p.posted.length} platform${p.posted.length === 1 ? "" : "s"}` : p.posted.length ? "Partly posted" : p.status === "approved" && !p.at ? "No date yet. Pick a day and a time." : null);
  const when = p.status === "posted" ? dayText(p.postedAt ?? p.updatedAt) : whenText(p) || "No date";
  return (
    <Holdable as="a" id={p._id} spec={spec} drag={p.status !== "posted"} {...linkProps(postHref(p._id))} className={`mkp-card${late ? " late" : ""}`}>
      {p.media > 0 && <Pic src={p.thumb} kind={p.kind} seconds={p.seconds} className="wide" />}
      <span className="ttl">{nameOf(p)}</span>
      {(p.places.length > 0 || formats || p.notes) && <span className="where"><Marks places={p.places} />{formats || (!p.places.length && p.notes ? "Has notes" : "")}</span>}
      {line && <span className={`line${late ? " late" : ""}`}><Icon name={p.status === "posted" ? "check-circle" : late ? "alert" : p.status === "review" ? "eye" : "info"} size={14} />{line}</span>}
      <span className="foot">
        <Icon name={p.time && p.day ? "clock" : "calendar"} size={14} />
        <span className="d">{when}{p.status === "drafting" ? ` · ${p.checks.done}/${p.checks.of}` : ""}</span>
        <Avatar name={p.by} size={20} two />
      </span>
    </Holdable>
  );
}

// ---------- list ----------
type Group = { key: string; name: string; tone?: "red"; rows: Row[] };
function groupsOf(posts: Row[], owner: boolean): Group[] {
  const { thisWeek, nextWeek } = weekEnds(), t = today();
  const g: Group[] = [{ key: "needs", name: "Needs you", tone: "red", rows: [] }, { key: "week", name: "This week", rows: [] }, { key: "next", name: "Next week", rows: [] }, { key: "later", name: "Later", rows: [] }, { key: "none", name: "No date", rows: [] }, { key: "past", name: "Day has passed", rows: [] }, { key: "posted", name: "Posted", rows: [] }];
  const put = (k: string, p: Row) => g.find((x) => x.key === k)!.rows.push(p);
  for (const p of posts) put(needs(p, owner) ? "needs" : p.status === "posted" ? "posted" : !p.day ? "none" : p.day < t ? "past" : p.day <= thisWeek ? "week" : p.day <= nextWeek ? "next" : "later", p);
  for (const x of g) x.rows.sort((a, b) => (x.key === "posted" ? (b.postedAt ?? 0) - (a.postedAt ?? 0) : key(a).localeCompare(key(b)) || b.updatedAt - a.updatedAt));
  return g.filter((x) => x.rows.length);
}

function ListView({ posts, board, items, status, setStatus, narrow, filters }: { posts: Row[]; board: Board; items: Items; status: Status | null; setStatus: (s: Status | null) => void; narrow: boolean; filters: React.ReactNode }) {
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [mine, setMine] = useState(false); // the phone's "Needs you" chip
  const waiting = posts.filter((p) => needs(p, board.owner)).length;
  const onlyMine = narrow && mine;
  const groups = groupsOf(posts.filter((p) => (onlyMine ? needs(p, board.owner) : !status || p.status === status)), board.owner);
  return (
    <>
      {narrow && (
        <div className="mkp-chips">
          <button type="button" aria-pressed={onlyMine} className={waiting ? "need" : ""} onClick={() => { setMine(!mine); setStatus(null); }}>Needs you <b>{waiting}</b></button>
          <button type="button" aria-pressed={!onlyMine && !status} onClick={() => { setMine(false); setStatus(null); }}>All <b>{posts.length}</b></button>
          {STATUSES.map((s) => <button key={s} type="button" aria-pressed={!onlyMine && status === s} onClick={() => { setMine(false); setStatus(s); }}>{STATUS_NAMES[s]} <b>{posts.filter((p) => p.status === s).length}</b></button>)}
          {filters}
        </div>
      )}
      <div className="mkp-list" role="table" aria-label="Posts">
        {!narrow && <div className="head" role="row"><span role="columnheader">Post</span><span role="columnheader">Where</span><span role="columnheader">Status</span><span role="columnheader">When</span><span role="columnheader">Who</span></div>}
        {!groups.length && <p className="none">No posts here.</p>}
        {groups.map((g) => (
          <div key={g.key} role="rowgroup">
            <h2 className={g.tone ?? ""}><button type="button" aria-expanded={!shut.has(g.key)} onClick={() => setShut((s) => { const n = new Set(s); if (!n.delete(g.key)) n.add(g.key); return n; })}><Icon name={shut.has(g.key) ? "chevron-right" : "chevron-down"} size={14} />{g.name} <span className="n">{g.rows.length}</span></button></h2>
            {!shut.has(g.key) && g.rows.map((p) => <PostRow key={p._id} p={p} spec={items.spec(p)} narrow={narrow} />)}
          </div>
        ))}
      </div>
    </>
  );
}

function PostRow({ p, spec, narrow }: { p: Row; spec: ItemSpec; narrow: boolean }) {
  const when = p.status === "posted" ? dayText(p.postedAt ?? p.updatedAt) : whenText(p, { weekday: !narrow, short: narrow }), late = overdue(p);
  if (narrow) return (
    <Holdable as="a" id={p._id} spec={spec} drag={false} {...linkProps(postHref(p._id))} className="mkp-row phone" role="row">
      <Pic src={p.thumb} kind={p.kind} className="sq" />
      <span className="txt" role="cell"><span className="ttl">{nameOf(p)}</span><span className="sub"><Marks places={p.places} /><span className={late ? "late" : ""}>{when || "No date"}</span></span></span>
      <StatusTag status={p.status} /><Icon name="chevron-right" size={16} className="chev" />
    </Holdable>
  );
  return (
    <Holdable as="a" id={p._id} spec={spec} drag={false} {...linkProps(postHref(p._id))} className="mkp-row" role="row">
      <span className="post" role="cell"><Pic src={p.thumb} kind={p.kind} className="sq" /><span className="txt"><span className="ttl">{nameOf(p)}</span><span className="sub">{[formatsText(p), p.client?.name].filter(Boolean).join(" · ") || "Nothing added yet"}</span></span></span>
      <span className="marks" role="cell"><Marks places={p.places} size={16} /></span>
      <span role="cell"><StatusTag status={p.status} /></span>
      <span role="cell" className={`when${late ? " late" : when ? "" : " none"}`}>{when || "Not scheduled"}</span>
      <span role="cell"><Avatar name={p.by} size={20} two /></span>
    </Holdable>
  );
}

// ---------- the first visit, and a new post ----------
function First({ onNew }: { onNew: () => void }) {
  return (
    <section className="mkp-first" aria-label="Plan your first post">
      <h2>Plan your first post</h2>
      <p>Keep every post in one place, from the first idea to the day it goes up.</p>
      <ol>
        <li><b>1</b><span><strong>Make a post</strong>Add a cut from Review, a file from Dropbox or an upload, and write the caption.</span><Button variant="primary" icon="plus" onClick={onNew}>New post</Button></li>
        <li><b>2</b><span><strong>Send it for review</strong>The Planner checks each platform's limits, then the owner approves it.</span></li>
        <li><b>3</b><span><strong>Give it a day and a time</strong>For now you post it yourself and mark it posted here. Posting by itself comes with connected accounts.</span></li>
      </ol>
    </section>
  );
}

function NewPost({ onClose }: { onClose: () => void }) {
  const create = useMutation(api.posts.create);
  const [title, setTitle] = useState(""), [notes, setNotes] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} label="New post" width={480}>
      <form className="crm-dialog" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try { navigate(postHref(await create({ title, ...(notes.trim() ? { notes } : {}) }))); } catch (x) { setError(errLine(x)); setBusy(false); }
      }}>
        <DialogHeader title="New post" body="It starts as an Idea. You add the video, caption and date next." onClose={onClose} />
        <TextField label="What it's about" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Behind the scenes at the harbor" maxLength={120} autoFocus />
        <TextArea label="Notes (optional)" compact value={notes} onChange={(e) => setNotes(e.target.value)} hint="For your team. Never posted." maxLength={5000} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!title.trim()}>Make it</Button></div>
      </form>
    </Modal>
  );
}
