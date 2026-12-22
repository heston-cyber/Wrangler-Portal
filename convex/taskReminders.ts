// D248 (Dec 8, Manager): task reminders. A reminder is a Central day and time on a task (work.ts). When it comes it
// goes ONCE, to the person the task is given to and nobody else, in their bell and by email (Heston, Dec 6: "Both").
// Only an owner or team member of the task's own business is ever reminded: never a client, never a vendor, never
// someone who has left the team. A task that's done, or given to nobody, sends nothing.
// C-091 (Dec 22): a reminder can also be so long before the task's date and time (it moves with them), and a project's
// key date can have one too (it goes to whoever set it).
import { v } from "convex/values";
import { canPush } from "./lib/appPush";
import { prefsOf } from "./bell";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, internalQuery } from "./lib/functions";
import { mailBrandOf } from "./lib/mail";
import { dateReminderMail, taskReminderMail } from "./lib/mails";
import { SITE } from "./lib/site";
import { label } from "./lib/bookingRows";
import { beforeLabel, clock, wallIn } from "./lib/tasks";
import { LOOK_AHEAD, arm, nextAt } from "./lib/taskTime";
import { nextDateAt } from "./lib/dateReminders";
import { assignedOnly, cleanPerms, isTeamRole } from "./lib/perms";
import { deliverOnce } from "./invoiceReminders";
import { pausedNow } from "./lib/paused";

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
  return null;
}

/** Marks every reminder that has come as sent (so it can never go twice), puts each in its assignee's bell, and
 *  returns the ones to email. */
export const claimDue = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const out: Array<{ taskId: Id<"tasks">; businessId: Id<"businesses">; to: string; key: string; when: string }> = [];
    const rows = await ctx.db.query("tasks").withIndex("by_remind", (q) => q.gt("remindAt", 0).lte("remindAt", now)).take(200);
    const off = await pausedNow(ctx); // MT4: a paused business's reminders pass by, and don't ring late
    for (const t of rows) {
      const due = (t.reminders ?? []).filter((r) => !r.sentAt && !r.off && r.at <= now).sort((a, b) => a.at - b.at);
      const reminders = (t.reminders ?? []).map((r) => (!r.sentAt && !r.off && r.at <= now ? { ...r, sentAt: now } : r));
      const remindAt = nextAt(reminders);
      await ctx.db.patch(t._id, { reminders, remindAt });
      await arm(ctx, remindAt); // the next one may come before the job's next run
      const last = due[due.length - 1];
      if (!last || now - last.at > LATE_MS || t.status === "done" || !t.assigneeEmail || !t.businessId || off.has(t.businessId)) continue;
      const userId = await teamUser(ctx, t.businessId, t.assigneeEmail);
      if (!userId) continue; // not this business's owner or team: nothing is sent
      const key = `task-reminder:${t._id}:${last.id}:${last.at}`;
      const link = `/work?task=${t._id}`;
      await ring(ctx, t.businessId, userId, `Reminder: ${t.title}`, link, key, now);
      out.push({ taskId: t._id, businessId: t.businessId, to: t.assigneeEmail, key, when: whenText(last) });
    }
    return out;
  },
});

/** How the email says when: the time it was set for (in that person's own time zone, C-090), or how long before. */
export function whenText(r: { at: number; time: string; before?: number; zone?: string }): string {
  if (r.before !== undefined) return beforeLabel(r.before);
  if (!r.zone) return clock(r.time);
  const name = new Intl.DateTimeFormat("en-US", { timeZone: r.zone, timeZoneName: "short" }).formatToParts(new Date(r.at)).find((p) => p.type === "timeZoneName")?.value;
  return `${clock(wallIn(r.at, r.zone).time)}${name ? ` ${name}` : ""}`;
}

/** C-091: the same for a project's key dates. Each reminder goes to the person who set it, while they're still the
 *  owner or on the team with Projects (not an Editor, who can't set one). A finished project sends nothing. */
