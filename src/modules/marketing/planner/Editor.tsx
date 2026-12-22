// One post (MK2, Dec 22; Figma D4, D5, D7 and P2): its photos and videos, the words for each platform, where and when it
// goes, and its checklist. Words save as they're typed (words.ts); everything else saves when it's picked. At its time WP
// posts it where an account is connected (MK4, publish.ts), and gives a person what they need for the rest (Reminder.tsx).
// While it's going up nothing about it can change.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import {
  CAPTION_LIMIT, PLATFORMS, PLATFORM_NAMES, STATUSES, STATUS_NAMES, YT_TITLE_LIMIT, captionFor, captionLength, checklistOf, isFormat, momentFor, postLink, problemsOf, suggestFormat, whyNot, youtubeTitle,
  type Place, type Platform, type Problem, type Status, type Visibility, type Words, type YouTube,
} from "../../../../convex/lib/posts";
import { Button, DialogHeader, EmptyState, IconButton, Segmented, SkeletonRows, Spinner, Tabs, Toggle } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Menu, MenuItem, MenuSep, Modal, useConfirm, useIsNarrow } from "../../../ui/kit";
import { DateInput, TimeInput } from "../../../ui/pickers";
import { errLine } from "../../../ui/hold";
import type { ActToast } from "../../../ui/holdDrag";
import { Sep, TopBar } from "../../../shell/Shell";
import { linkProps, navigate, useLocation } from "../../../lib/router";
import { ago } from "../../../lib/format";
import { Mark, StatusTag, formatsOf, listOf, nameOf, nowOf, overdue, placeName, postHref, today, whenText, type Post } from "./parts";
import { MediaCard } from "./MediaCard";
import { PostedDialog } from "./PostedDialog";
import { Preview } from "./Preview";
import { Reminder, toPost } from "./Reminder";
import { heldWords, letGo, useSettled, useWords } from "./words";

type Say = (t: ActToast) => void;
const ORDER = (a: { platform: Platform }, b: { platform: Platform }) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform);

export function PostPage({ id, say }: { id: string; say: Say }) {
  const post = useQuery(api.posts.get, { postId: id });
  const settled = useSettled(id, !!post), [, again] = useState(0);
  if (post && settled) return <Editor post={post} say={say} />;
  const left = post === null && settled ? heldWords(id) : null; // typed here, and the post was deleted before they were saved
  const leftText = left ? [...new Set([left.caption, ...Object.values(left.captions ?? {}), left.notes, left.youtube?.title])].filter(Boolean).join("\n\n") : "";
  return (
    <>
      <TopBar><a {...linkProps("/marketing")}>Marketing</a><Sep /><a {...linkProps("/marketing/planner")}>Planner</a></TopBar>
      <div className="wp-page mkp">
        {post !== null || !settled ? <SkeletonRows n={4} label="Loading the post" />
          : left ? <Notice tone="red" title="That post was deleted before your last words were saved" body={leftText || "Only its settings had changed."} acts={<Button size="sm" onClick={() => { letGo(id); again((n) => n + 1); }}>Discard them</Button>} />
          : <EmptyState icon="note" title="That post isn't here" body="It was deleted, or the link is wrong." actions={<Button onClick={() => navigate("/marketing/planner")} icon="arrow-left">Back to the Planner</Button>} />}
      </div>
    </>
  );
}

