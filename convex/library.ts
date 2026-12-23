// Projects, videos and versions: what the home page and the video page read.
import { noRoomFor } from "./lib/newLimits";
import { dropLinksOf, dropLinksOn } from "./lib/links";
import { dropAssets, dropDeliveries } from "./lib/deliveryDrop";
import { dropBoardOf } from "./lib/board";
import { dropboxOn, folderNameProblem, pushFolder } from "./dropboxOut";
import { folderNameError, projectFolderName } from "./lib/dropboxPath";
import { forBusiness, internalMutation, internalQuery, mutation, query, action } from "./lib/functions";
import { audit } from "./lib/audit";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { v, ConvexError } from "convex/values";
import { api, internal } from "./_generated/api";
import { projectsFor, requireAll, requireFor, requireMe } from "./lib/access";
import { belonging, recalling } from "./lib/together";
import { isValidTc } from "./lib/frames";
import type { Doc, Id } from "./_generated/dataModel";
import { insertVideo, nextFileName, shortTitleError } from "./lib/register";
import { bestCopy, downloadFileUrl, downloadInfo, downloadName, has1080Copy, hd1080Url, signStillUrl, signedThumbUrl, versionMedia } from "./lib/media";
import { stillOk } from "./lib/stillOk";
import { accessToVideo, accessToVersion, shareArg, through, versionShown, type ShareRef } from "./lib/viewer";
import { roundsFor } from "./lib/rounds";
import { mayMoveProject, moveProjectByName } from "./homes";
import { nameKey, tidyName } from "./lib/names";
import { SITE_SLASH } from "./lib/site";
import { downloadCount } from "./lib/downloadRows";
import { sameAudience } from "./lib/audience";

const clean = (s: string, max = 200) => s.trim().replace(/\s+/g, " ").slice(0, max);

export const projectNames = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireMe(ctx, ["review", "projects"]);
    const only = await projectsFor(ctx, me); // Phase 5e: an Editor's assigned projects
    const projects = (await ctx.db.query("projects").collect()).filter((p) => !only || only.has(p._id));
    return projects.sort((a, b) => b.createdAt - a.createdAt).map((p) => ({ _id: p._id, name: p.name }));
  },
});

// One read for Home, Projects, the sidebar and search: every project and video with its latest version.
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireMe(ctx, "review");
    const only = await projectsFor(ctx, me); // Phase 5e: an Editor sees only the projects they're assigned to
    const projects = (await ctx.db.query("projects").collect()).filter((p) => !only || only.has(p._id));
    const videos = (await ctx.db.query("videos").collect()).filter((x) => !only || only.has(x.projectId));
    const opens = await ctx.db.query("opens").withIndex("by_user", (q) => q.eq("userId", me.userId)).collect();
    const openedAt = new Map(opens.map((o) => [o.videoId as string, o.openedAt]));
    // MT2: a long library reads each table once and shares it out by video, instead of asking for each video.
    const versionsOf = await belonging(ctx, "versions", "by_video", "videoId", videos.length);
    const notesOf = await belonging(ctx, "notes", "by_video", "videoId", videos.length);
    const transcriptsOf = await belonging(ctx, "transcripts", "by_version", "versionId", videos.length);
    const held = await recalling(ctx, ["clients"], projects.length);
    const vidsOut = [];
    for (const vid of videos) {
      const versions = await versionsOf(vid._id);
      const latest = versions.sort((a, b) => b.number - a.number)[0] ?? null;
      const notes = await notesOf(vid._id);
      const tr = latest ? (await transcriptsOf(latest._id))[0] ?? null : null;
      const storageBytes = versions.reduce((sum, x) => sum + (x.storageBytes ?? 0), 0);
      vidsOut.push({
        _id: vid._id,
        projectId: vid.projectId,
        title: vid.title,
        number: vid.number ?? null,
        shortTitle: vid.shortTitle ?? null,
        final: vid.final ?? null,
        firstUploadAt: versions.length ? Math.min(...versions.map((x) => x.createdAt)) : null,
        storageBytes: versions.some((x) => x.storageBytes !== undefined) ? storageBytes : null,
        source: latest ? (latest.dropboxPath ? "Dropbox" : "Browser") : null,
        createdAt: vid.createdAt,
        updatedAt: vid.updatedAt,
        lastOpenedAt: openedAt.get(vid._id) ?? null,
        versionCount: versions.length,
        noteCount: notes.length,
        openNotes: latest ? notes.filter((n) => n.status === "open" && n.versionId === latest._id).length : 0,
        downloads: await downloadCount(ctx, vid._id), // Dec 14 (step 9): by anyone but the owner side
        latest: latest && {
          number: latest.number, status: latest.status, bunnyGuid: latest.bunnyGuid, thumbUrl: (await signStillUrl(latest.posterUrl)) ?? (await signedThumbUrl(latest)), encodeProgress: latest.encodeProgress ?? 0, isFile: latest.source === "file",
          frameCount: latest.frameCount ?? null, fpsNum: latest.fpsNum ?? 24000, fpsDen: latest.fpsDen ?? 1001,
          startTimecode: latest.startTimecode, width: latest.width ?? null, height: latest.height ?? null,
          transcript: tr?.status ?? null,
          // C3: for "Download selected" on the Projects page (the owner's own). D152 fix: no link here; made per click.
          download: (() => { const d = downloadInfo(latest); return d ? { versionId: latest._id, name: downloadName(latest, d.ext, { owner: true, title: vid.title }), bytes: d.bytes } : null; })(),
        },
      });
    }
    const inProject = new Map<string, number[]>(); // each project's videos, by when they last changed
    for (const x of videos) { const l = inProject.get(x.projectId); if (l) l.push(x.updatedAt); else inProject.set(x.projectId, [x.updatedAt]); }
    return {
      projects: await Promise.all(projects.map(async (p) => ({
        _id: p._id, name: p.name, jobNumber: p.jobNumber ?? null, client: p.client ?? null, createdAt: p.createdAt,
        roundsIncluded: await includedOrNull(held, p), // Phase 2: "Round n of N" on each video row
        stage: p.stage ?? null,
        videoCount: inProject.get(p._id)?.length ?? 0,
        updatedAt: Math.max(p.createdAt, ...(inProject.get(p._id) ?? [])),
      }))),
      videos: vidsOut,
      // Clients made with "New client" (they show even before they have projects).
      clients: only ? [] : (await ctx.db.query("clients").collect()).filter((c) => !c.fromProjects).map((c) => c.name).sort((a, b) => a.localeCompare(b)),
    };
  },
});

// "New client": a client with no projects yet. A name already used by a client (made here or on a project) is refused.
/** Nov 19 (Heston, "take care of them"): rename a client company (Clients › the company › Rename). Used to take the
 *  "(website lead)" tag off a lead's company once Heston knows it's real. Refuses a name another company has (lookalikes
 *  included: several parts of the site pick a company by name). A company that follows a Dropbox folder is renamed by
 *  renaming the folder, unless "Folders follow the portal" is on (Dec 9): then its folder is renamed with it. Its
 *  projects and client shares follow by id. */
