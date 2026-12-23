// C-076 (Dec 21, Heston: "Perfect"): Settings in five groups. Every page is in exactly one, and the iPhone app shows the
// same groups (contract: "Settings groups"). Payments, Calendar, Dropbox and the Google Sheet copy keep their own pages
// and addresses; they're reached from Integrations. No React here, so tests can read it.
import type { IconName } from "../../ui/Icon";
import { REGISTER_ON } from "../../../convex/lib/register";

export type SectionKey = "business" | "plan" | "team" | "security" | "activity" | "payments" | "rates" | "brand" | "calendar" | "sitewatch" | "brief" | "tools" | "appearance" | "account" | "notifications" | "register" | "dropbox" | "integrations" | "connectors" | "social" | "sheet" | "clients" | "shares" | "help" | "calls" | "data" | "downloads";
export type GroupKey = "you" | "connections" | "business" | "how" | "records";
export type Section = { key: SectionKey; label: string; icon: IconName; group: GroupKey; /** reached from this page instead of the menu */ under?: SectionKey };

export const GROUPS: Array<{ key: GroupKey; label: string }> = [
  { key: "you", label: "You" },
  { key: "connections", label: "Tools & connections" },
  { key: "business", label: "Your business" },
  { key: "how", label: "How WP works for you" },
  { key: "records", label: "Records & safety" },
];

export const SECTIONS: Section[] = [
  { key: "account", label: "Account", icon: "user", group: "you" }, // name, email, password, sign out, delete
  { key: "appearance", label: "Appearance", icon: "eye", group: "you" }, // Phase 9 (Heston, Dec 5): Light, Dark or System
  { key: "notifications", label: "Notifications", icon: "bell", group: "you" }, // Nov 2 (Heston): every email, with a switch
  { key: "security", label: "Security", icon: "lock", group: "you" }, // Phase 5e step 2: password, email, devices
  { key: "downloads", label: "Downloads", icon: "download", group: "you" }, // Dec 23 (Heston): WP for Mac, for whoever may have it

  { key: "tools", label: "Tools", icon: "menu", group: "connections" }, // Nov 2 (Heston): your menu's order, tools on it, Dashboard widgets
  { key: "integrations", label: "Integrations", icon: "link", group: "connections" }, // C-076: every outside service on one page
  { key: "payments", label: "Payments", icon: "invoice", group: "connections", under: "integrations" },
  { key: "calendar", label: "Calendar", icon: "calendar", group: "connections", under: "integrations" }, // Phase 4 (741:1953); Zoom is here too
  { key: "dropbox", label: "Dropbox drop folder", icon: "folder", group: "connections", under: "integrations" },
  { key: "social", label: "Social posting", icon: "send", group: "connections", under: "integrations" }, // MK4 (Dec 22): Instagram, YouTube and TikTok
  { key: "sheet", label: "Google Sheet copy", icon: "document", group: "connections", under: "integrations" },
  { key: "connectors", label: "Claude connectors", icon: "globe", group: "connections" },

  { key: "business", label: "Business", icon: "building", group: "business" },
  { key: "plan", label: "Plan", icon: "invoice", group: "business" }, // MT5 step 4 (Dec 23): what it pays for WP; the owner's, once plans are open
  { key: "brand", label: "Brand kit", icon: "palette", group: "business" }, // Phase 3b (708:1235)
  { key: "team", label: "Team", icon: "users", group: "business" }, // Phase 5e, the owner's only
  { key: "clients", label: "Clients", icon: "users", group: "business" },
  { key: "shares", label: "Shares", icon: "send", group: "business" },

  { key: "rates", label: "Pricing", icon: "activity", group: "how" }, // Phase 3 (263:1382), renamed Pricing in 3b (D76)
  { key: "calls", label: "Booking calls", icon: "calendar", group: "how" }, // Phase 5d step 1 (801:8966)
  { key: "brief", label: "Kickoff brief", icon: "note", group: "how" }, // Phase 4 (Nov 2, option B)
  { key: "help", label: "Help", icon: "info", group: "how" }, // Phase 5d step 4 (Q59): the guides clients and vendors read

  { key: "activity", label: "Activity", icon: "activity", group: "records" }, // Phase 5e step 3: who changed what (owner only, kept 1 year)
  { key: "sitewatch", label: "Site watch", icon: "activity", group: "records" }, // Phase 5c (Nov 4): the portal's admins only
  { key: "data", label: "Your data", icon: "folder", group: "records" }, // Phase 5e step 6: export everything, delete the business (owner only)
  // Dec 9 (Heston): the register is paused; its page comes back with REGISTER_ON.
  ...(REGISTER_ON ? [{ key: "register" as const, label: "Register", icon: "register" as const, group: "records" as const }] : []),
];

/** Phase 5e: what a team member sees: their own pages, and with the Settings switch on, the sections it opens. */
const TEAM_OWN: SectionKey[] = ["account", "security", "notifications", "downloads"];
const TEAM_SETTINGS: SectionKey[] = ["business", "brand", "calls"];

/** The menu: each group with the pages this person can open. A group with none isn't shown. */
export function menuFor(who: { team: boolean; settings: boolean; admin: boolean; downloads?: boolean; plan?: boolean }) {
  const can = (s: Section) => !s.under && (s.key !== "sitewatch" || who.admin) && (s.key !== "downloads" || !!who.downloads) && (s.key !== "plan" || !!who.plan) && (!who.team || TEAM_OWN.includes(s.key) || (who.settings && TEAM_SETTINGS.includes(s.key)));
  return GROUPS.map((g) => ({ ...g, items: SECTIONS.filter((s) => s.group === g.key && can(s)) })).filter((g) => g.items.length);
}
