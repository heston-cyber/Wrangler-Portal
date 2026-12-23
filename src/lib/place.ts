// MT3 (Heston, Dec 22): one login, many businesses. For someone in more than one, every save names the business its page
// is showing (its "place": their membership there), so if another tab has moved this browser to another business since,
// the server refuses it instead of saving to the wrong one (convex/lib/functions.ts `placeArg`).
import { READ_ONLY } from "../../convex/lib/readOnlyText";
import { errSaid } from "./errText";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";

/** Saves and actions that are about the person or a link, not a business: they take no place (tests/mt3Switcher.test.ts
 *  holds this list to the code). */
export const NO_PLACE: ReadonlySet<string> = new Set([
  "accountDeletion.deleteMine", "appDevices.registerDevice", "appDevices.unregisterDevice", "appHandoff.endPages", "appHandoff.start", // their login, their phone
  "demo.askInvite", "demo.pretendPaid", "demo.startOver", "demoAdmin.create", "demoAdmin.end", "demoAdmin.extend", "demoAdmin.list", // the demo copy; the platform's admin
  "guests.sendCode", // a call-sheet guest's link
  "macDownload.emailMe", "macDownload.invite", "macDownload.newest", "macDownload.remove", "macDownload.resend", "macDownload.setMode", "macDownload.start", // the platform's list for WP for Mac, and the person's own email
  "myApps.opened", // the Mac app is open on this login
  "platform.setPlan", "wpBilling.closeAsk", // MT5: the platform admin, for the business it names
  "security.changePassword", "security.confirmEmailChange", "security.signInLocked", "security.startEmailChange", // their login
  "signup.request", "signup.start", "signup.startMine", // asking for an invite, making an account, starting another business
  "twoStep.adminReset", "twoStep.adminStop", "twoStep.confirmApp", "twoStep.enter", "twoStep.keptCodes", "twoStep.newCodes", "twoStep.removeApp", "twoStep.removeKey", "twoStep.startApp", "twoStep.stopMine", "twoStep.stopReset", "twoStep.turnOff", // two-step sign-in: their login; the admin
  "switcher.accept", "switcher.decline", "switcher.go", "switcher.leave",
]);

/** This tab's place, once known. `several`: they're in more than one business, so what the browser keeps is kept per
 *  business too, and actions name theirs (someone in one keeps the names and calls they always had). */
let current: string | null = null, many = false;
export const setPlace = (id: string | null, several = true) => { current = id; many = several; };
/** A browser-storage key for something that belongs to one business (recent pages, "opened once" marks). */
export const placeKey = (key: string) => (current && many ? `${key}.${current}` : key);

const nameOf = (fn: unknown) => (typeof fn === "string" ? fn : getFunctionName(fn as FunctionReference<"mutation">)).replace(/\//g, ".").replace(":", ".");
/** The arguments with this tab's place, for a save or action that belongs to a business. */
export function withPlace(fn: unknown, args: unknown): unknown {
  if (!current) return args;
  const name = nameOf(fn);
  return NO_PLACE.has(name) || name.startsWith("auth.") ? args : { ...(args as object | undefined), place: current };
}
/** Every save and action the website sends goes through this client, so one change here covers them all. A save names its
 *  business for someone in one, too: they may join another in a second tab while it's still on its way. */
export function carryPlace(client: ConvexReactClient) {
  const mutation = client.mutation.bind(client), action = client.action.bind(client);
  client.mutation = ((fn: never, args: never, options: never) => heard(mutation(fn, withPlace(fn, args) as never, options))) as typeof client.mutation;
  client.action = ((fn: never, args: never) => heard(action(fn, (many ? withPlace(fn, args) : args) as never))) as typeof client.action;
}

// ---------- a save refused because WP is read-only (MT5-D9) ----------

const refusals = new Set<() => void>();
/** Called when any save or action is refused for that. The page that made it still gets the refusal, as it always did. */
export const onReadOnly = (f: () => void) => { refusals.add(f); return () => { refusals.delete(f); }; };
function heard<T>(run: Promise<T>): Promise<T> {
  return run.catch((e) => { if (errSaid(e).includes(READ_ONLY)) refusals.forEach((f) => f()); throw e; });
}

// ---------- moving this device ----------

let moving = false;            // this tab asked for the move and is about to load again
let quiet: string | null = null; // a move this page follows without loading again (the vendor side opening another business's record)
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());
export const onMoving = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const isMoving = () => moving;
export const isQuiet = (id: string | null) => !!id && id === quiet;

/** An address on this site and nowhere else: `//elsewhere.example` (or `/\elsewhere.example`) in the address bar is a page
 *  here, but as a link it's another site (security check, Dec 22, M1). */
export const onThisSite = (path: string) => `/${path.replace(/^[/\\]+/, "")}`;

/** Switches business, then loads the site again at `to`, so nothing of the last one stays on screen or in memory. */
export async function moveTo(run: () => Promise<unknown>, to = "/") {
  moving = true; tell();
  try { await run(); } catch (e) { moving = false; tell(); throw e; }
  window.location.assign(onThisSite(to));
  window.setTimeout(() => { moving = false; tell(); }, 6000); // they chose to stay on the page (an upload or a note still saving): say where it now is
}
/** Switches without loading again. Only for the vendor side, whose pages each name the business they show. */
export async function moveQuietly(id: string, run: () => Promise<unknown>) { quiet = id; await run(); }
