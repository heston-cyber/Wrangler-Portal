// MT4 (Heston, Dec 22: "looks good"): the page people see while their business is paused by WranglerPortal. Staff get
// nothing of it; clients and vendors can still download what they signed and their receipts, unless everyone was shut out
// (MT4-D2). No frame of its own: built from the kit's system page.
import { lazy, Suspense, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import { chunkSafe } from "../lib/chunkReload";
import { errText } from "../lib/errText";
import { Modal, useToast } from "../ui/kit";
import { Button, DialogHeader } from "../ui/wp";
import { chunkSafe } from "../lib/chunkReload";
import { ResetNotice } from "../modules/security/TwoStep";
import { InviteCards, PlaceSwitch } from "./Places";
import { SystemPage } from "./SignIn";

const SecuritySection = lazy(() => chunkSafe(import("../modules/security/Security")).then((m) => ({ default: m.SecuritySection })));

type Papers = NonNullable<FunctionReturnType<typeof api.pausedPapers.mine>>;
export type PausedAs = { name: string; kind: "owner" | "team" | "client" | "vendor"; papers: boolean };

export function PausedHome({ paused, onSignOut }: { paused: PausedAs; onSignOut: () => void }) {
  const staff = paused.kind === "owner" || paused.kind === "team";
  return (
    <SystemPage icon="lock" eyebrow="WranglerPortal" title={`${paused.name} is paused.`}
      body={staff ? "Nobody can use it right now and it isn't sending anything. Everything in it is kept, and it comes back as you left it. Reply to any email from WranglerPortal to ask about it."
        : `You can't open it right now. If you need something, ask ${paused.name}.`}>
      <PlaceSwitch />
      {paused.papers && <PausedPapers />}
      <InviteCards inCard />
      <ResetNotice />
      <span className="wp-inviteacts"><Button onClick={onSignOut}>Sign out</Button><YourLogin /></span>
    </SystemPage>
  );
}

/** Their login is theirs, not the business's: password, email, two-step sign-in and devices stay in reach. */
function YourLogin() {
  const [open, setOpen] = useState(false), [toast, show] = useToast();
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>Password and devices</Button>
      {open && <Modal onClose={() => setOpen(false)} label="Your login" width={620}>
        <div className="crm-dialog team-dialog"><DialogHeader eyebrow="Security" title="Your login" onClose={() => setOpen(false)} />
          <Suspense fallback={null}><SecuritySection show={show} head={null} /></Suspense></div>
      </Modal>}
      {toast}
    </>
  );
}

const day = (t: number | null) => (t ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

function PausedPapers() {
  const mine = useQuery(api.pausedPapers.mine, {});
  const convex = useConvex();
  const [busy, setBusy] = useState<string | null>(null), [err, setErr] = useState<string | null>(null);
  if (!mine || (!mine.signed.length && !mine.receipts.length)) return null;
  const get = async (key: string, f: () => Promise<unknown>) => {
    setBusy(key); setErr(null);
    try { await f(); } catch (e) { setErr(errText(e, "That didn't download. Try again.")); } finally { setBusy(null); }
  };
  const signed = (d: Papers["signed"][number]) => get(d.documentId, async () => {
    const { url, fileName } = await convex.query(api.pausedPapers.signedCopy, { documentId: d.documentId });
    const a = document.createElement("a");
    if (!url) throw new Error("no file");
    a.href = url; a.download = fileName; a.rel = "noopener";
    document.body.appendChild(a); a.click(); a.remove();
  });
  const receipt = (i: Papers["receipts"][number], key: string) => get(key, async () => (await chunkSafe(import("../modules/payments/ClientInvoice"))).saveReceipt(i));
  return (
    <section className="wp-papers" aria-label="Your papers">
      <span className="wp-eyebrow">You can still download</span>
      <ul>
        {mine.signed.map((d) => <Paper key={d.documentId} title={d.title} line={`${d.label} · signed${d.at ? ` ${day(d.at)}` : ""}`} busy={busy === d.documentId} onGet={() => void signed(d)} />)}
        {mine.receipts.map((i, n) => <Paper key={`r${n}`} title={`Receipt for ${i.number ?? "your invoice"}`} line={i.paidAt ? `Paid ${day(i.paidAt)}` : "Paid"} busy={busy === `r${n}`} onGet={() => void receipt(i, `r${n}`)} />)}
      </ul>
      {err && <p className="error" role="alert">{err}</p>}
    </section>
  );
}
const Paper = ({ title, line, busy, onGet }: { title: string; line: string; busy: boolean; onGet: () => void }) => (
  <li><span className="wp-placename"><b>{title}</b><span className="wp-small secondary">{line}</span></span><Button size="sm" icon="download" loading={busy} onClick={onGet} aria-label={`Download ${title}`}>Download</Button></li>
);

/** A link (a share, a quote, an invoice, a booking page…) of a paused business. It doesn't name the business or say why. */
export const PausedLink = () => (
  <SystemPage icon="lock" eyebrow="WranglerPortal" title="This page is paused." body="The business it belongs to can't be reached on WranglerPortal right now. Nothing here was deleted. If you need something, contact them directly." />
);
