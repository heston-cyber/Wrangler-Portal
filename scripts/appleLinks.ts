// App build N2 (Dec 17): Apple's link file, so portal links open in the iPhone app (applinks) and the app can use the
// site's passkeys and saved passwords (webcredentials). Served at /.well-known/apple-app-site-association (no extension,
// application/json, no redirect). The app id needs the Team ID from Heston's Apple membership.
// Dec 18: membership active (Hill Creative LLC). The Team ID is public (Apple reads it from this very file), so it lives
// here; an APPLE_TEAM_ID GitHub variable, if one is ever set, takes its place.
export const APP_BUNDLE = "com.hillcreative.portal";
export const APPLE_TEAM_ID = "ZR34ZYGB83";
/** Portal paths that open in the app when tapped in Mail, Messages or Safari. */
export const APP_PATHS = ["/review/*", "/s/*", "/inbox", "/inbox/*", "/messages", "/messages/*", "/docs", "/docs/*", "/sign/*", "/payments/*"];

export function appleLinkFile(teamId: string | undefined): string | null {
  if (!teamId || !/^[A-Z0-9]{10}$/.test(teamId)) return null;
  const appId = `${teamId}.${APP_BUNDLE}`;
  return JSON.stringify({
    applinks: { details: [{ appIDs: [appId], components: APP_PATHS.map((p) => ({ "/": p })) }] },
    webcredentials: { apps: [appId] },
  }, null, 2);
}
