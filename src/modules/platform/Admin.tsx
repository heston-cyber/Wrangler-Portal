// Phase 7 step 1 (D110; frames 751:1808 "Businesses" and 854:10912 "Invite a business"): the platform admin page, Heston
// only. MT1 (Dec 21; MT1-D1): it's the platform admin's own login's whole app (no business, no portal behind it), with
// Site watch and the deleted businesses' safety-net exports moved here from Wrangler's Settings. Names, owners, status and counts; never a business's clients or work. MT4 (Dec 22): the
// Requests tab (people asking for an invite), pausing a business, and lifting a new one's starting limits.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { Button, Checkbox, EmptyState, ListRow, SkeletonRows, StatusChip, Tabs, TextArea, TextField } from "../../ui/wp";
import { DemosTab } from "./Demos";
import { MacDownloadTab } from "./MacDownload";
import { PlanDialog, planLine } from "./Plan";
import { day, RequestsTab, type Request } from "./Requests";
import { limitsLine } from "../../shell/Limits";
import { SecuritySection } from "../security/Security"; // MT1 review: the admin login's own password, devices and sign-outs
import { AdminReset } from "../security/TwoStep";
import { SiteWatchSettings } from "../settings/SiteWatch";
import { DeletedBusinesses } from "../settings/YourData";
import { useAuthActions } from "@convex-dev/auth/react";
import { useLocation } from "../../lib/router";
import { Modal, useConfirm, useToast } from "../../ui/kit";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { navigate } from "../../lib/router";
import { Frame } from "../payments/ClientInvoice";

const month = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", year: "numeric" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Row = FunctionReturnType<typeof api.platform.overview>["rows"][number];

