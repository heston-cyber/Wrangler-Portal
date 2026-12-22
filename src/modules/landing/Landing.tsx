// Dec 5 (Phase 9, D240–D243): the four landing pages of the new menu (Pre pro, Sales, Finances, Marketing: a card for each
// page inside it) and the "Coming soon" pages (Budget, and Marketing's eight). The wording is Claude's (Heston: "Just
// make something"). A team member sees only the cards for pages their role opens; Budget is owner only.
import { Icon, type IconName } from "../../ui/Icon";
import { PageHeader, EmptyState } from "../../ui/wp";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps } from "../../lib/router";
import { canOpen, usePerms } from "../../lib/teamAccess";
import { MARKETING_PAGES } from "../../shell/Shell";
import { marketingLive } from "../marketing/live";

import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, ButtonLink, StatusChip } from "../../ui/wp";
import { Tile } from "../overviews/Tile";
import { money } from "../payments/common";
import { sheetBits } from "../production/sheetBits";
import { RecentStrip } from "../../ui/RecentStrip";
import type { SectionKey } from "../../lib/recent";
type Card = { to: string; title: string; line: string; icon: IconName; soon?: boolean };

function Landing({ title, sub, cards, action, children, flat, section }: { title: string; sub: string; cards: Card[]; action?: React.ReactNode; children?: React.ReactNode; flat?: boolean; section: SectionKey }) {
  const { perms, team, role } = usePerms();
  const shown = cards.filter((c) => canOpen(c.to, perms, team, role));
  return (
    <>
      <TopBar><span className="here">{title}</span></TopBar>
      <div className="wp-page land">
        <PageHeader title={title} sub={sub} actions={action} />
        <div className={flat ? "land-grid" : "land-links"}>
          {shown.map((c) => (
            <a key={c.to} className={flat ? "land-card" : "land-link"} {...linkProps(c.to)}>
              <span className="ic"><Icon name={c.icon} size={20} /></span>
              <span className="tt">{c.title}{c.soon && <span className="wp-soon">Soon</span>}</span>
              {!flat && <Icon name="chevron-right" size={14} />}
              {flat && <span className="ln">{c.line}</span>}
            </a>
          ))}
        </div>
        <RecentStrip section={section} />
        {children}
      </div>
    </>
  );
}
const mdy = (t: number) => new Date(t).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });
function Head({ label, count, to, action }: { label: string; count?: number; to?: string; action?: string }) {
  return <div className="nl-sechead"><b>{label}</b>{count ? <span className="nl-count">{count}</span> : null}{to && <a className="nl-link nl-right" {...linkProps(to)}>{action}</a>}</div>;
}
function SideList({ label, to, action, rows }: { label: string; to?: string; action?: string; rows: [string, React.ReactNode][] }) {
  return <div className="nl-side"><Head label={label} to={to} action={action} />{rows.map(([k, v]) => <div key={k} className="nl-siderow"><span className="secondary">{k}</span><span>{v}</span></div>)}</div>;
}

