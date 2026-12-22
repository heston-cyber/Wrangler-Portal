// C-076 (Dec 21): Settings › Integrations. Every outside service the portal works with, whether it's connected, and the
// page that sets it up. The pages themselves are unchanged and keep their addresses.
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Card, ListRow, SectionHead, StatusChip } from "../../ui/wp";
import type { IconName } from "../../ui/Icon";
import { SetHead } from "./Frame";

type State = "on" | "off" | "fix" | null; // null: not known yet (still loading), or nothing to connect
const chip = (s: State) => s === "on" ? <StatusChip tone="success">Connected</StatusChip> : s === "fix" ? <StatusChip tone="warning">Needs attention</StatusChip> : s === "off" ? <StatusChip tone="neutral">Not connected</StatusChip> : undefined;
const n = (x: number, one: string) => `${x} ${one}${x === 1 ? "" : "s"}`;

export function IntegrationsSection() {
  const pay = useQuery(api.payments.settings, {});
  const cal = useQuery(api.calendarAccounts.list, {});
  const zoom = useQuery(api.zoom.settings, {});
  const dbx = useQuery(api.dropbox.status, {});
  const sheet = useQuery(api.register.sheetKey, {});
  const social = useQuery(api.social.accounts, {});
  const accounts = cal ? [...(cal.main ? [cal.main] : []), ...cal.accounts] : [];
  const stripe = pay?.stripe;
  const rows: Array<{ key: string; icon: IconName; title: string; meta: string; state: State; to?: string }> = [
    { key: "stripe", icon: "invoice", title: "Stripe", to: "/settings/payments", meta: "Get paid by card or bank. Reminders and your tax ID are here too.",
      state: pay === undefined ? null : !stripe || stripe.status === "disconnected" ? "off" : stripe.status === "connected" ? "on" : "fix" },
    { key: "calendars", icon: "calendar", title: "Google and Apple calendars", to: "/settings/calendar", meta: accounts.length ? n(accounts.length, "account") : "Shoots go on your calendar, and your events show in the portal.",
      state: cal === undefined ? null : !accounts.length ? "off" : accounts.some((a) => a.disconnected) ? "fix" : "on" },
    { key: "zoom", icon: "video", title: "Zoom", to: "/settings/calendar", meta: zoom?.connection?.email ?? "Zoom meetings on your events. It's at the bottom of the Calendar page.",
      state: zoom === undefined ? null : !zoom?.connection ? "off" : zoom.connection.disconnected ? "fix" : "on" },
    { key: "dropbox", icon: "folder", title: "Dropbox", to: "/settings/dropbox", meta: (dbx?.connected && dbx.email) || "Finished renders come in from your drop folder.",
      state: dbx === undefined ? null : dbx?.connected ? "on" : "off" },
    { key: "social", icon: "send", title: "Instagram, YouTube and TikTok", to: "/settings/social", meta: social?.filter((a) => a.connected).map((a) => a.name).join(", ") || "Approved posts go up on their own at the time you picked.",
      state: social === undefined ? null : social.some((a) => a.trouble) ? "fix" : social.some((a) => a.connected) ? "on" : "off" },
    { key: "sheet", icon: "document", title: "Google Sheet copy", to: "/settings/sheet", meta: "Your video register in a Google Sheet, refreshed every 10 minutes.",
      state: sheet === undefined ? null : sheet ? "on" : "off" },
    { key: "slack", icon: "mail", title: "Slack", meta: "There's no Slack connection to set up here yet.", state: null },
  ];
  return (
    <>
      <SetHead title="Connect your other apps." sub="Each service, whether it's connected, and where to change it." />
      <Card label="Integrations" head={<SectionHead label="Integrations" />}>
        {rows.map((r) => <ListRow key={r.key} lead={{ icon: r.icon }} title={r.title} meta={r.meta} chip={chip(r.state)} to={r.to} chevron={!!r.to} />)}
      </Card>
    </>
  );
}
