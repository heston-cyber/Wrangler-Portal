// The Versions tab: every version of the video, newest first, with what changed and its notes.
import { useState } from "react";
import { Icon } from "../../../ui/Icon";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { navigate } from "../../../lib/router";
import { ago, sizeText, statusChip, transcriptChip, uploadText } from "../../../lib/format";
import type { UploadState } from "../../../lib/uploads";
import { Menu, MenuItem, Modal, Spinner } from "../../../ui/kit";
import { deliveryWarning, type InDelivery } from "../../delivery/FromReview";

type VideoData = NonNullable<FunctionReturnType<typeof api.library.video>>;
export type Version = VideoData["versions"][number];

export type ApprovalTag = { versionNumber: number; name: string; at: number; mine: boolean };
export function VersionsList({ videoId, versions, current, uploads, owner = true, open, approvals, inDelivery, onDeliver }: { inDelivery?: InDelivery[]; onDeliver?: (n: number) => void; videoId: string; versions: Version[]; current: number | null; uploads: UploadState[]; owner?: boolean; open?: (n: number) => void; approvals?: ApprovalTag[] }) {
  const active = uploads.filter((u) => u.status !== "done");
  return (
    <div className="vlist">
      {active.map((u) => (
        <div key={u.key} className="vcard rect">
          <span style={{ fontSize: 12.5 }}><b style={{ fontWeight: 500 }}>v{u.versionNumber ?? "…"} · {u.fileName}</b></span>
          <span className="secondary busyline" style={{ fontSize: 12 }}>{u.status !== "failed" && <Spinner />}{uploadText(u.status, u.sent, u.total, u.error)}</span>
          <div className="progress"><i style={{ width: `${u.total ? (100 * u.sent) / u.total : 0}%` }} /></div>
        </div>
      ))}
      {[...versions].reverse().map((v) => <VersionItem shown={(inDelivery ?? []).filter((x) => x.number === v.number)} onDeliver={onDeliver} approvals={(approvals ?? []).filter((a) => a.versionNumber === v.number)} key={v._id} videoId={videoId} v={v} current={v.number === current} owner={owner} openIt={open} />)}
      {versions.length === 0 && active.length === 0 && <p className="caption" style={{ padding: 12 }}>{owner ? "No versions yet. Use + to upload the first one." : "No versions yet."}</p>}
    </div>
  );
}

