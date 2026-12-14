// Dec 14 (Heston, on the second review's N-M3: "they lose access"): a video moved to another client's project takes
// its cuts with it. The first client's Delivery page, final files, shared delivery links and file addresses stop
// handing them out; everything else they were given stays, links included. A move within one client changes nothing.
import { describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";

const api = anyApi;

/** Maya sees Launch through an invite to the whole project (as Harbor's people do). */
async function mayaSees(w: Awaited<ReturnType<typeof world>>, projectId: Id<"projects">) {
  await w.t.run(async (ctx) => {
    const owner = (await ctx.db.query("users").first())!._id;
    const s = await ctx.db.insert("shares", { businessId: w.A, token: `tok-${projectId}`, kind: "project", projectId, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: owner } as never);
    await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 } as never);
  });
}
const names = (items: any[] | undefined) => (items ?? []).flatMap((i: any) => i.assets.map((a: any) => a.name)).sort();

describe("R8: a cut delivered, then its video moved to another client", () => {
  test("R8.8 the old client's people lose that video's cuts everywhere, and keep the rest", async () => {
    const w = await world();
    const ids = await w.t.run(async (ctx) => {
      await ctx.db.patch(w.p, { dropboxFolder: "/projects/26127 launch" });
      const vid = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 1, updatedAt: 1, dropboxFolder: "/projects/26127 launch/teaser" } as never);
      const other = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Bumper", createdAt: 1, updatedAt: 1 } as never);
      const ver = await ctx.db.insert("versions", { businessId: w.A, videoId: vid, number: 1, status: "ready", bunnyGuid: "g", fileName: "teaser.mp4", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1 } as never);
      const ver2 = await ctx.db.insert("versions", { businessId: w.A, videoId: other, number: 1, status: "ready", bunnyGuid: "g2", fileName: "bumper.mp4", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1 } as never);
      const prairie = await ctx.db.insert("clients", { businessId: w.A, name: "Prairie", createdAt: 0 });
      const p3 = await ctx.db.insert("projects", { businessId: w.A, name: "Fair", client: "Prairie", clientId: prairie, createdAt: 0 });
      return { vid, ver, ver2, p3 };
    });
    await mayaSees(w, w.p);
    const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
    const g = await w.heston.query(api.delivery.get, { projectId: w.p });
    const item = g.delivery.items[0]._id;
    await w.heston.mutation(api.delivery.addFiles, { itemId: item, files: [
      { kind: "version", versionId: ids.ver }, { kind: "version", versionId: ids.ver2 },
      { kind: "dropbox", path: "/projects/26127 launch/teaser/teaser master.mov", name: "Teaser master.mov" }, // in the video's own folder
      { kind: "dropbox", path: "/projects/26127 launch/b roll/one.mov", name: "one.mov" },
    ] });
    await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
    await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "version", versionId: ids.ver } });
    await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "version", versionId: ids.ver2 } });
    await w.heston.mutation(api.projects.setDelivery, { projectId: w.p, unlocked: true });
    const { token } = await w.maya.mutation(api.delivery.makeLink, { deliveryId, downloads: true });
    expect(names((await w.maya.query(api.delivery.forClient, {}))[0]?.items)).toEqual(["Bumper v1.mp4", "Teaser master.mov", "Teaser v1.mp4", "one.mov"].sort());

    // Moved to Prairie's project.
    expect(await w.heston.mutation(api.library.moveVideo, { videoId: ids.vid, projectId: ids.p3 })).toMatchObject({ moved: true, otherClient: true });
    const left = ["Bumper v1.mp4", "one.mov"];
    expect(names((await w.maya.query(api.delivery.forClient, {}))[0]?.items)).toEqual(left);
    expect(names((await w.t.query(api.delivery.shared, { token }))?.items)).toEqual(left); // her link stays on for the rest
    expect((await w.t.run((ctx) => ctx.db.query("deliveryLinks").first()))!.on).toBe(true);
    const finals = await w.t.run((ctx) => ctx.db.query("deliveryFiles").collect());
    expect(finals.map((f) => f.versionId)).toEqual([ids.ver2]);
    // The cut itself is still Prairie's to deliver (the file stays where it is).
    expect((await w.t.run((ctx) => ctx.db.get(ids.ver)))!.status).toBe("ready");

    // Anything left behind is refused at the door too (an entry the move didn't catch).
    const stray = await w.t.run(async (ctx) => {
      const asset = await ctx.db.insert("deliveryAssets", { businessId: w.A, deliveryId, itemId: item, name: "stray.mp4", source: "version", versionId: ids.ver, order: 99, published: true, createdAt: 1 } as never);
      const file = await ctx.db.insert("deliveryFiles", { businessId: w.A, projectId: w.p, kind: "version", versionId: ids.ver, name: "stray.mp4", note: "x", createdAt: 1 } as never);
      return { asset, file };
    });
    expect(names((await w.maya.query(api.delivery.forClient, {}))[0]?.items)).toEqual(left);
    expect(names((await w.t.query(api.delivery.shared, { token }))?.items)).toEqual(left);
    await expect(w.maya.query(internal.delivery.assetFor as never, { assetId: stray.asset } as never)).rejects.toThrow(/isn't available/);
    await expect(w.t.query(internal.delivery.assetFor as never, { assetId: stray.asset, token } as never)).rejects.toThrow(/isn't available/);
    await expect(w.maya.query(internal.projects.canDownload as never, { fileId: stray.file } as never)).rejects.toThrow(/isn't available/);
    // Bumper's are still hers.
    const bumper = (await w.t.run((ctx) => ctx.db.query("deliveryAssets").collect())).find((a) => a.versionId === ids.ver2)!;
    expect(await w.maya.query(internal.delivery.assetFor as never, { assetId: bumper._id } as never)).toMatchObject({ download: true });
  }, 60_000);

  test("R8.9 moved to another project of the same client: what was delivered stays", async () => {
    const w = await world();
    const ids = await w.t.run(async (ctx) => {
      const p2 = await ctx.db.insert("projects", { businessId: w.A, name: "Recap", client: "Harbor Coffee", clientId: w.harbor, createdAt: 0 });
      const vid = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Teaser", createdAt: 1, updatedAt: 1 } as never);
      const ver = await ctx.db.insert("versions", { businessId: w.A, videoId: vid, number: 1, status: "ready", bunnyGuid: "g", fileName: "teaser.mp4", fileSize: 10, startTimecode: "01:00:00:00", createdAt: 1 } as never);
      return { p2, vid, ver };
    });
    await mayaSees(w, w.p);
    expect((await w.t.run((ctx) => ctx.db.get(w.p)))!.clientId).toBe(w.harbor);
    const deliveryId = await w.heston.mutation(api.delivery.ensure, { projectId: w.p });
    const g = await w.heston.query(api.delivery.get, { projectId: w.p });
    await w.heston.mutation(api.delivery.addFiles, { itemId: g.delivery.items[0]._id, files: [{ kind: "version", versionId: ids.ver }] });
    await w.heston.mutation(api.delivery.publish, { deliveryId, tell: false });
    await w.heston.mutation(api.projects.addDeliveryFile, { projectId: w.p, file: { kind: "version", versionId: ids.ver } });
    await w.heston.mutation(api.projects.setDelivery, { projectId: w.p, unlocked: true });
    expect(await w.heston.mutation(api.library.moveVideo, { videoId: ids.vid, projectId: ids.p2 })).toMatchObject({ moved: true, otherClient: false });
    expect(names((await w.maya.query(api.delivery.forClient, {})).find((d: any) => d.projectId === w.p)?.items)).toEqual(["Teaser v1.mp4"]);
    const file = (await w.t.run((ctx) => ctx.db.query("deliveryFiles").first()))!;
    expect(await w.maya.query(internal.projects.canDownload as never, { fileId: file._id } as never)).toMatchObject({ versionId: ids.ver });
  }, 60_000);
});
