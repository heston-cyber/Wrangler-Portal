// Settings' frame (P1 / Owner / Settings, page "S5 · Settings"): the breadcrumb, the section menu on the left (C-076, Dec 21: in five groups) and the
// section on the right. On phones the menu is its own page (/settings) and each section has a back link to it.
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useSignOutAsk } from "../../shell/SignOut";
import { Sep, TopBar } from "../../shell/Shell";
import { Icon } from "../../ui/Icon";
import { linkProps } from "../../lib/router";
import { usePerms } from "../../lib/teamAccess";
import { REGISTER_ON } from "../../../convex/lib/register";
import { useMayDownloadMac } from "./Downloads";
import { SECTIONS, menuFor, type SectionKey } from "./groups";

export type { SectionKey } from "./groups";

// Old addresses still land on the right section: /register, /sign/connector, /settings#claude and the like, and
// Dropbox's return to /settings?dropbox=….
const HASH: Record<string, SectionKey> = { integrations: "integrations", claude: "connectors", sign: "connectors", dropbox: "dropbox", sheet: "sheet", shares: "shares", clients: "clients", account: "account", notifications: "notifications", business: "business", register: REGISTER_ON ? "register" : "dropbox", payments: "payments", calendar: "calendar", sitewatch: "sitewatch", brief: "brief", kickoff: "brief", tools: "tools", appearance: "appearance", rates: "rates", pricing: "rates", brand: "brand", data: "data" };
export function sectionOf(path: string, search: string, hash: string): SectionKey | null {
  if (path.startsWith("/register")) return REGISTER_ON ? "register" : "dropbox"; // Dec 9: the register is paused
  if (path.startsWith("/sign/connector")) return "connectors";
  if (path.startsWith("/settings/your-data")) return "data"; // the address in emails 48 and 49
  const m = /^\/settings\/([a-z]+)/.exec(path);
  if (m && SECTIONS.some((s) => s.key === m[1])) return m[1] as SectionKey;
  if (m?.[1] === "pricing") return "rates"; // Settings › Pricing keeps /settings/rates (D76)
  if (new URLSearchParams(search).has("dropbox")) return "dropbox";
  if (new URLSearchParams(search).has("stripe")) return "payments";
  const h = HASH[hash.replace(/^#/, "")];
  return h ?? null;
}

export function SectionMenu({ active, list }: { active: SectionKey | null; list?: boolean }) {
  const [signOut, signOutDialog] = useSignOutAsk();
  const admin = useQuery(api.siteWatch.summary); // null for anyone who isn't one of the portal's admins: Site watch stays out of their menu
  const { team, perms } = usePerms();
  const groups = menuFor({ team: !!team, settings: !!perms.settings, admin: !!admin, downloads: useMayDownloadMac(), plan: !!useQuery(api.wpBilling.mine, team ? "skip" : {}) });
  const on = SECTIONS.find((s) => s.key === active)?.under ?? active; // Payments, Calendar…: Integrations is lit
  return (
    <nav className={`wp-setmenu glass${list ? " list" : ""}`} aria-label="Settings">
      {groups.map((g) => (
        <div key={g.key} className="grp" role="group" aria-labelledby={`set-${g.key}`}>
          <span className="gh" id={`set-${g.key}`}>{g.label}</span>
          {g.items.map((s) => (
            <a key={s.key} className="item" aria-current={on === s.key ? "page" : undefined} {...linkProps(`/settings/${s.key}`)}>
              <Icon name={s.icon} size={16} /><span>{s.label}</span>{list && <Icon name="chevron-right" size={16} className="go" />}
            </a>
          ))}
        </div>
      ))}
      <button type="button" className="item out" onClick={signOut}><Icon name="sign-out" size={16} /><span>Sign out</span></button>
      {signOutDialog}
    </nav>
  );
}

export function SettingsFrame({ section, right, children }: { section: SectionKey; right?: React.ReactNode; children: React.ReactNode }) {
  const s = SECTIONS.find((x) => x.key === section)!;
  const up = s.under ? SECTIONS.find((x) => x.key === s.under)! : null;
  return (
    <>
      <TopBar right={right}><a {...linkProps("/settings")}>Settings</a><Sep />{up && <><a {...linkProps(`/settings/${up.key}`)}>{up.label}</a><Sep /></>}<span className="here">{s.label}</span></TopBar>
      <div className="wp-page wp-set">
        <a className="wp-setback" {...linkProps(up ? `/settings/${up.key}` : "/settings")}><Icon name="arrow-left" size={20} />{up ? up.label : "Settings"}</a>
        <div className="wp-setgrid">
          <SectionMenu active={section} />
          <div className="wp-setbody">{children}</div>
        </div>
      </div>
    </>
  );
}

/** A section's heading: eyebrow, title and one line under it. */
// Heston (Nov 5, 20:02): a page says where it is once, so the eyebrow is only for words the breadcrumb and title don't say.
export function SetHead({ eyebrow, title, sub }: { eyebrow?: string; title: string; sub?: React.ReactNode }) {
  return (
    <header className="wp-sethead">
      {eyebrow && <span className="wp-eyebrow">{eyebrow}</span>}
      <h1 className="wp-h3">{title}</h1>
      {sub && <p className="wp-body">{sub}</p>}
    </header>
  );
}
