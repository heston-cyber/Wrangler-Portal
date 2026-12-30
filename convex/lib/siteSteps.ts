// C-197: a site function that is a Convex action (it talks to Stripe, or sends each email itself) runs in steps: its own
// queries and mutations, each its own call. For the connector every one of those steps goes through siteRun.stepRead /
// stepWrite, signed in as the business's owner and under the same guard as any other change (siteGuard.ts), so an action
// can't send or reach what a mutation couldn't. Only the modules here can be stepped into; anything else is refused.
import * as briefings from "../briefings";
import * as appDevices from "../appDevices";
import * as bell from "../bell";
import * as builder from "../builder";
import * as calendarAccounts from "../calendarAccounts";
import * as crm from "../crm";
import * as delivery from "../delivery";
import * as deliveryMedia from "../deliveryMedia";
import * as downloads from "../downloads";
import * as dropbox from "../dropbox";
import * as emails from "../emails";
import * as invoicePay from "../invoicePay";
import * as invoices from "../invoices";
import * as library from "../library";
import * as mailGate from "../mailGate";
import * as mktThreads from "../mktThreads";
import * as payments from "../payments";
import * as posts from "../posts";
import * as products from "../products";
import * as projects from "../projects";
import * as proposals from "../proposals";
import * as publish from "../publish";
import * as quotes from "../quotes";
import * as sunPlanner from "../sunPlanner";
import * as switcher from "../switcher";
import * as taxId from "../taxId";
import * as users from "../users";
import type { SiteFn } from "./siteEntry";

const MODULES: Record<string, Record<string, unknown>> = { appDevices, bell, briefings, builder, calendarAccounts, crm, delivery, deliveryMedia, downloads, dropbox, emails, invoicePay, invoices, library, mailGate, mktThreads, payments, posts, products, projects, proposals, publish, quotes, sunPlanner, switcher, taxId, users };

/** Actions an action may start from the connector: each only reads from Dropbox or Google for the business and reaches
 *  nobody. The connector's own call carries the key's business into them. */
export const STEP_ACTIONS = new Set(["calendarSync:pull", "dropbox:listFolder", "dropbox:temporaryLink", "dropbox:masterLink", "dropbox:sync", "deliveryMedia:large", "deliveryMedia:fileUrl"]);

/** The registered function called "module:name", or null when an action may not step into it from the connector. */
export function stepFn(name: string): SiteFn | null {
  const [m, f] = name.split(":");
  const mod = m && Object.prototype.hasOwnProperty.call(MODULES, m) ? MODULES[m] : undefined;
  const fn = mod && f && Object.prototype.hasOwnProperty.call(mod, f) ? (mod[f] as SiteFn) : undefined;
  return fn && typeof fn._handler === "function" ? fn : null;
}
