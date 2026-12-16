// Nov 30 (Heston, approved): rename a video from its page, the library or the Register. The title and, for a numbered video,
// the short title (the part of its file names) save together or not at all. Only future file names change.
import { useState } from "react";
import { Icon } from "../../ui/Icon";
import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Modal } from "../../ui/kit";
import { errText } from "../../lib/errText";
import { REGISTER_ON } from "../../../convex/lib/register";

export function RenameVideo({ videoId, title, shortTitle, onClose }: { videoId: Id<"videos">; title: string; shortTitle: string | null; onClose: () => void }) {
  const rename = useMutation(api.library.renameVideo);
  const [t, setT] = useState(title);
  const [st, setSt] = useState(shortTitle ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={onClose} label="Rename video">
      <form style={{ display: "grid", gap: 18 }} onSubmit={async (e) => {
        e.preventDefault();
        if (!t.trim() || busy) return;
        setBusy(true);
        try {
          await rename({ videoId, title: t, ...(REGISTER_ON && shortTitle !== null ? { shortTitle: st } : {}) });
          onClose();
        } catch (err) { setError(errText(err)); setBusy(false); }
      }}>
        <div className="dhead"><h2 className="headline">Rename video.</h2><button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button></div>
        <label className="field"><span className="label">Title</span><input className="input" value={t} onChange={(e) => setT(e.target.value)} autoFocus /></label>
        {!REGISTER_ON && <p className="caption secondary" style={{ margin: "-8px 0 0" }}>Its Dropbox folder is renamed with it when "Folders follow the portal" is on (Settings › Dropbox).</p>}
        {REGISTER_ON && shortTitle !== null && (
          <label className="field">
            <span className="label">Short title (file names from the next render on)</span>
            <input className="input mono" value={st} onChange={(e) => setSt(e.target.value)} spellCheck={false} />
          </label>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" type="submit" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}
