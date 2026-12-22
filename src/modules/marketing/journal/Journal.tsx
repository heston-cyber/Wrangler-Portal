// Marketing › Journal (D242): "Write blog posts and put them on your website or elsewhere." The words use the Notes
// editor. An article is copied or downloaded to a website and marked published with its address; sending it straight to
// Webflow is the next step (Heston, Dec 22).
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { Editor } from "@tiptap/react";
import { strToU8, zipSync } from "fflate";
import { api } from "../../../../convex/_generated/api";
import { linkProps, navigate } from "../../../lib/router";
import { changedAt } from "../../../lib/noteList";
import { hostOf } from "../../../lib/marketing";
import { htmlPage, markdownFile, parseBody, picturesIn, slug, toHtml, wordCount } from "../../../lib/articleOut";
import { useAutosave } from "../../../lib/useAutosave";
import { Menu, MenuItem, Modal, useConfirm, useToast } from "../../../ui/kit";
import { Button, Card, DialogHeader, EmptyState, PageHeader, PillTabs, SkeletonRows, StatusChip, TextField, type Tone } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import { NoteEditor, swapWords } from "../../work/NoteEditor";
import type { MarketingPageProps } from "../live";
import { Crumbs, Files, Find, HomePick, HomeTag, PICTURES, Said, SaveTrouble, TagField, TitleBox, Unsaved, copyText, plural, useUploads, type Show } from "../shared/parts";

type Full = NonNullable<FunctionReturnType<typeof api.mktJournal.get>>;
type Row = FunctionReturnType<typeof api.mktJournal.list>["articles"][number];
type Status = Row["status"];
const PAGE = "/marketing/journal";
const STATUS: Record<Status, [string, Tone]> = { draft: ["Draft", "neutral"], ready: ["Ready", "warning"], published: ["Published", "success"] };
const NO_TASKS = new Map<string, never>();
const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const download = (name: string, blob: Blob) => { const u = URL.createObjectURL(blob), a = document.createElement("a"); a.href = u; a.download = name; a.click(); window.setTimeout(() => URL.revokeObjectURL(u), 10_000); };

export default function Journal({ id }: MarketingPageProps) {
  const [toast, show] = useToast();
  return <>{id ? <OpenArticle key={id} articleId={id} show={show} /> : <Articles show={show} />}{toast}</>;
}

