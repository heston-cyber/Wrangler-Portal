// Marketing › Threads (D242): "Email and text blasts to your contacts." Email first (Heston, Dec 22); texts come later.
// Write an email, choose who it's for, look at it as they'll see it, and press Send. The list holds only people who
// asked to hear from the business.
import { useMemo, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { Editor } from "@tiptap/react";
import { api } from "../../../../convex/_generated/api";
import { linkProps, navigate } from "../../../lib/router";
import { changedAt } from "../../../lib/noteList";
import { looksLikeLink } from "../../../lib/marketing";
import { useAutosave } from "../../../lib/useAutosave";
import { Menu, MenuItem, Modal, useConfirm, useToast } from "../../../ui/kit";
import { Button, ButtonLink, Card, DialogHeader, EmptyState, PageHeader, SkeletonRows, StatusChip, TextField, type Tone } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import { NoteEditor, swapWords } from "../../work/NoteEditor";
import type { MarketingPageProps } from "../live";
import { Crumbs, Part, Said, SaveTrouble, TitleBox, Unsaved, useUploads, type Show } from "../shared/parts";
import { People, num } from "./People";

type Full = NonNullable<FunctionReturnType<typeof api.mktThreads.get>>;
type Row = FunctionReturnType<typeof api.mktThreads.list>["blasts"][number];
const PAGE = "/marketing/threads", NO_TASKS = new Map<string, never>();
const STATUS: Record<Row["status"], [string, Tone]> = { draft: ["Draft", "neutral"], sending: ["Sending", "warning"], stopped: ["Stopped", "danger"], sent: ["Sent", "success"] };
const when = (t: number) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const forWho = (tags: string[]) => (tags.length ? tags.map((t) => `#${t}`).join(", ") : "Everyone");
const persons = (n: number) => `${num(n)} ${n === 1 ? "person" : "people"}`;

export default function Threads({ id, params }: MarketingPageProps) {
  const [toast, show] = useToast();
  return <>{id ? <OpenBlast key={id} blastId={id} show={show} /> : <Home tab={params.get("tab") === "people" ? "people" : "emails"} show={show} />}{toast}</>;
}

function Home({ tab, show }: { tab: "emails" | "people"; show: Show }) {
  const create = useMutation(api.mktThreads.create);
  const [busy, setBusy] = useState(false), [adding, setAdding] = useState(false);
  const add = async () => { if (busy) return; setBusy(true); try { navigate(`${PAGE}/${await create({})}`); } catch (e) { show(errLine(e)); setBusy(false); } };
  const newOne = <Button variant="primary" icon="plus" loading={busy} onClick={() => void add()}>New email</Button>;
  return (
    <>
      <Crumbs page="Threads" to={PAGE} />
      <div className="wp-page mk-page">
        <PageHeader eyebrow="Marketing" title="Threads" sub="Email the people who asked to hear from you." actions={tab === "people" ? <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add people</Button> : newOne} />
        <nav className="mk-tabs" aria-label="Threads">{([["emails", "Emails", PAGE], ["people", "People", `${PAGE}?tab=people`]] as const).map(([k, label, to]) => <a key={k} {...linkProps(to)} aria-current={k === tab ? "page" : undefined}>{label}</a>)}</nav>
        {tab === "people" ? <People show={show} adding={adding} setAdding={setAdding} /> : <Emails newOne={newOne} />}
      </div>
    </>
  );
}

function Emails({ newOne }: { newOne: React.ReactNode }) {
  const got = useQuery(api.mktThreads.list, {});
  if (got === undefined) return <Card label="Loading"><SkeletonRows n={4} /></Card>;
  if (!got.blasts.length) return <div className="wp-tablecard glass"><EmptyState icon="mail" title="No emails yet." body="Write one here, then choose who on your list gets it. Nothing goes out until you press Send." actions={newOne} /></div>;
  return (
    <>
      <div className="mk-rows">{got.blasts.map((b) => (
        <a key={b._id} className="mk-row plain" {...linkProps(`${PAGE}/${b._id}`)}>
          <span style={{ minWidth: 0 }}><b>{b.subject || "No subject"}</b><p>{b.snippet || "No words yet"}</p>
            <span className="foot"><span>{forWho(b.tags)}</span><span>{b.status === "draft" ? `Changed ${changedAt(b.updatedAt)}` : `${num(b.counts.sent)} of ${num(b.counts.total)} sent`}</span>{b.startedAt && <span>{when(b.startedAt)}</span>}</span></span>
          <span className="end"><Unsaved id={b._id} /><StatusChip tone={STATUS[b.status][1]}>{STATUS[b.status][0]}</StatusChip></span>
        </a>
      ))}</div>
      {got.more && <p className="mk-none">Older emails aren't listed.</p>}
    </>
  );
}

function OpenBlast({ blastId, show }: { blastId: string; show: Show }) {
  const b = useQuery(api.mktThreads.get, { blastId });
  if (b) return b.status === "draft" ? <Draft b={b} show={show} /> : <Sent b={b} show={show} />;
  return <><Crumbs page="Threads" to={PAGE} here="" /><div className="wp-page mk-page">{b === undefined ? <SkeletonRows n={6} /> : <EmptyState icon="mail" title="This email isn't here." body="It may have been deleted." actions={<Button onClick={() => navigate(PAGE)}>All emails</Button>} />}</div></>;
}

// ---------- writing one ----------

type Doc = Editor["state"]["doc"];
type Words = { subject: string; preview: string; body: string | Doc; button: { label: string; url: string }; tags: string[]; everyone: boolean };
const text = (b: Words["body"]) => (typeof b === "string" ? b : JSON.stringify(b.toJSON()));
/** Only a whole address is saved; a half-typed one waits, and the field says so. */
const buttonOf = (b: Words["button"]) => (looksLikeLink(b.url) ? b : null);

function Draft({ b, show }: { b: Full; show: Show }) {
  const save = useMutation(api.mktThreads.save), create = useMutation(api.mktThreads.create), remove = useMutation(api.mktThreads.remove);
  const up = useUploads("mktBlasts", show);
  const [ask, confirmNode] = useConfirm();
  const ed = useRef<Editor | null>(null);
  const s = useAutosave<Words>({
    id: b._id, value: { subject: b.subject, preview: b.preview, body: b.body, button: b.button ?? { label: "", url: "" }, tags: b.tags, everyone: false }, rev: b.rev,
    save: (v, rev) => save({ blastId: b._id, rev, subject: v.subject, preview: v.preview, body: text(v.body), button: buttonOf(v.button), tags: v.tags, ...(v.everyone ? { everyone: true } : {}) }),
    onSwap: (v) => { if (ed.current && !ed.current.isDestroyed) swapWords(ed.current, text(v.body)); },
    asNew: (v) => create({ copyOf: b._id, subject: `${v.subject.slice(0, 180) || "No subject"} (my version)`, preview: v.preview, body: text(v.body) }),
    called: (v) => v.subject, say: show,
  });
  const [first] = useState(() => text(s.latest().body)); // the editor reads its words once
  const [fresh, setFresh] = useState<Record<string, string | null>>({}), [open, setOpen] = useState<"look" | "send" | null>(null);
  const v = s.value, badLink = !!v.button.url.trim() && !looksLikeLink(v.button.url);
  const pictures = useMemo(() => new Map<string, string | null>([...Object.entries(fresh), ...b.files.map((f) => [f.id, f.url] as const)]), [fresh, b.files]);
  const reach = useQuery(api.mktPeople.reach, { tags: v.tags, ...(b.leaveOut && !v.everyone ? { blastId: b._id } : {}) });
  const addFiles = async (files: File[], inline: boolean) => {
    if (!inline) { show("Emails can't carry files. Put it in a page or packet and link to it."); return; }
    if (up.busy) { show("One moment, the last picture is still uploading."); return; }
    for (const m of await up.add(b._id, files, () => true)) {
      if (!s.here()) { show(`${m.name} wasn't put in: you left the email first.`); continue; }
      setFresh((x) => ({ ...x, [m.id]: m.url }));
      ed.current?.chain().focus().insertContent({ type: "noteImage", attrs: { fileId: m.id, alt: m.name.replace(/\.[^.]+$/, "") } }).run();
    }
  };
  const go = (what: "look" | "send") => { if (s.state !== "saved") s.retry(); setOpen(what); };
  const del = async () => { if (!(await ask({ title: `Delete ${v.subject || "this email"}?`, body: "It hasn't been sent. Its words and pictures are deleted for good.", yes: "Delete", danger: true }))) return; const undo = s.drop(); try { await remove({ blastId: b._id }); show("Deleted."); navigate(PAGE); } catch (e) { undo(); show(errLine(e)); } };
  return (
    <>
      <Crumbs page="Threads" to={PAGE} here={v.subject || "No subject"} />
      <div className="wp-page mk-page reading"><section className="mk-open" style={{ maxWidth: 760 }} aria-label={v.subject || "New email"}>
        <a className="wp-setback nt-back" {...linkProps(PAGE)}><Icon name="arrow-left" size={20} />Threads</a>
        <header className="nt-head"><Said state={s.state} at={b.updatedAt} /><span className="sp" />
          <Button size="sm" icon="eye" className="mk-count" onClick={() => go("look")}>Preview</Button>
          <Button size="sm" variant="primary" icon="send" onClick={() => go("send")}>Send…</Button>
          <Menu label="Email options" align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label="Email options"><Icon name="more" size={16} /></button>}>
            <MenuItem icon={<Icon name="eye" size={16} />} onSelect={() => go("look")}>Preview</MenuItem>
            <hr className="sep" /><MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void del()}>Delete</MenuItem>
          </Menu></header>
        <SaveTrouble s={s} ask={ask} what="email" />
        <div className="mk-line"><AudiencePick tags={v.tags} onPick={(tags) => s.set({ tags })} /><span className="mk-hint">{reach === undefined ? "" : reach ? `${persons(reach)} on your list` : <>Nobody on your list yet. <a {...linkProps(`${PAGE}?tab=people`)}>Add people</a></>}</span></div>
        {b.leaveOut && !v.everyone && <p className="mk-hint">Everyone who got the one you copied is left out. <button type="button" className="mk-say" onClick={() => s.set({ everyone: true })}>Include them</button></p>}
        <TitleBox value={v.subject} onChange={(subject) => s.set({ subject })} label="Subject" placeholder="Subject" max={200} autoFocus={!b.subject && window.innerWidth > 899} />
        <textarea className="mk-sum" rows={1} value={v.preview} maxLength={200} placeholder="The line that shows after the subject in their inbox" aria-label="Preview line" ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }} onChange={(e) => s.set({ preview: e.target.value.replace(/\n/g, " ") })} />
        <div className="mk-line"><button type="button" className="nt-fact" onClick={() => ed.current?.chain().focus().insertContent("{first name}").run()}><Icon name="user" size={14} /> Add their first name</button></div>
        <NoteEditor body={first} pictures={pictures} tasks={NO_TASKS} onReady={(e) => { ed.current = e; }} onChange={(e) => s.set({ body: e.state.doc }, false)} onFiles={(f, inline) => void addFiles(f, inline)} />
        {up.busy && <p className="nt-none">Uploading…</p>}
        <Part title="Button" note="Optional. It goes under your words.">
          <div className="mk-two"><TextField label="It says" value={v.button.label} maxLength={60} placeholder="See the new work" onChange={(e) => s.set({ button: { ...v.button, label: e.target.value } })} />
            <TextField label="It opens" inputMode="url" value={v.button.url} maxLength={2000} placeholder="yoursite.com/work" error={badLink ? "That isn't a whole web address yet." : undefined} onChange={(e) => s.set({ button: { ...v.button, url: e.target.value } })} /></div>
        </Part>
      </section></div>
      {open && <Look b={b} saved={s.state === "saved"} send={open === "send"} reach={reach} tags={v.tags} badLink={badLink} onClose={() => setOpen(null)} show={show} />}
      {confirmNode}
    </>
  );
}

