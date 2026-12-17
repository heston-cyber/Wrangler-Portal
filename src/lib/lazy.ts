// Dec 17 (Sentry PORTAL-WEB-2): the site's lazy(). The same as React's, with the page's code loaded through chunkSafe:
// after a deploy, a page whose file is gone reloads onto the new build instead of crashing (lib/chunkReload.ts).
import { lazy as reactLazy, type ComponentType } from "react";
import { chunkSafe } from "./chunkReload";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazy<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return reactLazy(() => chunkSafe(load()));
}
