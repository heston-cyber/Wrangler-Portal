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
  /** 0.1.7 on: the app's own address, for a sign-in that happens in the browser. Missing or null: none. */
  returnScheme?: string | null;
  /** 0.1.8 on: the app's own downloads (C-088), and stopping one. Read by lib/downloads.ts. */
  onDownloads?(handler: (list: import("./downloads").DownloadRow[]) => void, o?: { keep: boolean }): void;
  cancelDownload?(id: string): void;
  // C-119 (Heston, Dec 22), read by lib/downloads.ts too. With `keep` above, finished ones stay listed until cleared.
  /** Opens Finder with the file selected, after a real click. False: the file isn't there any more. */
  revealDownload?(id: string): Promise<boolean>;
  /** Takes finished ones off the list (all of them without ids). Never deletes a file. */
  clearDownloads?(ids?: string[]): void;
  /** A file saved through the save box. True: the app lists it itself from now on. */
  savedDownload?(f: { name: string; received: number }): Promise<boolean>;
};

/** The desktop app's bridge, when this page is inside it (version 1 only). */
export function desktop(): DesktopBridge | null {
  const d = (window as unknown as { wranglerDesktop?: DesktopBridge }).wranglerDesktop;
  return d && d.v === 1 && typeof d.setUnread === "function" && typeof d.alert === "function" && typeof d.onNavigate === "function" ? d : null;
}

const RETURNS = ["wranglerportal-mac", "wranglerportal-mac-preview"] as const;
/** C-082 on the Mac (Dec 22): the desktop app opens Google in the person's browser, which may not be signed in here. This
 *  names the app, so Google's answer goes back to it. The website, and older apps: nothing. */
export function returnApp(): { app?: (typeof RETURNS)[number] } {
  const app = RETURNS.find((x) => x === desktop()?.returnScheme);
  return app ? { app } : {};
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