function Articles({ show }: { show: Show }) {
  const got = useQuery(api.mktJournal.list, {});
  const create = useMutation(api.mktJournal.create);
  const [busy, setBusy] = useState(false), [tab, setTab] = useState<"all" | Status>("all");
  const [typed, setTyped] = useState(""), [asked, setAsked] = useState("");
  useEffect(() => { const h = window.setTimeout(() => setAsked(typed.trim()), 250); return () => clearTimeout(h); }, [typed]);
  const found = useQuery(api.mktJournal.search, asked ? { text: asked } : "skip");
  const last = useRef<Row[]>([]);
  if (found) last.current = found;
  const add = async () => { if (busy) return; setBusy(true); try { navigate(`${PAGE}/${await create({})}`); } catch (e) { show(errLine(e)); setBusy(false); } };
  const all = got?.articles ?? [], count = (s: Status) => all.filter((a) => a.status === s).length;
  const shown = asked ? found ?? last.current : all.filter((a) => tab === "all" || a.status === tab);
  const newOne = <Button variant="primary" icon="plus" loading={busy} onClick={() => void add()}>New article</Button>;
  return (
    <>
      <Crumbs page="Journal" to={PAGE} />
      <div className="wp-page mk-page">
        <PageHeader eyebrow="Marketing" title="Journal" sub="Write articles here, then take them to your website." actions={newOne} />
        {got === undefined ? <Card label="Loading"><SkeletonRows n={4} /></Card> : !all.length ? <div className="wp-tablecard glass"><EmptyState icon="note" title="No articles yet." body="Start one here, or from an idea you've saved." actions={newOne} /></div> : (
          <>
            <div className="mk-bar"><Find value={typed} onChange={setTyped} label="Search articles" />{!asked && <PillTabs label="Which articles" value={tab} onChange={setTab} items={[{ key: "all", label: "All", count: all.length }, { key: "draft", label: "Drafts", count: count("draft") }, { key: "ready", label: "Ready", count: count("ready") }, { key: "published", label: "Published", count: count("published") }]} />}</div>
            {shown.length ? <div className="mk-rows">{shown.map((a) => (
              <a key={a._id} className="mk-row" {...linkProps(`${PAGE}/${a._id}`)}>
                {a.cover ? <img className="pic" src={a.cover} alt="" loading="lazy" /> : <span className="pic"><Icon name="note" size={20} /></span>}
                <span style={{ minWidth: 0 }}><b>{a.title || "Untitled"}</b><p>{a.snippet || "No words yet"}</p><span className="foot"><span>{a.status === "published" && a.publishedOn ? day(a.publishedOn) : `Changed ${changedAt(a.updatedAt)}`}</span>{a.publishedUrl && <span>{hostOf(a.publishedUrl)}</span>}<HomeTag home={a.home} />{a.tags.map((t) => <span key={t}>#{t}</span>)}</span></span>
                <span className="end"><Unsaved id={a._id} /><StatusChip tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</StatusChip></span>
              </a>
            ))}</div> : <p className="mk-none">{asked ? (found === undefined ? "Searching…" : `Nothing found for “${asked}”.`) : "None here."}</p>}
            {got.more && !asked && <p className="mk-none">Older articles aren't listed. Search finds them.</p>}
          </>
        )}
      </div>
    </>
  );
}

function OpenArticle({ articleId, show }: { articleId: string; show: Show }) {
  const a = useQuery(api.mktJournal.get, { articleId });
  if (a) return <Sheet a={a} show={show} />;
  return <><Crumbs page="Journal" to={PAGE} here="" /><div className="wp-page mk-page">{a === undefined ? <SkeletonRows n={6} /> : <EmptyState icon="note" title="This article isn't here." body="It may have been deleted." actions={<Button onClick={() => navigate(PAGE)}>All articles</Button>} />}</div></>;
}

type Doc = Editor["state"]["doc"];
type Words = { title: string; summary: string; body: string | Doc };
const text = (b: Words["body"]) => (typeof b === "string" ? b : JSON.stringify(b.toJSON()));

function Sheet({ a, show }: { a: Full; show: Show }) {
  const save = useMutation(api.mktJournal.save), update = useMutation(api.mktJournal.update), remove = useMutation(api.mktJournal.remove), create = useMutation(api.mktJournal.create), toEmail = useMutation(api.mktThreads.create);
  const up = useUploads("mktArticles", show);
  const [ask, confirmNode] = useConfirm();
  const ed = useRef<Editor | null>(null), cover = useRef<HTMLInputElement>(null);
  const s = useAutosave<Words>({
    id: a._id, value: { title: a.title, summary: a.summary, body: a.body }, rev: a.rev,
    save: (v, rev) => save({ articleId: a._id, rev, title: v.title, summary: v.summary, body: text(v.body) }),
    onSwap: (v) => { if (ed.current && !ed.current.isDestroyed) swapWords(ed.current, text(v.body)); },
    asNew: (v) => create({ title: `${v.title.slice(0, 180) || "Untitled"} (my version)`, summary: v.summary, body: text(v.body) }),
    called: (v) => v.title, say: show,
  });
  const [first] = useState(() => text(s.latest().body)); // the editor reads its words once
  const [fresh, setFresh] = useState<Record<string, string | null>>({});
  const [publishing, setPublishing] = useState(false), [about, setAbout] = useState(false);
  const [words, setWords] = useState(() => wordCount(parseBody(first)));
  const v = s.value;
  const pictures = useMemo(() => new Map<string, string | null>([...Object.entries(fresh), ...a.files.map((f) => [f.id, f.url] as const)]), [fresh, a.files]);
  const change = (p: Omit<Parameters<typeof update>[0], "articleId">, said?: string) => update({ articleId: a._id, ...p }).then(() => { if (said) show(said); return true; }, (e) => { show(errLine(e)); return false; });
  const addFiles = async (files: File[], inline: boolean) => {
    if (up.busy) { show("One moment, the last file is still uploading."); return; }
    for (const m of await up.add(a._id, files, () => inline && s.here())) {
      if (!m.inline) continue;
      if (!s.here()) { show(`${m.name} wasn't put in: you left the article first.`); continue; }
      setFresh((x) => ({ ...x, [m.id]: m.url }));
      ed.current?.chain().focus().insertContent({ type: "noteImage", attrs: { fileId: m.id, alt: m.name.replace(/\.[^.]+$/, "") } }).run();
    }
  };
  // The server deletes the old cover once the new one is on. If the new one can't be, it goes and the old one stays.
  const setCover = async (f: File) => {
    if (!PICTURES.split(",").includes(f.type)) { show("A cover is a picture: PNG, JPEG, GIF, WebP or AVIF."); return; }
    const [m] = await up.add(a._id, [f]);
    if (m && !(await change({ coverId: m.id }))) await up.remove(a._id, m.id);
  };
  const out = () => ({ title: s.latest().title || "Untitled", summary: s.latest().summary, body: text(s.latest().body) });
  // What's copied has no pictures in it: their addresses here stop working when the article or picture is deleted, so a
  // website should never point at them. The download brings the pictures themselves.
  const left = () => { const n = picturesIn(text(s.latest().body), a.files).size; return n ? ` Its ${plural(n, "picture")} ${n === 1 ? "isn't" : "aren't"} in the copy: download the article to get ${n === 1 ? "it" : "them"}.` : ""; };
  const take = async (kind: "md" | "html") => {
    const o = out(), at = picturesIn(o.body, a.files), name = slug(o.title), cover = a.files.find((f) => f.id === a.coverId);
    const page = (kind === "md" ? markdownFile : htmlPage)(o.title, o.summary, o.body, at), type = kind === "md" ? "text/markdown" : "text/html";
    if (!at.size && !cover) { download(`${name}.${kind}`, new Blob([page], { type: `${type};charset=utf-8` })); return; }
    show("Getting its pictures…");
    try {
      const files: Record<string, Uint8Array> = { [`${name}.${kind}`]: strToU8(page) };
      const want = [...at].map(([id, path]) => [a.files.find((f) => f.id === id)!, path] as const);
      if (cover) want.push([cover, `images/cover${/\.[A-Za-z0-9]{1,5}$/.exec(cover.name)?.[0].toLowerCase() ?? ""}`]);
      for (const [f, path] of want) { const r = f.url ? await fetch(f.url) : null; if (!r?.ok) throw new Error(f.name); files[path] = new Uint8Array(await r.arrayBuffer()); }
      download(`${name}.zip`, new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: "application/zip" }));
      show("Downloaded, with its pictures in the images folder.");
    } catch { show("Its pictures couldn't be downloaded. Try again."); }
  };
  const copyRich = async () => {
    const o = out(), html = `<h1>${toHtml(JSON.stringify({ type: "doc", content: [{ type: "text", text: o.title }] }))}</h1>\n${toHtml(o.body)}`;
    try {
      if (!("ClipboardItem" in window)) throw new Error("no rich copy here");
      await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([markdownFile(o.title, "", o.body)], { type: "text/plain" }) })]);
      show(`Copied. Paste it into your website's editor.${left()}`);
    } catch { copyText(html, show, `Copied as HTML.${left()}`); }
  };
  const email = async () => {
    if (s.state !== "saved") { show("One moment, the article is still saving."); return; }
    try { const id = await toEmail({ articleId: a._id }); navigate(`/marketing/threads/${id}`); show(`A draft, not sent.${left() ? " Pictures aren't copied: add them again." : ""}`); } catch (e) { show(errLine(e)); }
  };
  const del = async () => { if (!(await ask({ title: `Delete ${v.title || "this article"}?`, body: `Its words and pictures are deleted for good.${a.status === "published" ? " The copy on your website isn't touched." : ""}`, yes: "Delete", danger: true }))) return; const back = s.drop(); try { await remove({ articleId: a._id }); show("Deleted."); navigate(PAGE); } catch (e) { back(); show(errLine(e)); } };
  const coverFile = a.files.find((f) => f.id === a.coverId), files = a.files.filter((f) => !f.inline && f.id !== a.coverId);
  return (
    <>
      <Crumbs page="Journal" to={PAGE} here={v.title || "Untitled"} />
      <div className="wp-page mk-page reading"><section className="mk-open" style={{ maxWidth: 760 }} aria-label={v.title || "Untitled"}>
        <a className="wp-setback nt-back" {...linkProps(PAGE)}><Icon name="arrow-left" size={20} />Journal</a>
        <header className="nt-head"><Said state={s.state} at={a.updatedAt} /><span className="nt-said mk-count">· {plural(words, "word")}</span><span className="sp" />
          <Menu label="Status" align="end" trigger={(p) => <button {...p} type="button" className="td-home nt-who"><span>{STATUS[a.status][0]}</span><Icon name="chevron-down" size={14} /></button>}>
            <MenuItem checked={a.status === "draft"} onSelect={() => void change({ status: "draft" })}>Draft</MenuItem>
            <MenuItem checked={a.status === "ready"} onSelect={() => void change({ status: "ready" })}>Ready to publish</MenuItem>
            <MenuItem checked={a.status === "published"} onSelect={() => setPublishing(true)}>Published</MenuItem>
          </Menu>
          <Menu label="Take it to your website" align="end" trigger={(p) => <Button {...p} size="sm" variant="primary" icon="share">Use it</Button>}>
            <MenuItem icon={<Icon name="copy" size={16} />} onSelect={() => void copyRich()}>Copy the article</MenuItem>
            <MenuItem icon={<Icon name="copy" size={16} />} onSelect={() => copyText(toHtml(out().body), show, `Copied as HTML.${left()}`)}>Copy as HTML</MenuItem>
            <hr className="sep" />
            <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void take("md")}>Download Markdown</MenuItem>
            <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void take("html")}>Download HTML</MenuItem>
            <hr className="sep" />
            <MenuItem icon={<Icon name="mail" size={16} />} onSelect={() => void email()}>Start an email from it</MenuItem>
            <MenuItem icon={<Icon name="globe" size={16} />} onSelect={() => setPublishing(true)}>{a.status === "published" ? "Where it's published" : "It's published"}</MenuItem>
          </Menu>
          <Menu label="Article options" align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label="Article options"><Icon name="more" size={16} /></button>}>
            <MenuItem icon={<Icon name="image" size={16} />} onSelect={() => cover.current?.click()}>{coverFile ? "Change the cover" : "Add a cover"}</MenuItem>
            <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setAbout(true)}>Tags</MenuItem>
            <hr className="sep" /><MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void del()}>Delete</MenuItem>
          </Menu></header>
        <SaveTrouble s={s} ask={ask} what="article" />
        {a.status === "published" && a.publishedUrl && <p className="mk-hint"><a className="mk-tag" href={a.publishedUrl} target="_blank" rel="noreferrer"><Icon name="external" size={14} /><span>On {hostOf(a.publishedUrl)}{a.publishedOn ? ` since ${day(a.publishedOn)}` : ""}</span></a></p>}
        {coverFile?.url && <div className="mk-cover"><img src={coverFile.url} alt="Cover" /><span className="acts"><Button size="sm" onClick={() => cover.current?.click()}>Change</Button><Button size="sm" onClick={() => void up.remove(a._id, coverFile.id)}>Remove</Button></span></div>}
        <input ref={cover} type="file" hidden accept={PICTURES} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void setCover(f); }} />
        <TitleBox value={v.title} onChange={(title) => s.set({ title })} label="Title" max={200} autoFocus={!a.title && window.innerWidth > 899} />
        <textarea className="mk-sum" rows={1} value={v.summary} maxLength={500} placeholder="A sentence or two for the list and search results" aria-label="Summary" ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }} onChange={(e) => s.set({ summary: e.target.value })} />
        <div className="mk-line"><HomePick home={a.home} onPick={(h) => void change({ home: h && { type: h.type, id: h.id } })} />
          <button type="button" className="nt-fact" onClick={() => setAbout(true)}>{a.tags.length ? a.tags.map((t) => `#${t}`).join(" ") : "# Tags"}</button>
          {a.idea && <a className="mk-tag" {...linkProps(`/marketing/ideas/${a.idea._id}`)}><Icon name="star" size={14} /><span>From {a.idea.name}</span></a>}</div>
        <NoteEditor body={first} pictures={pictures} tasks={NO_TASKS} onReady={(e) => { ed.current = e; }} onChange={(e) => { s.set({ body: e.state.doc }, false); setWords(wordCount(e.getJSON() as never)); }} onFiles={(f, inline) => void addFiles(f, inline)} />
        {(files.length > 0 || up.busy) && <div className="mg-sec nt-files"><h3>Files</h3><Files files={files} onRemove={async (f) => { if (await ask({ title: `Remove ${f.name}?`, body: "The file is deleted from this article.", yes: "Remove", danger: true })) void up.remove(a._id, f.id); }} />{up.busy && <p className="nt-none">Uploading…</p>}</div>}
      </section></div>
      {publishing && <Published a={a} onClose={() => setPublishing(false)} show={show} />}
      {about && <Tags a={a} onClose={() => setAbout(false)} onSave={(tags) => change({ tags })} />}
      {confirmNode}
    </>
  );
}

