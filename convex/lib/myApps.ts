// What each person already has of WP's own apps (Heston, Dec 23: Settings › Downloads "will keep track of what you have
// downloaded"). One small row per login and app, theirs in every business: a Mac download started, and the app opened while
// signed in. An iPhone's download happens in Apple's app, so it counts once they've signed in from it.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Ctx = QueryCtx | MutationCtx;
type App = Doc<"myApps">["app"];
export type MacApp = { downloadedAt: number | null; version: string | null; openedAt: number | null; openedVersion: string | null };
export type IphoneApp = { url: string | null; openedAt: number | null };

const OPENED_EVERY = 6 * 3_600_000; // the last time an app was opened, to within a few hours
/** The iPhone app names its own row in Signed-in devices "iPhone app · Heston's iPhone" (security.seenDevice, app: true). */
export const isIphoneApp = (label: string) => /^iP(hone|ad) app\b/.test(label);

const rowsOf = async (ctx: Ctx, userId: Id<"users">) => await ctx.db.query("myApps").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
async function save(ctx: MutationCtx, userId: Id<"users">, app: App, row: Doc<"myApps"> | undefined, set: Partial<Pick<Doc<"myApps">, "downloadedAt" | "version" | "openedAt" | "openedVersion">>) {
  if (row) await ctx.db.patch(row._id, set); else await ctx.db.insert("myApps", { userId, app, ...set });
}

/** A download was started. */
export async function noteDownload(ctx: MutationCtx, userId: Id<"users">, version: string, now = Date.now()) {
  await save(ctx, userId, "mac", (await rowsOf(ctx, userId)).find((r) => r.app === "mac"), { downloadedAt: now, version });
}
/** The app was opened, signed in. Written again only for a new version, or a few hours on. */
export async function noteOpened(ctx: MutationCtx, userId: Id<"users">, app: App, version?: string, now = Date.now()) {
  const row = (await rowsOf(ctx, userId)).find((r) => r.app === app);
  if (row?.openedAt && now - row.openedAt < OPENED_EVERY && (!version || row.openedVersion === version)) return;
  await save(ctx, userId, app, row, { openedAt: now, ...(version ? { openedVersion: version } : {}) });
}

/** WP in Apple's TestFlight. Not a secret: Apple opens it only for people in its test group and tells anyone else it isn't
 *  available. The check in appsOf is there so nobody is shown a link that won't work for them, not to keep them out. */
const TESTFLIGHT = "https://beta.itunes.apple.com/v1/app/6849289675";
/** Where everyone gets the iPhone app, once Heston opens it: an App Store or public TestFlight address in Convex's settings. */
function openToAll(): string | null {
  const u = process.env.IPHONE_APP_URL ?? "";
  return /^https:\/\/(apps|testflight)\.apple\.com\/[A-Za-z0-9/._-]+$/.test(u) ? u : null;
}

/** This login's own apps. `url` is null while there's no iPhone app for them: until it's open to all, only someone who has
 *  already signed in on it (so is in the test group) is given the address. */
export async function appsOf(ctx: Ctx, user: Pick<Doc<"users">, "_id" | "email">): Promise<{ mac: MacApp; iphone: IphoneApp }> {
  const rows = await rowsOf(ctx, user._id), mac = rows.find((r) => r.app === "mac"), phone = rows.find((r) => r.app === "iphone");
  // From before this was kept: the platform's list says when an invited person downloaded, and the devices list who has the app.
  const listed = mac?.downloadedAt ? null : (await ctx.db.query("macDownloadPeople").withIndex("by_email", (q) => q.eq("email", (user.email ?? "").toLowerCase())).collect()).filter((p) => p.lastAt).sort((a, b) => b.lastAt! - a.lastAt!)[0];
  const seen = phone?.openedAt ? 0 : Math.max(0, ...(await ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()).filter((d) => d.app && isIphoneApp(d.label)).map((d) => d.lastSeen));
  const openedAt = phone?.openedAt ?? (seen || null);
  return {
    mac: { downloadedAt: mac?.downloadedAt ?? listed?.lastAt ?? null, version: (mac?.downloadedAt ? mac.version : listed?.lastVersion) ?? null, openedAt: mac?.openedAt ?? null, openedVersion: mac?.openedVersion ?? null },
    iphone: { url: openToAll() ?? (openedAt ? TESTFLIGHT : null), openedAt },
  };
}

/** The Mac app's own setup steps, done on any of their Macs (setupTrack.ts). */
export async function noteMacSetup(ctx: MutationCtx, userId: Id<"users">, step: "alerts" | "login", now = Date.now()) {
  const row = (await rowsOf(ctx, userId)).find((r) => r.app === "mac"), key = step === "alerts" ? "alertsAt" : "loginAt";
  if (row?.[key]) return;
  if (row) await ctx.db.patch(row._id, { [key]: now }); else await ctx.db.insert("myApps", { userId, app: "mac", [key]: now });
}
export async function macSetupOf(ctx: Ctx, userId: Id<"users">) {
  const row = (await rowsOf(ctx, userId)).find((r) => r.app === "mac");
  return { alerts: !!row?.alertsAt, login: !!row?.loginAt };
}
