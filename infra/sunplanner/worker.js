// Sun Planner's area service: the only door to the area builder. WP's server calls it with a key; browsers never do.
import { DurableObject } from "cloudflare:workers";
import { Builder, builderFor, handle, refresh } from "./handle.js";

export class AreaBuilder extends DurableObject {
  #builder = new Builder(this.ctx.container);
  /** The answer's status, and what was made. */
  make(path, body) { return this.#builder.make(path, body); }
}

const build = (env) => async (name, path, body) => {
  const [status, made] = await env.BUILDER.getByName(builderFor(name)).make(path, body);
  return new Response(made, { status });
};

export default {
  fetch: (request, env) => handle(request, env, build(env)),
  scheduled: (_, env, ctx) => ctx.waitUntil(refresh(env, build(env))),
};
