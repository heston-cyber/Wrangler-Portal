// Delivery, from Review (Dec 22, the one-file system): put a cut in Delivery without Approve final, and say so before a
// cut that's in Delivery is removed. Delivery points at the cut, so removing it takes it off the client's page.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { navigate } from "../../lib/router";
import { Modal } from "../../ui/kit";
import { Button, DialogHeader, SkeletonRows } from "../../ui/wp";
import { errLine } from "../../ui/hold";
import { useDelivery } from "./dialogs";
import { kidsOf, type GFolder } from "./model";

export type InDelivery = FunctionReturnType<typeof api.delivery.cuts>["shown"][number];

const join = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** What a person is told before these cuts go. Null: none of them is in Delivery. */
export function deliveryWarning(gone: InDelivery[], doing: "deleting" | "moving" = "deleting"): string | null {
  if (!gone.length) return null;
  const videos = new Set(gone.map((x) => x.videoId)).size, live = gone.some((x) => x.live);
  const numbers = [...new Set(gone.map((x) => x.number))];
  const what = videos > 1 ? `${videos} of these videos` : join(numbers.map((n) => `v${n}`));
  const one = videos === 1 && numbers.length === 1;
  return `${what} ${one ? "is" : "are"} in Delivery. ${doing === "deleting" ? `Deleting ${one ? "it" : "them"}` : "Moving to another client's project"} takes ${one ? "it" : "them"} off ${live ? "the client's page and its links right away" : "the delivery"}.`;
}

/** The same, inside a dialog that removes cuts. `versions`: only these numbers count (Approve final keeps one). */
export function DeliveryWarning({ videoIds, versions }: { videoIds: Array<Id<"videos">>; versions?: number[] }) {
  // 100 at a time (the most a delete takes is 200)
  const a = useQuery(api.delivery.cuts, videoIds.length ? { videoIds: videoIds.slice(0, 100) } : "skip"), b = useQuery(api.delivery.cuts, videoIds.length > 100 ? { videoIds: videoIds.slice(100, 200) } : "skip");
  const text = deliveryWarning([...(a?.shown ?? []), ...(b?.shown ?? [])].filter((x) => !versions || versions.includes(x.number)));
  if (!text) return null;
  return <div className="warnbox" role="status"><b>{text}</b></div>;
}

function tree(all: GFolder[], id: string | null = null, depth = 0): Array<{ f: GFolder; depth: number }> {
  return depth > 8 ? [] : kidsOf(all, id).flatMap((f) => [{ f, depth }, ...tree(all, f._id, depth + 1)]);
}

/** "Add to Delivery…" on a cut: which version, and the folder it goes in. The client sees it once it's published there. */
export function AddToDelivery({ projectId, title, versions, start, shown, onClose, show }: { projectId: string; title: string; versions: Array<{ _id: Id<"versions">; number: number; status: string }>; start: number | null; shown: InDelivery[]; onClose: () => void; show: (t: string) => void }) {
  const data = useDelivery(projectId);
  const ensure = useMutation(api.delivery.ensure), addAlbum = useMutation(api.delivery.addAlbum), add = useMutation(api.delivery.addFiles);
  const ready = versions.filter((x) => x.status === "ready").sort((a, b) => b.number - a.number);
  const [number, setNumber] = useState(ready.find((x) => x.number === start)?.number ?? ready[0]?.number ?? 0);
  const [into, setInto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [done, setDone] = useState<string | null>(null);
  const folders = tree((data?.delivery?.items ?? []) as GFolder[]);
  const folder = into ?? folders.find((x) => x.f.kind === "videos")?.f._id ?? folders[0]?.f._id ?? "";
  const here = shown.filter((x) => x.number === number);
  const go = async () => {
    const ver = ready.find((x) => x.number === number);
    if (!ver) return;
    setBusy(true); setErr(null);
    try {
      let itemId = folder;
      if (!itemId) {
        const deliveryId = await ensure({ projectId });
        itemId = await addAlbum({ deliveryId, title: "Video" });
      }
      const r = await add({ itemId: itemId as Id<"deliveryItems">, files: [{ kind: "version", versionId: ver._id }] });
      if (r.added) setDone(`v${number} is in Delivery. The client sees it once you publish it there.`);
      else { show(`v${number} is in that folder already.`); onClose(); }
    } catch (e) { setErr(errLine(e)); }
    setBusy(false);
  };
  const open = <Button onClick={() => { onClose(); navigate(`/delivery/${projectId}`); }}>Open Delivery</Button>;
  return (
    <Modal onClose={onClose} label="Add to Delivery" width={480}>
      <div className="crm-dialog">
        <DialogHeader eyebrow={title} title={done ? "Added" : "Add to Delivery"} body={done ?? "The client's page shows and downloads this same cut. Nothing is copied, and the other versions stay in Review."} onClose={onClose} />
        {done ? <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Done</button>{open}</div>
          : data === undefined ? <SkeletonRows n={2} />
          : !ready.length ? <p className="secondary">No version of this video is ready yet.</p>
          : <>
            <label className="field"><span className="flabel">Version</span><select className="input" value={number} onChange={(e) => setNumber(Number(e.target.value))}>{ready.map((x) => <option key={x._id} value={x.number}>v{x.number}</option>)}</select></label>
            {folders.length > 0 && <label className="field"><span className="flabel">Folder</span><select className="input" value={folder} onChange={(e) => setInto(e.target.value)}>{folders.map(({ f, depth }) => <option key={f._id} value={f._id}>{"\u2003".repeat(depth)}{f.title}</option>)}</select></label>}
            {here.length > 0 && <p className="caption">v{number} is in {join([...new Set(here.map((x) => x.folder))])} already.</p>}
            {err && <p className="error" role="alert">{err}</p>}
            <div className="dfoot">{data?.delivery && open}<span className="sp" /><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} onClick={() => void go()}>Add v{number}</Button></div>
          </>}
      </div>
    </Modal>
  );
}
