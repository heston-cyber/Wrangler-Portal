// Add media (Figma D6): cuts from Review, files from a project's Dropbox folder, or an upload. It picks; the post keeps a
// link to the cut or the file, not a copy.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { MAX_MEDIA, MAX_PHOTO_BYTES, MAX_VIDEO_BYTES, kindOf } from "../../../../convex/lib/posts";
import { Button, DialogHeader, SkeletonRows, Tabs } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Modal } from "../../../ui/kit";
import { errLine } from "../../../ui/hold";
import { Pic, type Post } from "./parts";

type From = "review" | "dropbox" | "upload";
type File_ = { path: string; name: string; size: number };
type Pick = { key: string; item: { from: "review"; versionId: string } | { from: "dropbox"; projectId: string; path: string; size?: number } };
const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
/** "9:16", "16:9", "1:1", "4:5", or the size itself. */
const shape = (w: number | null, h: number | null) => { if (!w || !h) return null; const r = w / h; return [["9:16", 9 / 16], ["16:9", 16 / 9], ["1:1", 1], ["4:5", 4 / 5]].find(([, x]) => Math.abs(r - (x as number)) < 0.02)?.[0] ?? `${w}×${h}`; };

export function MediaPicker({ post, onClose, onFiles, tell }: { post: Post; onClose: () => void; onFiles: (f: File[]) => void; tell: (t: string) => void }) {
  const add = useMutation(api.posts.addMedia);
  const s = useQuery(api.posts.sources, {});
  const [tab, setTab] = useState<From>(post.canReview ? "review" : post.canDropbox ? "dropbox" : "upload");
  const [projectId, setProject] = useState<string>("");
  const [text, setText] = useState(""), [picks, setPicks] = useState<Pick[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const room = MAX_MEDIA - post.mediaList.length;
  const toggle = (p: Pick) => { setError(null); setPicks((x) => (x.some((y) => y.key === p.key) ? x.filter((y) => y.key !== p.key) : x.length >= room ? (setError(`A post holds up to ${MAX_MEDIA} photos and videos.`), x) : [...x, p])); };
  const nth = (k: string) => { const i = picks.findIndex((x) => x.key === k); return i < 0 ? null : i + 1; };
  const go = async () => {
    setBusy(true); setError(null);
    try { const r = await add({ postId: post._id, items: picks.map((p) => p.item) }); tell(r.back ?? (r.added.length ? `Added ${r.added.length}.` : "They were already on it.")); onClose(); } catch (e) { setError(errLine(e)); setBusy(false); }
  };
  const projects = (s?.projects ?? []).filter((p) => tab !== "dropbox" || p.dropbox);
  // The post's own client's projects first.
  const mine = post.client ? projects.filter((p) => p.clientId === post.client!._id) : [], rest = projects.filter((p) => !mine.includes(p));
  const chosen = projects.find((p) => p._id === projectId);
  return (
    <Modal onClose={onClose} label="Add media" width={760}>
      <div className="crm-dialog mkp-pick">
        <DialogHeader title="Add media" onClose={onClose} />
        <Tabs<From> label="Where from" value={tab} onChange={(t) => { setTab(t); setError(null); }} items={[...(post.canReview ? [{ key: "review" as const, label: "Review" }] : []), ...(post.canDropbox ? [{ key: "dropbox" as const, label: "Dropbox" }] : []), { key: "upload" as const, label: "Upload" }]} />
        {tab === "upload" ? <Upload room={room} onFiles={(f) => { onFiles(f); onClose(); }} /> : (
          <>
            <div className="tools">
              <span className="search"><Icon name="search" size={16} /><input className="input sm" type="search" aria-label="Search" placeholder={tab === "review" ? "Search videos" : "Search files"} value={text} onChange={(e) => setText(e.target.value)} /></span>
              <select className="input sm" aria-label="Project" value={chosen ? projectId : ""} onChange={(e) => setProject(e.target.value)}>
                <option value="">{tab === "review" ? "All projects" : "Pick a project"}</option>
                {mine.length > 0 && <optgroup label={post.client!.name}>{mine.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</optgroup>}
                {mine.length > 0 ? <optgroup label="Other projects">{rest.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</optgroup> : rest.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
              </select>
            </div>
            {tab === "review" ? <Review projectId={chosen ? projectId : ""} text={text} nth={nth} toggle={toggle} />
              : chosen ? <Dropbox key={projectId} projectId={projectId} text={text} nth={nth} toggle={toggle} />
              : <p className="none">{s && !projects.length ? "No project has a Dropbox folder yet." : "Pick a project to see its Dropbox folder."}</p>}
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {tab !== "upload" && <div className="dfoot"><span className="mkp-quiet">{picks.length ? `${picks.length} selected` : ""}</span><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!picks.length} onClick={() => void go()}>Add {picks.length || ""}</Button></div>}
      </div>
    </Modal>
  );
}

function Item({ n, onPick, pic, name, line }: { n: number | null; onPick: () => void; pic: React.ReactNode; name: string; line: string }) {
  return <button type="button" className="it" aria-pressed={n !== null} onClick={onPick}><span className="p">{pic}<span className="tick" aria-hidden>{n}</span></span><span className="nm">{name}</span><span className="hint">{line}</span></button>;
}

function Review({ projectId, text, nth, toggle }: { projectId: string; text: string; nth: (k: string) => number | null; toggle: (p: Pick) => void }) {
  const [asked, setAsked] = useState(text);
  useEffect(() => { const t = window.setTimeout(() => setAsked(text.trim()), 250); return () => window.clearTimeout(t); }, [text]);
  const list = useQuery(api.posts.reviewVideos, { ...(projectId ? { projectId } : {}), ...(asked ? { text: asked } : {}) });
  if (!list) return <SkeletonRows n={3} label="Loading videos" />;
  if (!list.length) return <p className="none">{asked ? "No video has that name." : "No videos are ready in Review here."}</p>;
  return <div className="grid">{list.map((v) => <Item key={v.versionId} n={nth(v.versionId)} onPick={() => toggle({ key: v.versionId, item: { from: "review", versionId: v.versionId } })} pic={<Pic src={v.thumb} kind="video" seconds={v.seconds} className="wide" />} name={v.title} line={[`v${v.number}`, shape(v.width, v.height), projectId ? null : v.project].filter(Boolean).join(" · ")} />)}</div>;
}

const SHOW = 60;
function Dropbox({ projectId, text, nth, toggle }: { projectId: string; text: string; nth: (k: string) => number | null; toggle: (p: Pick) => void }) {
  const list = useAction(api.projects.dropboxFiles), thumbs = useAction(api.posts.dropboxThumbs);
  const [files, setFiles] = useState<File_[] | null>(null), [full, setFull] = useState(false), [error, setError] = useState<string | null>(null), [pics, setPics] = useState<Record<string, string>>({}), [n, setN] = useState(SHOW);
  const asked = useRef(new Set<string>());
  useEffect(() => { let on = true; list({ projectId: projectId as Id<"projects"> }).then((f) => on && (setFull(f.length >= 300), setFiles(f.filter((x) => kindOf(x.name)))), (e) => on && setError(errLine(e))); return () => { on = false; }; }, [projectId, list]);
  const find = text.trim().toLowerCase(), hits = (files ?? []).filter((f) => f.name.toLowerCase().includes(find)), shown = hits.slice(0, n);
  const want = shown.filter((f) => kindOf(f.name) === "photo").map((f) => f.path).join("\n");
  useEffect(() => {
    const left = want.split("\n").filter((p) => p && !asked.current.has(p));
    left.forEach((p) => asked.current.add(p));
    for (let i = 0; i < left.length; i += 25) void thumbs({ projectId, paths: left.slice(i, i + 25) }).then((r) => setPics((x) => ({ ...x, ...Object.fromEntries(r.map((t) => [t.path.toLowerCase(), t.image])) })), () => { /* icons stay */ });
  }, [want, projectId, thumbs]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!files) return <SkeletonRows n={3} label="Loading files" />;
  if (!hits.length) return <p className="none">{find ? "No file has that name." : "No photos or videos in this project's folder. JPG, PNG, MP4 and MOV show here."}</p>;
  return <>
    <div className="grid">{shown.map((f) => <Item key={f.path} n={nth(f.path)} onPick={() => toggle({ key: f.path, item: { from: "dropbox", projectId, path: f.path, size: f.size } })} pic={<Pic src={pics[f.path.toLowerCase()] ?? null} kind={kindOf(f.name)} className="wide" />} name={f.name} line={size(f.size)} />)}</div>
    {full && <p className="mkp-quiet">This folder is large, so only its first 300 files are listed. Upload the one you need if it isn't here.</p>}
    {hits.length > n && <Button size="sm" onClick={() => setN(n + SHOW)}>Show more ({hits.length - n})</Button>}
  </>;
}

function Upload({ room, onFiles }: { room: number; onFiles: (f: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false), [error, setError] = useState<string | null>(null);
  const take = (list: FileList | null) => {
    const files = [...(list ?? [])];
    if (!files.length) return;
    // The server checks each of these again; here it saves sending a file that would be refused.
    const bad = files.map((f) => { const k = kindOf(f.name); return !k ? `${f.name} can't be posted. Use a JPG, PNG or WebP photo, or an MP4 or MOV video.` : f.size > (k === "photo" ? MAX_PHOTO_BYTES : MAX_VIDEO_BYTES) ? (k === "photo" ? `${f.name} is over 30 MB.` : `${f.name} is over 200 MB. Put it in Review or in the project's Dropbox folder and add it from there.`) : null; }).find(Boolean) ?? (files.length > room ? `A post holds up to ${MAX_MEDIA} photos and videos.` : null);
    if (bad) setError(bad); else onFiles(files);
  };
  return (
    <>
      <button type="button" className={`drop${over ? " over" : ""}`} onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}>
        <Icon name="upload" size={24} /><b>Pick photos or videos</b><span>Or drop them here. Photos up to 30 MB, videos up to 200 MB.</span>
      </button>
      <input ref={input} type="file" hidden multiple accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,.m4v" onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