export const renameClient = mutation({
  args: { clientId: v.string(), name: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    const id = ctx.db.normalizeId("clients", a.clientId);
    const c = id ? await ctx.db.get(id) : null; // another business's company is invisible here
    if (!c) throw new ConvexError("That client isn't here any more.");
    const name = tidyName(a.name);
    if (name.length < 2) throw new ConvexError("Give the client a name.");
    if (nameKey(name) === "no client") throw new ConvexError("Pick another name.");
    if (name === c.name) return name;
    // Dec 9 (Heston): with "Folders follow the portal" on, the folder is renamed with the client (the name has to fit
    // one). With it off, as before: the folder sync would put the old name back, so it's renamed in Dropbox.
    if (c.dropboxFolder) {
      if (!(await dropboxOn(ctx))) throw new ConvexError("This client follows its Dropbox folder. Rename the folder in Dropbox (Clients), and the portal follows within a minute. Or turn on Folders follow the portal in Settings › Dropbox.");
      const bad = await folderNameProblem(ctx, "client", { name, selfId: c._id });
      if (bad) throw new ConvexError(bad);
    }
    const key = nameKey(name);
    const others = (await ctx.db.query("clients").collect()).filter((x) => x._id !== c._id && nameKey(x.name) === key);
    const onProjects = (await ctx.db.query("projects").collect()).some((p) => p.clientId !== c._id && nameKey(p.client ?? "") === key);
    if (others.length || onProjects) throw new ConvexError(`There's already a client called ${name}.`);
    await ctx.db.patch(c._id, { name, fromProjects: undefined });
    // Its projects and client shares carry the name too; by id, so the writer never relinks them by name.
    for (const p of await ctx.db.query("projects").collect()) if (p.clientId === c._id && p.client !== name) await ctx.db.patch(p._id, { client: name, clientId: c._id });
    for (const sh of await ctx.db.query("shares").collect()) if (sh.kind === "client" && sh.clientId === c._id && sh.client !== name) await ctx.db.patch(sh._id, { client: name, clientId: c._id } as never);
    await audit(ctx, { kind: "settings", text: `renamed the client ${c.name} to ${name}`, where: "Clients", link: `/clients/${c._id}` });
    if (c.dropboxFolder) await pushFolder(ctx, "client", c._id);
    return name;
  },
});

/** Makes a client; the caller has checked who's asking. Also Delivery's "New client". */
export async function makeClient(ctx: MutationCtx, asked: string): Promise<{ id: Id<"clients">; name: string }> {
  const name = clean(asked, 120);
  if (!name) throw new ConvexError("Give the client a name.");
  const key = nameKey(name); // review L4: lookalikes count as the same name
  if (key === "no client") throw new ConvexError("Pick another name.");
  const rows = (await ctx.db.query("clients").collect()).filter((c) => nameKey(c.name) === key);
  const onProjects = (await ctx.db.query("projects").collect()).some((p) => nameKey(p.client ?? "") === key);
  if (rows.some((c) => !c.fromProjects) || onProjects) throw new ConvexError(`There's already a client called ${name}.`);
  // A record left from a project that's gone (step 5) becomes the client you're making.
  if (rows[0]) { await ctx.db.patch(rows[0]._id, { name, fromProjects: undefined }); return { id: rows[0]._id, name }; }
  return { id: await ctx.db.insert("clients", { name, createdAt: Date.now() }), name };
}
export const createClient = mutation({
  args: { name: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "clients");
    return (await makeClient(ctx, a.name)).name;
  },
});

// Remembers that I opened a video (for "Last opened").
export const markOpened = mutation({ whenReadOnly: true,
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    const me = await requireFor(ctx, "review", videoId);
    const row = await ctx.db.query("opens").withIndex("by_user_video", (q) => q.eq("userId", me.userId).eq("videoId", videoId)).unique();
    if (row) await ctx.db.patch(row._id, { openedAt: Date.now() });
    else await ctx.db.insert("opens", { userId: me.userId, videoId, openedAt: Date.now() });
  },
});

export const renameProject = mutation({
  args: { projectId: v.id("projects"), name: v.string(), jobNumber: v.optional(v.string()), client: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const name = clean(a.name, 120);
    if (!name) throw new ConvexError("Give the project a name.");
    const p = await ctx.db.get(a.projectId);
    if (!p) throw new ConvexError("This project doesn't exist any more.");
    // Dec 19 (W3 review M1): left out keeps the number (the hold menu renames with the name alone); "" clears it.
    const jobNumber = a.jobNumber !== undefined ? clean(a.jobNumber, 40) || undefined : p.jobNumber;
    const renamed = projectFolderName({ name, jobNumber }) !== projectFolderName(p);
    // A new client name moves the project, by the same rules as Move (review M3). Leaving client out keeps it.
    // (Third review T-L4: renamed in the same save, the move's folder push knows it too, so the two never disagree.)
    if (a.client !== undefined && clean(a.client, 120).toLowerCase() !== (p.client ?? "").trim().toLowerCase()) {
      await mayMoveProject(ctx, p, !!clean(a.client, 120));
      await moveProjectByName(ctx, p, clean(a.client, 120), renamed ? { renamed: true } : undefined);
    }
    // Dec 9: its Dropbox folder is renamed with it, so the name has to fit a folder and be the only one there.
    const now = (await ctx.db.get(a.projectId))!;
    if (renamed) { const bad = await folderNameProblem(ctx, "project", { name, jobNumber, selfId: p._id, clientId: now.clientId ?? null }); if (bad) throw new ConvexError(bad); }
    await ctx.db.patch(a.projectId, { name, jobNumber });
    if (renamed) await pushFolder(ctx, "project", p._id, { renamed: true });
  },
});

export const setVersionDescription = mutation({
  args: { versionId: v.id("versions"), description: v.string() },
  handler: async (ctx, a) => {
    await requireFor(ctx, "review", a.versionId);
    await ctx.db.patch(a.versionId, { description: a.description.trim().slice(0, 2000) || undefined });
  },
});

export const createProject = mutation({
  args: { name: v.string(), jobNumber: v.optional(v.string()), client: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const client = clean(a.client ?? "", 120) || undefined;
    if (client) await requireAll(ctx, "clients"); // Dec 22: as filing anything under a client (Move, rename, Delivery's New project)
    const name = clean(a.name, 120);
    if (!name) throw new ConvexError("Give the project a name.");
    const jobNumber = a.jobNumber ? clean(a.jobNumber, 40) : undefined;
    const bad = folderNameError(projectFolderName({ name, jobNumber }));
    if (bad && (await dropboxOn(ctx))) throw new ConvexError(bad);
    const id = await ctx.db.insert("projects", { name, jobNumber, client, createdAt: Date.now() });
    await pushFolder(ctx, "project", id); // Dec 9: a new project gets its folder in Dropbox
    return id;
  },
});

