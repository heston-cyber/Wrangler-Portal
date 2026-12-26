// H4 part B (Dec 26, 2026): the way back. Puts an earlier build of the site back on its Cloudflare Worker, in about a minute.
// Run by .github/workflows/hosting-rollback.yml; how and when to use it: docs/HOSTING.md. Node 22 (global fetch).
//   TARGET   "preview" (wrangler-preview) or "live" (wrangler-app and wrangler-sign, always to the same Deploy)
//   VERSION  blank: the build before the one that's up now. Or a commit (7 or more characters), or a Worker version id.
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID
// Deploy and Preview tag every version with the first 12 characters of its commit; that tag is what pairs the two live Workers.
// It moves the site only: the Convex backend stays as it is. The log is public: it prints version ids, commits and times, and
// never who deployed (Cloudflare's answers carry an email address).
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const WORKERS = { preview: ["wrangler-preview"], live: ["wrangler-app", "wrangler-sign"] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
export const TAG_LENGTH = 12;

const stop = (why) => { throw new Error(why); };
export const line = (v) => `${v.id} (commit ${v.tag || "not recorded"}, made ${v.at})`;

/** Which version each Worker goes to. `states`: [{ worker, active: version id, versions: newest first [{ id, tag, at }] }], the
 *  portal's Worker first. Throws a plain sentence when there is nothing safe to go to. */
export function choose(states, asked = "") {
  const want = asked.trim().toLowerCase(), [lead] = states, pair = states.length > 1;
  if (want && !UUID.test(want) && !COMMIT.test(want)) stop("version must be blank, a commit (7 to 40 of 0-9 and a-f), or a Worker version id.");
  for (const s of states) if (!s.versions.some((v) => v.id === s.active)) stop(`The version that's up on ${s.worker} isn't among its newest 100. Use the Cloudflare dashboard.`);
  // The newest version of a build on one Worker (the same commit can have been deployed twice).
  const tagged = (s, tag) => s.versions.find((v) => v.tag === tag);
  const everywhere = (tag) => !!tag && states.every((s) => tagged(s, tag));
  let to;
  if (!want) {
    const at = lead.versions.findIndex((v) => v.id === lead.active), now = lead.versions[at], older = lead.versions.slice(at + 1);
    to = pair ? older.find((v) => v.tag !== now.tag && everywhere(v.tag)) : older[0];
    if (!to) stop(pair ? "There is no earlier Deploy whose commit is recorded on both Workers." : `There is no earlier version on ${lead.worker}.`);
  } else if (UUID.test(want)) {
    to = states.flatMap((s) => s.versions).find((v) => v.id === want) ?? stop("That version id isn't among the newest 100.");
    if (pair && !to.tag) stop("That version has no commit recorded, so its partner on the other Worker can't be found. Pick a newer one.");
  } else {
    // A short commit is matched as it was typed: two builds that start the same must never be guessed between.
    const tags = [...new Set(lead.versions.map((v) => v.tag).filter((t) => t && (want.startsWith(t) || t.startsWith(want))))];
    if (tags.length > 1) stop("More than one build starts with that. Give more of the commit.");
    to = tags.length ? tagged(lead, tags[0]) : stop(`No build of that commit among the newest 100 on ${lead.worker}.`);
  }
  if (pair && !everywhere(to.tag)) stop(`Commit ${to.tag} isn't on both Workers, so the two would run different builds. Nothing was changed.`);
  const moves = states.map((s) => ({ worker: s.worker, from: s.versions.find((v) => v.id === s.active), to: pair ? tagged(s, to.tag) : to }));
  if (moves.every((m) => m.from.id === m.to.id)) stop("That build is already up. Nothing was changed.");
  return moves;
}

/** Cloudflare's side. `call(method, path, body)` resolves with Cloudflare's `result`, or throws. */
export async function read(call, worker) {
  const base = `/workers/scripts/${worker}`;
  const { deployments } = await call("GET", `${base}/deployments`);
  const { items } = await call("GET", `${base}/versions?deployable=true`);
  const up = deployments?.[0]?.versions ?? [];
  if (!up.length) stop(`${worker} has nothing deployed.`);
  const versions = (items ?? []).map((v) => ({ id: v.id, tag: v.annotations?.["workers/tag"] ?? "", at: v.metadata?.created_on ?? "" }))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return { worker, up, active: [...up].sort((a, b) => b.percentage - a.percentage)[0].version_id, versions };
}

const put = (call, worker, versions, message) => call("POST", `/workers/scripts/${worker}/deployments`, { strategy: "percentage", versions, annotations: { "workers/message": message } });

/** Makes the moves one after the other. If one fails, the ones before it are put back, so the Workers never stay on different builds. */
export async function apply(call, states, moves, note, say = console.log) {
  const done = [];
  for (const m of moves) {
    if (m.from.id === m.to.id) { say(`${m.worker}: already on ${line(m.to)}`); continue; }
    say(`${m.worker}: leaving ${line(m.from)}`);
    try {
      await put(call, m.worker, [{ version_id: m.to.id, percentage: 100 }], note);
    } catch (e) {
      // The failed call may still have landed (an answer can get lost), so this Worker is put back too.
      let back = true;
      for (const d of [m, ...done]) {
        const was = states.find((s) => s.worker === d.worker).up.map(({ version_id, percentage }) => ({ version_id, percentage }));
        try { await put(call, d.worker, was, "Rollback stopped: put back"); say(`${d.worker}: put back on ${line(d.from)}`); } catch { back = false; say(`${d.worker}: COULDN'T be put back on ${line(d.from)}. Do it in the Cloudflare dashboard.`); }
      }
      stop(`${m.worker} refused the change: ${e.message} ${back ? "The site is as it was." : "Check both Workers in the Cloudflare dashboard now."}`);
    }
    done.push(m);
    say(`${m.worker}: now on ${line(m.to)}`);
  }
}

/** Cloudflare's API with this account's token. An error carries Cloudflare's own words and code, never the token. */
export const cloudflare = (account, token, fetcher = fetch) => async (method, path, body) => {
  const res = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.success) stop(`Cloudflare answered ${res.status}: ${(j?.errors ?? []).map((e) => `${e.message} (${e.code})`).join("; ") || "no reason given"}.`);
  return j.result;
};

async function main() {
  const { TARGET = "", VERSION = "", CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, GITHUB_RUN_ID = "by hand", GITHUB_STEP_SUMMARY } = process.env;
  const workers = Object.hasOwn(WORKERS, TARGET) ? WORKERS[TARGET] : stop("target must be preview or live.");
  if (!token || !account) stop("CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID is missing.");
  const call = cloudflare(account, token), states = [];
  for (const w of workers) states.push(await read(call, w));
  const moves = choose(states, VERSION);
  await apply(call, states, moves, `Rollback, run ${GITHUB_RUN_ID}`);
  for (const m of moves) if ((await read(call, m.worker)).active !== m.to.id) stop(`${m.worker} doesn't show the new version yet. Check it in the Cloudflare dashboard.`);
  const undo = moves[0].from.tag || moves[0].from.id;
  console.log(`To go forward again: run this once more with version ${undo}.`);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `### ${TARGET}: site rolled back\n${moves.map((m) => `- ${m.worker}: ${line(m.from)} to ${line(m.to)}`).join("\n")}\n- To go forward again: version \`${undo}\`\n- The next Deploy, or preview run, puts the newest build up again.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.log(`::error::${e.message}`); process.exit(1); });