function Published({ a, onClose, show }: { a: Full; onClose: () => void; show: Show }) {
  const update = useMutation(api.mktJournal.update);
  const [url, setUrl] = useState(a.publishedUrl ?? ""), [on, setOn] = useState(a.publishedOn ?? today()), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const go = async () => { setBusy(true); setErr(""); try { await update({ articleId: a._id, status: "published", publishedUrl: url, publishedOn: on }); show("Marked as published."); onClose(); } catch (e) { setErr(errLine(e)); setBusy(false); } };
  return (
    <Modal onClose={onClose} label="Published" width={460}>
      <form className="mk-dlg" onSubmit={(e) => { e.preventDefault(); if (!busy) void go(); }}>
        <DialogHeader eyebrow="Journal" title="Where is it published?" body="This only records it here. It doesn't put anything on your website." onClose={onClose} />
        <TextField label="Address (optional)" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2000} placeholder="yoursite.com/journal/…" autoFocus />
        <TextField label="Date" type="date" value={on} onChange={(e) => setOn(e.target.value)} />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy}>Mark as published</Button></div>
      </form>
    </Modal>
  );
}
function Tags({ a, onClose, onSave }: { a: Full; onClose: () => void; onSave: (t: string[]) => Promise<boolean> }) {
  const [tags, setTags] = useState(a.tags), [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); if (await onSave(tags)) onClose(); else setBusy(false); };
  return <Modal onClose={onClose} label="Tags" width={440}><div className="mk-dlg"><DialogHeader eyebrow="Journal" title="Tags" onClose={onClose} /><TagField tags={tags} onChange={setTags} /><div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void go()}>Save</Button></div></div></Modal>;
}