function AudiencePick({ tags, onPick }: { tags: string[]; onPick: (t: string[]) => void }) {
  return <span className="mk-home"><Menu label="Who gets it" trigger={(p) => <button {...p} type="button" className="td-home"><Icon name="user" size={14} /><span>To: {forWho(tags)}</span><Icon name="chevron-down" size={14} /></button>}><AudienceList tags={tags} onPick={onPick} /></Menu></span>;
}
function AudienceList({ tags, onPick }: { tags: string[]; onPick: (t: string[]) => void }) {
  const got = useQuery(api.mktPeople.list, {}); // asked only while the menu is open
  const has = (t: string) => tags.some((x) => x.toLowerCase() === t.toLowerCase());
  return (
    <>
      <MenuItem checked={!tags.length} onSelect={() => onPick([])}>Everyone{got ? ` (${num(got.on)})` : ""}</MenuItem>
      {!!got?.tags.length && <hr className="sep" />}
      <div className="nt-options">{got?.tags.map((t) => <MenuItem key={t.name} keepOpen checked={has(t.name)} onSelect={() => onPick(has(t.name) ? tags.filter((x) => x.toLowerCase() !== t.name.toLowerCase()) : [...tags, t.name].slice(0, 10))}>#{t.name} ({num(t.count)})</MenuItem>)}</div>
      {got && !got.tags.length && <p className="nt-none">Tag people on your list to email only some of them.</p>}
    </>
  );
}

/** The email as they'll get it. With `send`, the last look before it goes: who, how many, and the button that does it. */
function Look({ b, saved, send, reach, tags, badLink, onClose, show }: { b: Full; saved: boolean; send: boolean; reach: number | undefined; tags: string[]; badLink: boolean; onClose: () => void; show: Show }) {
  const m = useQuery(api.mktThreads.preview, { blastId: b._id });
  const test = useAction(api.mktThreads.test), go = useMutation(api.mktThreads.send);
  const [busy, setBusy] = useState<"test" | "send" | null>(null), [err, setErr] = useState("");
  const run = async (what: "test" | "send") => {
    setBusy(what); setErr("");
    try {
      if (what === "test") show(`A test is on its way to ${(await test({ blastId: b._id })).to}.`);
      else { await go({ blastId: b._id, rev: b.rev, count: reach ?? 0 }); onClose(); show("Sending."); return; }
    } catch (e) { setErr(errLine(e)); }
    setBusy(null);
  };
  const missing = [
    !b.ready.sender && <li key="s">Email blasts need their own sending address. It isn't set up yet, so nothing can go out.</li>,
    !b.ready.address && <li key="a">Your postal address is missing. Every marketing email has to show one. <a {...linkProps("/settings/business")}>Add it in Settings</a></li>,
    !b.subject.trim() && <li key="t">It has no subject.</li>, badLink && <li key="l">The button's web address isn't whole, so the button is left out.</li>,
    m?.heavy && <li key="h">It's too long: Gmail cuts off the end. Shorten it, or link to the rest.</li>,
    send && reach === 0 && <li key="n">Nobody on your list would get it.</li>, send && !b.owner && <li key="o">Only the owner can press Send.</li>,
  ].filter(Boolean);
  const stuck = !saved || !m || !reach || !b.owner || !b.ready.sender || !b.ready.address || !b.subject.trim() || badLink || m.heavy;
  return (
    <Modal onClose={onClose} label={send ? "Send this email" : "Preview"} width={720}>
      <div className="mk-dlg">
        <DialogHeader eyebrow="Threads" title={send ? "Send this email?" : "How it will look"} body={send ? `It goes to ${reach === undefined ? "…" : persons(reach)} (${forWho(tags)}). It can't be taken back.` : undefined} onClose={onClose} />
        {missing.length > 0 && <ul className="mk-missing">{missing}</ul>}
        {m ? <div className="mk-mail"><dl><dt>From</dt><dd>{m.from}</dd><dt>Subject</dt><dd>{m.subject || "No subject"}</dd><dt>Replies go to</dt><dd>{m.replyTo}</dd></dl><iframe title="The email" sandbox="" srcDoc={m.html} /></div> : <SkeletonRows n={5} />}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant={send ? "ghost" : "secondary"} loading={busy === "test"} disabled={!!busy || !saved || !b.ready.sender || !b.ready.address} onClick={() => void run("test")}>Send me a test</Button><span className="sp" /><Button variant="ghost" onClick={onClose}>{send ? "Not yet" : "Close"}</Button>
          {send && <Button variant="primary" icon="send" loading={busy === "send"} disabled={!!busy || stuck} onClick={() => void run("send")}>{!saved ? "Saving…" : reach ? `Send to ${persons(reach)}` : "Send"}</Button>}</div>
      </div>
    </Modal>
  );
}

// ---------- one that was sent ----------

function Sent({ b, show }: { b: Full; show: Show }) {
  const m = useQuery(api.mktThreads.preview, { blastId: b._id });
  const stop = useMutation(api.mktThreads.stop), carryOn = useMutation(api.mktThreads.carryOn), create = useMutation(api.mktThreads.create);
  const [ask, confirmNode] = useConfirm();
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>) => { setBusy(true); try { await f(); } catch (e) { show(errLine(e)); } setBusy(false); };
  const c = b.counts, facts: [string, number][] = [["Sent", c.sent], ["Unsubscribed", c.off], ["Didn't arrive", c.bounced + c.failed], ["Marked as spam", c.complained]];
  return (
    <>
      <Crumbs page="Threads" to={PAGE} here={b.subject} />
      <div className="wp-page mk-page reading"><section className="mk-open" style={{ maxWidth: 760 }} aria-label={b.subject}>
        <a className="wp-setback nt-back" {...linkProps(PAGE)}><Icon name="arrow-left" size={20} />Threads</a>
        <header className="nt-head"><StatusChip tone={STATUS[b.status][1]}>{STATUS[b.status][0]}</StatusChip>{b.startedAt && <span className="nt-said">{when(b.startedAt)}</span>}<span className="sp" />
          {b.status === "sending" && <Button size="sm" loading={busy} onClick={async () => { if (await ask({ title: "Stop sending?", body: `${persons(c.sent)} already have it. Anyone in the group going out now still gets it.`, yes: "Stop", danger: true })) void run(() => stop({ blastId: b._id })); }}>Stop</Button>}
          {b.status === "stopped" && b.owner && !b.halted && c.sent + c.failed < c.total && <Button size="sm" variant="primary" loading={busy} onClick={async () => { if (await ask({ title: "Carry on sending?", body: `It goes to the rest of the ${persons(c.total)} it was for. Nobody gets it twice.`, yes: "Carry on" })) void run(() => carryOn({ blastId: b._id })); }}>Carry on</Button>}
          <Button size="sm" icon="copy" loading={busy} onClick={() => void run(async () => { navigate(`${PAGE}/${await create({ copyOf: b._id })}`); show("Copied as a new draft. Pictures aren't copied: add them again."); })}>Copy</Button></header>
        <h1 className="mk-h1">{b.subject}</h1>
        <p className="mk-hint">{forWho(b.tags)} · {b.status === "sending" ? `${num(c.sent)} of ${num(c.total)} so far${b.nextAt ? `. The rest go at about ${new Date(b.nextAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}, once we've seen that these arrive` : ""}` : `for ${persons(c.total)}`}</p>
        {b.note && <div className="nt-warn" role="status"><p>{b.note}</p></div>}
        <dl className="mk-facts">{facts.map(([k, n]) => <div key={k}><dd>{num(n)}</dd><dt>{k}</dt></div>)}</dl>
        {m ? <div className="mk-mail"><iframe title="The email" sandbox="" srcDoc={m.html} /></div> : <SkeletonRows n={5} />}
        <p className="mk-hint">Replies go to your own inbox. <ButtonLink to={`${PAGE}?tab=people`} variant="ghost" size="sm" iconEnd={false}>See your list</ButtonLink></p>
      </section></div>
      {confirmNode}
    </>
  );
}