export const createVideo = mutation({
  args: { projectId: v.id("projects"), title: v.string() },
  handler: async (ctx, a) => {
    await requireFor(ctx, "review", a.projectId);
    const title = clean(a.title, 160);
    if (!title) throw new ConvexError("Give the video a title.");
    if (!(await ctx.db.get(a.projectId))) throw new ConvexError("That project no longer exists.");
    const bad = await folderNameProblem(ctx, "video", { name: title, projectId: a.projectId });
    if (bad) throw new ConvexError(bad);
    const { videoId } = await insertVideo(ctx, { projectId: a.projectId, title });
    await pushFolder(ctx, "video", videoId); // Dec 9: a new video gets its folder (Project/Video/) in Dropbox
    return videoId;
  },
});

// Nov 30 (Heston, approved): rename a video from the site (the video's page, the library, the Register) or the connector.
// The title and, for a numbered video, the short title (the part of its file names) change together or not at all.
// Only future file names change; versions already made keep theirs, and Dropbox still matches a render by its number.
export async function renameVideoCore(ctx: MutationCtx, videoId: Id<"videos">, a: { title?: string; shortTitle?: string }) {
  const vid = await ctx.db.get(videoId);
  if (!vid) throw new ConvexError("No such video.");
  const patch: { title?: string; shortTitle?: string } = {};
  if (a.title !== undefined) {
    const title = clean(a.title, 1000);
    if (!title) throw new ConvexError("Give the video a title.");
    if (title.length > 160) throw new ConvexError("Keep the title to 160 characters or fewer.");
    if (title !== vid.title) {
      // Dec 9: the video's Dropbox folder is renamed with it.
      const bad = await folderNameProblem(ctx, "video", { name: title, selfId: vid._id, projectId: vid.projectId });
      if (bad) throw new ConvexError(bad);
      patch.title = title;
    }
  }
  if (a.shortTitle !== undefined) {
    const s = a.shortTitle.trim();
    const bad = shortTitleError(s);
    if (bad) throw new ConvexError(bad);
    if (!vid.number) throw new ConvexError("This video isn't in the register yet. Add it to the register first, then it can have a short title.");
    if (s !== vid.shortTitle) patch.shortTitle = s;
  }
  if (!patch.title && !patch.shortTitle) return { changed: false as const, title: vid.title, shortTitle: vid.shortTitle ?? null, was: vid.title };
  await ctx.db.patch(videoId, { ...patch, updatedAt: Date.now() });
  if (patch.title) await pushFolder(ctx, "video", videoId);
  return { changed: true as const, title: patch.title ?? vid.title, shortTitle: patch.shortTitle ?? vid.shortTitle ?? null, was: vid.title, shortWas: vid.shortTitle ?? null };
}

export const renameVideo = mutation({
  args: { videoId: v.id("videos"), title: v.string(), shortTitle: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireFor(ctx, "review", a.videoId);
    const vid = await ctx.db.get(a.videoId);
    if (!vid) throw new ConvexError("No such video.");
    // Changing the file-name part was always for someone who sees every project (register.setShortTitle); that stays.
    if (a.shortTitle !== undefined && a.shortTitle.trim() !== (vid.shortTitle ?? "")) await requireAll(ctx, "review");
    const r = await renameVideoCore(ctx, a.videoId, { title: a.title, shortTitle: a.shortTitle });
    if (r.changed) {
      const bits = [r.title !== r.was ? `renamed the video ${r.was} to ${r.title}` : `changed the short title of ${r.title}`];
      if (r.title !== r.was && r.shortTitle !== r.shortWas) bits.push(`(short title ${r.shortWas ?? "none"} → ${r.shortTitle})`);
      await audit(ctx, { kind: "settings", text: bits.join(" "), where: "Review", link: `/v/${a.videoId}` });
    }
    return { changed: r.changed };
  },
});

// Dec 9 (Heston): move a video to another project (the connector, and the Confirm for a folder moved in Dropbox). Its
// versions and notes go with it and its Dropbox folder moves too. Into another client's project (or out of a
// client's), that client's people now see it through the project's links, so the links shared for this cut alone are
// turned off, as they are when a whole project moves.
/** Dec 14 (step 7 review M6): what goes with a video when it moves to a project other people can see: the notes and
 *  replies the current client's people and guests left on it, and their approvals. The ask and the Confirm say so,
 *  as a project's Move does. */
export async function videoCarries(ctx: QueryCtx, videoId: Id<"videos">): Promise<{ notes: number; approvals: number }> {
  let notes = 0;
  for (const n of await ctx.db.query("notes").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect()) {
    const theirs = (x: { authorKind?: string; shareId?: unknown; guestKey?: unknown }) => (x.authorKind ? x.authorKind !== "owner" : !!(x.shareId || x.guestKey));
    if (theirs(n)) notes++;
    for (const r of await ctx.db.query("replies").withIndex("by_note", (q) => q.eq("noteId", n._id)).collect()) if (theirs(r as never)) notes++;
  }
  const approvals = (await ctx.db.query("clientApprovals").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect()).length;
  return { notes, approvals };
}
export const carriesText = (c: { notes: number; approvals: number }) => {
  const parts = [c.notes ? `${c.notes} ${c.notes === 1 ? "note or reply" : "notes and replies"} from the people it's shared with now` : "", c.approvals ? `${c.approvals === 1 ? "their approval" : `their ${c.approvals} approvals`}` : ""].filter(Boolean);
  return parts.length ? ` It takes ${parts.join(" and ")} with it, and the new project's people can read them.` : "";
};

export async function moveVideoCore(ctx: MutationCtx, vid: Doc<"videos">, to: Doc<"projects">) {
  if (vid.projectId === to._id) {
    if (vid.dropboxMoveAsk) await ctx.db.patch(vid._id, { dropboxMoveAsk: undefined });
    return { moved: false as const, sharesOff: 0, otherClient: false };
  }
  const from = await ctx.db.get(vid.projectId);
  const bad = await folderNameProblem(ctx, "video", { name: vid.title, selfId: vid._id, projectId: to._id });
  if (bad) throw new ConvexError(bad);
  // Dec 14 (review M1): the same people keep seeing it only between two projects of one client record.
  const otherClient = !sameAudience(from, to);
  let sharesOff = 0, taken = 0;
  if (otherClient) {
    for (const sh of await ctx.db.query("shares").withIndex("by_video", (q) => q.eq("videoId", vid._id)).collect()) if (!sh.offAt) { await ctx.db.patch(sh._id, { offAt: Date.now() }); sharesOff++; }
    // Review M6, and Heston (Dec 14, second review N-M3: "they lose access"): the old project's Delivery page and final
    // files stop handing out this video's cuts. Their links stay on for everything else they hold.
    if (from) taken = await takeBackCuts(ctx, from._id, vid);
  }
  await ctx.db.patch(vid._id, { projectId: to._id, dropboxMoveAsk: undefined, updatedAt: Date.now() });
  // Third review T-L2: what was taken off the old project is said in the activity.
  await audit(ctx, { kind: "settings", text: `moved the video ${vid.title} from ${from?.name ?? "its project"} to ${to.name}${otherClient ? ` (${to.client ?? "no client"})` : ""}${taken ? `; ${taken} delivered ${taken === 1 ? "file" : "files"} of it taken off ${from?.name ?? "its old project"}` : ""}`, where: "Review", link: `/v/${vid._id}` });
  await pushFolder(ctx, "video", vid._id);
  return { moved: true as const, sharesOff, otherClient };
}