function Editor({ post, say }: { post: Post; say: Say }) {
  const narrow = useIsNarrow();
  const tell = (text: string) => say({ text });
  const w = useWords(post, tell), words = w.words;
  const update = useMutation(api.posts.update), setStatus = useMutation(api.posts.setStatus), duplicate = useMutation(api.posts.duplicate), remove = useMutation(api.posts.remove), unmark = useMutation(api.posts.unmarkPosted), tryAgain = useMutation(api.publish.tryAgain), notThere = useMutation(api.publish.notThere);
  const [ask, confirmNode] = useConfirm();
  const [dialog, setDialog] = useState<"preview" | "posted" | "activity" | "due" | null>(null);
  const [tab, setTab] = useState<Platform | null>(null);
  const [busy, setBusy] = useState(false);
  const done = post.status === "posted", now = nowOf(post), sending = post.sends.some((s) => s.state === "sending"), locked = done || sending;
  const { search } = useLocation(), mine = toPost(post);
  useEffect(() => { // the reminder's link opens what it's about
    if (new URLSearchParams(search).get("post") !== "now") return;
    history.replaceState(null, "", postHref(post._id));
    if (mine.length) setDialog("due");
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  const places = [...(post.places as Place[])].sort(ORDER);
  const shape = { ...post, media: post.mediaList };
  // From the words on screen, so what's wrong shows as it's typed; the server works it out again on every save.
  const problems = problemsOf(shape, words);
  const checks = checklistOf({ ...shape, approvedAt: post.approvedAt ?? undefined, cover: post.cover ?? undefined }, words, post.approvalOff);
  const by = { owner: post.owner, approvalOff: post.approvalOff, now: Date.now() };
  const no = (to: Status) => whyNot(post, to, problems, by);
  const late = overdue(post);

  const change = async (a: Omit<Parameters<typeof update>[0], "postId">) => {
    try { const r = await update({ postId: post._id, ...a }); if (r.back) tell(r.back); } catch (e) { tell(errLine(e)); }
  };
  const move = async (to: Status) => {
    setBusy(true);
    try {
      if (!(await w.flush())) { tell("Your last words aren't saved yet. Try again when they are."); return; }
      await setStatus({ postId: post._id, status: to, seen: w.seen() });
      tell(to === "review" ? (post.owner ? "It's ready for review. Approve it when you've looked it over." : "It's ready for review. The owner sees it under Needs you.") : to === "scheduled" ? "It's on the schedule." : `Moved to ${STATUS_NAMES[to]}.`);
    } catch (e) { tell(errLine(e)); } finally { setBusy(false); }
  };
  const NOT_YET = "Your last words aren't saved yet. Try again when they are.";
  /** Marking it posted locks it, so the last words go in first. */
  const markIt = async () => { if (locked || (await w.flush())) setDialog("posted"); else tell(NOT_YET); };
  const copy = async () => { try { if (!locked && !(await w.flush())) { tell(NOT_YET); return; } navigate(postHref(await duplicate({ postId: post._id }))); tell("This is the copy."); } catch (e) { tell(errLine(e)); } };
  const drop = async () => {
    if (!(await ask({ title: `Delete “${nameOf(post)}”?`, body: post.results.length ? "It leaves the Planner. What's already online stays online." : "It leaves the Planner. Anything from Review or Dropbox stays where it is." }))) return;
    const undo = w.drop();
    try { await remove({ postId: post._id }); letGo(post._id); navigate("/marketing/planner"); tell("Deleted."); } catch (e) { undo(); tell(errLine(e)); }
  };
  const again = async (platform: Platform, unsure: boolean) => {
    const name = PLATFORM_NAMES[platform];
    if (platform === "tiktok" || !(await w.flush())) { if (platform !== "tiktok") tell(NOT_YET); return; } // it goes out with the words as they're typed
    if (unsure && !(await ask({ title: `Is it already on ${name}?`, body: `${name} never said whether it went up. Look there first. If it's there, close this and mark it as posted, or it could go up twice.`, yes: "It isn't there. Post it" }))) return;
    try { const r = await tryAgain({ postId: post._id, platform, seen: w.seen(), ...(unsure ? { notThere: true } : {}) }); tell(r.sending ? `Posting it to ${name} now.` : r.why ?? "It can't be posted there yet."); } catch (e) { tell(errLine(e)); }
  };
  const looked = async (platform: Platform) => {
    const name = PLATFORM_NAMES[platform];
    if (platform === "tiktok" || !(await ask({ title: `Is it already on ${name}?`, body: `${name} never said whether the last try went up. If you looked and it isn't there, WP can post it at its time.`, yes: "It isn't there" }))) return;
    try { await notThere({ postId: post._id, platform }); tell(`WP can post it to ${name} again.`); } catch (e) { tell(errLine(e)); }
  };
  const canMark = !locked && places.length > 0 && (post.status === "approved" || post.status === "scheduled" || (post.approvalOff && !problems.length));

  // ---------- the one main button ----------
  const next: { to: Status | "posted"; text: string; icon: "send" | "check-circle" | "calendar" } | null = done || (sending && !mine.length) ? null
    : post.status === "scheduled" ? (now ? { to: "posted", text: mine.length > 0 ? "Post it yourself" : "Mark as posted", icon: "check-circle" } : null)
    : (post.status === "approved" && !post.at) ? { to: "posted", text: "Mark as posted", icon: "check-circle" }
    : post.status === "approved" || post.approvalOff ? { to: "scheduled", text: "Schedule", icon: "calendar" }
    : post.status === "review" ? (post.owner ? { to: "approved", text: "Approve", icon: "check-circle" } : null)
    : { to: "review", text: "Ready for review", icon: "send" };
  const nextWhy = next && next.to !== "posted" ? no(next.to) : null;
  const size = narrow ? "md" : "sm";
  const main = done ? <Button variant="primary" size={size} icon="duplicate" onClick={() => void copy()}>Duplicate</Button>
    : next ? <Button variant="primary" size={size} icon={next.icon} loading={busy} title={nextWhy ?? undefined} onClick={() => (next.to === "posted" ? (mine.length ? setDialog("due") : void markIt()) : nextWhy ? tell(nextWhy) : void move(next.to))}>{next.text}</Button>
    : <span className="mkp-waiting"><Icon name="clock" size={16} />{sending || now === "sending" ? "Posting now" : post.status === "scheduled" ? "Scheduled" : "Waiting on approval"}</span>;
  const preview = <Button size={size} icon="eye" onClick={() => setDialog("preview")}>Preview</Button>;
  const more = (
    <Menu label="Post options" align="end" trigger={(p) => <IconButton icon="more" label="Post options" {...p} />}>
      {STATUSES.filter((s) => s !== "posted" && s !== post.status && !locked && !no(s)).map((s) => <MenuItem key={s} icon={<Icon name="arrow-right" size={16} />} onSelect={() => void move(s)}>{s === "approved" && post.status !== "scheduled" ? "Approve" : `Move to ${STATUS_NAMES[s]}`}</MenuItem>)}
      {canMark && next?.to !== "posted" && <MenuItem icon={<Icon name="check-circle" size={16} />} onSelect={() => void markIt()}>Mark as posted</MenuItem>}
      {post.results.some((x) => !x.auto) && !sending && <MenuItem icon={<Icon name="undo" size={16} />} onSelect={() => void unmark({ postId: post._id }).then(() => tell("It isn't marked as posted any more."), (e) => tell(errLine(e)))}>It isn't posted after all</MenuItem>}
      <MenuSep />
      {!done && <MenuItem icon={<Icon name="duplicate" size={16} />} onSelect={() => void copy()}>Duplicate</MenuItem>}
      <MenuItem icon={<Icon name="activity" size={16} />} onSelect={() => setDialog("activity")}>Activity</MenuItem>
      {!sending && <MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void drop()}>Delete</MenuItem>}
    </Menu>
  );

  const first = post.status === "idea" ? undefined : problems.find((p) => p.key === "caption" || p.key === "title" || p.key === "format");
  const openTab = (p: Platform) => { setTab(p); document.getElementById("mkp-caption")?.scrollIntoView({ block: "center", behavior: "smooth" }); };

  return (
    <>
      <TopBar right={narrow ? undefined : <SaveLine w={w} />}><a {...linkProps("/marketing")}>Marketing</a><Sep /><a {...linkProps("/marketing/planner")}>Planner</a><Sep /><span className="here">{nameOf(post)}</span></TopBar>
      <div className="wp-page mkp mkp-edit">
        <header className="wp-pagehead mkp-head">
          <div className="txt">
            <div className="t"><TitleBox post={post} locked={locked} onSave={(title) => change({ title })} />{!narrow && <StatusTag status={post.status} now={now} />}</div>
            <p className="sub">
              {narrow ? <><StatusTag status={post.status} now={now} /><span>{whenText(post, { weekday: true }) || "No date yet"}</span></>
                : <><ClientPick post={post} locked={locked} onPick={(clientId) => change({ clientId })} />{[places.length ? listOf(places.map((p) => PLATFORM_NAMES[p.platform])) : null, `edited ${ago(post.updatedAt)}`].filter(Boolean).map((x) => <span key={x}>· {x}</span>)}</>}
            </p>
          </div>
          <div className="acts">{more}{!narrow && preview}{!narrow && main}</div>
        </header>

        {w.state === "conflict" && <Notice tone="red" title="Someone else changed these words while you were typing" body="Yours are still here and not saved yet." acts={<><Button size="sm" onClick={w.useTheirs}>Use theirs</Button><Button size="sm" variant="primary" onClick={w.keepMine}>Keep mine</Button></>} />}
        {w.state === "error" && <Notice tone="red" title="Your last words aren't saved" body={w.why || "They were kept from last time."} acts={<><Button size="sm" onClick={w.useTheirs}>Use what's saved</Button><Button size="sm" variant="primary" onClick={() => void w.flush()}>Try again</Button></>} />}
        {post.changed && post.owner && <Notice title="It changed since it was sent for review" body="Look it over again before you approve it." />}
        {post.sends.filter((s) => s.state === "failed").map((s) => (
          <Notice key={s.platform} tone="red" title={`${PLATFORM_NAMES[s.platform]} didn't take this post`} body={[s.text, s.unsure ? "It may be up all the same, so look there first." : null].filter(Boolean).join(" ")}
            acts={<><Button size="sm" disabled={sending} onClick={() => void again(s.platform, !!s.unsure || post.how.some((h) => h.platform === s.platform && !!h.maybe))}>Try again</Button>{post.owner && <Button size="sm" variant="primary" onClick={() => navigate("/settings/social")}>Open Integrations</Button>}</>} />))}
        {now === "due" && (() => {
          const back = post.sends.filter((s) => s.state === "reminder" && s.platform !== "tiktok" && post.how.some((h) => h.platform === s.platform && (!h.why || h.maybe))); // connected again since
          return <Notice tone="red" title={mine.length ? `It's time to post this on ${listOf(mine.map((p) => PLATFORM_NAMES[p]))}` : "It's time to post this"} body={post.sends.find((s) => s.state === "reminder" && s.platform !== "tiktok")?.text || (mine.length ? "The files and the words are ready to go." : "Post it on each platform, then mark it posted here. Or pick a later time.")}
            acts={<>{back.map((s) => <Button key={s.platform} size="sm" disabled={sending} onClick={() => void again(s.platform, !!s.unsure || post.how.some((h) => h.platform === s.platform && !!h.maybe))}>Let WP post it to {PLATFORM_NAMES[s.platform]}</Button>)}<Button size="sm" onClick={() => (mine.length ? setDialog("due") : void markIt())}>{mine.length ? "Open the steps" : "Mark as posted"}</Button></>} />;
        })()}
        {sending ? <Notice icon="lock" title={`WP is posting it to ${listOf(post.sends.filter((s) => s.state === "sending").map((s) => PLATFORM_NAMES[s.platform]))}`} body="It can't be changed until that's done. You can leave this page." />
          : done ? <Notice icon="lock" title="Posted posts are locked" body="Duplicate it to change it and post it again." />
          : first && <Notice tone="red" title={first.text.replace(/\.$/, "")} body={[first.detail, "It can be sent for review once that's fixed."].filter(Boolean).join(" ")} acts={first.platform && first.key !== "format" && words.split && tab !== first.platform ? <Button size="sm" onClick={() => openTab(first.platform!)}>Open {PLATFORM_NAMES[first.platform]} tab</Button> : undefined} />}

        <div className="mkp-cols">
          <div>
            <MediaCard post={post} locked={locked} tell={tell} />
            <CaptionCard post={post} places={places} words={words} problems={problems} locked={locked} tab={tab} setTab={setTab} onChange={w.change} />
            <section className="mkp-box" aria-label="Notes">
              <h2>Notes<span className="hint r">For your team. Never posted.</span></h2>
              <Grow label="Notes" value={words.notes ?? ""} disabled={locked} placeholder="Ideas, links, who's in it…" max={5000} onChange={(notes) => w.change({ ...words, notes })} />
            </section>
          </div>
          <div>
            <Where post={post} onLooked={(x) => void looked(x)} places={places} done={done} locked={locked} onChange={(where) => change({ where })} />
            <When post={post} done={done} locked={locked} late={late} onChange={change} />
            <section className="mkp-box" aria-label="Checklist">
              <h2>Checklist<span className="hint r">{checks.filter((c) => c.done).length} of {checks.length}</span></h2>
              <ul className="mkp-checks">{checks.map((c) => <li key={c.key} className={c.done ? "done" : ""}><Icon name={c.done ? "check-circle" : "circle"} size={16} /><span>{c.name}{c.key === "approved" && <span className="hint">{c.done ? post.approvedBy : post.status === "review" ? "Waiting on the owner" : "Waiting on review"}</span>}</span></li>)}</ul>
            </section>
            {(done || now) && <Activity post={post} />}
          </div>
        </div>
      </div>
      {narrow && <div className="mkp-foot">{preview}{main}</div>}
      {dialog === "preview" && <Preview post={post} places={places} words={words} onClose={() => setDialog(null)} />}
      {dialog === "posted" && <PostedDialog post={post} onClose={() => setDialog(null)} onDone={tell} />}
      {dialog === "due" && <Reminder post={post} onClose={() => setDialog(null)} tell={tell} />}
      {dialog === "activity" && <Modal onClose={() => setDialog(null)} label="Activity" width={460}><div className="crm-dialog"><DialogHeader title="Activity" body={nameOf(post)} onClose={() => setDialog(null)} /><Log post={post} /></div></Modal>}
      {confirmNode}
    </>
  );
}

const SaveLine = ({ w }: { w: ReturnType<typeof useWords> }) => <span className="mkp-save" role="status">{w.state === "saved" ? "Saved" : w.state === "typing" || w.state === "saving" ? "Saving…" : "Not saved"}</span>;

function Notice({ title, body, acts, tone, icon = "info" }: { title: string; body: string; acts?: React.ReactNode; tone?: "red"; icon?: "info" | "lock" }) {
  return <div className={`mkp-notice ${tone ?? ""}`} role="status"><Icon name={tone ? "alert" : icon} size={16} /><div><b>{title}</b><span>{body}</span></div>{acts && <div className="acts">{acts}</div>}</div>;
}

function TitleBox({ post, locked, onSave }: { post: Post; locked: boolean; onSave: (t: string) => void }) {
  const [text, setText] = useState(post.title), typing = useRef(false), box = useRef<HTMLTextAreaElement>(null);
  // Saved a moment after the last key, on leaving the box, and on leaving the page.
  const wait = useRef<{ timer: number; text: string } | null>(null), save = useRef(onSave); save.current = onSave;
  const now = () => { const w = wait.current; if (!w) return; window.clearTimeout(w.timer); wait.current = null; save.current(w.text); };
  useEffect(() => () => now(), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!typing.current) setText(post.title); }, [post.title]);
  useEffect(() => { const b = box.current; if (b) { b.style.height = "0"; b.style.height = `${b.scrollHeight}px`; } }, [text]);
  return <textarea ref={box} rows={1} className="mkp-title" aria-label="Title" value={text} disabled={locked} placeholder="Untitled post" maxLength={120}
    onFocus={() => { typing.current = true; }} onChange={(e) => { const t = e.target.value.replace(/\n/g, " "); setText(t); window.clearTimeout(wait.current?.timer); wait.current = { text: t, timer: window.setTimeout(now, 900) }; }}
    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
    onBlur={() => { typing.current = false; now(); }} />;
}

/** A box that's as tall as its words. */
export function Grow({ label, value, onChange, disabled, placeholder, max, describedBy }: { label: string; value: string; onChange: (t: string) => void; disabled?: boolean; placeholder?: string; max: number; describedBy?: string }) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const b = box.current; if (b) { b.style.height = "0"; b.style.height = `${b.scrollHeight}px`; } }, [value]);
  return <textarea ref={box} className="mkp-text" aria-label={label} aria-describedby={describedBy} value={value} disabled={disabled} placeholder={placeholder} maxLength={max} onChange={(e) => onChange(e.target.value)} />;
}