function VersionItem({ videoId, v, current, owner, openIt, approvals, shown, onDeliver }: { shown: InDelivery[]; onDeliver?: (n: number) => void; videoId: string; v: Version; current: boolean; owner: boolean; openIt?: (n: number) => void; approvals: ApprovalTag[] }) {
  const save = useMutation(api.library.setVersionDescription);
  const remove = useMutation(api.library.deleteVersion);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(v.description ?? "");
  const st = statusChip(v.status, v.encodeProgress);
  const tr = v.status === "ready" ? transcriptChip(v.transcript) : null;
  const open = () => (openIt ? openIt(v.number) : navigate(`/v/${videoId}?version=${v.number}`));
  const commit = async () => { setEditing(false); if ((draft.trim() || null) !== (v.description ?? null)) await save({ versionId: v._id, description: draft }); };
  return (
    <div className={`vcard rect${current ? " current" : ""}`}>
      <div className="rrow">
        <span className="rlabel">Version {v.number}{v.uploaderName ? ` · ${v.uploaderName}` : ""} · {ago(v.createdAt)}</span>
        <span className="right">
          {current && <span className="viewing">Viewing</span>}
          {owner && <Menu align="end" label={`Version ${v.number} options`} trigger={(p) => <button {...p} className="icon-btn" aria-label={`Version ${v.number} options`}><Icon name="more" size={16} /></button>}>
            <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setEditing(true)}>Edit what changed</MenuItem>
            {onDeliver && v.status === "ready" && <MenuItem icon={<Icon name="package" size={16} />} onSelect={() => onDeliver(v.number)}>Add to Delivery…</MenuItem>}
            <MenuItem icon={<Icon name="trash" size={16} />} danger onSelect={() => setConfirming(true)}>Delete version</MenuItem>
          </Menu>}
        </span>
      </div>
      <div className="rbold" title={v.fileName}>v{v.number}</div>
      {approvals.map((a) => <div key={a.name + a.at}><span className="wp-status success" title={new Date(a.at).toLocaleString()}>{a.mine ? "Approved by you" : `Approved by ${a.name}`} · {new Date(a.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span></div>)}
      <div className="rtags">
        {st && <span className="rtag">{st.busy && <Spinner />}{st.text}</span>}
        {tr && <span className="rtag">{tr.busy && <Spinner />}{tr.text}</span>}
        {v.noteCount > 0 ? <span className="rtag">{v.openCount ? `${v.openCount} open` : "All done"} · {v.noteCount} {v.noteCount === 1 ? "note" : "notes"}</span> : <span className="rtag">No notes</span>}
        {shown.length > 0 && <span className="rtag" title={shown.some((x) => x.live) ? "On the client's page" : "Not published yet"}>In Delivery</span>}
        {v.fileSize ? <span className="rtag">{sizeText(v.fileSize)}</span> : null}
      </div>
      <div className="file" title={v.dropboxPath ?? v.fileName}><Icon name="video" size={14} /><span>{v.dropboxPath ? `Dropbox › ${v.dropboxPath.split("/").filter(Boolean).join(" › ")}` : v.fileName}</span></div>
      {editing ? (
        <textarea className="input" style={{ minHeight: 64, fontSize: 13 }} value={draft} autoFocus onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void commit(); } if (e.key === "Escape") { setDraft(v.description ?? ""); setEditing(false); } }}
          placeholder="What changed in this version?" />
      ) : (
        <div className={`desc${v.description ? "" : " ph"}`} role="button" tabIndex={0} onClick={() => setEditing(true)} onKeyDown={(e) => { if (e.key === "Enter") setEditing(true); }}>
          {v.description || "Add a note about what changed"}
        </div>
      )}
      {confirming && (
        <Modal onClose={() => setConfirming(false)} label={`Delete version ${v.number}`} width={480}>
          <div style={{ display: "grid", gap: 18 }}>
            <div className="dhead">
              <h2 className="headline">Delete v{v.number}? <span className="rest">This can't be undone.</span></h2>
              <button className="icon-btn" onClick={() => setConfirming(false)} aria-label="Close"><Icon name="close" size={20} /></button>
            </div>
            <p className="caption" style={{ margin: 0, lineHeight: 1.5 }}>
              {v.noteCount ? `Its ${v.noteCount} ${v.noteCount === 1 ? "note" : "notes"}, drawings and transcript are deleted with it.` : "Its transcript is deleted with it."} The other versions keep their numbers, and the original file{v.dropboxPath ? " in Dropbox" : ""} isn't touched.
            </p>
            {deliveryWarning(shown) && <div className="warnbox"><b>{deliveryWarning(shown)}</b></div>}
            <div className="dfoot">
              <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={async () => {
                setBusy(true);
                try { await remove({ versionId: v._id }); setConfirming(false); if (current) navigate(`/v/${videoId}`); }
                finally { setBusy(false); }
              }}><Icon name="trash" size={16} />{busy ? "Deleting…" : `Delete v${v.number}`}</button>
            </div>
          </div>
        </Modal>
      )}
      {(v.status === "failed" || !current) && (
        <div className="vf">
          {v.status === "failed" && v.error && <span className="error" style={{ fontSize: 12 }}>{v.error}</span>}
          {!current && <span className="right"><button className="btn sm" onClick={open}><Icon name="arrow-up-right" size={14} />View</button></span>}
        </div>
      )}
    </div>
  );
}