/** A video moved to another client: what its old project's people were given of it goes. Delivery files made from its
 *  versions or sitting in its Dropbox folder, and final files of the same, are taken off the old project (the files
 *  themselves stay where they are: the cut, and Dropbox). Returns how many. */
async function takeBackCuts(ctx: MutationCtx, projectId: Id<"projects">, vid: Doc<"videos">): Promise<number> {
  const vers = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid._id)).collect();
  const versions = new Set(vers.map((x) => x._id as string));
  // Third review T-M1: a video with no folder of its own (made before Dec 9) is found by its renders' own paths too.
  const paths = new Set<string>(vers.filter((x) => x.dropboxPath).map((x) => x.dropboxPath!.toLowerCase()));
  for (const x of vers) for (const f of await ctx.db.query("dropFiles").withIndex("by_version", (q) => q.eq("versionId", x._id)).collect()) paths.add(f.pathLower);
  const folder = vid.dropboxFolder?.toLowerCase();
  const its = (x: { versionId?: Id<"versions">; dropboxPath?: string }) =>
    (!!x.versionId && versions.has(x.versionId)) ||
    (!!x.dropboxPath && (paths.has(x.dropboxPath.toLowerCase()) || (!!folder && x.dropboxPath.toLowerCase().startsWith(folder + "/"))));
  let gone = 0;
  for (const d of await ctx.db.query("deliveries").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect()) {
    const off: Doc<"deliveryAssets">[] = [];
    for (const a of await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()) {
      if (!its(a)) continue;
      const it = await ctx.db.get(a.itemId);
      if (it?.coverId === a._id) await ctx.db.patch(it._id, { coverId: undefined });
      off.push(a);
      gone++;
    }
    await dropAssets(ctx, d.businessId, off);
  }
  for (const f of await ctx.db.query("deliveryFiles").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect()) {
    if (its(f)) { await ctx.db.delete(f._id); gone++; }
  }
  return gone;
}

export const moveVideo = mutation({
  args: { videoId: v.id("videos"), projectId: v.id("projects") },
  handler: async (ctx, a) => {
    await requireAll(ctx, "review");
    const vid = await ctx.db.get(a.videoId);
    const to = await ctx.db.get(a.projectId);
    if (!vid) throw new ConvexError("No such video.");
    if (!to) throw new ConvexError("That project doesn't exist any more.");
    const from = await ctx.db.get(vid.projectId);
    // Where other people get to see it, it takes the same switches as moving a project does: Projects, and Clients
    // when the project it goes to has a client (review M6).
    if (vid.projectId !== to._id && !sameAudience(from, to)) { await requireAll(ctx, "projects"); if (to.clientId) await requireAll(ctx, "clients"); }
    return await moveVideoCore(ctx, vid, to);
  },
});

// Everything the video page needs about one video. The owner, or anyone a share lets in (C3): they get only the
// versions the share shows and none of the owner's details, plus what they're allowed to do.
export const video = query({
  args: { videoId: v.id("videos"), share: shareArg },
  handler: async (ctx, { videoId, share }) => {
    await through(ctx, share);
    const vid = await ctx.db.get(videoId);
    if (!vid) { await requireMe(ctx, "review"); return null; }
    const access = await accessToVideo(ctx, videoId, share);
    const project = await ctx.db.get(vid.projectId);
    let versions = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect();
    const allNotes = await ctx.db.query("notes").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect();
    const notes = access.kind === "owner" ? allNotes : access.can === "view" ? [] : allNotes.filter((n) => n.visibility === "shared");
    if (access.share) {
      const shown = [];
      for (const x of versions) if (await versionShown(ctx, access.share, x)) shown.push(x);
      versions = shown;
    }
    const trs = new Map<string, string>();
    for (const x of versions) {
      const t = await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", x._id)).first();
      if (t) trs.set(x._id, t.status);
    }
    const owner = access.kind === "owner";
    const mayDownload = owner || !!access.share?.downloads;
    const out = [];
    for (const x of versions.sort((a, b) => a.number - b.number)) {
      const pv = await publicVersion(x);
      // D152: what Download gives (the render, or the master from Dropbox), only for those allowed; the link itself is
      // made per click by downloadLink (review fix H1).
      const dl = mayDownload ? downloadInfo(x) : null;
      // Clients and guests get what the player needs, not the owner's details (security review, Oct 23).
      const slim = owner ? pv : { ...pv, fileName: `v${x.number}`, uploaderName: null, bunnyGuid: "", error: null, storageBytes: null, streamOnly: false, scrubStatus: pv.scrub ? "ready" as const : null, dropboxPath: null };
      out.push({
        ...slim,
        dropboxPath: owner ? x.dropboxPath ?? null : null,
        // Dec 9: `hd` says a 1080p copy can be picked instead of the original.
        download: dl ? { ext: dl.ext, bytes: dl.bytes, name: downloadName(x, dl.ext, { owner, title: vid.title }), hd: has1080Copy(x), copy: dl.from === "copy" ? bestCopy(x) : null } : null,
        noteCount: notes.filter((n) => n.versionId === x._id).length,
        openCount: notes.filter((n) => n.versionId === x._id && n.status === "open").length,
        transcript: (trs.get(x._id) ?? null) as "pending" | "running" | "done" | "failed" | null,
      });
    }
    return {
      _id: vid._id,
      title: vid.title,
      number: vid.number ?? null,
      shortTitle: owner ? vid.shortTitle ?? null : null,
      final: vid.final ?? null,
      nextFileName: owner ? nextFileName(vid, versions.reduce((m, x) => Math.max(m, x.number), 0)) : null,
      project: project && { _id: project._id, name: project.name, jobNumber: project.jobNumber ?? null },
      versions: out,
      // C3: what the caller may do here, and who they are to the page.
      can: access.can,
      viewer: access.kind === "owner" ? { kind: "owner" as const, name: access.name } : access.kind === "client" ? { kind: "client" as const, name: access.name } : { kind: "guest" as const, name: access.name },
      downloads: owner || !!access.share?.downloads,
      // Phase 2 Part A: each version is a round (D23); the project includes this many per video.
      roundsIncluded: await includedOrNull(ctx, project), // null when rounds are off
      // D24: clients and guests see the business's watermark over review copies unless it's off for this client.
      watermark: owner ? null : await watermarkFor(ctx, project),
      businessName: project?.businessId ? (await ctx.db.get(project.businessId))?.name ?? null : null,
      // Nov 2: "Reveal in Finder" (owner only): the project's folder inside the Wrangler Review app folder.
      projectFolder: owner ? project?.dropboxFolder ?? null : null,
    };
  },
});

/** Rounds per video, or null when rounds are switched off (no chips, no notice). */
async function includedOrNull(ctx: QueryCtx, project: Doc<"projects"> | null) { const r = await roundsFor(ctx, project); return r.off ? null : r.included; }

