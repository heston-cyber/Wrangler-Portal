// Marketing › Flow (D242; Heston, Dec 22: reusable step lists first, automatic triggers and AI writing later). A flow is
// a list of steps. Starting one, usually from an idea, makes a task for each step and a post in the Planner, all in one
// go: the tasks are due counting back from the day it should go up. After that they're ordinary tasks and an ordinary
// post, so changing or deleting either is done where they live, and this page only shows how far along it is.
//
// Making tasks needs Projects as well as Marketing, as everywhere else. Nothing here reaches a client: every task is the
// team's, and the post starts as an Idea.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireAll, type Me } from "./lib/access";
import { audit } from "./lib/audit";
import { todayCentral } from "./lib/bookings";
import { addDays, isDay } from "./lib/gcal";
import { find, has, homeFor, homesOf, lines, marketing, must, oneLine, type Ctx } from "./lib/mkt";
import { newPost } from "./posts";
import { nextOrder } from "./work";
import { ideaName } from "./mktIdeas";

type Run = Doc<"mktRuns">;
export const MAX_STEPS = 30, FLOWS_MAX = 100, RUNS_SHOWN = 20, RUNS_MAX = 60;
const step = v.object({ id: v.string(), title: v.string(), note: v.optional(v.string()), days: v.optional(v.number()) });
const homeArg = v.optional(v.union(v.null(), v.object({ type: v.union(v.literal("client"), v.literal("project")), id: v.string() })));

/** Steps as they're kept: named ones only, each with its own id. A half-typed one (no name yet) is dropped. */
function cleanSteps(raw: Array<{ id: string; title: string; note?: string; days?: number }>) {
  if (raw.length > MAX_STEPS) throw new ConvexError(`A flow holds up to ${MAX_STEPS} steps.`);
  const seen = new Set<string>();
  return raw.flatMap((s) => {
    const id = s.id.slice(0, 40), title = oneLine(s.title, 200), note = lines(s.note ?? "", 2000);
    if (!title || !id || seen.has(id)) return [];
    seen.add(id);
    const days = s.days === undefined || !Number.isFinite(s.days) ? undefined : Math.min(365, Math.max(0, Math.round(s.days)));
    return [{ id, title, ...(note ? { note } : {}), ...(days !== undefined ? { days } : {}) }];
  });
}

const taskName = (step: string, about: string) => `${step}: ${about}`.slice(0, 300); // as long as any task's name
/** How far along one is. A task's own words, dates and person show only to someone with Projects; whether it's done is
 *  part of the flow. */
async function runOut(ctx: Ctx, r: Run, projects: boolean) {
  const steps = await Promise.all(r.steps.map(async (s) => {
    const t = await ctx.db.get(s.taskId);
    return { id: s.id, title: projects && t && t.title !== taskName(s.title, r.title) ? t.title : s.title, taskId: projects && t ? t._id : null, gone: !t, done: t?.status === "done", doing: projects && (t?.status === "doing" || t?.status === "waiting"), due: projects ? t?.due ?? null : null, who: projects ? t?.assignee?.name ?? t?.assignee?.email ?? null : null };
  }));
  const p = await ctx.db.get(r.postId), left = steps.filter((s) => !s.gone);
  return {
    _id: r._id, title: r.title, flowName: r.flowName, createdAt: r.createdAt, steps, done: left.filter((s) => s.done).length, of: left.length,
    post: p && { _id: p._id, title: p.title, status: p.status, day: p.day ?? null },
  };
}

/** The flows, and the newest that were started (`show`: how many, up to RUNS_MAX). */
export const list = query({
  args: { show: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx), n = Math.min(RUNS_MAX, Math.max(1, Math.floor(a.show || RUNS_SHOWN)));
    const flows = await ctx.db.query("mktFlows").withIndex("by_business", (q) => q.eq("businessId", biz)).take(FLOWS_MAX);
    const got = await ctx.db.query("mktRuns").withIndex("by_business", (q) => q.eq("businessId", biz)).order("desc").take(n + 1);
    const projects = await has(ctx, "projects"), home = await homesOf(ctx), runs = [];
    for (const r of got.slice(0, n)) {
      const { steps, ...x } = await runOut(ctx, r, projects);
      runs.push({ ...x, next: steps.find((s) => !s.done && !s.gone)?.title ?? null, home: await home(r) });
    }
    return { flows: flows.map((f) => ({ _id: f._id, name: f.name, steps: f.steps.map((s) => s.title), updatedAt: f.updatedAt })), runs, more: got.length > n };
  },
});

export const get = query({
  args: { flowId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const f = await find(ctx, "mktFlows", a.flowId);
    return f && { _id: f._id, name: f.name, steps: f.steps, rev: f.rev, updatedAt: f.updatedAt };
  },
});

export const run = query({
  args: { runId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const r = await find(ctx, "mktRuns", a.runId);
    if (!r) return null;
    const idea = r.ideaId ? await ctx.db.get(r.ideaId) : null, flow = await ctx.db.get(r.flowId);
    return { ...(await runOut(ctx, r, await has(ctx, "projects"))), home: await (await homesOf(ctx))(r), idea: idea && { _id: idea._id, name: ideaName(idea) }, flowId: flow?._id ?? null };
  },
});

export const create = mutation({
  args: { name: v.string(), steps: v.optional(v.array(step)) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    if ((await ctx.db.query("mktFlows").withIndex("by_business", (q) => q.eq("businessId", biz)).take(FLOWS_MAX)).length >= FLOWS_MAX) throw new ConvexError(`You can keep up to ${FLOWS_MAX} flows. Delete one first.`);
    const now = Date.now();
    return await ctx.db.insert("mktFlows", { name: oneLine(a.name, 120) || "Untitled flow", steps: cleanSteps(a.steps ?? []), rev: 1, createdAt: now, updatedAt: now });
  },
});

