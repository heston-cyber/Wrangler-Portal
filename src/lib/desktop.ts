// App build N2 (Dec 17): desktop bridge v1 (approved with N8, Dec 15). The Mac and Windows app's preload script puts
// window.wranglerDesktop on the portal's own pages only. When it is there, the portal keeps the app's unread number up to
// date, hands it new bell items to show as the computer's own alerts, and follows its navigation; the website's "install on
// your phone" prompt hides. Without the app nothing here does anything.
import { useEffect, useRef } from "react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { navigate } from "./router";
import { safeAppPath } from "./inApp";

export type DesktopBridge = {
  v: 1; platform: string; appVersion: string;
  setUnread(n: number): void;
  alert(a: { id: string; title: string; body?: string; link?: string }): void;
  onNavigate(handler: (path: string) => void): void;
};

/** The desktop app's bridge, when this page is inside it (version 1 only). */
export function desktop(): DesktopBridge | null {
  const d = (window as unknown as { wranglerDesktop?: DesktopBridge }).wranglerDesktop;
  return d && d.v === 1 && typeof d.setUnread === "function" && typeof d.alert === "function" && typeof d.onNavigate === "function" ? d : null;
}

type Me = { role?: string | null; allowed?: boolean } | null | undefined;

/** Unread number, alerts and navigation for the desktop app. `me`: the signed-in login (null signed out). */
export function useDesktopBridge(me: Me) {
  const d = desktop();
  const back = !!d && !!me && (me.allowed === true || me.role === "owner" || me.role === "team");
  const client = !!d && !!me && !back && me.role === "client";
  const bellUnread = useQuery(api.bell.unread, back ? {} : "skip");
  const inboxUnread = useQuery(api.inbox.unreadCount, client ? {} : "skip");
  const feed = useQuery(api.bell.feed, back ? { limit: 20 } : "skip");
  const loadedAt = useRef(Date.now());
  const shown = useRef(new Set<string>());

  // Navigation from the app (a tapped alert, the menu): this site's own pages only.
  useEffect(() => { d?.onNavigate((p) => { const to = safeAppPath(p); if (to === p) navigate(to); }); }, [!!d]); // eslint-disable-line react-hooks/exhaustive-deps

  // The app icon's number: the bell for the owner and team, the Inbox for a client, 0 signed out.
  const n = !me ? 0 : back ? bellUnread : client ? inboxUnread : 0;
  useEffect(() => { if (d && n !== undefined) { try { d.setUnread(Math.max(0, n)); } catch { /* the app went away */ } } }, [d, n]);

  // A computer alert once for each unread bell item newer than this page.
  useEffect(() => {
    if (!d || !feed) return;
    for (const r of feed.rows) {
      if (!r.unread || r.at <= loadedAt.current || shown.current.has(r._id)) continue;
      shown.current.add(r._id);
      try { d.alert({ id: r._id, title: r.title, ...(r.link ? { link: safeAppPath(r.link) } : {}) }); } catch { /* the app went away */ }
    }
  }, [d, feed]);
}
