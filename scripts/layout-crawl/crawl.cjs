// Layout crawl (icon pass, Dec 16): opens every page of the sample-data harness (?kit=owner|client|vendor|guest|empty) at phone widths and
// measures what a person would call cut off or crowded: a page wider than the screen, controls off the edge, text cut by its own box,
// controls covered by a bar, text against the screen edge, text over text, controls under 44 pt (an invisible touch area counts), and
// every icon's drawn size and gap to its label. Read the results with report.cjs.
//
//   VITE_KIT=1 npx vite build --outDir /tmp/kit && npx vite preview --outDir /tmp/kit --port 5199 &
//   node scripts/layout-crawl/crawl.cjs owner 375,390 300      # side, widths, most pages
//   node scripts/layout-crawl/report.cjs                        # summary; exits 1 if anything is broken
// Needs Playwright (not a dependency of the site): `npm i --no-save playwright` or a machine that has it. Env: LAYOUT_BASE, LAYOUT_OUT.
const { chromium } = require('playwright');
const fs = require('fs');
const path_ = require('path');
const BASE = process.env.LAYOUT_BASE || 'http://localhost:5199';
const ids = JSON.parse(fs.readFileSync(path_.join(__dirname, '../../src/dev/fixtures.json'), 'utf8')).ids;
const side = process.argv[2] || 'owner';
const widths = (process.argv[3] || '390').split(',').map(Number);
const MAX = Number(process.argv[4] || 260);
const outDir = process.env.LAYOUT_OUT || '/tmp/layout-crawl'; fs.mkdirSync(outDir, { recursive: true });
const out = path_.join(outDir, `res-${side}.json`);
const OVERLAYS = process.argv.includes('--overlays'); // also open each page's menus and dialogs and measure them
const TRIGGERS = 'button[aria-haspopup], .icon-btn[aria-label*="ore"], .icon-btn[aria-label*="ptions"], .icon-btn[aria-label*="ctions"], .create-btn';
const ROOTS = '[role=dialog], [role=menu], .dialog, .menu, .hold-sheet, .wp-sheet, .bell-panel';

const seeds = {
  owner: ['/', '/review', '/review/library', '/projects', '/projects/not-attached', `/projects/${ids.project}`, `/v/${ids.video}`,
    '/clients', `/clients/${ids.harbor}`, '/clients/pipeline', '/clients/follow-ups', '/clients/testimonials', '/clients/overview',
    '/sign', '/sign/docs', '/sign/new', '/sign/templates', '/sign/signature', `/sign/d/${ids.docSent}`, `/sign/d/${ids.docSigned}`,
    '/payments', '/payments/invoices', `/payments/invoices/${ids.invoices.due}`, '/payments/invoices/new', '/payments/quotes', '/payments/subscriptions', '/payments/reports', '/payments/plans', '/payments/products',
    '/production', '/production/shoots', `/production/shoots/${ids.shoot}`, '/production/calendar', '/production/call-sheets', '/production/shot-lists', '/production/gear', '/production/gear/packing', '/production/delivery',
    '/delivery', '/work', '/work/all', '/work/lists', '/work/templates', '/creative', '/creative/docs', '/creative/kits', '/creative/canvas', '/creative/locations',
    '/vendors', '/vendors/briefings', '/vendors/payments', '/vendors/bookings', '/proposals', '/proposals/templates', '/proposals/questionnaire',
    '/sent', '/sent/new', '/messages', '/notifications', '/more', '/settings', '/activity', '/sales', '/finances', '/marketing', '/pre-pro', '/budget', '/setup', '/help'],
  client: ['/', '/inbox', '/review', '/docs', '/delivery', '/payments', '/payments/subscriptions', '/messages', '/more', '/settings', '/help', `/projects/${ids.project}`, `/shoots/${ids.shoot}`, `/requests/${ids.requests.a}`, `/briefs/${ids.brief}`, '/welcome'],
  vendor: ['/', '/more', '/settings', '/inbox', '/payments', '/bookings'],
  guest: ['/', '/more'],
  empty: ['/', '/review', '/clients', '/sign', '/payments', '/production', '/work', '/creative', '/vendors', '/proposals', '/messages'],
};