function ClientPick({ post, locked, onPick }: { post: Post; locked: boolean; onPick: (id: string | null) => void }) {
  const [want, setWant] = useState(false);
  const clients = useQuery(api.clients.menu, want && post.canClient ? {} : "skip");
  if (!post.canClient || locked) return <span>{post.client ? `For ${post.client.name}` : `Made by ${post.by}`}</span>;
  return (
    <Menu label="Who it's for" trigger={(p) => <button type="button" className="mkp-for" {...p} onPointerEnter={() => setWant(true)} onFocus={() => setWant(true)}>{post.client ? `For ${post.client.name}` : "For your business"}<Icon name="chevron-down" size={14} /></button>}>
      <MenuItem checked={!post.client} onSelect={() => onPick(null)}>Your business</MenuItem>
      {(clients ?? []).map((c) => <MenuItem key={c._id} checked={post.client?._id === c._id} onSelect={() => onPick(c._id)}>{c.name}</MenuItem>)}
    </Menu>
  );
}

// ---------- the words ----------
function CaptionCard({ post, places, words, problems, locked, tab, setTab, onChange }: { post: Post; places: Place[]; words: Words; problems: Problem[]; locked: boolean; tab: Platform | null; setTab: (p: Platform) => void; onChange: (w: Words) => void }) {
  const split = !!words.split && places.length > 0;
  const at = split ? places.find((p) => p.platform === tab)?.platform ?? places[0]!.platform : null;
  const yt = places.some((p) => p.platform === "youtube");
  const wrong = (p: Platform) => problems.some((x) => x.platform === p && (x.key === "caption" || x.key === "title" || x.key === "kids"));
  const setCaption = (t: string) => onChange(at ? { ...words, captions: { ...words.captions, [at]: t } } : { ...words, caption: t });
  const story = at === "instagram" && post.places.some((p) => p.platform === "instagram" && p.format === "story");
  const count = (p: Platform) => {
    const n = captionLength(captionFor(words, p), p), max = CAPTION_LIMIT[p];
    return <span key={p} className={`c${n > max ? " over" : ""}`}><Mark platform={p} />{n.toLocaleString("en-US")} / {max.toLocaleString("en-US")}</span>;
  };
  return (
    <section className="mkp-box" aria-label="Caption" id="mkp-caption">
      <h2>Caption{places.length > 0 && <label className="mkp-switch">Edit per platform<Toggle label="Edit per platform" checked={split} disabled={locked} onChange={(on) => onChange({ ...words, split: on })} /></label>}</h2>
      {split && <Tabs label="Platform" value={at!} onChange={setTab} items={places.map((p) => ({ key: p.platform, label: <span className="mkp-tab"><Mark platform={p.platform} />{PLATFORM_NAMES[p.platform]}{wrong(p.platform) && <Icon name="alert" size={14} label="Needs a fix" />}</span> }))} />}
      {at === "youtube" && <YouTubeTitle words={words} locked={locked} onChange={onChange} />}
      {story ? <p className="mkp-quiet">An Instagram Story has no caption.</p> : <>
        {at === "youtube" && <span className="mkp-label">Description</span>}
        <Grow label={at ? `${PLATFORM_NAMES[at]} caption` : "Caption"} value={at ? captionFor(words, at) : words.caption} disabled={locked} placeholder="Write the caption" max={10000} describedBy="mkp-counts" onChange={setCaption} />
        <div className="mkp-counts" id="mkp-counts">{(at ? [at] : places.map((p) => p.platform)).map(count)}{!places.length && <span className="c">Pick where it goes to see each limit.</span>}</div>
      </>}
      {yt && (!split || at === "youtube") && <YouTubeDetails words={words} locked={locked} open={split} wrong={wrong("youtube")} onChange={onChange} />}
    </section>
  );
}

