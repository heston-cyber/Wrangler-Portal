// Marketing's finished pages (Dec 22). A page leaves "Coming soon" by being added here: the side menu and the Marketing
// landing page drop its "Soon" tag, and App.tsx opens its component. The names, order and one-line descriptions are
// MARKETING_PAGES in shell/Shell.tsx. Every page is lazy, so the menu never loads one.
//   /marketing/<key>        opens the component with id null
//   /marketing/<key>/<id>   opens the same component with that id
// `params` is the address's query. Everything under /marketing needs the Marketing switch (lib/teamAccess.ts; off for every
// role until the owner turns it on), and each server function checks that itself: requireAll(ctx, "marketing").
import { lazy, type ComponentType } from "react";

export type MarketingPageProps = { id: string | null; params: URLSearchParams };
type Key = "planner" | "calendar" | "flow" | "ideas" | "kit" | "threads" | "journal" | "packets";
const page = (load: () => Promise<{ default: ComponentType<MarketingPageProps> }>) => lazy(load);

export const MARKETING_LIVE: Partial<Record<Key, ReturnType<typeof page>>> = {
  ideas: page(() => import("./ideas/Ideas")),
  kit: page(() => import("./kit/CreativeKit")),
  journal: page(() => import("./journal/Journal")),
  packets: page(() => import("./packets/Packets")),
};
export const marketingLive = (key: string): boolean => Object.prototype.hasOwnProperty.call(MARKETING_LIVE, key);