export default function PlatformAdmin({ me }: { me: { name: string | null; email: string } }) {
  const admin = useQuery(api.platform.me, {});
  const o = useQuery(api.platform.overview, admin?.admin ? {} : "skip");
  const resend = useMutation(api.platform.resend);
  const revoke = useMutation(api.platform.revoke);
  const requests = useQuery(api.platform.requests, admin?.admin ? {} : "skip");
  const used = useQuery(api.platform.limitsUsed, admin?.admin ? {} : "skip");
  const plans = useQuery(api.platform.plans, admin?.admin ? {} : "skip");
  const asks = useQuery(api.wpBilling.asks, admin?.admin ? {} : "skip"), waiting = (requests?.waiting ?? 0) + (asks?.filter((x) => x.status === "new").length ?? 0); // MT5: Agency requests wait here too
  const unpause = useMutation(api.platform.unpause), trust = useMutation(api.platform.trust);
  const [inviting, setInviting] = useState<Request | true | null>(null), [pausing, setPausing] = useState<Row | null>(null), [planning, setPlanning] = useState<{ _id: string; name: string } | null>(null);
  const [ask, dialog] = useConfirm();
  const { signOut } = useAuthActions();
  const { path, search } = useLocation();
  // D212 (Dec 4): Demos beside Businesses and Requests (MT4). MT1: Site watch (its pages keep their
  // /settings/sitewatch addresses) and Deleted businesses too. The address alone says which tab is open: kept beside it,
  // the two came apart after Site watch, and the other tabs changed the address but not the page (Heston, Dec 22).
  type Tab = "businesses" | "requests" | "demos" | "mac" | "sitewatch" | "deleted" | "security";
  const t0 = new URLSearchParams(search).get("tab");
  const shownTab: Tab = /^\/settings\/sitewatch/.test(path) || t0 === "sitewatch" ? "sitewatch" : t0 === "requests" || t0 === "demos" || t0 === "mac" || t0 === "deleted" || t0 === "security" ? t0 : "businesses";
  const [making, setMaking] = useState(false), [asking, setAsking] = useState(false);
  const pick = (k: Tab) => navigate(k === "sitewatch" ? "/settings/sitewatch" : k === "businesses" ? "/admin" : `/admin?tab=${k}`);
  const [toast, show] = useToast();
  const out = <Button variant="ghost" onClick={() => void signOut()}>Sign out</Button>;
  if (admin && !admin.admin) return (
    <Frame inShell={false} bar={null}><EmptyState icon="lock" title="Not available." body="This page is for the platform's admin." actions={<Button onClick={() => navigate("/")}>Back to the portal</Button>} /></Frame>
  );
  const TITLE: Record<Tab, string> = { businesses: "Businesses", requests: "Requests.", demos: "Demos", mac: "Mac download", sitewatch: "Site watch", deleted: "Deleted businesses", security: "Security" };
  const t = o?.totals;
  const turnOn = async (r: Row) => {
    if (!(await ask({ title: `Turn ${r.name} back on?`, body: "Everyone gets back in and its links work again, as they were. Email it would have sent while it was paused isn't sent now.", yes: "Turn back on" }))) return;
    try { await unpause({ businessId: r._id }); show(`${r.name} is back on.`); } catch (e) { show(errLine(e)); }
  };
  const lift = async (r: Row) => {
    if (!(await ask({ title: `Lift ${r.name}'s limits?`, body: "No daily email limit, and no limit on video storage or transcripts. The starting limits can't be put back.", yes: "Lift the limits" }))) return;
    try { await trust({ businessId: r._id }); show(`${r.name}'s limits are lifted.`); } catch (e) { show(errLine(e)); }
  };
  return (
    <Frame inShell={false} bar={null}>
      <div className="pa-top"><span className="pa-brand"><b>WranglerPortal</b><StatusChip tone="accent">Admin</StatusChip></span><span className="wp-small secondary">{me.name || me.email} · only you see this page</span></div>
      <header className="wp-pagehead">
        <div className="txt"><span className="wp-eyebrow">Platform</span><h1 className="wp-h2">{TITLE[shownTab]}</h1>
          {shownTab === "businesses" && <p className="wp-body">Every business on WranglerPortal. You see names, owners, status and usage; never their clients or their work.</p>}
          {shownTab === "requests" && <p className="wp-body">People who asked for an invite on the website. You read each one and invite in small batches. Nothing is sent until you press Invite.</p>}
          {shownTab === "mac" && <p className="wp-body">Who may open the download page and get the Mac app.</p>}</div>
        <div className="actions">{out}
          {shownTab === "demos" ? <Button variant="primary" icon="plus" onClick={() => setMaking(true)}>Make a demo link</Button> : shownTab === "mac" ? <Button variant="primary" onClick={() => setAsking(true)}>Invite someone</Button> : shownTab === "businesses" ? <Button variant="primary" onClick={() => setInviting(true)}>Invite a business</Button> : null}</div>
      </header>
      <Tabs label="Platform" value={shownTab} onChange={pick} items={[{ key: "businesses", label: "Businesses" }, { key: "requests", label: waiting ? `Requests ${waiting}` : "Requests" }, { key: "demos", label: "Demos" }, { key: "mac", label: "Mac download" }, { key: "sitewatch", label: "Site watch" }, { key: "deleted", label: "Deleted businesses" }, { key: "security", label: "Security" }]} />
      {/* Dec 22: no tab asks for its list until it's known this is the admin. Asked sooner, anyone else who opened /admin?tab=… got the error page instead of "Not available." */}
      {!admin ? <SkeletonRows n={3} />
        : shownTab === "requests" ? <RequestsTab show={show} onInvite={setInviting} onPlan={(_id, name) => setPlanning({ _id, name })} />
        : shownTab === "demos" ? <DemosTab show={show} making={making} setMaking={setMaking} />
        : shownTab === "mac" ? <MacDownloadTab show={show} asking={asking} setAsking={setAsking} />
        : shownTab === "sitewatch" ? <SiteWatchSettings show={show} />
        : shownTab === "deleted" ? <DeletedBusinesses show={show} />
        : shownTab === "security" ? <><SecuritySection show={show} head={null} /><AdminReset show={show} /></> : <>
      <div className="pov-stats prod-tiles pa-stats">
        <div className="pov-stat prod-tile"><span className="lbl">Businesses</span><b>{t ? t.businesses : "…"}</b><span className="sub">{t ? `${t.active} active${t.settingUp ? ` · ${t.settingUp} setting up` : ""}${t.invited ? ` · ${t.invited} invited` : ""}` : ""}</span></div>
        <div className="pov-stat prod-tile"><span className="lbl">Clients (total)</span><b>{t ? t.clients : "…"}</b><span className="sub">counts only</span></div>
        <div className="pov-stat prod-tile"><span className="lbl">Vendors (total)</span><b>{t ? t.vendors : "…"}</b><span className="sub">counts only</span></div>
      </div>
      <section className="wp-card glass pa-list" aria-label="Businesses">
        {!o ? <SkeletonRows n={3} /> : o.rows.map((r) => (
          <ListRow key={r._id} lead={{ icon: "users" }} title={r.name}
            meta={r.kind === "invite"
              ? <span className="pa-meta">{`${r.email} · invited ${day(r.since)} · ${r.status === "expired" ? `expired ${day(r.expiresAt!)}` : `works until ${day(r.expiresAt!)}`}`}
                <span className="pa-acts">
                  <button type="button" className="linkbtn" onClick={() => void resend({ inviteId: r._id }).then(() => show(`Sent again to ${r.email}. It works for 14 days.`), (e) => show(errLine(e)))}>Send again</button>
                  <button type="button" className="linkbtn" onClick={() => void revoke({ inviteId: r._id }).then(() => show("Invite cancelled. The link no longer works."), (e) => show(errLine(e)))}>Cancel</button>
                </span></span>
              : <span className="pa-meta">{[r.owner, r.yours ? `since ${month(r.since)}` : `joined ${day(r.since)}`, plural(r.clients, "client"), plural(r.vendors, "vendor"), r.team ? plural(r.team, "team member") : null, r.lastActive ? `last in ${day(r.lastActive)}` : null].filter(Boolean).join(" · ")}
                {r.paused && <span>{`Paused ${day(r.paused.at)}: ${r.paused.reason}${r.paused.hard ? " Everyone is shut out." : " Clients and vendors can still get their signed papers and receipts."}`}</span>}
                {r.deleting && <span>{r.paused ? "Its owner asked to delete it. That waits while it's paused; turned back on, they get another 7 days." : `Its owner asked to delete it. It goes on ${day(r.deleting)}.`}</span>}
                {r.limits && <span>{used?.[r._id] ? limitsLine(used[r._id]!) : "Starting limits"}</span>}
                {plans?.[r._id] && <span>{planLine(plans[r._id]!)}</span>}
                <span className="pa-acts">
                  {plans?.[r._id] && <button type="button" className="linkbtn" aria-label={`Plan for ${r.name}`} onClick={() => setPlanning(r)}>Plan</button>}
                  {r.yours ? null : r.paused ? <>
                    <button type="button" className="linkbtn" onClick={() => void turnOn(r)}>Turn back on</button>
                    <button type="button" className="linkbtn" onClick={() => setPausing(r)}>Change</button>
                  </> : <button type="button" className="linkbtn" onClick={() => setPausing(r)}>Pause</button>}
                  {r.limits && <button type="button" className="linkbtn" onClick={() => void lift(r)}>Lift the limits</button>}
                </span></span>}
            trailing={<span className="pa-kind wp-small secondary">{r.yours ? "Owner" : "Beta"}</span>}
            chip={r.paused ? <StatusChip tone="danger">Paused</StatusChip> : <StatusChip tone={r.status === "active" ? "success" : r.status === "setting_up" ? "warning" : "neutral"}>{r.status === "active" ? "Active" : r.status === "setting_up" ? "Setting up" : r.status === "invited" ? "Invited" : "Expired"}</StatusChip>} />
        ))}
      </section>
      </>}
      {inviting && <InviteBusiness request={inviting === true ? null : inviting} onClose={() => setInviting(null)} show={show} />}
      {pausing && <PauseBusiness row={pausing} onClose={() => setPausing(null)} show={show} />}
      {planning && plans?.[planning._id] && <PlanDialog business={planning} info={plans[planning._id]!} onClose={() => setPlanning(null)} show={show} />}
      {dialog}
      {toast}
    </Frame>
  );
}

