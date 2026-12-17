// Dec 17 (Heston): "add images or logos for clients and vendors profiles". The picture at the top of a client's or
// vendor's page: tap it to upload a logo or photo (PNG, JPG, WebP or SVG), the small × takes it off. It then shows in
// place of their initials everywhere: lists, the side menu, Messages and the apps.
import { useRef, useState } from "react";
import { Avatar } from "./wp";
import { Icon } from "./Icon";
import { errLine } from "./hold";

export const PICTURE_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";
const MAX_BYTES = 5 * 1024 * 1024;

export function ProfilePicture({ name, src, size = 56, editable, what = "logo", onUpload, onRemove, show }: {
  name: string; src: string | null; size?: number; editable: boolean; what?: string;
  onUpload: (file: File) => Promise<string | null>; onRemove: () => Promise<unknown>; show: (m: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  if (!editable) return <Avatar name={name} two size={size} src={src} />;
  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(f.type)) { show("A picture needs to be a PNG, JPG, WebP or SVG."); return; }
    if (f.size > MAX_BYTES) { show(`That picture is ${Math.ceil(f.size / 1024 / 1024)} MB. The limit is 5 MB.`); return; }
    setBusy(true);
    try { const err = await onUpload(f); show(err ?? `${src ? "Changed" : "Added"} ${name}'s ${what}.`); }
    catch (e) { show(errLine(e)); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  };
  return (
    <span className={`pp-edit${busy ? " busy" : ""}`} style={{ width: size, height: size }}>
      <button type="button" className="pp-btn" aria-label={src ? `Change ${name}'s ${what}` : `Add a ${what} for ${name}`} title={src ? `Change the ${what}` : `Add a ${what}`} disabled={busy} onClick={() => input.current?.click()}>
        <Avatar name={name} two size={size} src={src} />
        <span className="pp-over" aria-hidden><Icon name={src ? "edit" : "plus"} size={20} /></span>
      </button>
      {src && <button type="button" className="pp-x" aria-label={`Remove ${name}'s ${what}`} title={`Remove the ${what}`} disabled={busy}
        onClick={() => { setBusy(true); onRemove().then(() => show(`Removed ${name}'s ${what}.`), (e) => show(errLine(e))).finally(() => setBusy(false)); }}><Icon name="close" size={14} /></button>}
      <input ref={input} type="file" accept={PICTURE_ACCEPT} hidden onChange={(e) => void pick(e.target.files?.[0])} />
    </span>
  );
}

/** Uploads to a Convex upload address and returns the new file's id. */
export async function putFile(url: string, f: File): Promise<string> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
  if (!res.ok) throw new Error("The upload didn't finish. Try again.");
  return ((await res.json()) as { storageId: string }).storageId;
}
