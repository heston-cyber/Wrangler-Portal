// MT5 step 4 (Heston, Dec 23: "Approve the designs"; Figma "MT5 · Plans, seats and devices", frames 1, 2 and 7): Settings ›
// Plan, for a business's owner. What they pay for WP and what it includes, choosing a plan, and asking about the Agency
// one. Money is only ever handled on Stripe's own pages, which open from here and come back here.
// In the iPhone app the page tells and doesn't sell: Apple keeps buying inside an app to itself.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { PLAN_CENTS } from "../../../convex/lib/wpPlans";
import { errText } from "../../lib/errText";
import { inIphoneApp } from "../../lib/inApp";
import { linkProps, navigate, useLocation } from "../../lib/router";
import { Icon } from "../../ui/Icon";
import { Modal } from "../../ui/kit";
import { Button, Segmented, SkeletonRows, TextArea, TextField } from "../../ui/wp";
import { SetHead } from "../settings/Frame";
import { dayOf, daysLeft, money, planUse } from "./words";

export type Plan = NonNullable<FunctionReturnType<typeof api.wpBilling.mine>>;
type Kind = "freelancer" | "multi" | "agency";
type Every = "month" | "year";

/** One of Stripe's pages: asked for, then opened here. `busy` names the button that's waiting. */
export function useStripePage() {
  const choose = useAction(api.wpBilling.choose), manage = useAction(api.wpBilling.manage);
  const [busy, setBusy] = useState<string | null>(null), [err, setErr] = useState<string | null>(null);
  const open = async (key: string, ask: () => Promise<{ url: string }>) => {
    setBusy(key); setErr(null);
    try { window.location.assign((await ask()).url); window.setTimeout(() => setBusy(null), 8000); } catch (e) { setErr(errText(e)); setBusy(null); }
  };
  return {
    busy, err,
    choose: (kind: Kind, every: Every) => void open(kind, () => choose({ kind, every })),
    manage: (what: "card" | "receipts" | "cancel") => void open(what, () => manage({ what })),
  };
}

export function PlanSection({ path, show }: { path: string; show: (m: string) => void }) {
  const p = useQuery(api.wpBilling.mine, {}), { search } = useLocation();
  const refresh = useAction(api.wpBilling.refresh), back = new URLSearchParams(search).has("back"), asked = useRef(false);
  const [reading, setReading] = useState(back);
  // Back from Stripe: what happened there is read now, so nobody waits for its message to arrive.
  useEffect(() => {
    if (!back || asked.current) return;
    asked.current = true;
    void refresh({}).catch((e) => show(errText(e))).finally(() => { setReading(false); history.replaceState(null, "", "/settings/plan"); window.dispatchEvent(new Event("wr:navigate")); });
  }, [back, refresh, show]);
  if (p === undefined || reading) return <><SetHead title="Your plan." sub="What you pay for WP, and what it includes." /><SkeletonRows n={4} label={reading ? "Checking with Stripe" : "Loading"} /></>;
  if (p === null) return <SetHead title="Not available." sub="The plan is the owner's to see and change." />;
  const choosing = /^\/settings\/plan\/choose\/?$/.test(path) || (!p.sub && !p.plan && p.stage !== "none");
  return choosing && !inIphoneApp() ? <ChoosePlan p={p} show={show} /> : <YourPlan p={p} />;
}

const Row = ({ title, line, action }: { title: React.ReactNode; line: React.ReactNode; action?: React.ReactNode }) => (
  <div className="pl-row"><span className="txt"><b>{title}</b><span>{line}</span></span>{action}</div>
);
function Bar({ label, value, part, children }: { label: string; value: string; part: number; children?: React.ReactNode }) {
  const pct = Math.max(0, Math.min(100, Math.round(part * 100)));
  return (
    <div className="pl-bar">
      <span className="h"><b>{label}</b><span>{value}</span></span>
      <span className="track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={value}><i style={{ width: `${pct}%` }} /></span>
      {children && <span className="under">{children}</span>}
    </div>
  );
}

