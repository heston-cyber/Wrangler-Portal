// Phase 5e step 4 (Nov 5): the notification centre's kinds (Design Log › Phase 5e: Notification centre, frames 822:18106 …,
// 823:19778, Settings › Notifications 823:21703). Every email the portal sends to the business owner also lands in the
// bell (D146: "bell shows every kind"), even when its email is switched off. Shared with the pages (no server imports).
import type { Perm } from "./perms";

export const BELL_KINDS = ["quotes", "contracts", "payments", "vendors", "notes", "messages", "channels", "uploads", "tasks", "posts", "sitewatch"] as const;
export type BellKind = (typeof BELL_KINDS)[number];

/** The rows of Settings › Notifications and the See all page's filters, in the frame's words. */
export const BELL_NAMES: Record<BellKind, { label: string; row: string }> = {
  quotes: { label: "Quotes", row: "Proposals and quotes accepted" },
  contracts: { label: "Contracts", row: "Contracts signed" },
  payments: { label: "Payments", row: "Payments received" },
  vendors: { label: "Vendors", row: "Vendor invoices" },
  notes: { label: "Notes", row: "Notes from clients" },
  messages: { label: "Messages", row: "Messages from clients" },
  channels: { label: "Channels", row: "Channels and direct messages" }, // Channels, phase 3: only ever to the people of that channel (channelAlerts.ts)
  uploads: { label: "Uploads", row: "Files uploaded" },
  tasks: { label: "Tasks", row: "Task reminders" }, // D248: only ever to the person the task is given to (taskReminders.ts)
  posts: { label: "Marketing posts", row: "Posts: time to post, or one that failed" }, // MK4 (Dec 22)
  sitewatch: { label: "Site watch", row: "Site watch: urgent items" },
};

/** The bell panel's four groups (822:18106): All, Quotes, Contracts, Money, Messages. */
export const PANEL_GROUPS: Record<"quotes" | "contracts" | "money" | "messages", BellKind[]> = {
  quotes: ["quotes"], contracts: ["contracts"], money: ["payments", "vendors"], messages: ["notes", "messages", "channels", "uploads"],
};

/** D146: phone alerts start on for payments, signed contracts, accepted quotes and proposals, and client messages. */
export const PHONE_DEFAULT: BellKind[] = ["quotes", "contracts", "payments", "messages", "channels", "posts"]; // MK4: a post to put up yourself is only useful on time. D248: Task reminders has a phone switch too, off until the person turns it on

/** Which switch lets a team member see each kind (the owner sees them all; Site watch is the owner's). Task reminders
 *  are everyone's on the team ("all"): each goes only to the person the task is given to. */
export const BELL_PERM: Record<BellKind, Perm[] | "all" | null> = {
  quotes: ["docs", "payments"], contracts: ["docs"], payments: ["payments"], vendors: ["vendorPayments"],
  notes: ["review"], messages: ["clients"], channels: "all", uploads: ["projects"], tasks: "all", posts: ["marketing"], sitewatch: null,
};

/** The owner email kinds (lib/notify.ts) and the bell kind each one is. */
export const EMAIL_TO_BELL: Record<string, BellKind> = {
  "quote-accepted": "quotes", "quote-declined": "quotes", "proposal-accepted": "quotes", "proposal-declined": "quotes",
  "ws-owner-signed": "contracts", "ws-owner-all_signed": "contracts", "ws-owner-locked": "contracts",
  "owner-paid": "payments", "subscription-failed-owner": "payments", "footage_kept": "payments", "footage_renewal": "payments", "footage_ended": "payments",
  "vendor_invoice": "vendors", "vendor_payout_posted": "vendors", "vendor_payout_failed": "vendors", "booking_accepted": "vendors", "booking_declined": "vendors", "vendor_w9": "vendors", "briefing_read": "vendors",
  "alert": "notes", "download": "notes", "testimonial": "notes", "brief_answered": "notes",
  "message_owner": "messages", "client_add_request": "messages", "call_booked_owner": "messages", "call_cancelled_owner": "messages", "call_moved_owner": "messages", "shoot_confirmed": "messages",
  "files_uploaded": "uploads", "download_final": "uploads",
  "post_reminder": "posts", "post_failed": "posts", "social_signin": "posts",
  "site_watch_urgent": "sitewatch",
};

/** The first link to this portal in an email's text, as a path for the bell ("/payments/invoices/…"); null if none. */
export function bellLink(text: string, site: string): string | null {
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')]+/g)) {
    try {
      const u = new URL(m[0]);
      // Dec 14 (step 9 review M2): never a path that starts "//" (a browser reads that as another site's address).
      if (u.origin === new URL(site).origin && !u.pathname.startsWith("//")) return `${u.pathname}${u.search}${u.hash}` || "/";
    } catch { /* not a link */ }
  }
  return null;
}
