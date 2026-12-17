// Error reports to Sentry (Hardening H3, Dec 16, 2026). Runs only where VITE_SENTRY_DSN is set at build time: the live
// site and the preview. The demo, the mock harness, the lab pages and local development get no DSN, so Sentry is never
// started there and nothing is sent. Everything that leaves the browser goes through src/lib/sentryScrub.ts first.
// Off by design: session video, performance tracing, console and click breadcrumbs, release-health sessions. (Sentry 11
// attaches no user data by itself; the account id is set below and nothing else. The org's settings also drop IP
// addresses on arrival.)
import * as Sentry from "@sentry/react";
import { scrub, scrubCrumb } from "./sentryScrub";
import { reloadingForNewBuild } from "./chunkReload";

const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
export const sentryEnv = (import.meta.env.VITE_SENTRY_ENV as string | undefined) ?? "";
export const sentryOn = !!dsn;

/** The options the site starts Sentry with (exported so the tests start it the same way, with a fake transport). */
export function sentryOptions(dsn: string, environment: string, release?: string): Sentry.BrowserOptions {
  return {
    dsn,
    environment: environment || "live",
    release: release || undefined,
    tracesSampleRate: 0,
    maxBreadcrumbs: 30,
    integrations: (defaults) => [
      ...defaults.filter((i) => !["Breadcrumbs", "Console", "BrowserSession"].includes(i.name)), // console crumbs and sessions off
      Sentry.breadcrumbsIntegration({ dom: false }), // fetch, XHR and navigation crumbs only (masked by scrubCrumb)
    ],
    beforeSend: (event) => (reloadingForNewBuild() ? null : scrub(event as never) as never), // a tab reloading onto a new build
    beforeBreadcrumb: (crumb) => scrubCrumb(crumb as never) as never,
  };
}

if (dsn) Sentry.init(sentryOptions(dsn, sentryEnv, import.meta.env.VITE_SENTRY_RELEASE as string | undefined));

/** The signed-in account's id, and nothing else about them. Cleared on sign-out. */
export function setSentryUser(id: string | null) {
  if (sentryOn) Sentry.setUser(id ? { id } : null);
}

/** Report a page error; returns an event id (the page shows its first 8 characters), or null when Sentry is off. */
export function captureError(error: unknown, componentStack?: string): string | null {
  if (!sentryOn) return null;
  return Sentry.captureException(error, { contexts: { react: { componentStack: componentStack ?? "" } } });
}