/** The name and steps, saved as they're typed. Anything already started keeps the steps it started with. */
export const save = mutation({
  args: { flowId: v.string(), rev: v.number(), name: v.string(), steps: v.array(step) },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    await marketing(ctx);
    const f = await must(ctx, "mktFlows", a.flowId);
    if (f.rev !== a.rev) return { rev: f.rev, conflict: true };
    await ctx.db.patch(f._id, { name: oneLine(a.name, 120) || "Untitled flow", steps: cleanSteps(a.steps), rev: f.rev + 1, updatedAt: Date.now() });
    return { rev: f.rev + 1, conflict: false };
  },
});

export const remove = mutation({
  args: { flowId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const f = await find(ctx, "mktFlows", a.flowId);
    if (!f) return null;
    await ctx.db.delete(f._id);
    await audit(ctx, { kind: "deleted", text: `deleted the flow ${f.name}`, where: "Marketing › Flow" });
    return null;
  },
});

/** Who a flow's tasks can be given to: someone on this business's team. */
async function teammate(ctx: MutationCtx, biz: Id<"businesses">, email: string) {
  const at = email.trim().toLowerCase();
  const m = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz).eq("email", at)).collect()).find((x) => !x.revokedAt && (x.role === "owner" || x.role === "team"));
  if (!m) throw new ConvexError("That person isn't on your team any more.");
  const u = m.userId ? await ctx.db.get(m.userId) : null;
  return { email: at, ...(u?.name?.trim() ? { name: u.name.trim().slice(0, 80) } : {}) };
}
/** The Planner post at the end, with the idea's words and link in its notes (the team's, never posted). */
async function postFor(ctx: MutationCtx, me: Me, r: { title: string; ideaId?: Id<"mktIdeas">; clientId?: Id<"clients">; projectId?: Id<"projects"> }, day?: string) {
  const idea = r.ideaId ? await ctx.db.get(r.ideaId) : null, project = r.projectId ? await ctx.db.get(r.projectId) : null;
  // The project's client goes on the post only for someone who may open clients.
  const clientId = r.clientId ?? (project?.clientId && (await ctx.db.get(project.clientId)) ? project.clientId : undefined);
  const notes = [idea?.text, idea?.link].filter(Boolean).join("\n\n");
  return await newPost(ctx, me, { title: r.title, ...(notes ? { notes } : {}), ...(clientId && (await has(ctx, "clients")) ? { clientId } : {}), ...(day ? { day } : {}) });
}

/** Starts a flow: a task for each step and the post, together or not at all. `day`: when it should go up. */
export const start = mutation({
  args: { flowId: v.string(), title: v.string(), ideaId: v.optional(v.string()), home: homeArg, day: v.optional(v.string()), assignee: v.optional(v.string()) },
  handler: async (ctx, a): Promise<Id<"mktRuns">> => {
    const { me, biz } = await marketing(ctx);
    await requireAll(ctx, "projects");
    const f = await must(ctx, "mktFlows", a.flowId), idea = a.ideaId ? await must(ctx, "mktIdeas", a.ideaId) : null;
    const title = oneLine(a.title, 120) || (idea ? ideaName(idea).slice(0, 120) : "");
    if (!title) throw new ConvexError("Say what you're making first.");
    if (!f.steps.length) throw new ConvexError("This flow has no steps yet. Add some first.");
    const today = todayCentral();
    if (a.day !== undefined && (!isDay(a.day) || a.day < today)) throw new ConvexError("Pick a day from today on.");
    const { clientId, projectId } = await homeFor(ctx, a.home ?? null), home = { ...(clientId ? { clientId } : {}), ...(projectId ? { projectId } : {}) };
    const assignee = a.assignee ? await teammate(ctx, biz, a.assignee) : null;
    const now = Date.now(), by = me.name?.trim() || me.email, steps: Run["steps"] = [];
    let order = await nextOrder(ctx);
    for (const s of f.steps) {
      const back = a.day && s.days !== undefined ? addDays(a.day, -s.days) : null, due = back && (back < today ? today : back); // no time left for it: it's due today
      const taskId = await ctx.db.insert("tasks", {
        title: taskName(s.title, title), status: "todo", priority: "none", audience: "team", ...home, ...(due ? { due } : {}), ...(s.note ? { notes: s.note } : {}), ...(assignee ? { assignee, assigneeEmail: assignee.email } : {}),
        order: order++, createdBy: by, createdAt: now, updatedAt: now,
      });
      steps.push({ id: s.id, title: s.title, taskId });
    }
    const about = { title, ...(idea ? { ideaId: idea._id } : {}), ...home };
    return await ctx.db.insert("mktRuns", { flowId: f._id, flowName: f.name, ...about, steps, postId: await postFor(ctx, me, about, a.day), ...(a.day ? { day: a.day } : {}), createdAt: now });
  },
});

/** The post was deleted in the Planner and is wanted after all. */
export const makePost = mutation({
  args: { runId: v.string() },
  handler: async (ctx, a): Promise<Id<"posts">> => {
    const { me } = await marketing(ctx);
    const r = await must(ctx, "mktRuns", a.runId);
    if (await ctx.db.get(r.postId)) return r.postId;
    const postId = await postFor(ctx, me, r, r.day);
    await ctx.db.patch(r._id, { postId });
    return postId;
  },
});

/** Takes it off this page. Its tasks and its post stay where they are. */
export const removeRun = mutation({
  args: { runId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const r = await find(ctx, "mktRuns", a.runId);
    if (r) await ctx.db.delete(r._id);
    return null;
  },
});