const tubeOf = (w: Words, y: Partial<YouTube>): Words => ({ ...w, youtube: { ...w.youtube, ...y } });
function YouTubeTitle({ words, locked, onChange }: { words: Words; locked: boolean; onChange: (w: Words) => void }) {
  const own = words.youtube?.title ?? "", n = [...youtubeTitle(words)].length;
  return (
    <label className="mkp-field"><span className="mkp-label">Title<span className={n > YT_TITLE_LIMIT ? "over" : ""}>{n} / {YT_TITLE_LIMIT}</span></span>
      <input className="input" value={own} disabled={locked} maxLength={300} placeholder={own ? "" : youtubeTitle(words) || "The caption's first line"} onChange={(e) => onChange(tubeOf(words, { title: e.target.value }))} />
    </label>
  );
}
/** What YouTube asks for besides the words. On the shared caption it folds away, and opens when something's missing. */
function YouTubeDetails({ words, locked, open, wrong, onChange }: { words: Words; locked: boolean; open: boolean; wrong: boolean; onChange: (w: Words) => void }) {
  const [shown, setShown] = useState(false);
  const y = words.youtube ?? {}, asks = y.kids === undefined;
  const fields = (
    <div className="mkp-tube">
      {!open && <YouTubeTitle words={words} locked={locked} onChange={onChange} />}
      <div className="two">
        <div className="mkp-field"><span className="mkp-label">Visibility</span><fieldset disabled={locked}><Segmented<Visibility> label="Visibility" value={y.visibility ?? "public"} onChange={(visibility) => onChange(tubeOf(words, { visibility }))} items={[{ key: "public", label: "Public" }, { key: "unlisted", label: "Unlisted" }, { key: "private", label: "Private" }]} /></fieldset></div>
        <label className="mkp-field"><span className="mkp-label">Playlist (optional)</span><input className="input" value={y.playlist ?? ""} disabled={locked} maxLength={150} placeholder="Its name on YouTube" onChange={(e) => onChange(tubeOf(words, { playlist: e.target.value }))} /></label>
      </div>
      <fieldset className="mkp-kids" disabled={locked}><legend className="mkp-label">Made for kids?<span className={asks ? "over" : ""}>Required by YouTube</span></legend>
        <label><input type="radio" name="kids" checked={y.kids === false} onChange={() => onChange(tubeOf(words, { kids: false }))} />No, it isn't made for kids</label>
        <label><input type="radio" name="kids" checked={y.kids === true} onChange={() => onChange(tubeOf(words, { kids: true }))} />Yes, it's made for kids</label>
      </fieldset>
    </div>
  );
  if (open) return fields;
  return (
    <div className="mkp-fold">
      <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}><Icon name={shown ? "chevron-down" : "chevron-right"} size={14} /><Mark platform="youtube" />YouTube details<span className={`hint${wrong ? " over" : ""}`}>{asks ? "Say whether it's made for kids" : wrong ? "Needs a fix" : y.title ? "Has its own title" : "Uses the caption's first line as its title"}</span></button>
      {shown && fields}
    </div>
  );
}

