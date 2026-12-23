// C-178 (Heston, Dec 23): Messages in the side menu folds open to its channels and conversations, so one opens in a
// click: Team channels, Projects, Direct messages, Leads and Sent, with a dot on what's unread. The lists are asked for
// only while Messages is open in the menu, and they are the ones the Messages page itself shows this person.
import { Fragment, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { linkProps, useLocation } from "../lib/router";
import { channelTitle } from "../modules/messages/lib";
import { Icon, type IconName } from "../ui/Icon";
import { UnreadDot } from "../ui/wp";

type Channel = NonNullable<ReturnType<typeof useQuery<typeof api.channels.list>>>["channels"][number];
type Chat = NonNullable<ReturnType<typeof useQuery<typeof api.messages.threads>>>[number];
export type ChatRow = { to: string; label: string; icon: IconName; unread: boolean };
export type ChatGroup = { key: string; label: string; icon: IconName; rows: ChatRow[]; /** how many more the Messages page has */ more: number };

export const CHATS_SHOWN = 5; // a group's newest, and every unread one
/** What a group shows: its unread ones and its newest, in the page's order. */
function some(all: ChatRow[]) {
  let left = CHATS_SHOWN - all.filter((r) => r.unread).length;
  const rows = all.filter((r) => r.unread || left-- > 0);
  return { rows, more: all.length - rows.length };
}
/** The menu's groups. A muted channel shows a dot only when you're mentioned; an archived one shows only while unread. */
export function chatGroups(channels: Pick<Channel, "_id" | "kind" | "title" | "sub" | "archived" | "unread" | "mention" | "alerts">[], chats: Pick<Chat, "_id" | "kind" | "title" | "unread">[]): ChatGroup[] {
  const of = (key: string, label: string, icon: IconName, kinds: string[]): ChatGroup => ({ key, label, icon, ...some(channels.filter((c) => kinds.includes(c.kind))
    .map((c) => ({ to: `/messages?channel=${c._id}`, label: channelTitle(c, true), icon, unread: !!c.mention || (!!c.unread && c.alerts !== "none"), archived: c.archived })).filter((r) => r.unread || !r.archived)) });
  const old = (key: string, label: string, rows: typeof chats): ChatGroup => ({ key, label, icon: "user", ...some(rows.map((r) => ({ to: `/messages?thread=${r._id}`, label: r.title, icon: "user" as const, unread: r.unread }))) });
  return [
    of("team", "Team channels", "lock", ["team"]), of("projects", "Projects", "folder", ["project"]), of("direct", "Direct messages", "user", ["direct", "client"]),
    old("leads", "Leads", chats.filter((c) => c.kind === "lead")), old("earlier", "Earlier conversations", chats.filter((c) => c.kind !== "lead" && c.unread)), // from before channels: here only when there's something new
  ].filter((g) => g.rows.length > 0);
}

const KEY = "wp.menu.chats"; // the groups folded shut, remembered in this browser
const readShut = (): string[] => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };

export function MenuChats({ leads, sent }: { /** Leads are for whoever looks after clients. */ leads: boolean; sent: boolean }) {
  const { path, search } = useLocation();
  const channels = useQuery(api.channels.list, {}), chats = useQuery(api.messages.threads, leads ? {} : "skip");
  const [shut, setShut] = useState(readShut);
  const flip = (k: string) => setShut((cur) => { const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]; try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private window */ } return next; });
  if (!channels) return null;
  const q = new URLSearchParams(search), here = path !== "/messages" ? null : q.get("channel") ? `/messages?channel=${q.get("channel")}` : q.get("thread") ? `/messages?thread=${q.get("thread")}` : null;
  const groups = chatGroups(channels.channels, chats ?? []);
  return <>
    {!groups.length && <a className="wp-sub wp-tclient none" {...linkProps("/messages")}><span>No conversations yet</span></a>}
    {groups.map((g) => {
      const open = !shut.includes(g.key);
      return (
        <Fragment key={g.key}>
          <button type="button" className="wp-sub wp-chead" aria-expanded={open} onClick={() => flip(g.key)}>
            <Icon name={open ? "chevron-down" : "chevron-right"} size={14} /><span>{g.label}</span>{!open && g.rows.some((r) => r.unread) && <UnreadDot />}
          </button>
          {open && g.rows.map((r) => (
            <a key={r.to} className={`wp-sub wp-tproject wp-chat${r.unread ? " new" : ""}`} aria-current={r.to === here ? "page" : undefined} {...linkProps(r.to)} title={r.label}><Icon name={r.icon} size={16} /><span>{r.label}</span>{r.unread && <UnreadDot />}</a>
          ))}
          {open && g.more > 0 && <a className="wp-sub wp-tproject wp-chat more" {...linkProps("/messages")}><span>{g.more} more</span></a>}
        </Fragment>
      );
    })}
    {sent && <a className="wp-sub wp-chead" aria-current={path === "/sent" || path.startsWith("/sent/") ? "page" : undefined} {...linkProps("/sent")}><span>Sent</span></a>}
  </>;
}