async function watermarkFor(ctx: QueryCtx, project: Doc<"projects"> | null) {
  if (!project) return null;
  const client = project.clientId ? await ctx.db.get(project.clientId) : null;
  if (client?.watermarkOff) return null;
  const biz = project.businessId ? await ctx.db.get(project.businessId) : null;
  const w = biz?.watermark ?? { corner: "br" as const, size: "small" as const, opacity: 0.35 };
  return { ...w, logoUrl: biz?.logoFileId ? await ctx.storage.getUrl(biz.logoFileId) : null };
}

export async function publicVersion(x: Doc<"versions">) {
  const media = await versionMedia(x);
  return {
    media,
    _id: x._id,
    number: x.number,
    status: x.status,
    bunnyGuid: x.bunnyGuid,
    fileName: x.fileName,
    fpsNum: x.fpsNum ?? 24000,
    fpsDen: x.fpsDen ?? 1001,
    frameCount: x.frameCount ?? null,
    frameCountExact: x.frameCountFrom === "file",
    width: x.width ?? null,
    height: x.height ?? null,
    startTimecode: x.startTimecode,
    mp4Heights: x.mp4Heights ?? [],
    encodeProgress: x.encodeProgress ?? 0,
    error: x.error ?? null,
    description: x.description ?? null,
    uploaderName: x.uploaderName ?? null,
    fileSize: x.fileSize ?? null,
    dropboxPath: x.dropboxPath ?? null,
    createdAt: x.createdAt,
    streamOnly: x.streamOnly ?? false,
    storageBytes: x.storageBytes ?? null,
    source: x.source ?? "stream",
    fileUrl: media.file,
    scrub: media.scrub,
    scrubStatus: x.scrubStatus ?? null,
    thumbUrl: media.thumb,
    // C8: the preview picture (signed), and whether one still needs making (the owner's browser makes it).
    posterUrl: await signStillUrl(x.posterUrl),
    needsPoster: x.status === "ready" && !x.posterUrl,
  };
}

// C8: the owner's browser made a preview picture for a version (first non-black frame + wordmark) and uploaded it
// as a still; remember it. Only our own stills are accepted.
export const setPoster = mutation({
  args: { versionId: v.id("versions"), url: v.string() },
  handler: async (ctx, { versionId, url }) => {
    await requireFor(ctx, "review", versionId);
    if (!stillOk(url)) throw new ConvexError("That picture isn't one of ours.");
    const ver = await ctx.db.get(versionId);
    if (!ver) throw new ConvexError("That version no longer exists.");
    await ctx.db.patch(versionId, { posterUrl: url, posterAt: Date.now() });
  },
});

export const setStartTimecode = mutation({
  args: { versionId: v.id("versions"), startTimecode: v.string() },
  handler: async (ctx, a) => {
    await requireFor(ctx, "review", a.versionId);
    const tc = a.startTimecode.trim().replace(";", ":");
    if (!isValidTc(tc)) throw new ConvexError("Use HH:MM:SS:FF, like 01:00:00:00.");
    await ctx.db.patch(a.versionId, { startTimecode: tc });
  },
});

// Fallback only: the player's estimate from the video's length. It can be one high when the audio runs
// past the last picture, so it never replaces a count read from the file itself.
export const reportFrameCount = mutation({ whenReadOnly: true,
  args: { versionId: v.id("versions"), frameCount: v.number(), share: shareArg },
  handler: async (ctx, a) => {
    const { version: ver, access } = await accessToVersion(ctx, a.versionId, a.share);
    if (access.kind !== "owner" || ver.frameCountFrom === "file") return; // viewers' estimates are ignored (security review)
    if (!Number.isInteger(a.frameCount) || a.frameCount <= 0 || a.frameCount > 10_000_000) return;
    if (ver.frameCount !== a.frameCount) await ctx.db.patch(a.versionId, { frameCount: a.frameCount, frameCountFrom: "player" });
  },
});

// ---- internal, used by uploads.ts ----

export const insertVersion = internalMutation({
  args: { videoId: v.id("videos"), bunnyGuid: v.string(), fileName: v.string(), fileSize: v.optional(v.number()), uploaderName: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const no = await noRoomFor(ctx, (await ctx.db.get(a.videoId))?.businessId, a.fileSize); // MT4-D5: again here, so uploads started together can't all pass
    if (no) throw new ConvexError(no);
    const existing = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", a.videoId)).collect();
    const number = existing.reduce((m, x) => Math.max(m, x.number), 0) + 1;
    const id = await ctx.db.insert("versions", {
      videoId: a.videoId,
      number,
      status: "uploading",
      bunnyGuid: a.bunnyGuid,
      fileName: a.fileName.slice(0, 300),
      fileSize: a.fileSize,
      startTimecode: "01:00:00:00",
      uploaderName: a.uploaderName,
      createdAt: Date.now(),
      qualityMenu: true, // Nov 4: 1080p by default, 4K when there is one
    });
    await ctx.db.patch(a.videoId, { updatedAt: Date.now(), final: undefined }); // a new version reopens an approved video
    return { versionId: id as Id<"versions">, number };
  },
});

export const getVersionInternal = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const ver = await ctx.db.get(versionId);
    if (!ver) return null;
    const vid = await ctx.db.get(ver.videoId);
    const project = vid ? await ctx.db.get(vid.projectId) : null;
    return { version: ver, video: vid, project };
  },
});

// Review renders (file versions) whose 360p copy isn't ready: failed, or never started.
export const fileVersionsNeedingScrub = internalQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query("versions").collect())
      .filter((x) => x.source === "file" && x.status === "ready" && x.scrubStatus !== "ready" && x.scrubStatus !== "pending")
      .map((x) => ({ _id: x._id, scrubGuid: x.scrubGuid, scrubStatus: x.scrubStatus, fileUrl: x.fileUrl })),
});

export const versionsForHeights = internalQuery({
  args: { versionId: v.union(v.id("versions"), v.null()), all: v.boolean() },
  handler: async (ctx, { versionId, all }) => {
    const rows = versionId ? [await ctx.db.get(versionId)] : all ? await ctx.db.query("versions").collect() : [];
    return rows.filter((x): x is Doc<"versions"> => !!x && x.status === "ready" && !!x.bunnyGuid && x.source !== "file").map((x) => ({ _id: x._id, bunnyGuid: x.bunnyGuid, mp4Heights: x.mp4Heights ?? [], streamOnly: x.streamOnly ?? false }));
  },
});

/** "Try again" on a version whose copy from Dropbox failed (owner only): copies the render again from Dropbox. */
export const retryCopy = mutation({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    await requireFor(ctx, "review", versionId);
    const ver = await ctx.db.get(versionId);
    if (!ver) throw new ConvexError("That version isn't here.");
    if (ver.status !== "failed" || !ver.dropboxPath || !ver.storagePath) throw new ConvexError("Only a render that failed to copy from Dropbox can be tried again.");
    await ctx.db.patch(versionId, { status: "processing", error: undefined, copyError: undefined });
    await ctx.scheduler.runAfter(0, internal.reviewFiles.copy, { versionId, dropboxPath: ver.dropboxPath, size: ver.storageBytes ?? 0, attempt: 0 });
    return null;
  },
});

