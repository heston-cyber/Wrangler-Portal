// Marketing: using a business's connected Instagram or YouTube (MK4). Only for server code: a sign-in opened here goes to
// the platform it's for and nowhere else. Never to a page, a log or a table.
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { PLATFORM_NAMES } from "./posts";
import { open, seal } from "./secretBox";
import { PlatformError, igRefusal, type Connects } from "./social";

type Row = Doc<"socialAccounts">;
const DAY = 86_400_000;
const bindOf = (id: Id<"socialAccounts">, what: "secret" | "access" | "refresh") => `${id}:${what}`;
export const sealFor = (id: Id<"socialAccounts">, what: "secret" | "access" | "refresh", text: string) => seal(text, bindOf(id, what), "social");
export const openFor = async (id: Id<"socialAccounts">, what: "secret" | "access" | "refresh", box: string | undefined) => (box ? await open(box, bindOf(id, what), "social") : null);
export const post = (url: string, form: Record<string, string>) => fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
export const json = async (r: Response) => (await r.json().catch(() => null)) as Record<string, unknown> | null;

export type GoogleTok = { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; error?: string; error_description?: string };

/** The app's keys, opened. Null when there are none (or the box no longer opens). */
export async function kept(ctx: ActionCtx, p: Connects): Promise<{ platform: Connects; appId: string; secret: string } | null> {
  const r: Row | null = await ctx.runQuery(internal.social.row, { platform: p });
  const secret = r ? await openFor(r._id, "secret", r.appSecret) : null;
  return r && secret ? { platform: p, appId: r.appId, secret } : null;
}

/** The account's sign-in, ready to use, renewed first when it's about to run out. Throws a PlatformError: "signin" when
 *  the account has to be signed in again (and says so on the account), "later" when it can't be renewed just now. Only
 *  for server code: what it returns must never be given to a page, kept or logged. */
export async function useAccount(ctx: ActionCtx, p: Connects, o: { fresh?: boolean } = {}): Promise<{ accountId: string; token: string }> {
  const r: Row | null = await ctx.runQuery(internal.social.row, { platform: p });
  const name = PLATFORM_NAMES[p];
  if (!r?.accessToken || !r.accountId) throw new PlatformError({ kind: "signin", text: `${name} isn't connected.` });
  if (r.trouble) throw new PlatformError({ kind: "signin", text: r.trouble.text });
  const lost = async (text: string) => { await ctx.runMutation(internal.social.trouble, { id: r._id, was: r.accessToken!, text }); return new PlatformError({ kind: "signin", text }); };
  const now = Date.now(), left = (r.accessExpiresAt ?? 0) - now;
  const token = await openFor(r._id, "access", r.accessToken);
  if (p === "instagram") {
    if (!token) throw await lost("WP's key for keeping sign-ins changed. Sign in again.");
    // It lasts 60 days and can be renewed once it's a day old. Weekly keeps it going without being asked every time.
    if (left <= 0) throw await lost("The sign-in expired.");
    if (!o.fresh && left > 53 * DAY) return { accountId: r.accountId, token };
    if (now - (r.refreshedAt ?? 0) < DAY + 3_600_000) return { accountId: r.accountId, token };
    const x = await fetch(`https://graph.instagram.com/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token })}`).catch(() => null);
    const b = x ? ((await json(x)) as { access_token?: string; expires_in?: number } | null) : null;
    if (!x?.ok || !b?.access_token) {
      if (x && igRefusal(x.status, b).kind === "signin") throw await lost("Instagram ended the sign-in. That happens when the password changes or WP is removed in Instagram.");
      return { accountId: r.accountId, token }; // still good for now: tried again tomorrow
    }
    await ctx.runMutation(internal.social.renewed, { id: r._id, was: r.accessToken, accessToken: await sealFor(r._id, "access", b.access_token), accessExpiresAt: now + (b.expires_in ?? 60 * 86_400) * 1000 });
    return { accountId: r.accountId, token: b.access_token };
  }
  if (token && !o.fresh && left > 10 * 60_000) return { accountId: r.accountId, token };
  const refresh = await openFor(r._id, "refresh", r.refreshToken), keys = await kept(ctx, p);
  if (!refresh || !keys) throw await lost("WP's key for keeping sign-ins changed. Sign in again.");
  const x = await post("https://oauth2.googleapis.com/token", { client_id: keys.appId, client_secret: keys.secret, grant_type: "refresh_token", refresh_token: refresh }).catch(() => null);
  const b = x ? ((await json(x)) as GoogleTok | null) : null;
  if (!x?.ok || !b?.access_token) {
    if (b?.error === "invalid_grant") throw await lost("Google ended the sign-in. That happens when the password changes, WP is removed in the Google Account, or the Google app is still in Testing (then it's every 7 days).");
    if (b?.error === "invalid_client" || b?.error === "unauthorized_client" || b?.error === "deleted_client") throw await lost("Google doesn't accept the app's keys any more. Check them under Keys, then sign in again.");
    throw new PlatformError({ kind: "later", text: "Google isn't answering properly right now." });
  }
  await ctx.runMutation(internal.social.renewed, { id: r._id, was: r.accessToken, accessToken: await sealFor(r._id, "access", b.access_token), accessExpiresAt: now + (b.expires_in ?? 3600) * 1000 });
  return { accountId: r.accountId, token: b.access_token };
}
/** A platform refused the sign-in itself while posting (it can be ended there at any time). */
export async function refused(ctx: ActionCtx, p: Connects, accountId: string, text: string) {
  const r: Row | null = await ctx.runQuery(internal.social.row, { platform: p });
  if (r?.accessToken && r.accountId === accountId) await ctx.runMutation(internal.social.trouble, { id: r._id, was: r.accessToken, text });
}