/** 854:10912: Business name, Owner's email, a note. Nothing is sent until Send invite. */
function InviteBusiness({ request, onClose, show }: { request: Request | null; onClose: () => void; show: (m: string) => void }) {
  const invite = useMutation(api.platform.invite), answer = useMutation(api.platform.answerRequest);
  const [business, setBusiness] = useState(request?.business ?? ""), [email, setEmail] = useState(request?.email ?? ""), [note, setNote] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  // Q4: another business may already have invited this email as a client, vendor or team member. Counts only.
  const typed = email.trim().toLowerCase();
  const other = useQuery(api.platform.otherInvites, /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(typed) ? { email: typed } : "skip");
  const go = async () => {
    setBusy(true); setErr(null);
    const said = { business, email, ...(note.trim() ? { note } : {}) };
    try { await (request ? answer({ requestId: request._id, invite: said }) : invite(said)); show(`Invite sent to ${email.trim().toLowerCase()}. It works for 14 days.`); onClose(); }
    catch (e) { setErr(errLine(e)); } finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Invite a business" width={560}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="dhead"><div><span className="wp-eyebrow">Platform</span><h2 className="headline">Invite a business.</h2>
          <p className="caption">{request ? `From the request of ${day(request.at)}. ` : ""}They get an email to set up their own portal. Free while in beta.</p></div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button></div>
        <TextField label="Business name" value={business} onChange={(e) => setBusiness(e.target.value)} maxLength={80} autoFocus required />
        <TextField label="Owner's email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        {other?.inUse && <p className="wp-small secondary" role="status">That’s the platform admin’s own email, so it can’t own a business. Use another address.</p>}
        {other && !other.inUse && other.open && <p className="wp-small" role="status">This email already has an open invite from another business. Both work: they can own this new business and still answer the other invite.</p>}
        <TextArea label="Note in the email (optional)" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={600} placeholder="e.g. Here's the portal I told you about." />
        <p className="wp-small secondary">The email says: “Free while WranglerPortal is in beta. Before paid plans start, you choose a plan or export your data.” The link works for 14 days.</p>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant="primary" loading={busy} disabled={!business.trim() || !email.trim()}>Send invite</Button></div>
      </form>
    </Modal>
  );
}