export const patchVersion = internalMutation({
  args: { versionId: v.id("versions"), patch: v.any(), only: v.optional(v.string()) }, // only: while it's in this state (what the browser says about its own upload)
  handler: async (ctx, { versionId, patch, only }): Promise<boolean> => {
    if (only && (await ctx.db.get(versionId))?.status !== only) return false;
    const allowed = ["status", "takenOut", "fpsNum", "fpsDen", "width", "height", "lengthSeconds", "mp4Heights", "encodeProgress", "pollCount", "error", "readyAt", "frameCount", "frameCountFrom", "stages", "storageBytes", "storageCheckedAt", "fileUrl", "copyError", "scrubGuid", "scrubStatus", "scrubPolls", "scrubReadyAt", "scrubHeights"];
    const p: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) p[k] = patch[k];
    await ctx.db.patch(versionId, p);
    return true;
  },
});

// Ready versions whose frame count hasn't been read from the file yet.
export const versionsNeedingCount = internalQuery({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("versions").collect();
    return all.filter((x) => x.status === "ready" && x.frameCountFrom !== "file").map((x) => x._id);
  },
});

// Deleting things on the site. Nothing here ever touches Dropbox: originals stay where they are.
// Removes a version's notes, replies, recordings, transcript and links to Dropbox rows; returns what to clean up
// outside the database (its Bunny video and still images), which happens after the last delete in the batch.
async function removeVersion(ctx: MutationCtx, ver: Doc<"versions">, why: string, stills: Set<string>, guids: Set<string>) {
  const notes = await ctx.db.query("notes").withIndex("by_version", (q) => q.eq("versionId", ver._id)).collect();
  for (const n of notes) {
    for (const u of [n.still, n.stillIn, n.stillOut, ...(n.voice?.pointers ?? []).map((p) => p.still)]) if (u) stills.add(u);
    if (n.voice) await ctx.storage.delete(n.voice.storageId).catch(() => null);
    for (const r of await ctx.db.query("replies").withIndex("by_note", (q) => q.eq("noteId", n._id)).collect()) await ctx.db.delete(r._id);
    await ctx.db.delete(n._id);
  }
  for (const t of await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", ver._id)).collect()) {
    if (t.storageId) await ctx.storage.delete(t.storageId).catch(() => null);
    await ctx.db.delete(t._id);
  }
  for (const w of await ctx.db.query("waveforms").withIndex("by_version", (q) => q.eq("versionId", ver._id)).collect()) await ctx.db.delete(w._id);
  for (const f of await ctx.db.query("dropFiles").withIndex("by_version", (q) => q.eq("versionId", ver._id)).collect()) {
    await ctx.db.patch(f._id, { versionId: undefined, reason: why });
  }
  if (ver.bunnyGuid) guids.add(ver.bunnyGuid);
  if (ver.storagePath) guids.add(`storage:${ver.storagePath}`);
  if (ver.scrubGuid) guids.add(`scrub:${ver.scrubGuid}`);
  await ctx.db.delete(ver._id);
}

// After deleting: keep any Bunny video or still that something left on the site still uses (test copies can share).
async function scheduleCleanup(ctx: MutationCtx, stills: Set<string>, guids: Set<string>) {
  if (stills.size) {
    for (const other of await ctx.db.query("notes").collect()) {
      for (const u of [other.still, other.stillIn, other.stillOut, ...(other.voice?.pointers ?? []).map((p) => p.still)]) if (u) stills.delete(u);
    }
  }
  const gone: string[] = [];
  for (const g of guids) {
    if (g.startsWith("storage:") || g.startsWith("scrub:")) { gone.push(g); continue; }
    if (!(await ctx.db.query("versions").withIndex("by_guid", (q) => q.eq("bunnyGuid", g)).first())) gone.push(g);
  }
  for (let i = 0; i < Math.max(gone.length, 1); i++) {
    await ctx.scheduler.runAfter(i * 500, internal.stills.cleanup, { bunnyGuid: gone[i] ?? null, stillUrls: i === 0 ? [...stills] : [] });
  }
}

// For test helpers: removes one video (all its versions and their files) the same way the site does.
export async function removeVideoAndFiles(ctx: MutationCtx, videoId: Id<"videos">) {
  const stills = new Set<string>(), guids = new Set<string>();
  await removeVideo(ctx, videoId, stills, guids);
  await scheduleCleanup(ctx, stills, guids);
  return guids.size;
}

async function removeVideo(ctx: MutationCtx, videoId: Id<"videos">, stills: Set<string>, guids: Set<string>) {
  for (const ver of await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect()) {
    await removeVersion(ctx, ver, "Its video was deleted on the site.", stills, guids);
  }
  for (const o of await ctx.db.query("opens").collect()) if (o.videoId === videoId) await ctx.db.delete(o._id);
  await dropLinksOf(ctx, "cut", videoId); // D248: a deleted cut's links go with it
  // Dec 14 (step 7 review L3): its Dropbox folder stays (the portal never deletes there), and from now on it's just a
  // folder: without this the next change inside it would make the video again. A new render saved into it still does.
  const vid = await ctx.db.get(videoId);
  if (vid?.dropboxId) {
    const conn = await ctx.db.query("dropbox").first();
    if (conn && !(conn.plainFolders ?? []).includes(vid.dropboxId)) await ctx.db.patch(conn._id, { plainFolders: [...(conn.plainFolders ?? []), vid.dropboxId].slice(-5000) });
  }
  await ctx.db.delete(videoId);
}

async function removeProject(ctx: MutationCtx, projectId: Id<"projects">, stills: Set<string>, guids: Set<string>) {
  const videos = await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect();
  for (const vid of videos) await removeVideo(ctx, vid._id, stills, guids);
  await dropLinksOn(ctx, projectId); // D248: and what was linked to a deleted project is no longer linked to it
  await dropDeliveries(ctx, projectId); // Dec 22: its delivery, with the links to it
  await dropBoardOf(ctx, projectId); // C-057: its board and the board's Activity (its tasks stay, as before)
  await ctx.db.delete(projectId);
  return videos.length;
}

// One version. The other versions keep their numbers.
export const deleteVersion = mutation({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    await requireMe(ctx);
    const ver = await ctx.db.get(versionId);
    if (!ver) throw new ConvexError("That version no longer exists.");
    const stills = new Set<string>(), guids = new Set<string>();
    { const vid = await ctx.db.get(ver.videoId); await audit(ctx, { kind: "deleted", text: `deleted v${ver.number} of ${vid?.title ?? "a video"}`, where: "Review" }); }
    await removeVersion(ctx, ver, `Its version (v${ver.number}) was deleted on the site.`, stills, guids);
    await ctx.db.patch(ver.videoId, { updatedAt: Date.now() });
    await scheduleCleanup(ctx, stills, guids);
    return { deleted: ver.number };
  },
});

// A whole video: all its versions and their files (the ⋯ menu on a video row, Oct 23).
export const deleteVideo = mutation({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    await requireMe(ctx);
    if (!(await ctx.db.get(videoId))) throw new ConvexError("That video no longer exists.");
    await audit(ctx, { kind: "deleted", text: `deleted the video ${(await ctx.db.get(videoId))!.title}`, where: "Review" });
    const versions = await removeVideoAndFiles(ctx, videoId);
    return { versions };
  },
});

