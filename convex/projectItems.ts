// D248 step 6 (Dec 14, S9 "Manager / Projects / Project page", 1236:155501): what sits on a project, by kind, for the
// project page's "Linked items" and the Clients tree's lines under a project.
//
// Access (the privacy tests hold each rule):
//   1. The team's view of a project: Projects, and not an Editor (requireAll), like links.forProject. An Editor's
//      project page shows its cuts and documents from projects.page, as before.
//   2. Each kind is listed only for someone with that kind's own switch (an invoice needs Finances, a shoot needs Shoots,
//      a proposal needs Docs, an estimate needs Clients and "See what a project is worth").
//   3. Reads go through the tenancy guard: another business's project id isn't there, so nothing comes back.
// Things LINKED here from elsewhere come from links.forProject; cuts, signed documents and final files from
// projects.page. This holds what LIVES on the project.
import { query } from "./lib/functions";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { requireAll, seesValue } from "./lib/access";
import type { Perm } from "./lib/perms";
import { displayStatus } from "./invoices";

const CAP = 50; // per kind: the page shows the newest; "Open all" goes to the full list

async function can(ctx: QueryCtx, perm: Perm): Promise<boolean> {
  try { await requireAll(ctx, perm); return true; } catch { return false; }
}

const initials = (name: string) => name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

export const forProject = query({
  args: { projectId: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "projects");
    const id = ctx.db.normalizeId("projects", a.projectId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p) return null;
    const pid = p._id as Id<"projects">;
    const [shoots, payments, docs, clients] = [await can(ctx, "shoots"), await can(ctx, "payments"), await can(ctx, "docs"), await can(ctx, "clients")];

    // Tasks: the open ones (a subtask goes where its task goes); the done ones are counted.
    const allTasks = (await ctx.db.query("tasks").withIndex("by_project", (q) => q.eq("projectId", pid)).take(500)).filter((t) => !t.parentId);
    const open = allTasks.filter((t) => t.status !== "done")
      .sort((x, y) => (x.due ?? x.deadline ?? "9999").localeCompare(y.due ?? y.deadline ?? "9999") || x.order - y.order).slice(0, CAP);
    const tasks = {
      done: allTasks.length - allTasks.filter((t) => t.status !== "done").length,
      rows: open.map((t) => ({
        id: t._id, title: t.title, status: t.status, priority: t.priority === "normal" ? "medium" : t.priority, due: t.due ?? null, deadline: t.deadline ?? null,
        who: t.assignee ? { name: t.assignee.name ?? t.assignee.email, initials: initials(t.assignee.name ?? t.assignee.email) } : null,
      })),
    };

    const todoLists = (await ctx.db.query("todoLists").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP))
      .map((l) => ({ id: l._id, name: l.name, done: l.items.filter((i) => i.done).length, total: l.items.length }));

    const canvases = (await ctx.db.query("canvases").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP))
      .map((c) => ({ id: c._id, name: c.name, kind: c.kind ?? null, updatedAt: c.updatedAt }));

    const creativeDocs: Array<{ id: Id<"creativeDocs">; title: string; kind: string | null; updatedAt: number }> = [];
    for (const d of await ctx.db.query("creativeDocs").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP)) {
      const b = d.buildId ? await ctx.db.get(d.buildId) : null;
      creativeDocs.push({ id: d._id, title: b?.title ?? "Creative doc", kind: d.kind ? cap(String(d.kind)) : null, updatedAt: d.updatedAt });
    }

    const forms = {
      briefs: (await ctx.db.query("briefs").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP)).map((b) => ({ id: b._id, status: b.status })),
      fileRequests: (await ctx.db.query("fileRequests").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP))
        .filter((r) => r.status !== "cancelled").map((r) => ({ id: r._id, title: r.title, status: r.status, due: r.due ?? null })),
    };

    let shootRows: Array<{ id: Id<"shoots">; date: string; status: string; crew: string[] }> | null = null;
    let shotLists: Array<{ id: Id<"shotLists">; title: string }> | null = null;
    if (shoots) {
      shootRows = (await ctx.db.query("shoots").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP))
        .map((s) => ({ id: s._id, date: s.date, status: s.status, crew: s.crew.map((c) => (c.role ? `${c.name} (${c.role})` : c.name)) }));
      shotLists = (await ctx.db.query("shotLists").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP)).map((l) => ({ id: l._id, title: l.title ?? "Shot list" }));
    }

    let invoices: Array<{ id: Id<"invoices">; kind: string; title: string; number: string | null; status: string; totalCents: number | null; dueDate: string; paidAt: number | null; billTo: { name: string; email: string } }> | null = null;
    let quotes: Array<{ id: Id<"quotes">; title: string; status: string; totalCents: number | null }> | null = null;
    if (payments) {
      // R9 review (like proposals' M5 fix): amounts only for someone allowed to see what a project is worth
      const val = seesValue(me);
      invoices = (await ctx.db.query("invoices").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP))
        .filter((i) => i.status !== "void").sort((x, y) => x.createdAt - y.createdAt)
        .map((i) => ({ id: i._id, kind: i.kind, title: i.title, number: i.number ?? i.stripe?.number ?? null, status: displayStatus(i), totalCents: val ? i.totalCents : null, dueDate: i.dueDate, paidAt: i.paidAt ?? null, billTo: { name: i.billTo.name, email: i.billTo.email } }));
      // Quotes have no project index; they're read through the client the project belongs to.
      quotes = p.clientId
        ? (await ctx.db.query("quotes").withIndex("by_client", (q) => q.eq("clientId", p.clientId!)).take(200)).filter((x) => x.projectId === pid).slice(0, CAP)
          .map((x) => ({ id: x._id, title: `Quote ${x.number ?? ""}`.trim(), status: x.status, totalCents: val ? (x as { totalCents?: number }).totalCents ?? null : null }))
        : [];
    }

    let proposals: Array<{ id: Id<"proposals">; title: string; status: string }> | null = null;
    if (docs) {
      proposals = [];
      for (const x of await ctx.db.query("proposals").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP)) {
        const b = x.buildId ? await ctx.db.get(x.buildId) : null;
        proposals.push({ id: x._id, title: `${x.number ?? "Proposal"}${b?.title ? ` · ${b.title}` : ""}`, status: x.status });
      }
    }

    let estimates: Array<{ id: Id<"estimates">; title: string }> | null = null;
    if (clients && seesValue(me)) {
      estimates = (await ctx.db.query("estimates").withIndex("by_project", (q) => q.eq("projectId", pid)).take(CAP)).map((e) => ({ id: e._id, title: e.title ?? "Estimate" }));
    }

    return { tasks, todoLists, canvases, creativeDocs, forms, shoots: shootRows, shotLists, invoices, quotes, proposals, estimates };
  },
});

