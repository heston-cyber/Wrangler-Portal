// Reads the crawl results and prints what is broken. Exit 1 if anything is, except what scripts/layout-crawl/known.json lists as seen and accepted
// (each entry was looked at: a toast over a note, a status chip beside a long title that is cut with an ellipsis, a bar over content that scrolls).
//   node scripts/layout-crawl/report.cjs [resultsDir]
const fs = require('fs'), path = require('path');
const dir = process.argv[2] || process.env.LAYOUT_OUT || '/tmp/layout-crawl';
const known = fs.existsSync(path.join(__dirname, 'known.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'known.json'), 'utf8')) : {};
const SIZES = new Set([14, 16, 20, 24]);
const key = (s) => String(s).replace(/#[\w-]+/g, '');
const agg = { docOverflow: new Map(), offscreen: new Map(), clipped: new Map(), coveredAtBottom: new Map(), overlap: new Map(), small: new Map(), badIconSize: new Map() };
const sizes = {}, gaps = {}; let pages = 0, errors = 0;
for (const f of fs.readdirSync(dir).filter((x) => /^res-.*\.json$/.test(x))) {
  const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  for (const [p, ws] of Object.entries(d.pages)) {
    pages++;
    for (const [w, r] of Object.entries(ws)) {
      if (r.error) { errors++; continue; }
      const pg = `${d.side}:${p} @${w}`;
      const add = (cat, k, ex) => { const m = agg[cat]; if (!m.has(k)) m.set(k, { pages: [], ex }); m.get(k).pages.push(pg); };
      if (r.docOverflow > 1) add('docOverflow', `${d.side}:${p}`, r.docOverflow + 'px wider than the screen');
      for (const it of r.offscreen || []) add('offscreen', key(it.el), it);
      for (const it of r.clipped || []) add('clipped', key(it.el) + ' by ' + it.by, it);
      for (const it of r.coveredAtBottom || []) add('coveredAtBottom', key(it.el) + ' BY ' + key(it.by), it);
      for (const it of r.overlap || []) add('overlap', key(it.a) + ' | ' + key(it.b), it);
      for (const it of r.small || []) if (it.iconOnly) add('small', key(it.el), it);
      for (const it of r.icons || []) { sizes[it.size] = (sizes[it.size] || 0) + 1; if (!SIZES.has(it.size)) add('badIconSize', `${it.size}px ${key(it.host)}`, it); }
      for (const o of r.overlays || []) {   // menus, sheets and dialogs opened from the page (crawl.cjs --overlays)
        for (const it of o.offscreen || []) add('offscreen', 'overlay ' + key(it.el) + ' ' + it.text.slice(0, 20), it);
        for (const it of o.clipped || []) add('clipped', 'overlay ' + key(it.el) + ' by ' + it.by, it);
        for (const it of o.overlap || []) add('overlap', 'overlay ' + key(it.a) + ' | ' + key(it.b), it);
        for (const it of o.small || []) if (it.iconOnly) add('small', 'overlay ' + key(it.el), it);
        for (const it of o.icons || []) if (!SIZES.has(it.size)) add('badIconSize', `overlay ${it.size}px ${key(it.host)}`, it);
      }
      for (const g of r.gaps || []) { const k = `${g.size}/${g.gap}`; gaps[k] = (gaps[k] || 0) + 1; }
    }
  }
}
let bad = 0;
console.log(`pages crawled: ${pages}, errors: ${errors}`);
for (const [cat, m] of Object.entries(agg)) {
  const k = new Set(known[cat] || []); const fresh = [...m.entries()].filter(([x]) => !k.has(x));
  console.log(`\n${cat}: ${m.size} found, ${m.size - fresh.length} accepted, ${fresh.length} new`);
  for (const [x, v] of fresh.slice(0, 40)) console.log(`  [${v.pages.length}] ${x}  e.g. ${v.pages[0]}`);
  bad += fresh.length;
}
console.log('\nrendered icon sizes:', JSON.stringify(sizes));
console.log('icon-to-label gaps (size/gap: count):', JSON.stringify(Object.fromEntries(Object.entries(gaps).sort((a, b) => b[1] - a[1]))));
if (process.argv.includes('--write-known')) { fs.writeFileSync(path.join(__dirname, 'known.json'), JSON.stringify(Object.fromEntries(Object.entries(agg).map(([c, m]) => [c, [...m.keys()].sort()])), null, 1)); console.log('wrote known.json'); }
else if (bad) { console.log(`\n${bad} new problem(s).`); process.exit(1); } else console.log('\nclean.');