// Several videos at once ("Delete selected", Oct 23).
export const deleteVideos = mutation({
  args: { videoIds: v.array(v.id("videos")) },
  handler: async (ctx, { videoIds }) => {
    await requireMe(ctx);
    let deleted = 0;
    for (const id of videoIds.slice(0, 200)) if (await ctx.db.get(id)) { await removeVideoAndFiles(ctx, id); deleted++; }
    if (deleted) await audit(ctx, { kind: "deleted", text: `deleted ${deleted} ${deleted === 1 ? "video" : "videos"}`, where: "Review" });
    return { deleted };
  },
});

// A whole project: every video in it, with all their versions.
export const deleteProject = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireMe(ctx);
    if (!(await ctx.db.get(projectId))) throw new ConvexError("That project no longer exists.");
    await audit(ctx, { kind: "deleted", text: `deleted the project ${(await ctx.db.get(projectId))!.name}`, where: "Projects" });
    const stills = new Set<string>(), guids = new Set<string>();
    const videos = await removeProject(ctx, projectId, stills, guids);
    await scheduleCleanup(ctx, stills, guids);
    return { videos };
  },
});

// A client: every project filed under it. The page asks for the client's name to be typed first; so does this.
export const deleteClient = mutation({
  args: { client: v.string(), typed: v.string() },
  handler: async (ctx, { client, typed }) => {
    await requireMe(ctx);
    const c = client.trim();
    if (!c) throw new ConvexError("Which client?");
    if (typed.trim() !== c) throw new ConvexError(`Type ${c} exactly to delete it.`);
    const projects = (await ctx.db.query("projects").collect()).filter((p) => (p.client ?? "").trim().toLowerCase() === c.toLowerCase());
    const made = (await ctx.db.query("clients").collect()).filter((x) => x.name.toLowerCase() === c.toLowerCase());
    if (!projects.length && !made.length) throw new ConvexError("There's no client by that name.");
    await audit(ctx, { kind: "deleted", text: `deleted the client ${c} and its projects`, where: "Clients" });
    for (const x of made) await ctx.db.delete(x._id);
    const stills = new Set<string>(), guids = new Set<string>();
    let videos = 0;
    for (const p of projects) videos += await removeProject(ctx, p._id, stills, guids);
    if (projects.length) await scheduleCleanup(ctx, stills, guids);
    return { projects: projects.length, videos };
  },
});

// ---------- Approve final (R2b, Oct 22) ----------
// Keeps one version and deletes everything belonging to the others, right away: their Bunny files, notes, drawings,
// replies, stills, transcripts and voice notes. Dropbox originals are never touched. Heston chose no undo.
export const approveFinal = mutation({
  args: { videoId: v.id("videos"), keep: v.number() },
  handler: async (ctx, { videoId, keep }) => {
    await requireMe(ctx);
    const vid = await ctx.db.get(videoId);
    if (!vid) throw new ConvexError("That video no longer exists.");
    const versions = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", videoId)).collect();
    const kept = versions.find((x) => x.number === keep);
    if (!kept) throw new ConvexError(`There's no v${keep}.`);
    if (kept.status !== "ready") throw new ConvexError(`v${keep} isn't ready yet. Approve a version that plays.`);
    const stills = new Set<string>(), guids = new Set<string>();
    const deleted: number[] = [];
    let freed = 0;
    for (const ver of versions.sort((a, b) => a.number - b.number)) {
      if (ver._id === kept._id) continue;
      freed += ver.storageBytes ?? 0;
      deleted.push(ver.number);
      await removeVersion(ctx, ver, `Deleted by Approve final (kept v${keep}).`, stills, guids);
    }
    const now = Date.now();
    await ctx.db.patch(videoId, { final: { version: keep, at: now }, updatedAt: now });
    if (deleted.length) await scheduleCleanup(ctx, stills, guids);
    return { kept: keep, deleted, freedBytes: freed };
  },
});

// Takes the Final badge off without deleting anything.
export const clearFinal = mutation({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    await requireMe(ctx);
    await ctx.db.patch(videoId, { final: undefined });
  },
});

export const versionsForStorage = internalQuery({
  args: { all: v.boolean() },
  handler: async (ctx, { all }) => {
    const cutoff = Date.now() - 11 * 3600_000;
    return (await ctx.db.query("versions").collect())
      .filter((x) => x.status === "ready" && (x.bunnyGuid || (x.source === "file" && x.scrubGuid)) && (all || !x.storageCheckedAt || x.storageCheckedAt < cutoff))
      .map((x) => ({ _id: x._id, bunnyGuid: x.bunnyGuid, scrubGuid: x.source === "file" ? x.scrubGuid ?? null : null, fileSize: x.fileSize ?? 0 }));
  },
});

// ---------- Download, per click (D152; review fix H1, Nov 4) ----------

/** May the caller download this version? Runs behind the business guard: the owner of its business, or a share that
 *  shows this version and allows downloads. Gives what the file is, never where it lives. */
const qualityArg = v.optional(v.union(v.literal("original"), v.literal("1080p")));
const downloadArgs = { versionId: v.id("versions"), share: shareArg, quality: qualityArg };
async function mayDownload(ctx: QueryCtx, { versionId, share, quality }: { versionId: Id<"versions">; share?: ShareRef; quality?: "original" | "1080p" }) {
    await through(ctx, share);
    const x = await ctx.db.get(versionId);
    const vid = x ? await ctx.db.get(x.videoId) : null;
    if (!x || !vid) throw new ConvexError("That file isn't available.");
    const access = await accessToVideo(ctx, vid._id, share);
    const owner = access.kind === "owner";
    if (!owner && (!access.share?.downloads || !(await versionShown(ctx, access.share, x)))) throw new ConvexError("Downloads aren't on for this link.");
    const d = downloadInfo(x);
    if (!d) throw new ConvexError("That file isn't ready yet.");
    // Dec 9: the 1080p copy, by the same check as the original (downloads on, and this version shown).
    if (quality === "1080p") {
      if (!has1080Copy(x)) throw new ConvexError("There's no 1080p copy of this version. Download the original instead.");
      return { from: "hd" as const, ext: "mp4", name: downloadName(x, "mp4", { owner, title: vid.title }).replace(/\.mp4$/, "_1080p.mp4") };
    }
    return { from: d.from, ext: d.ext, name: downloadName(x, d.ext, { owner, title: vid.title }) };
}
export const downloadCheck = query({ args: downloadArgs, handler: mayDownload });
/** MT3: the same check for downloadLink, which then acts for the cut's own business (the caller may be in another). */
export const downloadGate = internalQuery({
  args: downloadArgs,
  handler: async (ctx, a) => ({ ...(await mayDownload(ctx, a)), businessId: (await ctx.db.get(a.versionId))?.businessId ?? null }),
});

/** Trusted: the link to a version's 1080p copy (only after downloadCheck said yes). */
export const downloadHd = internalQuery({
  args: { versionId: v.id("versions"), expiresAt: v.optional(v.number()), attach: v.optional(v.boolean()) },
  handler: async (ctx, { versionId, expiresAt, attach }) => { const x = await ctx.db.get(versionId); return x ? await hd1080Url(x, expiresAt, attach) : null; },
});

