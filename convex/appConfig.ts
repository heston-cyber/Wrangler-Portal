// App build N2 (Dec 17): which app versions the portal still works with. The apps ask on start-up (no sign-in): below
// `minimum` they show "Update needed" and stop, below `latest` they show "Update ready". Heston changes the numbers in the
// Convex dashboard (live › Settings › Environment variables): APP_IOS_MIN, APP_IOS_LATEST, APP_MAC_MIN, APP_MAC_LATEST.
// Nothing set means every version is fine (1.0.0).
import { query } from "./_generated/server";

const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const read = (name: string) => { const x = (process.env[name] ?? "").trim(); return VERSION.test(x) ? x : "1.0.0"; };

export const versions = query({
  args: {},
  handler: async (): Promise<{ ios: { minimum: string; latest: string }; mac: { minimum: string; latest: string } }> => ({
    ios: { minimum: read("APP_IOS_MIN"), latest: read("APP_IOS_LATEST") },
    mac: { minimum: read("APP_MAC_MIN"), latest: read("APP_MAC_LATEST") },
  }),
});