const MEASURE = (rootSel) => {
  const W = innerWidth, H = innerHeight; const scope = rootSel ? document.querySelector(rootSel) : document.body;
  const vis = (el) => { const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const name = (el) => { let s = el.tagName.toLowerCase(); if (el.id) s += '#' + el.id; const c = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 3); if (c.length) s += '.' + c.join('.'); return s; };
  const path = (el) => { const p = []; let e = el; for (let i = 0; e && e !== document.body && i < 4; i++, e = e.parentElement) p.unshift(name(e)); return p.join(' > '); };
  const txt = (el) => (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  // inside a sideways-scrolling container (allowed to go off screen)?
  const scrollerOf = (el) => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const s = getComputedStyle(e); if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && e.scrollWidth > e.clientWidth + 1) return e; if (s.overflowX === 'hidden' || s.overflowX === 'clip') return e; } return null; };
  const res = { docOverflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - W, offscreen: [], clipped: [], covered: [], edge: [], overlap: [], small: [], icons: [], gaps: [] };
  const all = [...scope.querySelectorAll('*')].filter((e) => !e.closest('svg') || e.tagName.toLowerCase() === 'svg');
  // 0. a menu, sheet or dialog itself must sit inside the screen
  if (rootSel) { const r = scope.getBoundingClientRect(); if (r.left < -1 || r.right > W + 1) res.offscreen.push({ el: path(scope), text: 'the panel itself', left: Math.round(r.left), right: Math.round(r.right), pos: getComputedStyle(scope).position }); if (r.top < -1 || (r.bottom > H + 1 && getComputedStyle(scope).position === 'fixed')) res.offscreen.push({ el: path(scope), text: 'the panel itself (height)', left: Math.round(r.top), right: Math.round(r.bottom), pos: getComputedStyle(scope).position }); }
  // 1. off the side of the screen, not inside a scroller
  for (const el of all) {
    if (!vis(el)) continue; const r = el.getBoundingClientRect();
    if ((r.right > W + 1 || r.left < -1) && !scrollerOf(el)) {
      const pos = getComputedStyle(el).position; if (r.width >= W * 3) continue;
      // only report the outermost offender
      const par = el.parentElement; if (par) { const pr = par.getBoundingClientRect(); if ((pr.right > W + 1 || pr.left < -1) && !scrollerOf(par)) continue; }
      res.offscreen.push({ el: path(el), text: txt(el), left: Math.round(r.left), right: Math.round(r.right), pos });
    }
  }
  // 2. text cut off by its own box (not on purpose with an ellipsis)
  for (const el of all) {
    if (!vis(el) || el.tagName === 'svg') continue; const s = getComputedStyle(el);
    if (!(s.overflow === 'hidden' || s.overflowX === 'hidden' || s.overflowX === 'clip' || s.overflow === 'clip')) continue;
    if (!el.innerText || !el.innerText.trim()) continue; if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') continue;
    const sw = el.scrollWidth - el.clientWidth, sh = el.scrollHeight - el.clientHeight;
    const lineClamp = s.webkitLineClamp && s.webkitLineClamp !== 'none';
    if (sw > 2 && s.textOverflow !== 'ellipsis' && !(s.overflowX === 'auto')) res.clipped.push({ el: path(el), text: txt(el), by: 'width', px: sw });
    if (sh > 3 && !lineClamp && s.overflowY !== 'auto' && s.overflowY !== 'scroll' && el.clientHeight > 0 && el.clientHeight < 200) res.clipped.push({ el: path(el), text: txt(el), by: 'height', px: sh });
  }
  // 3. controls covered by something else (fixed bars, sheets)
  const ctrls = [...scope.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=checkbox]')].filter(vis);
  for (const el of ctrls) {
    const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue;
    const cx = Math.min(Math.max(r.left + r.width / 2, 1), W - 1), cy = Math.min(Math.max(r.top + r.height / 2, 1), H - 1);
    const top = document.elementFromPoint(cx, cy); if (!top || el.contains(top) || top.contains(el)) continue;
    if (getComputedStyle(top).pointerEvents === 'none') continue;
    // covered by its own label wrapper etc.
    if (top.closest('label') && top.closest('label').contains(el)) continue;
    let cover = top; for (let e = top; e && e !== document.body; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') { cover = e; break; } }
    res.covered.push({ el: path(el), text: txt(el), by: path(cover), y: Math.round(r.top) });
  }
  // 4. text sitting against the screen edge (less than 12px gutter)
  const leaves = all.filter((e) => vis(e) && e.children.length === 0 && e.innerText && e.innerText.trim().length > 1);
  for (const el of leaves) {
    const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > H * 3) continue; if (scrollerOf(el)) continue;
    if (r.left >= 0 && r.left < 12 || r.right <= W && r.right > W - 12) res.edge.push({ el: path(el), text: txt(el), left: Math.round(r.left), right: Math.round(W - r.right) });
  }
  // 5. text overlapping other text
  const boxes = leaves.map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 2 && r.height > 2);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, ra] = boxes[i], [b, rb] = boxes[j]; if (a.contains(b) || b.contains(a)) continue;
    const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    if (ix > 3 && iy > 3) {
      // only if both are actually painted on top at the overlap (skip stacked hidden layers)
      res.overlap.push({ a: path(a), at: txt(a), b: path(b), bt: txt(b), w: Math.round(ix), h: Math.round(iy) });
    }
  }
  // 6. tap targets smaller than 44 on a phone
  // a control counts as 44 pt if its box, or an invisible ::after area (position: absolute) around it, is 44 x 44
  const area = (el) => { const a = getComputedStyle(el, '::after'); if (a.content === 'none' || a.position !== 'absolute') return [0, 0]; return [parseFloat(a.width) || 0, parseFloat(a.height) || 0]; };
  for (const el of ctrls) {
    const r = el.getBoundingClientRect(); if (r.width >= 44 && r.height >= 44) continue;
    const [aw, ah] = area(el); if (Math.max(r.width, aw) >= 43.5 && Math.max(r.height, ah) >= 43.5) continue;
    if (!/^(BUTTON|A)$/.test(el.tagName) || el.classList.contains('tl-mark')) continue; // fields tap anywhere in their label; the timeline's note marks are drag handles
    const iconOnly = !el.innerText.trim(); res.small.push({ el: path(el), text: txt(el), w: Math.round(r.width), h: Math.round(r.height), iconOnly });
  }
  // 7. icons: family, drawn size, gap to the label
  for (const ic of scope.querySelectorAll('.wp-icon')) {
    if (!vis(ic)) continue; const r = ic.getBoundingClientRect();
    const fam = 'wp';
    const nm = fam === 'wp' ? '' : [...ic.classList].find((c) => c.startsWith('lucide-')) || '';
    const host = ic.closest('button, a, [role=button], .mitem, li, .row, .vrow, .prow') || ic.parentElement;
    res.icons.push({ fam, nm, size: ic.offsetWidth || Math.round(r.width), host: path(host), label: txt(host).slice(0, 30) });
    // gap to the next sibling with text
    const sib = ic.nextElementSibling || (ic.nextSibling && ic.nextSibling.nodeType === 3 && ic.nextSibling.textContent.trim() ? ic.parentElement : null);
    if (ic.nextElementSibling && ic.nextElementSibling.innerText && ic.nextElementSibling.innerText.trim()) {
      const g = ic.nextElementSibling.getBoundingClientRect().left - r.right; if (Math.abs(ic.nextElementSibling.getBoundingClientRect().top - r.top) < 20) res.gaps.push({ host: path(host), gap: Math.round(g), size: Math.round(r.width) });
    }
  }
  return res;
};