/** Trusted: where a version's file is (only after downloadCheck said yes). */
export const downloadSource = internalQuery({
  args: { versionId: v.id("versions"), expiresAt: v.optional(v.number()), attach: v.optional(v.boolean()) },
  handler: async (ctx, { versionId, expiresAt, attach }) => {
    const x = await ctx.db.get(versionId);
    if (!x) return null;
    const d = downloadInfo(x);
    if (!d) return null;
    const vid = await ctx.db.get(x.videoId);
    const project = vid ? await ctx.db.get(vid.projectId) : null;
    return {
      from: d.from,
      url: d.from === "dropbox" ? null : await downloadFileUrl(x, d.from, expiresAt, attach),
      copyUrl: d.from === "dropbox" ? await downloadFileUrl(x, "copy", expiresAt, attach) : null, // if the master has left Dropbox
      copyHeight: bestCopy(x),
      path: d.from === "dropbox" ? x.dropboxPath ?? null : null,
      businessId: project?.businessId ?? vid?.businessId ?? null,
    };
  },
});

/** The link Download fetches: made per click, after the check. A master from Dropbox gets a 4-hour Dropbox link; if
 *  it isn't in Dropbox any more, the largest MP4 copy instead (`fallback` and the name say so). */
// Dec 9 (Heston: "The download fails on iPhone Chrome"): a browser with no save box (every iPhone browser, Safari,
// Firefox, older Android Chrome) used to hold the whole file in memory, which a phone can't do for a 1 GB cut. Such a
// browser now asks with `attach`: the link is marked as a download, and the answer says whether the file really comes
// back as one (`attachment`), so the page can hand it to the browser's own download manager.
export const downloadLink = action({ whenReadOnly: true,
  args: { versionId: v.id("versions"), share: shareArg, quality: qualityArg, attach: v.optional(v.boolean()), note: v.optional(v.union(v.literal("later"), v.literal("original"))) },
  handler: async (raw, { attach, note, ...a }): Promise<{ url: string; name: string; fallback: boolean; attachment?: boolean }> => {
    const c: { from: string; ext: string; name: string; businessId: Id<"businesses"> | null } = await raw.runQuery(internal.library.downloadGate, a);
    const ctx = forBusiness(raw, c.businessId);
    const until = attach ? Math.floor(Date.now() / 1000) + ATTACH_LINK_SECONDS : undefined;
    let r: { url: string; name: string; fallback: boolean };
    if (c.from === "hd") {
      // The 1080p copy (the same check let it through); marked as a download for a browser with no save box.
      const url: string | null = await ctx.runQuery(internal.library.downloadHd, { versionId: a.versionId, ...(attach ? { attach: true, expiresAt: until } : {}) });
      if (!url) throw new ConvexError("That file isn't available.");
      r = { url, name: c.name, fallback: false };
    } else { const d = await resolveDownload(ctx, a.versionId, c.name, until, attach); r = { url: d.url, name: d.name, fallback: d.fallback }; }
    // Dec 14 (step 9): who asked for it, for the owner's download list. Never in the way of the download itself.
    // Dec 22: `note`, from a page that asks before it saves: "later" writes nothing yet (it asks again once the person has
    // picked where to save), "original" writes nothing when it's only the copy (they may still say no).
    // Neither gives a link then, so nobody can take a file without it being noted.
    if (note === "later" || (note === "original" && r.fallback)) return { ...r, url: "" };
    try { await ctx.runMutation(internal.downloads.record, { versionId: a.versionId, ...(a.share ? { share: a.share } : {}), ...(a.quality ? { quality: a.quality } : r.fallback && r.name.endsWith("_1080p.mp4") ? { quality: "1080p" as const } : {}), name: r.name }); }
    catch (e) { console.error("download not recorded", String((e as Error).message).slice(0, 120)); }
    return attach ? { ...r, attachment: await comesAsDownload(r.url) } : r;
  },
});

/** Does this link come back marked as a download (Content-Disposition: attachment)? Asked from here because a page
 *  can't read that header from another site. One byte is asked for, as the site itself (the CDN only answers the
 *  site's own address; review H1); any trouble counts as no. */
export async function comesAsDownload(url: string): Promise<boolean> {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 6000) : null;
  try {
    const site = SITE_SLASH();
    const res = await fetch(url, { headers: { Range: "bytes=0-0", Referer: site, Origin: new URL(site).origin }, ...(ctl ? { signal: ctl.signal } : {}) });
    const cd = res.headers.get("content-disposition") ?? "";
    await res.body?.cancel().catch(() => null);
    return res.ok && /^\s*attachment/i.test(cd);
  } catch { return false; }
  finally { if (timer) clearTimeout(timer); }
}

/** How long a link handed to a browser's own download manager lasts (review L2): it shows in the address bar and the
 *  downloads list, so it's kept short, but long enough for a big file on a slow connection to finish or pick up again. */
export const ATTACH_LINK_SECONDS = 6 * 3600;

/** Dec 22: the 1080p copy stands in for a master only when Dropbox says the file isn't there any more, and its name says
 *  so. Any other trouble (not connected, Dropbox not answering) is an error, never a smaller file under the original's
 *  name. `watch` (Delivery, which plays the same link): the copy will do then too, still marked `fallback`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function resolveDownload(ctx: { runQuery: any; runAction: any }, versionId: Id<"versions">, name: string, expiresAt?: number, attach?: boolean, watch?: boolean): Promise<{ url: string; name: string; fallback: boolean; copy?: boolean }> {
  const s: { from: string; url: string | null; copyUrl: string | null; copyHeight: number; path: string | null; businessId: Id<"businesses"> | null } | null = await ctx.runQuery(internal.library.downloadSource, { versionId, ...(expiresAt ? { expiresAt } : {}), ...(attach ? { attach } : {}) });
  if (!s) throw new ConvexError("That file isn't available.");
  if (s.from !== "dropbox") { if (!s.url) throw new ConvexError("That file isn't available."); return { url: s.url, name, fallback: false, ...(s.from === "copy" ? { copy: true } : {}) }; }
  let url: string | null = null, off = false;
  try { ({ url, off = false } = await ctx.runAction(internal.dropbox.masterLink, { versionId, path: s.path!, ...(s.businessId ? { asBusiness: s.businessId } : {}) }) as { url: string | null; off?: boolean }); }
  catch (e) {
    console.error("master not reached", String((e as Error).message).slice(0, 120));
    if (!watch || !s.copyUrl) throw new ConvexError("The original can't be reached right now. Try again in a few minutes.");
  }
  if (url) return { url, name, fallback: false };
  if (off && !(watch && s.copyUrl)) throw new ConvexError("The original can't be downloaded: the storage it's kept in isn't connected.");
  if (!s.copyUrl) throw new ConvexError("The original isn't available any more, and there's no copy to download.");
  return { url: s.copyUrl, name: `${name.replace(/\.[A-Za-z0-9]{2,5}$/, "")}_${s.copyHeight}p.mp4`, fallback: true };
}
