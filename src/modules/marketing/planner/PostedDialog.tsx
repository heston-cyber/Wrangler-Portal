import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { PLATFORM_NAMES, type Platform } from "../../../../convex/lib/posts";
import { Button, DialogHeader } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Modal } from "../../../ui/kit";
import { errLine } from "../../../ui/hold";
import { Marks, nameOf, type Row } from "./parts";

/** You posted it yourself: where, and (if you like) the link to it. */
export function PostedDialog({ post, onClose, onDone }: { post: Pick<Row, "_id" | "title" | "places" | "posted">; onClose: () => void; onDone: (text: string) => void }) {
  const mark = useMutation(api.posts.markPosted);
  const left = post.places.filter((p) => !post.posted.includes(p.platform));
  const [on, setOn] = useState<Partial<Record<Platform, boolean>>>(() => Object.fromEntries(left.map((p) => [p.platform, true])));
  const [url, setUrl] = useState<Partial<Record<Platform, string>>>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const chosen = left.filter((p) => on[p.platform]);
  return (
    <Modal onClose={onClose} label="Mark as posted" width={480}>
      <form className="crm-dialog" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try {
          const r = await mark({ postId: post._id, places: chosen.map((p) => ({ platform: p.platform, ...(url[p.platform]?.trim() ? { url: url[p.platform]!.trim() } : {}) })) });
          onDone(r.status === "posted" ? "Marked as posted." : "Saved. It's Posted when every platform is ticked."); onClose();
        } catch (x) { setError(errLine(x)); setBusy(false); }
      }}>
        <DialogHeader title="Where did you post it?" body={`Nothing is sent from here. It keeps “${nameOf(post)}” as a record.`} onClose={onClose} />
        {!left.length && <p className="secondary">Pick where it goes on the post first.</p>}
        {left.map((p) => (
          <div key={p.platform} className="mkp-posted">
            <label className="check"><input type="checkbox" checked={!!on[p.platform]} onChange={(e) => setOn({ ...on, [p.platform]: e.target.checked })} /><span className="box" aria-hidden>{on[p.platform] && <Icon name="check" size={14} plain style={{ color: "var(--on-accent)", ["--icon-ground" as string]: "var(--accent)" }} />}</span><Marks places={[p]} size={16} />{PLATFORM_NAMES[p.platform]}</label>
            {on[p.platform] && <input className="input sm" type="url" inputMode="url" aria-label={`Link to it on ${PLATFORM_NAMES[p.platform]} (optional)`} placeholder="Link to it (optional)" value={url[p.platform] ?? ""} onChange={(e) => setUrl({ ...url, [p.platform]: e.target.value })} />}
          </div>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!chosen.length}>Mark as posted</Button></div>
      </form>
    </Modal>
  );
}
