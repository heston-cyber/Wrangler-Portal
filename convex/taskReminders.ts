// D248 (Dec 8, Manager): task reminders. A reminder is a Central day and time on a task (work.ts). When it comes it
// goes ONCE, to the person the task is given to and nobody else, in their bell and by email (Heston, Dec 6: "Both").
// Only an owner or team member of the task's own business is ever reminded: never a client, never a vendor, never
// someone who has left the team. A task that's done, or given to nobody, sends nothing.
import { v } from "convex/values";
import { bellBadge, canPush } from "./lib/appPush";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, internalQuery } from "./lib/functions";
import { allowedEmails } from "./lib/owners";
import { defaultBusiness } from "./lib/business";
import { mailBrandOf } from "./lib/mail";
import { taskReminderMail } from "./lib/mails";
import { SITE } from "./lib/site";
import { label } from "./lib/bookingRows";
import { clock } from "./lib/tasks";
import { isTeamRole } from "./lib/perms";
import { deliverOnce } from "./invoiceReminders";

/** A reminder this late isn't sent (the job was down, or the time was already long past when it was saved). */
export const LATE_MS = 12 * 3_600_000;
type Ctx = QueryCtx | MutationCtx;

/** The user this business's owner or team member signs in as, by email; null for anyone else. */
export async function teamUser(ctx: Ctx, businessId: Id<"businesses">, email: string): Promise<Id<"users"> | null> {
  const e = email.toLowerCase();
  const userOf = async (userId?: Id<"users">) => userId ?? (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", e)).first())?._id ?? null;
  // The same people the bell reaches (bell.ts recipients): an owner, or a team member with a role who has signed in.
  for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", businessId).eq("email", e)).collect()) {
    if (m.revokedAt) continue;
    if (m.role === "owner") return await userOf(m.userId);
    if (m.role === "team" && m.userId && isTeamRole(m.teamRole)) return m.userId;
  }
  if ((await defaultBusiness(ctx))?._id === businessId && allowedEmails().includes(e)) return await userOf();
  return null;
}

/** Marks every reminder that has come as sent (so it can never go twice), puts each in its assignee's bell, and
 *  returns the ones to email. */
export const claimDue = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const out: Array<{ taskId: Id<"tasks">; businessId: Id<"businesses">; to: string; key: string; day: string; time: string }> = [];
    const rows = await ctx.db.query("tasks").withIndex("by_remind", (q) => q.gt("remindAt", 0).lte("remindAt", now)).take(200);
    for (const t of rows) {
      const due = (t.reminders ?? []).filter((r) => !r.sentAt && r.at <= now).sort((a, b) => a.at - b.at);
      const reminders = (t.reminders ?? []).map((r) => (!r.sentAt && r.at <= now ? { ...r, sentAt: now } : r));
      const open = reminders.filter((r) => !r.sentAt).map((r) => r.at);
      await ctx.db.patch(t._id, { reminders, remindAt: open.length ? Math.min(...open) : undefined });
      const last = due[due.length - 1];
      if (!last || now - last.at > LATE_MS || t.status === "done" || !t.assigneeEmail || !t.businessId) continue;
      const userId = await teamUser(ctx, t.businessId, t.assigneeEmail);
      if (!userId) continue; // not this business's owner or team: nothing is sent
      const key = `task-reminder:${t._id}:${last.id}:${last.at}`;
      const link = `/work?task=${t._id}`;
      const prefs = await ctx.db.query("alertPrefs").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
      if (!(prefs?.bellOff ?? []).includes("tasks") && !(await ctx.db.query("bellItems").withIndex("by_user_key", (q) => q.eq("userId", userId).eq("key", key)).first())) {
        await ctx.db.insert("bellItems", { businessId: t.businessId, userId, kind: "tasks", title: `Reminder: ${t.title}`.slice(0, 160), link, key, at: now });
        if ((prefs?.phoneOn ?? []).includes("tasks") && (await canPush(ctx, userId)))
          await ctx.scheduler.runAfter(0, internal.push.send, { userId, head: `${(await ctx.db.get(t.businessId))?.name ?? "WranglerPortal"} · Tasks`, body: `Reminder: ${t.title}`.slice(0, 160), url: link, tag: key, badge: await bellBadge(ctx, userId) });
      }
      out.push({ taskId: t._id, businessId: t.businessId, to: t.assigneeEmail, key, day: last.day, time: last.time });
    }
    return out;
  },
});

export const mailData = internalQuery({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const t = await ctx.db.get(taskId);
    if (!t || !t.businessId || t.status === "done") return null;
    const shoot = t.shootId ? await ctx.db.get(t.shootId) : null;
    const p = t.projectId ? await ctx.db.get(t.projectId) : shoot?.projectId ? await ctx.db.get(shoot.projectId) : null;
    return { brand: await mailBrandOf(ctx, t.businessId), title: t.title, note: (t.notes ?? "").replace(/\s+/g, " ").trim().slice(0, 300), due: t.due ?? null, deadline: t.deadline ?? null, project: p ? label(p as Doc<"projects">) : null, name: t.assignee?.name ?? null, to: t.assigneeEmail ?? null };
  },
});

/** Every five minutes: the reminders whose time has come. */
export const runDue = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    const due: Array<{ taskId: Id<"tasks">; businessId: Id<"businesses">; to: string; key: string; day: string; time: string }> = await ctx.runMutation(internal.taskReminders.claimDue, {});
    let sent = 0;
    for (const d of due) {
      try {
        const m = await ctx.runQuery(internal.taskReminders.mailData, { taskId: d.taskId });
        if (!m || m.to !== d.to) continue; // done, deleted or given to someone else since
        const mail = taskReminderMail(m.brand, { name: m.name, title: m.title, note: m.note || null, time: clock(d.time), due: m.due, deadline: m.deadline, project: m.project, link: `${SITE()}/work?task=${d.taskId}` });
        if ((await deliverOnce(ctx, d.key, "task_reminder", d.to, mail, m.brand.replyTo, d.businessId)) === "sent") sent++;
      } catch (e) { console.error("task reminder email", String((e as Error).message).slice(0, 120)); }
    }
    return sent;
  },
});