(async () => {
  const browser = await chromium.launch();
  const results = { side, pages: {} };
  const ctx = await browser.newContext({ viewport: { width: widths[0], height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  await ctx.route(/(js\.stripe\.com|use\.typekit\.net)/, (r) => r.abort());
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  const queue = [...seeds[side]]; const seen = new Set(); let loaded = false;
  const norm = (u) => { try { const x = new URL(u, BASE); if (x.origin !== BASE) return null; x.searchParams.delete('kit'); return x.pathname + (x.search || ''); } catch { return null; } };
  while (queue.length && seen.size < MAX) {
    const p = queue.shift(); if (seen.has(p)) continue; seen.add(p);
    const entry = results.pages[p] = {};
    for (const w of widths) {
      await page.setViewportSize({ width: w, height: 844 });
      try {
        if (!loaded) { await page.goto(BASE + p + (p.includes('?') ? '&' : '?') + 'kit=' + side, { waitUntil: 'load', timeout: 30000 }); loaded = true; }
        else await page.evaluate((to) => { history.pushState(null, '', to); window.dispatchEvent(new Event('wr:navigate')); window.scrollTo(0, 0); document.activeElement && document.activeElement.blur && document.activeElement.blur(); }, p);
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(900);
        entry[w] = await page.evaluate(MEASURE);
        entry[w].h1 = await page.evaluate(() => (document.querySelector('h1')?.innerText || '').slice(0, 60));
        entry[w].url = await page.evaluate(() => location.pathname + location.search);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForTimeout(200);
        const bottom = await page.evaluate(MEASURE);
        entry[w].coveredAtBottom = bottom.covered;
        await page.evaluate(() => window.scrollTo(0, 0));
        if (OVERLAYS) {
          entry[w].overlays = [];
          const n = Math.min(await page.locator(TRIGGERS).count(), 6);
          for (let i = 0; i < n; i++) {
            const before = await page.evaluate(() => location.pathname + location.search);
            try {
              await page.locator(TRIGGERS).nth(i).click({ timeout: 1500 });
              await page.waitForTimeout(450);
              const tagged = await page.evaluate((sel) => { const c = [...document.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 20 && r.height > 20 && st.visibility !== 'hidden' && st.display !== 'none'; }); const el = c[c.length - 1]; document.querySelectorAll('[data-lc-root]').forEach((x) => x.removeAttribute('data-lc-root')); if (!el) return false; el.setAttribute('data-lc-root', '1'); return true; }, ROOTS);
              if (tagged) { const m = await page.evaluate(MEASURE, '[data-lc-root]'); m.trigger = i; entry[w].overlays.push(m); }
            } catch (e) { /* not clickable here */ }
            await page.keyboard.press('Escape').catch(() => {});
            const after = await page.evaluate(() => location.pathname + location.search);
            if (after !== before) await page.evaluate((to) => { history.pushState(null, '', to); window.dispatchEvent(new Event('wr:navigate')); }, before);
            await page.waitForTimeout(150);
          }
        }
        if (w === widths[0]) {
          const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
          for (const l of links) { const n = norm(l); if (n && !seen.has(n) && !queue.includes(n) && !/^\/(x\/|__kit|guest\/)/.test(n) && !/download|\.pdf|sign-out|signout/.test(n)) queue.push(n); }
        }
      } catch (e) { entry[w] = { error: String(e).slice(0, 200) }; loaded = false; }
    }
    process.stdout.write('.');
  }
  fs.writeFileSync(out, JSON.stringify(results));
  console.log('\n' + side, Object.keys(results.pages).length, 'pages');
  await browser.close();
})();
