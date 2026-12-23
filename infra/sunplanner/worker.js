// Sun Planner's area service: the only door to the area builder. WP's server calls it with a key; browsers never do.
import { Container, getContainer } from "@cloudflare/containers";
import { handle, refresh } from "./handle.js";

export class AreaBuilder extends Container {
  defaultPort = 8080;
  sleepAfter = "30s"; // Cloudflare charges for every second it is awake
  /** Two people opening the same new place at once wait for the same answer. */
  making = new Map();
  async fetch(request) {
    const path = request.url, body = await request.arrayBuffer();
    if (!this.making.has(path)) {
      this.making.set(path, this.containerFetch(path, { method: "POST", body }).then(async (r) => [r.status, await r.arrayBuffer()]).finally(() => this.making.delete(path)));
    }
    const [status, made] = await this.making.get(path);
    return new Response(made.slice(0), { status });
  }
}

const build = (env) => (name, path, body) => getContainer(env.BUILDER, name).fetch(new Request(`http://builder${path}`, { method: "POST", body }));

export default {
  fetch: (request, env) => handle(request, env, build(env)),
  scheduled: (_, env, ctx) => ctx.waitUntil(refresh(env, build(env))),
};
