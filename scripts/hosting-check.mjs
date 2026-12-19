// H4 (Dec 16): looks at the hosting from outside, the way a visitor's browser would. Run by the Smoke test after
// every deploy and every morning. Node 22 (global fetch). Prints one line per check, exits 1 if any check failed.
//   HOSTING_APP_HOSTS  hosts served by the app's Worker (default: next. and, since the cutover, app.)
//   SMOKE              the smoke:run JSON, only used to borrow one share link for the link-preview check (token never printed)
const hosts = (process.env.HOSTING_APP_HOSTS || "next.wranglerportal.com app.wranglerportal.com").split(/\s+/).filter(Boolean);
let failed = 0;
const say = (ok, line) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${line}`); };
const get = (url, init) => fetch(url, { redirect: "manual", ...init });
let token = "";
try { token = JSON.parse(process.env.SMOKE || "{}").tokens?.view || ""; } catch { /* no fixtures: skip */ }

for (const host of hosts) {
  const base = `https://${host}`;
  // 1. The home page: HTML, never cached for long, security headers on, and served by the Worker, not GitHub Pages.
  // A brand-new Worker host can take a few minutes to get its certificate: wait up to 5 minutes for the first answer.
  let home;
  for (let i = 0; i < 15; i++) {
    try { home = await get(`${base}/`); if (home.status === 200) break; } catch { /* not resolving yet */ }
    await new Promise((r) => setTimeout(r, 20000));
  }
  if (!home) { say(false, `${host} did not answer in 5 minutes`); continue; }
  const homeHtml = await home.text();
  say(home.status === 200 && /<div id="root"/.test(homeHtml), `${host} / is the app page (${home.status})`);
  say(/no-cache/.test(home.headers.get("cache-control") || ""), `${host} / is not cached (cache-control: ${home.headers.get("cache-control")})`);
  say(/max-age=\d{7,}/.test(home.headers.get("strict-transport-security") || "") && home.headers.get("x-content-type-options") === "nosniff", `${host} / has the security headers`);
  say(!home.headers.get("x-github-request-id") && /cloudflare/i.test(home.headers.get("server") || ""), `${host} / comes from Cloudflare, not GitHub Pages (server: ${home.headers.get("server")}, x-github-request-id: ${home.headers.get("x-github-request-id") ? "present" : "none"})`);

  // 2. A deep link opens the app, not an error page.
  const deep = await get(`${base}/projects/hosting-check`);
  say(deep.status === 200 && (deep.headers.get("content-type") || "").includes("text/html"), `${host} /projects/... opens the app (${deep.status})`);

  // 3. A real built file is cached for a year.
  const asset = (homeHtml.match(/\/assets\/[A-Za-z0-9._-]+\.js/) || [])[0];
  if (asset) {
    const a = await get(`${base}${asset}`);
    say(a.status === 200 && /immutable/.test(a.headers.get("cache-control") || ""), `${host}${asset.slice(0, 18)}… is cached for a year (${a.status})`);
  } else say(false, `${host} / names no /assets/*.js file`);

  // 4. A missing file is a plain 404, never the app page (a stale tab would otherwise get HTML for a script).
  const gone = await get(`${base}/assets/hosting-check-missing.js`);
  say(gone.status === 404 && !(gone.headers.get("content-type") || "").includes("text/html"), `${host} a missing /assets file is a plain 404 (${gone.status}, cache-control: ${gone.headers.get("cache-control")})`);

  // 5. A share link carries its preview tags (needs one link from the smoke fixtures).
  if (token) {
    const s = await get(`${base}/s/${token}`);
    const body = await s.text();
    say(s.status === 200 && (body.match(/property="og:title"/g) || []).length === 1, `${host} a share link carries one og:title (${s.status})`);
  } else console.log(`skip ${host}: no share fixture, so the link-preview check did not run`);

  // 6. Apple's link file (iPhone app, Dec 18): JSON, no redirect, naming the app.
  const aasa = await get(`${base}/.well-known/apple-app-site-association`);
  let ids = [];
  try { ids = (await aasa.json()).applinks.details[0].appIDs; } catch { /* not JSON */ }
  say(aasa.status === 200 && (aasa.headers.get("content-type") || "").includes("application/json") && ids.includes("ZR34ZYGB83.com.hillcreative.portal"), `${host} Apple's link file names the iPhone app (${aasa.status}, ${aasa.headers.get("content-type")})`);
}

// 7. The signing site answers from its own copy with its signing headers.
const sign = await get("https://sign.wranglerportal.com/");
say(sign.status === 200 && /frame-ancestors 'none'/.test(sign.headers.get("content-security-policy") || ""), `sign.wranglerportal.com / answers with frame-ancestors 'none' (${sign.status})`);

process.exit(failed ? 1 : 0);