export const claimDates = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const out: Array<{ projectId: Id<"projects">; businessId: Id<"businesses">; to: string; key: string; when: string; label: string; date: string; time: string | null }> = [];
    const off = await pausedNow(ctx);
    for (const p of await ctx.db.query("projects").withIndex("by_remind", (q) => q.gt("remindAt", 0).lte("remindAt", now)).take(100)) {
      const come = (r: NonNullable<Doc<"projects">["dateReminders"]>[number]) => !r.sentAt && !r.off && r.at <= now;
      const due = (p.dateReminders ?? []).filter(come);
      const dateReminders = (p.dateReminders ?? []).map((r) => (come(r) ? { ...r, sentAt: now } : r));
      const remindAt = nextDateAt(dateReminders);
      await ctx.db.patch(p._id, { dateReminders, remindAt });
      await arm(ctx, remindAt);
      if (p.doneAt || !p.businessId || off.has(p.businessId)) continue;
      for (const r of due) {
        if (now - r.at > LATE_MS) continue;
        const email = (await ctx.db.get(r.userId))?.email?.toLowerCase();
        if (!email || !(await projectsMember(ctx, p.businessId, email, r.userId))) continue;
        const key = `date-reminder:${p._id}:${r.id}:${r.at}`;
        const text = `Reminder: ${r.label} · ${p.name}`;
        await ring(ctx, p.businessId, r.userId, text, `/projects/${p._id}`, key, now);
        out.push({ projectId: p._id, businessId: p.businessId, to: email, key, when: beforeLabel(r.before), label: r.label, date: r.date, time: (p.keyDates ?? []).find((d) => d.id === r.dateId)?.time ?? null });
      }
    }
    return out;
  },
});
async function projectsMember(ctx: Ctx, businessId: Id<"businesses">, email: string, userId: Id<"users">) {
  for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", businessId).eq("email", email)).collect()) {
    if (m.revokedAt) continue;
    if (m.role === "owner") return !m.userId || m.userId === userId;
    if (m.role === "team" && m.userId === userId && isTeamRole(m.teamRole) && !assignedOnly(m.teamRole)) return cleanPerms(m.teamRole, m.perms).projects;
  }
  return false;
}
/** One reminder in one person's bell (and on their phone, where they've switched that on). */
async function ring(ctx: MutationCtx, businessId: Id<"businesses">, userId: Id<"users">, text: string, link: string, key: string, now: number) {
  const prefs = await prefsOf(ctx, userId, businessId);
  if (prefs.bellOff.has("tasks") || (await ctx.db.query("bellItems").withIndex("by_user_key", (q) => q.eq("userId", userId).eq("key", key)).first())) return;
  await ctx.db.insert("bellItems", { businessId, userId, kind: "tasks", title: text.slice(0, 160), link, key, at: now });
  if (prefs.phoneOn.has("tasks") && (await canPush(ctx, userId)))
    await ctx.scheduler.runAfter(0, internal.push.send, { userId, head: `${(await ctx.db.get(businessId))?.name ?? "WranglerPortal"} · Tasks`, body: text.slice(0, 160), url: link, tag: key, business: businessId });
}

export const mailData = internalQuery({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const t = await ctx.db.get(taskId);
    if (!t || !t.businessId || t.status === "done") return null;
    const shoot = t.shootId ? await ctx.db.get(t.shootId) : null;
    const p = t.projectId ? await ctx.db.get(t.projectId) : shoot?.projectId ? await ctx.db.get(shoot.projectId) : null;
    return { brand: await mailBrandOf(ctx, t.businessId), title: t.title, note: (t.notes ?? "").replace(/\s+/g, " ").trim().slice(0, 300), due: t.due ?? null, dueTime: t.dueTime ?? null, deadline: t.deadline ?? null, project: p ? label(p as Doc<"projects">) : null, name: t.assignee?.name ?? null, to: t.assigneeEmail ?? null };
  },
});

/** A project's name and brand for the email. */
export const dateMailData = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const p = await ctx.db.get(projectId);
    return p?.businessId && !p.doneAt ? { brand: await mailBrandOf(ctx, p.businessId), project: label(p) } : null;
  },
});

/** Lines up a run at the minute of each reminder that comes before the job's next run. */
export const lineUp = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const soon = [
      ...(await ctx.db.query("tasks").withIndex("by_remind", (q) => q.gt("remindAt", now).lte("remindAt", now + LOOK_AHEAD)).take(200)),
      ...(await ctx.db.query("projects").withIndex("by_remind", (q) => q.gt("remindAt", now).lte("remindAt", now + LOOK_AHEAD)).take(200)),
    ];
    const times = new Set(soon.map((x) => x.remindAt!));
    for (const at of times) await ctx.scheduler.runAt(at, internal.taskReminders.runDue, { only: true });
    return times.size;
  },
});

/** Every five minutes, and at each reminder's own minute (only: true): the reminders whose time has come. */
export const runDue = internalAction({
  args: { only: v.optional(v.boolean()) },
  handler: async (ctx, { only }): Promise<number> => {
    if (!only) await ctx.runMutation(internal.taskReminders.lineUp, {});
    const due: Array<{ taskId: Id<"tasks">; businessId: Id<"businesses">; to: string; key: string; when: string }> = await ctx.runMutation(internal.taskReminders.claimDue, {});
    let sent = 0;
    for (const d of due) {
      try {
        const m = await ctx.runQuery(internal.taskReminders.mailData, { taskId: d.taskId });
        if (!m || m.to !== d.to) continue; // done, deleted or given to someone else since
        const mail = taskReminderMail(m.brand, { name: m.name, title: m.title, note: m.note || null, when: d.when, due: m.due, dueTime: m.dueTime, deadline: m.deadline, project: m.project, link: `${SITE()}/work?task=${d.taskId}` });
        if ((await deliverOnce(ctx, d.key, "task_reminder", d.to, mail, m.brand.replyTo, d.businessId)) === "sent") sent++;
      } catch (e) { console.error("task reminder email", String((e as Error).message).slice(0, 120)); }
    }
    const dates: Array<{ projectId: Id<"projects">; businessId: Id<"businesses">; to: string; key: string; when: string; label: string; date: string; time: string | null }> = await ctx.runMutation(internal.taskReminders.claimDates, {});
    for (const d of dates) {
      try {
        const m = await ctx.runQuery(internal.taskReminders.dateMailData, { projectId: d.projectId });
        if (!m) continue;
        const mail = dateReminderMail(m.brand, { when: d.when, label: d.label, date: d.date, time: d.time, project: m.project, link: `${SITE()}/projects/${d.projectId}` });
        if ((await deliverOnce(ctx, d.key, "task_reminder", d.to, mail, m.brand.replyTo, d.businessId)) === "sent") sent++;
      } catch (e) { console.error("date reminder email", String((e as Error).message).slice(0, 120)); }
    }
    return sent;
  },
});