export function PreProLanding() {
  const d = useQuery(api.production.shoots, {});
  const o = useQuery(api.production.overview, {});
  const rows = (d ? d.upcoming : []).slice(0, 5);
  return <Landing section="prepro" title="Pre pro" sub="Everything to get ready before the shoot." action={<ButtonLink variant="primary" icon="plus" to="/production/call-sheets/new" iconEnd={false}>New call sheet</ButtonLink>} cards={[
    { to: "/production/call-sheets", title: "Call sheets", line: "", icon: "call-sheet" },
    { to: "/production/shot-lists", title: "Shot lists", line: "", icon: "shot-list" },
    { to: "/vendors", title: "Crew", line: "", icon: "users" },
    { to: "/vendors/briefings", title: "Briefs", line: "", icon: "briefing" },
    { to: "/pre-pro/docs", title: "Docs", line: "", icon: "document" },
    { to: "/creative/locations", title: "Locations", line: "", icon: "map-pin" },
  ]}>
    <div className="nl-two">
      <section aria-label="Shoots coming up">
        <Head label="Shoots coming up" count={rows.length} to="/production/shoots" action="Shoots" />
        {d && rows.length === 0 ? <p className="secondary">No shoots coming up.</p> : <div className="nl-table" style={{ "--cols": "minmax(0,1fr) minmax(0,1fr) minmax(0,1.5fr) minmax(0,1.2fr) 100px" } as React.CSSProperties}>
          <div className="nl-th"><span>Shoot</span><span>Client</span><span>When and where</span><span>Call sheet</span><span /></div>
          {rows.map((s) => { const b = sheetBits(s, d!.today); return (
            <div key={s._id} className="nl-tr">
              <a className="nl-main" {...linkProps(`/production/shoots/${s._id}`)}><b>{s.project ?? s.label}</b></a>
              <span className="secondary nl-clip">{s.client ?? "—"}</span>
              <span className="secondary nl-clip">{[s.date === d!.today ? "Today" : mdy(new Date(`${s.date}T12:00:00Z`).getTime()), s.location].filter(Boolean).join(" · ")}</span>
              <span>{b.chip}</span><span className="nl-act">{b.action}</span>
            </div>); })}
        </div>}
      </section>
      <SideList label="Call sheets" to="/production/call-sheets" action="All call sheets" rows={[["Not sent", o?.callSheets.notSent ?? "–"], ["Sent this week", o?.callSheets.sentWeek ?? "–"], ["Saved templates", o?.callSheets.templates ?? "–"]]} />
    </div>
  </Landing>;
}
export function SalesLanding() {
  const p = useQuery(api.overviews.proposals, {});
  const dd = useQuery(api.overviews.docs, {});
  return <Landing section="sales" title="Sales" sub="Proposals out for review and contracts out for signature." action={<><ButtonLink to="/sign/new" iconEnd={false}>New document</ButtonLink><ButtonLink variant="primary" icon="plus" to="/proposals/new" iconEnd={false}>New proposal</ButtonLink></>} cards={[
    { to: "/clients/pipeline", title: "Pipeline", line: "", icon: "funnel" },
    { to: "/clients/follow-ups", title: "Follow-ups", line: "", icon: "flag" },
    { to: "/proposals/overview", title: "Proposals", line: "", icon: "presentation" },
    { to: "/payments/quotes", title: "Quotes", line: "", icon: "quote" },
    { to: "/sign/overview", title: "Contracts", line: "", icon: "contract" },
  ]}>
    <div className="pov-stats ov-tiles">
      <Tile label="Proposals out for review" n={p ? p.tiles.out : "–"} sub="sent, not answered" to="/proposals" link="See them" />
      <Tile label="Proposals accepted" n={p ? p.tiles.accepted : "–"} sub="not made into contracts yet" to="/proposals" link="Choose" />
      <Tile label="To sign" n={dd ? dd.tiles.toSign : "–"} sub="waiting on clients" to="/sign/docs" link="See them" />
      <Tile label="Signed" n={dd ? dd.tiles.signed : "–"} sub="this month" to="/sign/docs" link="See signed" />
    </div>
    <div className="nl-two">
      <div className="nl-stackcol">
        <section aria-label="Needs you">
          <Head label="Needs you" count={p?.needsTotal} to="/proposals" action="Proposals" />
          {p && p.needs.length === 0 ? <p className="secondary">No accepted proposals waiting for a contract.</p> : <div className="nl-table" style={{ "--cols": "minmax(0,1fr) minmax(0,1.4fr) 110px 130px" } as React.CSSProperties}>
            <div className="nl-th"><span>Proposal</span><span>Details</span><span>Status</span><span /></div>
            {(p?.needs ?? []).map((n) => (<div key={n._id + n.kind} className="nl-tr"><a className="nl-main" {...linkProps(`/proposals/${n._id}`)}><b>{n.title}</b></a><span className="secondary nl-clip">{n.meta}</span><span><StatusChip tone={n.kind === "accepted" ? "success" : "neutral"}>{n.kind === "accepted" ? "Accepted" : "Viewed"}</StatusChip></span><span className="nl-act"><ButtonLink size="sm" to={`/proposals/${n._id}`} iconEnd={false}>{n.kind === "accepted" ? "Make contract" : "Open"}</ButtonLink></span></div>))}
          </div>}
        </section>
        <section aria-label="Waiting on signatures">
          <Head label="Waiting on signatures" count={dd?.tiles.toSign} to="/sign/docs" action="Contracts" />
          {dd && dd.waiting.length === 0 ? <p className="secondary">Nothing is waiting on a signature.</p> : <div className="nl-table" style={{ "--cols": "minmax(0,1.2fr) minmax(0,1.2fr) 130px" } as React.CSSProperties}>
            <div className="nl-th"><span>Document</span><span>Details</span><span>Status</span></div>
            {(dd?.waiting ?? []).map((w) => (<div key={w._id} className="nl-tr"><a className="nl-main" {...linkProps(`/sign/d/${w._id}`)}><b>{w.client ? `${w.title} · ${w.client}` : w.title}</b></a><span className="secondary nl-clip">{`Sent ${mdy(w.sentAt)} · ${w.opened ? "opened" : "not opened"} · ${w.signed} of ${w.of} signed`}</span><span><StatusChip tone={w.opened ? "warning" : "neutral"}>{w.opened ? "Waiting" : "Not opened"}</StatusChip></span></div>))}
          </div>}
        </section>
      </div>
      <div className="nl-stackcol">
        <SideList label="Out for review" to="/proposals" action="See all" rows={(p?.out ?? []).map((x) => [x.title, <StatusChip key={x._id} tone={x.viewed ? "neutral" : "accent"}>{x.viewed ? "Viewed" : "Sent"}</StatusChip>] as [string, React.ReactNode])} />
        <SideList label="Recently signed" to="/sign/docs" action="See all" rows={(dd?.signed ?? []).map((x) => [x.title, mdy(x.at)] as [string, React.ReactNode])} />
        <SideList label="Templates" to="/sign/templates" action="Manage" rows={[["Proposals", p?.templates ?? "–"], ["Contracts", dd?.templates.contracts ?? "–"]]} />
      </div>
    </div>
  </Landing>;
}
export function FinancesLanding() {
  const o = useQuery(api.invoices.overview, { tzOffsetMin: new Date().getTimezoneOffset() });
  const live = o && o.stripe === "connected";
  const m = (c?: number) => (live && c !== undefined ? money(c) : "–");
  return <Landing section="finances" title="Finances" sub="Money in, at a glance." action={<ButtonLink variant="primary" icon="plus" to="/payments/invoices/new" iconEnd={false}>New invoice</ButtonLink>} cards={[
    { to: "/payments/invoices", title: "Invoices", line: "", icon: "invoice" },
    { to: "/payments", title: "Payments", line: "", icon: "wallet" },
    { to: "/vendors/payments", title: "Vendor payments", line: "", icon: "wallet" },
    { to: "/payments/reports", title: "Reports", line: "", icon: "chart" },
    { to: "/budget", title: "Budget", line: "", icon: "chart", soon: true },
  ]}>
    <div className="pov-stats ov-tiles">
      <Tile label="Due" n={m(o?.due.cents)} sub={o ? `${o.due.n} invoice${o.due.n === 1 ? "" : "s"}` : ""} to="/payments/invoices" link="View due" />
      <Tile label="Overdue" n={m(o?.overdue.cents)} sub={o ? `${o.overdue.n} invoice${o.overdue.n === 1 ? "" : "s"}` : ""} to="/payments/invoices" link="View overdue" />
      <Tile label="On its way" n={m(o?.onItsWay.cents)} sub={o ? `${o.onItsWay.n} bank payment clearing` : ""} to="/payments" link="View" />
      <Tile label="Paid this month" n={m(o?.paid.month)} sub={live && o ? `${money(o.paid.year)} this year` : "Stripe isn't connected"} to="/payments" link="View paid" />
    </div>
    <div className="nl-two">
      <div className="nl-stackcol">
        <section aria-label="Needs you">
          <Head label="Needs you" count={o?.needs.length} to="/payments/invoices" action="Invoices" />
          {o && o.needs.length === 0 ? <p className="secondary">Nothing needs you.</p> : <div className="nl-table" style={{ "--cols": "minmax(0,1.3fr) minmax(0,1fr) 110px 120px 130px" } as React.CSSProperties}>
            <div className="nl-th"><span>Invoice</span><span>Details</span><span style={{ textAlign: "right" }}>Amount</span><span>Status</span><span /></div>
            {(o?.needs ?? []).map((n) => (<div key={n._id} className="nl-tr"><a className="nl-main" {...linkProps(`/payments/invoices/${n._id}`)}><b>{n.client ? `${n.title} · ${n.client}` : n.title}</b></a><span className="secondary nl-clip">{n.detail}</span><span style={{ textAlign: "right" }}>{money(n.cents)}</span><span><StatusChip tone={n.kind === "draft" ? "neutral" : "danger"}>{n.kind === "draft" ? "Draft" : "Payment failed"}</StatusChip></span><span className="nl-act"><ButtonLink size="sm" to={`/payments/invoices/${n._id}`} iconEnd={false}>{n.kind === "draft" ? "Review and send" : "Open"}</ButtonLink></span></div>))}
          </div>}
        </section>
        <section aria-label="Recent activity">
          <Head label="Recent activity" to="/payments" action="See all" />
          <div className="nl-table" style={{ "--cols": "minmax(0,1.3fr) minmax(0,1.3fr) 90px" } as React.CSSProperties}>
            <div className="nl-th"><span>What</span><span>Details</span><span style={{ textAlign: "right" }}>When</span></div>
            {(o?.activity ?? []).map((a, i) => (<div key={i} className="nl-tr"><a className="nl-main" {...linkProps(`/payments/invoices/${a.invoiceId}`)}><b>{a.title}</b></a><span className="secondary nl-clip">{a.meta}</span><span className="secondary" style={{ textAlign: "right" }}>{mdy(a.at)}</span></div>))}
          </div>
        </section>
      </div>
      <div className="nl-stackcol">
        <SideList label="Paid" rows={[["This month", m(o?.paid.month)], ["Last month", m(o?.paid.lastMonth)], ["This year", m(o?.paid.year)]]} />
      </div>
    </div>
  </Landing>;
}
export function MarketingLanding() {
  return <Landing flat section="marketing" title="Marketing" sub={MARKETING_PAGES.every(([k]) => marketingLive(k)) ? "Plan, make and send your content." : "Plan, make and send your content. More pages are on the way."} cards={MARKETING_PAGES.map(([k, title, line]) => ({ to: `/marketing/${k}`, title, line, icon: "layers" as IconName, soon: !marketingLive(k) }))} />;
}

/** One "Coming soon" page: Budget, or one of Marketing's eight. */
export function ComingSoon({ section, sectionTo, title, body, icon = "layers" }: { section: string; sectionTo: string; title: string; body: string; icon?: IconName }) {
  return (
    <>
      <TopBar><a {...linkProps(sectionTo)}>{section}</a><Sep /><span className="here">{title}</span></TopBar>
      <div className="wp-page land">
        <PageHeader title={`${title}.`} sub="Coming soon." />
        <EmptyState icon={icon} title="Coming soon." body={body} />
      </div>
    </>
  );
}
export function MarketingSoon({ page }: { page: string }) {
  const p = MARKETING_PAGES.find((x) => x[0] === page);
  if (!p) return <MarketingLanding />;
  return <ComingSoon section="Marketing" sectionTo="/marketing" title={p[1]} body={p[2]} />;
}
export function BudgetSoon() {
  return <ComingSoon section="Finances" sectionTo="/finances" title="Budget" icon="chart" body="Connect your bank and see your spending, income, expenses, write-offs and taxes in one place." />;
}
