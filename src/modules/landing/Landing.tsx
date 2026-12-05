// Dec 5 (Phase 9, D240–D243): the four landing pages of the new menu (Pre pro, Sales, Finances, Marketing: a card for each
// page inside it) and the "Coming soon" pages (Budget, and Marketing's eight). The wording is Claude's (Heston: "Just
// make something"). A team member sees only the cards for pages their role opens; Marketing and Budget are owner only.
import { Icon, type IconName } from "../../ui/Icon";
import { PageHeader, EmptyState } from "../../ui/wp";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps } from "../../lib/router";
import { canOpen, usePerms } from "../../lib/teamAccess";
import { MARKETING_PAGES } from "../../shell/Shell";

type Card = { to: string; title: string; line: string; icon: IconName; soon?: boolean };

function Landing({ title, sub, cards }: { title: string; sub: string; cards: Card[] }) {
  const { perms, team, role } = usePerms();
  const shown = cards.filter((c) => canOpen(c.to, perms, team, role));
  return (
    <>
      <TopBar><span className="here">{title}</span></TopBar>
      <div className="wp-page land">
        <PageHeader title={`${title}.`} sub={sub} />
        <div className="land-grid">
          {shown.map((c) => (
            <a key={c.to} className="land-card" {...linkProps(c.to)}>
              <span className="ic"><Icon name={c.icon} size={20} /></span>
              <span className="tt">{c.title}{c.soon && <span className="wp-soon">Soon</span>}</span>
              <span className="ln">{c.line}</span>
            </a>
          ))}
        </div>
      </div>
    </>
  );
}

export function PreProLanding() {
  return <Landing title="Pre pro" sub="Everything you line up before the camera rolls." cards={[
    { to: "/pre-pro/docs", title: "Docs", line: "Write scripts, treatments and plans in the doc maker.", icon: "document" },
    { to: "/production/shot-lists", title: "Shot lists", line: "List every shot you need, scene by scene.", icon: "shot-list" },
    { to: "/production/call-sheets", title: "Call sheets", line: "Tell the crew where to be and when.", icon: "call-sheet" },
    { to: "/vendors", title: "Crew", line: "The people you hire, with their rates and papers.", icon: "users" },
    { to: "/vendors/bookings", title: "Bookings", line: "Who is booked for which shoot.", icon: "booking" },
    { to: "/vendors/briefings", title: "Briefings", line: "What each person needs to know before they arrive.", icon: "briefing" },
    { to: "/production/gear", title: "Gear", line: "What you own and what goes in the truck.", icon: "case" },
  ]} />;
}
export function SalesLanding() {
  return <Landing title="Sales" sub="From a first conversation to a signed deal." cards={[
    { to: "/clients/pipeline", title: "Pipeline", line: "Every lead and deal, and where it stands.", icon: "funnel" },
    { to: "/clients/follow-ups", title: "Follow-ups", line: "Who you owe a call or a note today.", icon: "flag" },
    { to: "/proposals/overview", title: "Proposals", line: "Write and send what you are offering.", icon: "presentation" },
    { to: "/payments/quotes", title: "Quotes", line: "Put a price on the work, ready to accept.", icon: "quote" },
    { to: "/sign/overview", title: "Contracts", line: "Send an agreement and get it signed.", icon: "contract" },
  ]} />;
}
export function FinancesLanding() {
  return <Landing title="Finances" sub="Money in, money out, and what is still owed." cards={[
    { to: "/payments", title: "Payments", line: "Invoices, subscriptions, plans and products.", icon: "invoice" },
    { to: "/vendors/payments", title: "Vendor payments", line: "What you owe the people who worked for you.", icon: "wallet" },
    { to: "/payments/reports", title: "Reports", line: "Revenue, what is outstanding and where it came from.", icon: "chart" },
    { to: "/budget", title: "Budget", line: "Spending, income and taxes in one place.", icon: "chart", soon: true },
  ]} />;
}
export function MarketingLanding() {
  return <Landing title="Marketing" sub="Plan it, make it and post it. These pages are on the way." cards={MARKETING_PAGES.map(([k, title, line]) => ({ to: `/marketing/${k}`, title, line, icon: "layers" as IconName, soon: true }))} />;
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