function YourPlan({ p }: { p: Plan }) {
  const s = useStripePage(), app = inIphoneApp(), sub = p.sub, use = planUse(p), t = p.plan;
  const pays = () => {
    if (!sub) return p.offer ? `${money(p.offer.cents)} a month. ${p.readOnlyAt ? `Start it by ${dayOf(p.readOnlyAt)}.` : ""}` : p.stage === "none" ? "Nothing to pay." : "Not paid for yet.";
    const price = `${money(sub.cents)} a ${sub.every}.`;
    if (sub.cancelAt) return `${price} It ends ${dayOf(sub.cancelAt)}, and WP is read-only after that.`;
    if (p.stage === "grace" || p.stage === "readonly") return `${price} Your card didn't go through.`;
    return `${price} ${sub.status === "trialing" ? "First" : "Next"} payment ${sub.periodEnd ? dayOf(sub.periodEnd) : "soon"}.`;
  };
  return (
    <>
      <SetHead title="Your plan." sub="What you pay for WP, and what it includes." />
      {p.test && <p className="wp-small secondary">Test mode: nobody is charged.</p>}
      <section className="pl-sec" aria-labelledby="pl-paying">
        <h2 className="wp-eyebrow" id="pl-paying">Paying</h2>
        <Row title={t?.name ?? "No plan"} line={t || sub ? pays() : "No limits, and nothing to pay."}
          action={app ? null : sub?.cancelAt ? <Button size="sm" loading={s.busy === "receipts"} onClick={() => s.manage("receipts")}>Keep plan</Button>
            : p.stage !== "none" && <Button size="sm" onClick={() => navigate("/settings/plan/choose")}>{sub ? "Change plan" : "Choose a plan"}</Button>} />
        {p.offer && sub && <Row title={`Agency, ${p.offer.seats} people`} line={`${money(p.offer.cents)} a month. Yours when you confirm it.`} action={!app && <Button size="sm" variant="primary" loading={s.busy === "agency"} onClick={() => s.choose("agency", "month")}>Move to Agency</Button>} />}
        {p.card && <Row title={<><span className="brand">{p.card.brand}</span>{` ending ${p.card.last4}`}</>} line="Kept by Stripe. WP never sees the number." action={!app && sub && <Button size="sm" loading={s.busy === "card"} onClick={() => s.manage("card")}>Update card</Button>} />}
        {p.customer && !app && <Row title="Receipts" line="Every payment to WP, to save or print." action={<Button size="sm" loading={s.busy === "receipts"} onClick={() => s.manage("receipts")}>See receipts</Button>} />}
        {s.err && <p className="error" role="alert">{s.err}</p>}
      </section>
      <section className="pl-sec" aria-labelledby="pl-has">
        <h2 className="wp-eyebrow" id="pl-has">What it includes</h2>
        <Bar label="People" value={use.people} part={use.peoplePart}>{use.who}</Bar>
        <Bar label="Video storage" value={use.video} part={use.videoPart} />
        <Bar label="Transcripts this month" value={use.hours} part={use.hoursPart} />
        {t && <Row title="Devices for each person" line={use.devices} />}
        <Row title="Clients and vendors" line="No limit. They never take a seat." />
      </section>
      {sub && !sub.cancelAt && !app && <button type="button" className="pl-cancel" disabled={s.busy === "cancel"} onClick={() => s.manage("cancel")}>Cancel your plan</button>}
    </>
  );
}

const SETS: Array<{ kind: "freelancer" | "multi"; name: string; month: number; line: string; has: string[] }> = [
  { kind: "freelancer", name: "Freelancer", month: PLAN_CENTS.freelancer, line: "For one person.", has: ["1 person", "1 mobile app, 1 desktop app, 1 browser", "500 GB of video", "20 hours of transcripts a month"] },
  { kind: "multi", name: "Multi-user", month: PLAN_CENTS.multi, line: "For a small team.", has: ["Up to 3 people", "1 mobile app, 1 desktop app and 1 browser each", "1.5 TB of video", "60 hours of transcripts a month"] },
];

/** The line under "Choose a plan.": where they stand now. */
function standing(p: Plan): string {
  if (p.sub) return "You see what it costs today on the next page, before anything changes.";
  if (p.stage === "trial" && p.trialEndsAt) return `Your free trial has ${daysLeft(p.trialEndsAt)} left. No card needed until you choose.`;
  if (p.stage === "lapsed") return "WP is paused. Choose a plan and everything comes back as you left it.";
  return `${p.why === "trial" ? "Your free trial is over." : "Your plan has ended."} Nothing was deleted. WP is read-only until you choose.`;
}