/** MT4 step 1 (MT4-D2): pause a business. No frame of its own: the kit's dialog. Nobody is emailed. */
function PauseBusiness({ row, onClose, show }: { row: Row; onClose: () => void; show: (m: string) => void }) {
  const pause = useMutation(api.platform.pause);
  const [reason, setReason] = useState(row.paused?.reason ?? ""), [hard, setHard] = useState(!!row.paused?.hard);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await pause({ businessId: row._id, reason, hard }); show(row.paused ? "Saved." : `${row.name} is paused.`); onClose(); }
    catch (e) { setErr(errLine(e)); } finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label={`Pause ${row.name}`} width={520}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="dhead"><div><h2 className="headline">{row.paused ? `${row.name} is paused.` : `Pause ${row.name}?`}</h2>
          <p className="caption">Its people can't get in, its links show a paused page, and it sends no email. Nothing is deleted. Turn it back on here at any time. Nobody is told.</p></div></div>
        <TextArea label="Why (only you see it)" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus required />
        <Checkbox checked={hard} onChange={setHard} label="Shut everyone out" hint="Its clients and vendors can't download their signed papers and receipts either." />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant={row.paused ? "primary" : "danger"} loading={busy} disabled={reason.trim().length < 3}>{row.paused ? "Save" : "Pause it"}</Button></div>
      </form>
    </Modal>
  );
}
