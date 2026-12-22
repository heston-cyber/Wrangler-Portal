// "Time to post on TikTok" (MK4, Dec 22; Figma D11 and P4): everything ready for a person to post it themselves. Opens from
// the reminder's link (?post=now) and from the post. One platform at a time; after one is marked, the next one shows.
import { useState } from "react";
import { useAction, useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { PLATFORM_NAMES, captionFor, youtubeTitle, type Place, type Platform } from "../../../../convex/lib/posts";
import { Button, DialogHeader } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Modal } from "../../../ui/kit";
import { errLine } from "../../../ui/hold";
import { bytesText, canStreamToDisk, downloadOne, downloadWithoutSaveBox, savedText } from "../../../lib/download";
import { clockText } from "../../../lib/format";
import { Pic, timeText, today, whenText, type MediaItem, type Post } from "./parts";

const OPEN: Record<Platform, string> = { tiktok: "https://www.tiktok.com/upload", instagram: "https://www.instagram.com/", youtube: "https://studio.youtube.com/" };
/** What a person can still post themselves. */
export const toPost = (post: Pick<Post, "sends">): Platform[] => post.sends.filter((s) => s.state !== "sending").map((s) => s.platform);

export function Reminder({ post, onClose, tell }: { post: Post; onClose: () => void; tell: (t: string) => void }) {
  const left = toPost(post), at = left[0];
  if (!at) return null;
  return <One key={at} post={post} platform={at} more={left.length - 1} onClose={onClose} tell={tell} />;
}

function One({ post, platform, more, onClose, tell }: { post: Post; platform: Platform; more: number; onClose: () => void; tell: (t: string) => void }) {
  const mark = useMutation(api.posts.markPosted), later = useMutation(api.publish.remindLater);
  const [url, setUrl] = useState(""), [busy, setBusy] = useState<"mark" | "later" | null>(null), [error, setError] = useState<string | null>(null);
  const name = PLATFORM_NAMES[platform], place = post.places.find((p) => p.platform === platform) as Place | undefined;
  const story = platform === "instagram" && place?.format === "story", caption = story ? "" : captionFor(post.words, platform), title = platform === "youtube" ? youtubeTitle(post.words) : "";
  const send = post.sends.find((s) => s.platform === platform), many = post.mediaList.length > 1, photos = post.mediaList.every((m) => m.kind === "photo");
  const passed = !!post.at && Date.now() - post.at > 60 * 60_000;
  const why = platform === "tiktok" ? "TikTok doesn't let apps post for you, so it's ready for you to post." : `${send?.text ? `${send.text} ` : ""}It's ready for you to post.`;
  const when = post.day ? ` (${post.day === today() && post.time ? `today, ${timeText(post.time)}` : whenText(post, { weekday: true })})` : "";
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); tell(`${what} copied.`); } catch { setError("It couldn't be copied. Select the words and copy them yourself."); } };
  const run = async (what: "mark" | "later", f: () => Promise<void>) => { setBusy(what); setError(null); try { await f(); } catch (e) { setError(errLine(e)); } finally { setBusy(null); } };
  return (
    <Modal onClose={onClose} label={`Time to post on ${name}`} width={520}>
      <form className="crm-dialog mkp-due" onSubmit={(e) => { e.preventDefault(); void run("mark", async () => {
        await mark({ postId: post._id, places: [{ platform, ...(url.trim() ? { url: url.trim() } : {}) }] });
        tell(`Marked as posted on ${name}.`); if (!more) onClose();
      }); }}>
        <DialogHeader title={`Time to post on ${name}`} body={`“${post.title || "Untitled post"}” ${passed ? "was" : "is"} due${passed ? "" : " now"}${when}. ${why}`} onClose={onClose} />
        {send?.unsure && <p className="mkp-warn"><Icon name="alert" size={16} />It may already be on {name}. Look there before you post it again.</p>}
        <ol>
          <li><b className="no">1</b><div className="step"><h3>Save the {photos ? (many ? "photos" : "photo") : many ? "files" : "video"}</h3>
            {post.mediaList.map((m) => <Save key={m.id} post={post} m={m} />)}</div></li>
          <li><b className="no">2</b><div className="step"><h3>{story ? "No caption needed" : title ? "Copy the title and description" : "Copy the caption"}</h3>
            {story && <p className="mkp-quiet">An Instagram Story has no caption.</p>}
            {title && <div className="words"><p>{title}</p><Button size="sm" icon="copy" onClick={() => void copy(title, "Title")}>Copy title</Button></div>}
            {!story && (caption.trim() ? <div className="words"><p>{caption}</p><Button size="sm" icon="copy" onClick={() => void copy(caption, title ? "Description" : "Caption")}>{title ? "Copy description" : "Copy caption"}</Button></div> : <p className="mkp-quiet">It has no caption.</p>)}</div></li>
          <li><b className="no">3</b><div className="step"><h3>Post it on {name}</h3>
            <a className="btn sm open" href={OPEN[platform]} target="_blank" rel="noreferrer noopener"><Icon name="external" size={16} />Open {name}</a>
            <label className="mkp-field"><span className="mkp-label">Link to the post (optional)</span><input className="input" type="url" inputMode="url" value={url} placeholder={`Paste the ${name} link`} onChange={(e) => setUrl(e.target.value)} /></label></div></li>
        </ol>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot">
          <Button variant="ghost" loading={busy === "later"} disabled={!!busy} onClick={() => void run("later", async () => { await later({ postId: post._id }); tell("You'll be reminded in an hour."); onClose(); })}>Remind me in 1 hour</Button>
          <Button variant="primary" type="submit" loading={busy === "mark"} disabled={!!busy}>Mark as posted</Button>
        </div>
      </form>
    </Modal>
  );
}

function Save({ post, m }: { post: Post; m: MediaItem }) {
  const link = useAction(api.publish.saveLink);
  const [part, setPart] = useState<string | null>(null), [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const save = async () => {
    setPart("Starting…"); setSaid(null);
    const show = (p: { done: number; total: number }) => setPart(p.total ? `${Math.round((p.done / p.total) * 100)}%` : bytesText(p.done));
    const get = () => link({ postId: post._id, mediaId: m.id });
    const name = m.kind === "video" && m.source === "review" ? `${m.name}${m.version ? ` v${m.version}` : ""}.mp4` : m.name;
    try {
      const how = canStreamToDisk() ? ((await downloadOne(async () => (await get()).url, name, null, show)) ? "saved" as const : null) : await downloadWithoutSaveBox(get, name, null, show);
      if (how) setSaid({ text: savedText({ how, copy: null }) });
    } catch (e) { setSaid({ text: errLine(e), bad: true }); } finally { setPart(null); }
  };
  return (
    <div className="file">
      <Pic src={m.thumb} kind={m.kind} className="sq" />
      <span className="txt"><b>{m.name}</b><span className={`hint${said?.bad ? " over" : ""}`} role="status">{said?.text ?? ([m.version ? `Version ${m.version}` : null, m.seconds ? clockText(m.seconds) : null].filter(Boolean).join(" · ") || (m.kind === "photo" ? "Photo" : "Video"))}</span></span>
      <Button size="sm" icon="download" loading={part !== null} disabled={m.gone} onClick={() => void save()}>{part ?? "Download"}</Button>
    </div>
  );
}