function ChoosePlan({ p, show }: { p: Plan; show: (m: string) => void }) {
  return <>
    {(p.sub || p.plan) && <a className="wp-setback always" {...linkProps("/settings/plan")}><Icon name="arrow-left" size={16} />Your plan</a>}
    <SetHead title="Choose a plan." sub={standing(p)} />
    <PlanCards p={p} show={show} />
  </>;
}

/** The three plans. Also on the page a business sees when it's paused for not paying (shell/Paused.tsx). */
export function PlanCards({ p, show }: { p: Plan; show: (m: string) => void }) {
  const s = useStripePage(), [every, setEvery] = useState<Every>(p.sub?.every ?? "month"), [asking, setAsking] = useState(false);
  const on = (kind: Kind) => p.sub?.kind === kind && (kind === "agency" || p.sub.every === every);
  const agency = p.offer ?? (p.sub?.kind === "agency" ? { cents: p.sub.cents, seats: p.plan?.seats ?? 1 } : null);
  return (
    <>
      <Segmented label="How often you pay" value={every} onChange={setEvery} items={[{ key: "month", label: "Monthly" }, { key: "year", label: "Yearly, two months free" }]} />
      {p.test && <p className="wp-small secondary">Test mode: nobody is charged.</p>}
      {s.err && <p className="error" role="alert">{s.err}</p>}
      <div className="pl-cards">
        {SETS.map((x) => (
          <section key={x.kind} className="pl-card glass" aria-label={x.name}>
            <h2>{x.name}</h2>
            <p className="price"><span>{money(every === "year" ? x.month * 10 : x.month)}</span> a {every}</p>
            <p className="line">{x.line}</p>
            <ul>{x.has.map((h) => <li key={h}><Icon name="check" size={16} />{h}</li>)}</ul>
            <Button variant={x.kind === "multi" ? "primary" : "secondary"} disabled={on(x.kind)} loading={s.busy === x.kind} onClick={() => s.choose(x.kind, every)}>{on(x.kind) ? "Your plan" : `Choose ${x.name}`}</Button>
          </section>
        ))}
        <section className="pl-card glass" aria-label="Agency">
          <h2>Agency</h2>
          <p className="price"><span>{agency ? money(agency.cents) : "Let's talk"}</span>{agency && " a month"}</p>
          <p className="line">For more people, on terms we agree.</p>
          <ul>{(agency ? [`${agency.seats} people, as agreed`] : ["As many seats as you need, more any time"]).concat("Devices, video and transcripts as agreed").map((h) => <li key={h}><Icon name="check" size={16} />{h}</li>)}</ul>
          {p.offer ? <Button loading={s.busy === "agency"} onClick={() => s.choose("agency", "month")}>Choose Agency</Button> : <Button onClick={() => setAsking(true)}>Contact us</Button>}
          {p.asked && !p.offer && <p className="line">You wrote to us {dayOf(p.asked)}. We'll email you a price.</p>}
        </section>
      </div>
      <p className="wp-small secondary pl-foot">Every plan has all of WP, with no limit on clients or vendors. {p.stage === "trial" && !p.sub ? "When the trial ends nothing is deleted: WP is read-only until you choose." : "Nothing is ever deleted for not paying."}</p>
      {asking && <AskAgency email={p.email} onClose={() => setAsking(false)} show={show} />}
    </>
  );
}

function AskAgency({ email, onClose, show }: { email: string; onClose: () => void; show: (m: string) => void }) {
  const send = useMutation(api.wpBilling.askAgency);
  const [people, setPeople] = useState(""), [about, setAbout] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await send({ people: /^\d+$/.test(people.trim()) ? Number(people) : 0, ...(about.trim() ? { about } : {}) }); show("Sent. We'll email you a price."); onClose(); }
    catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Tell us about your agency" width={520}>
      <form className="crm-dialog pl-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="dhead"><div><h2 className="headline">Tell us about your agency.</h2><p className="caption">We'll email you a price and set up your seats. Nothing is charged now.</p></div></div>
        <TextField label="How many people will use WP?" inputMode="numeric" value={people} onChange={(e) => setPeople(e.target.value)} required autoFocus />
        <TextArea label="Anything else we should know? (optional)" rows={3} maxLength={1000} value={about} onChange={(e) => setAbout(e.target.value)} />
        <p className="wp-small secondary">We'll reply to {email}.</p>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant="primary" loading={busy}>Send</Button></div>
      </form>
    </Modal>
  );
}
