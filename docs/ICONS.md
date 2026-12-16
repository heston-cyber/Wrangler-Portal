# Icons

The icons in `src/assets/icons/` come from the Figma file "Wrangler Portal — Design", page `02 · Components`, frame
`Components · Icons` (node 6:2), plus stand-ins drawn in the repo (below). `src/ui/Icon.tsx` loads them, and the red in them is `currentColor`, so every icon
takes the business accent. The glow is CSS (`--glow-icon` in `src/portal.css`), not part of the file.

## Refreshing them after the designer changes an icon

1. In the build chat: `get_design_context` on node 6:2 (file key `IoaSMMdMLiwsHD5qLpVx1i`). It lists one SVG
   download per icon and each icon's inset (the `inset-[…]` value on its wrapper).
2. Download each SVG into an empty folder, named after the icon (`chevron-right.svg`, …). The names are the
   `IconName` list in `src/ui/Icon.tsx`. Retry any that come back empty: a few usually fail on the first try.
3. If an inset changed, update the table at the top of `scripts/icons/convert.py`.
4. In that folder: `python3 -I <repo>/scripts/icons/convert.py out`, then `python3 -I <repo>/scripts/icons/inline.py out`.
   - `convert.py` removes the Figma glow filters, turns the red into `currentColor` and the ink into
     `var(--icon-ground)`, and crops each file to its 24 × 24 grid.
   - `inline.py` writes the shared shapes in place, so the same icon can appear many times on a page.
5. Copy `out/*.svg` over `src/assets/icons/`, check `/__kit` in the dev server, and commit.

Oct 29: the designer re-anchored the corner squares in every icon so they scale with the icon in Figma. The SVG
files didn't change: an SVG already scales as one piece, so the app's icons were right at every size.

## One family, four sizes (Dec 16)

Heston's rule: the portal uses only this set ("custom made to look like masking points"). `lucide-react` is gone.
- **Sizes:** 14 (inline in small text, tags), 16 (buttons, rows, menus), 20 (bars, icon buttons, the phone tab bar), 24 (page and
  empty-state marks). `IconSize` in `src/ui/Icon.tsx` allows nothing else; `tests/iconSet.test.ts` checks it.
- **Gaps:** an icon sits 8 px from its label in buttons, chips, links and tabs, and 16 px in list rows, inbox rows and notices. The side
  menu, submenus and stage tiles keep their S9 spacing.
- **Touch areas:** on a phone a small control keeps its drawn size and is tappable over 44 x 44 (an invisible `::after`, one rule at the
  end of `src/newlook.css`).
- **Typed glyphs** (✓, ←, +) are never used as icons; use `<Icon name="check" | "arrow-left" | "plus">`. A `+ New client…` inside an
  `<option>` is text and stays.
- **Drawn here, not in Figma yet:** `scripts/icons/make-set2.py` writes 13 canvas icons that are in Figma but were never imported
  (box, canvas, eraser, frame, image, import, location, pan, redo, select, table, text, undo, exact paths) and about 60 stand-ins in the
  same style for icons Figma doesn't have: align-center/justify/left/right, archive, arrow-down-to-line, arrow-up-to-line, ban, bold,
  bookmark-plus, bot, brush, chevron-left, chevron-up, circle, clear-format, cloud-sun, copy, crosshair, dashed-box, duplicate, eye-off,
  folder-plus, fullscreen, fullscreen-exit, grip, group, help, indent, italic, key, keyboard, laptop, link, list, list-ordered, loader,
  lock-open, mic, outdent, paint-bucket, palette, panel-right, paste, power, range-in, range-out, refresh, reply, rows, shapes, share,
  sliders, strikethrough, swatch, trash, underline, ungroup, user-plus, user-x, volume, volume-off. The design chat redraws them in Figma
  (02 · Components › Icons); then refresh them as above.
- **Layout crawl:** `scripts/layout-crawl/` opens every page of the sample-data harness at 375 and 390 wide and reports anything cut off,
  covered, crowded, under 44 pt or in a wrong icon size (see the header of `crawl.cjs`).
