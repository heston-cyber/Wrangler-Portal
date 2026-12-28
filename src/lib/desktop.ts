// App build N2 (Dec 17): desktop bridge v1 (approved with N8, Dec 15). The Mac and Windows app's preload script puts
// window.wranglerDesktop on the portal's own pages only. When it is there, the portal keeps the app's unread number up to
// date, hands it new bell items to show as the computer's own alerts, and follows its navigation; the website's "install on
// your phone" prompt hides. Without the app nothing here does anything.
import { useEffect } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { navigate } from "./router";
import { safeAppPath } from "./inApp";

export type DesktopBridge = {
  v: 1; platform: "mac" | "windows" | "linux"; appVersion: string;
  setUnread(n: number): void;
  alert(a: { id: string; title: string; body?: string; link?: string }): void;
  onNavigate(handler: (path: string) => void): void;
  /** 0.1.7 on: the app's own address, for a sign-in that happens in the browser. Missing or null: none. */
  returnScheme?: string | null;
  // First-time setup (Heston, Dec 22). Each is optional, so an older copy of the app has none and is never asked.
  /** Shows a welcome alert, which makes macOS ask about alerts the first time. Only after a real click. "unknown": no answer yet. */
  askAlerts?(): Promise<"on" | "off" | "unknown">;
  /** Opens System Settings at WP's notifications (or Notifications in general). */
  openAlertSettings?(): void;
  openAtLogin?(): Promise<boolean>;
  /** Answers with what macOS really has afterwards. */
  setOpenAtLogin?(on: boolean): Promise<boolean>;
  /** 0.1.20 on (Heston, Dec 23): the app gets new versions by itself. null: this copy never does. */
  autoUpdate?(): Promise<boolean | null>;
  /** Only after a real click. Answers with what it is afterwards. */
  setAutoUpdate?(on: boolean): Promise<boolean | null>;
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

type Me = { id?: string; role?: string | null; allowed?: boolean } | null | undefined;
/** Who the desktop app alerts: the owner and team from the bell, a client from their Inbox. Vendors get none yet. */
const isBack = (me: Me) => !!me && (me.allowed === true || me.role === "owner" || me.role === "team");
export const getsAlerts = (me: Me) => isBack(me) || me?.role === "client";

/** Per login, since they were first seen here: what's newer than that alerts, once. Kept outside the page, because a client's
 *  shared video, invoice or subscription page is another part of the site: moving between them must not lose an alert. */
const since = new Map<string, { at: number; shown: Set<string> }>();
function sinceFor(id: string) {
  let s = since.get(id);
  if (!s) since.set(id, s = { at: Date.now(), shown: new Set() });
  return s;
}

const told = new Set<string>(); // logins this page load has said the app is open for

/** Signed out: the app icon keeps no number for the next person at this computer (review, Dec 22). */
export function clearUnread() { try { desktop()?.setUnread(0); } catch { /* the app went away */ } }

/** Unread number, alerts and navigation for the desktop app. `me`: the signed-in login (null signed out). */
export function useDesktopBridge(me: Me) {
  const d = desktop();
  const back = !!d && isBack(me);
  const client = !!d && !!me && !back && me.role === "client";
  const bellUnread = useQuery(api.bell.unread, back ? {} : "skip");
  const inboxUnread = useQuery(api.inbox.unreadCount, client ? {} : "skip");
  const feed = useQuery(api.bell.feed, back ? { limit: 20 } : "skip");
  const inbox = useQuery(api.inbox.mine, client ? { limit: 20 } : "skip");
  const { at: loadedAt, shown } = sinceFor(me?.id ?? "");

  // Settings › Downloads keeps track of the apps a person has (Dec 23): once a page load, this one is open.
  const opened = useMutation(api.myApps.opened);
  useEffect(() => {
    // Only once they're in: with a second step still owed the server knows nobody yet, and this is said only once.
    if (!d || d.platform !== "mac" || !me?.id || !me.role || told.has(me.id)) return;
    told.add(me.id);
    void opened({ version: d.appVersion }).catch(() => undefined);
  }, [!!d, me?.id, me?.role]); // eslint-disable-line react-hooks/exhaustive-deps

  // Navigation from the app (a tapped alert, the menu): this site's own pages only.
  useEffect(() => { d?.onNavigate((p) => { const to = safeAppPath(p); if (to === p) navigate(to, { start: true }); }); }, [!!d]); // eslint-disable-line react-hooks/exhaustive-deps

  // The app icon's number: the bell for the owner and team, the Inbox for a client, 0 signed out.
  const n = !me ? 0 : back ? bellUnread : client ? inboxUnread : 0;
  useEffect(() => { if (d && n !== undefined) { try { d.setUnread(Math.max(0, n)); } catch { /* the app went away */ } } }, [d, n]);

  // A computer alert once for each unread bell item newer than this page.
  useEffect(() => {
    if (!d || !feed) return;
    for (const r of feed.rows) {
      if (!r.unread || r.at <= loadedAt || shown.has(r._id)) continue;
      shown.add(r._id);
      try { d.alert({ id: r._id, title: r.title, ...(r.link ? { link: safeAppPath(r.link) } : {}) }); } catch { /* the app went away */ }
    }
  }, [d, feed]); // eslint-disable-line react-hooks/exhaustive-deps

  // The same for a client's new Inbox items (first-time setup, Dec 22). Like their iPhone alerts, one opens the item in
  // the Inbox, never the item's own link: those can hold a signing, invoice or share link's token.
  useEffect(() => {
    if (!d || !inbox) return;
    for (const i of inbox.items) {
      if (i.read || i.createdAt <= loadedAt || shown.has(i._id)) continue;
      shown.add(i._id);
      try { d.alert({ id: i._id, title: i.title, link: `/inbox?item=${i._id}` }); } catch { /* the app went away */ }
    }
  }, [d, inbox]); // eslint-disable-line react-hooks/exhaustive-deps
}
