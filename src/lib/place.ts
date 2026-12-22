// MT3 (Heston, Dec 22): one login, many businesses. For someone in more than one, every save names the business its page
// is showing (its "place": their membership there), so if another tab has moved this browser to another business since,
// the server refuses it instead of saving to the wrong one (convex/lib/functions.ts `placeArg`).

/** Saves and actions that are about the person or a link, not a business: they take no place (tests/mt3Switcher.test.ts
 *  holds this list to the code). */
export const NO_PLACE: ReadonlySet<string> = new Set([
  "accountDeletion.deleteMine", "appDevices.registerDevice", "appDevices.unregisterDevice", "appHandoff.endPages", "appHandoff.start", // their login, their phone
  "demo.askInvite", "demo.pretendPaid", "demo.startOver", "demoAdmin.create", "demoAdmin.end", "demoAdmin.extend", "demoAdmin.list", // the demo copy; the platform's admin
  "guests.sendCode", // a call-sheet guest's link
  "security.confirmEmailChange", "security.startEmailChange", // their login's email
  "switcher.accept", "switcher.decline", "switcher.go", "switcher.leave",
]);