// ---------- where, when, what happened ----------
function Where({ post, places, done, locked, onLooked, onChange }: { post: Post; onLooked: (p: Platform) => void; places: Place[]; done: boolean; locked: boolean; onChange: (p: { platform: Platform; format: string | null }) => void }) {
  const off = post.how.some((h) => h.why?.endsWith("isn't connected."));
  return (
    <section className="mkp-box" aria-label={done ? "Where it went" : "Where it goes"}>
      <h2>{done ? "Where it went" : "Where it goes"}</h2>
      <ul className="mkp-where">
        {PLATFORMS.filter((p) => !done || places.some((x) => x.platform === p)).map((p) => {
          const on = places.find((x) => x.platform === p), result = post.results.find((r) => r.platform === p), url = result?.url ? postLink(p, result.url) : null;
          const send = post.sends.find((s) => s.platform === p), how = post.how.find((h) => h.platform === p);
          const pickFormat = (format: string) => { const x = { platform: p, format }; if (isFormat(x)) onChange(x); };
          return (
            <li key={p} className={on ? "on" : ""}>
              <Mark platform={p} size={20} />
              <span className="txt">
                {on && !locked && !result && formatsOf(p).length > 1 ? (
                  <Menu label={`${PLATFORM_NAMES[p]} format`} trigger={(t) => <button type="button" className="fmt" {...t}>{placeName(on)}<Icon name="chevron-down" size={14} /></button>}>
                    {formatsOf(p).map((f) => <MenuItem key={f.key} checked={on.format === f.key} onSelect={() => pickFormat(f.key)}>{f.name}</MenuItem>)}
                  </Menu>
                ) : <span className="nm">{on ? placeName(on) : PLATFORM_NAMES[p]}</span>}
                {result ? <span className="hint">{result.auto ? `Posted ${whenOf(result.at)}` : `Marked as posted${result.by ? ` by ${result.by}` : ""}, ${whenOf(result.at)}`}</span>
                  : send?.state === "failed" ? <span className="hint over">Didn't post{send.text ? `: ${send.text}` : ""}</span>
                  : send?.state === "reminder" ? <span className="hint">Waiting for you to post it</span>
                  : send ? <span className="hint">Posting now</span>
                  : on && how ? <span className="hint">{how.why ? (p === "tiktok" ? "You get a reminder with everything ready" : `You get a reminder. ${how.why}`) : "Goes up on its own"}{how.maybe && !locked && <> <button type="button" className="mkp-inline" onClick={() => onLooked(p)}>It isn't there</button></>}</span> : null}
              </span>
              {result ? (url ? <a className="btn sm" href={url} target="_blank" rel="noreferrer noopener"><Icon name="external" size={16} />View</a> : <Icon name="check-circle" size={16} className="ok" label="Posted" />)
                : send?.state === "sending" ? <Spinner size={16} label="Posting now" /> : <>
                {send && <span className={`mkp-tag ${send.state === "failed" ? "t-red" : "t-orange"}`}>{send.state === "failed" ? "Failed" : "Your turn"}</span>}
                <Toggle label={PLATFORM_NAMES[p]} checked={!!on} disabled={locked} onChange={(yes) => onChange({ platform: p, format: yes ? suggestFormat(p, post.mediaList) : null })} /></>}
            </li>
          );
        })}
      </ul>
      {!done && off && <p className="mkp-quiet">{post.owner ? <>To have WP post it for you, <a {...linkProps("/settings/social")}>connect your accounts</a>.</> : "The owner can connect accounts in Settings, so WP posts it for you."}</p>}
    </section>
  );
}
const whenOf = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function When({ post, done, locked, late, onChange }: { post: Post; done: boolean; locked: boolean; late: boolean; onChange: (a: { day?: string | null; time?: string | null }) => Promise<void> }) {
  const at = momentFor(post.day, post.time);
  const auto = post.how.filter((h) => !h.why).map((h) => PLATFORM_NAMES[h.platform]), rest = post.how.filter((h) => h.why).map((h) => PLATFORM_NAMES[h.platform]);
  const failed = post.sends.filter((s) => s.state === "failed").map((s) => PLATFORM_NAMES[s.platform]);
  const say = done ? (post.results.every((r) => r.auto) ? `Posted ${whenOf(post.postedAt ?? post.updatedAt)}.` : `Marked posted ${whenOf(post.postedAt ?? post.updatedAt)}.`)
    : locked ? "It's going up now."
    : failed.length ? `Try again posts it to ${listOf(failed)} right away. Or pick a later time.`
    : late ? "That time has passed. Post it now, or pick a later time."
    : post.status === "scheduled" ? (!rest.length ? `WP posts it to ${listOf(auto)} at this time.` : !auto.length ? "At this time you get a reminder with everything ready to post." : `At this time WP posts it to ${listOf(auto)}, and reminds you to post it on ${listOf(rest)}.`)
    : !post.day ? "Pick a day and a time. It can be scheduled once it's approved."
    : !post.time ? "Add a time to schedule it."
    : at && at <= Date.now() ? "That time has passed. Pick a later one."
    : post.status === "approved" ? "It's approved. Schedule it when you're ready." : post.approvalOff ? "Schedule it when it's ready." : "It can be scheduled once it's approved.";
  return (
    <section className="mkp-box" aria-label="When">
      <h2>When<span className="hint r">Central time</span></h2>
      <div className="mkp-when">
        <DateBox type="date" label="Day" value={post.day} disabled={locked} min={today()} onSave={(day) => onChange({ day })} />
        <DateBox type="time" label="Time" value={post.time} disabled={locked} onSave={(time) => onChange({ time })} />
      </div>
      <p className={`mkp-quiet${late ? " over" : ""}`}>{say}</p>
    </section>
  );
}
/** Saves as soon as a day or a time is picked, and shows it while it saves. If it can't be saved, the box goes back. */
function DateBox({ type, label, value, disabled, min, onSave }: { type: "date" | "time"; label: string; value: string | null; disabled: boolean; min?: string; onSave: (v: string | null) => Promise<void> }) {
  const [text, setText] = useState(value ?? ""), saved = useRef(value); saved.current = value;
  useEffect(() => setText(value ?? ""), [value]);
  const Box = type === "date" ? DateInput : TimeInput;
  return <Box className="input sm" aria-label={label} value={text} disabled={disabled} min={min} onChange={(e) => { setText(e.target.value); void onSave(e.target.value || null).then(() => setText(saved.current ?? "")); }} />;
}

const Log = ({ post }: { post: Post }) => <ul className="mkp-log">{[...post.log].reverse().map((l, i) => <li key={i}><span><b>{l.by}</b> {l.text}</span><span className="hint">{ago(l.at)}</span></li>)}</ul>;
const Activity = ({ post }: { post: Post }) => <section className="mkp-box" aria-label="Activity"><h2>Activity</h2><Log post={post} /></section>;
