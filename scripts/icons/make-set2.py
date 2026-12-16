#!/usr/bin/env python3 -I
"""Dec 16 (icon pass): one icon family. Heston chose his own Figma set ("custom made to look like masking points") for every icon
in the portal, so lucide-react is gone. This writes the icons the set did not have yet into src/assets/icons:
  FIGMA: the 13 canvas icons from Figma page 6:2 (Components · Icons) that were never imported, exact paths from the file
         (box, canvas, eraser, frame, image, import, location, pan, redo, select, table, text, undo).
  SET2: 62 more icons (copy, trash, share, bold ...). They began as stand-ins drawn here; on Dec 16 the design chat redrew all of them
         in Figma (02 · Components › Icons) and they are now read back from there (figma-set2.json, exact paths).
Run from the repo root: python3 -I scripts/icons/make-set2.py"""
import os
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "assets", "icons")

def fmt(v): return ("%.3f" % v).rstrip("0").rstrip(".") if v != int(v) else str(int(v))

def anchor(x, y, s=1.75):
    h = s / 2; i = s - 0.75; k = i / 2
    a, b = x - h, y - h
    sq = f"M{fmt(a)} {fmt(b)}H{fmt(a+s)}V{fmt(b+s)}H{fmt(a)}V{fmt(b)}Z"
    inner = f"M{fmt(x-k)} {fmt(y-k)}H{fmt(x+k)}V{fmt(y+k)}H{fmt(x-k)}V{fmt(y-k)}Z"
    return (f'<g><path d="{sq}" style="fill:var(--icon-ground,#030104)"/><path d="{sq}" fill="currentColor" fill-opacity="0.65098"/>'
            f'<path d="{inner}" stroke-width="0.75" stroke="currentColor"/></g>')

def stroke(d, c=True, j=True):
    caps = (' stroke-linecap="round"' if c else '') + (' stroke-linejoin="round"' if j else '')
    return f'<path d="{d}" stroke-width="1.5"{caps} stroke="currentColor"/>'

def write(name, vb, body):
    svg = f'<svg viewBox="{vb} 24 24" width="24" height="24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><g>{body}</g></svg>\n'
    with open(os.path.join(OUT, name + ".svg"), "w") as f: f.write(svg)

# ---- the 13 Figma icons: (viewBox origin, [(path, linecap round, linejoin round)], [anchor centres]) in Figma's export coordinates
FIGMA = {
 "canvas": ((3.875, 2.875), [("M6.875 6.875H24.875V22.875H6.875V6.875Z",1,0),("M9.875 10.875H14.875V15.875H9.875V10.875Z",1,0),("M17.875 10.875H21.875",0,1),("M17.875 13.875H21.875",0,1),("M9.875 19.375L12.875 17.875L15.875 19.375L18.875 17.875L21.875 19.375",0,0)],
           [(6.875,6.875),(24.875,6.875),(24.875,22.875),(6.875,22.875)]),
 "select": ((1.875, 4.5231475830078125), [("M6.875 7.52315V22.5231L11.375 18.5231L14.375 25.0231L16.875 23.9231L13.875 17.5231H19.875L6.875 7.52315Z",1,0)], [(6.875,7.52315)]),
 "pan": ((4.0606689453125, 4.0606536865234375), [("M16.0607 7.06065V25.0607",0,1),("M7.06067 16.0607H25.0607",0,1),("M13.5607 9.56065L16.0607 7.06065L18.5607 9.56065",0,0),("M13.5607 22.5607L16.0607 25.0607L18.5607 22.5607",0,0),("M9.56067 13.5607L7.06067 16.0607L9.56067 18.5607",0,0),("M22.5607 13.5607L25.0607 16.0607L22.5607 18.5607",0,0)],
        [(16.0607,7.06065),(16.0607,25.0607),(7.06067,16.0607),(25.0607,16.0607)]),
 "eraser": ((3.0146484375, 3.111053466796875), [("M17.0146 7.11105L23.0146 13.1111L14.0146 22.1111H10.0146L7.01465 19.1111L17.0146 7.11105Z",1,0),("M12.5146 11.6111L18.5146 17.6111",0,1),("M14.0146 22.1111H23.0146",0,1)],
           [(17.0146,7.11105),(23.0146,13.1111),(7.01465,19.1111)]),
 "text": ((1.875, 2.875), [("M6.875 8.875V6.875H20.875V8.875",0,0),("M13.875 6.875V22.875",0,1),("M10.875 22.875H16.875",0,1)], [(6.875,6.875),(20.875,6.875),(13.875,22.875)]),
 "box": ((2.875, 1.875), [("M6.875 6.875H22.875V20.875H6.875V6.875Z",1,0)], [(6.875,6.875),(22.875,6.875),(22.875,20.875),(6.875,20.875)]),
 "table": ((3.875, 1.875), [("M6.875 6.875H24.875V20.875H6.875V6.875Z",1,0),("M6.875 11.875H24.875",0,1),("M6.875 16.375H24.875",0,1),("M12.875 6.875V20.875",0,1),("M18.875 6.875V20.875",0,1)],
          [(6.875,6.875),(24.875,6.875),(24.875,20.875),(6.875,20.875)]),
 "frame": ((3, 3), [("M10 6V24",0,1),("M20 6V24",0,1),("M6 10H24",0,1),("M6 20H24",0,1)], [(10,10),(20,10),(20,20),(10,20)]),
 "image": ((3.875, 1.875), [("M6.875 6.875H24.875V20.875H6.875V6.875Z",1,0),("M6.875 17.875L12.375 12.875L16.875 16.875L19.875 14.375L24.875 18.375",0,0),
          ("M21.475 10.875C21.475 11.7587 20.7587 12.475 19.875 12.475C18.9913 12.475 18.275 11.7587 18.275 10.875C18.275 9.99131 18.9913 9.27499 19.875 9.27499C20.7587 9.27499 21.475 9.99131 21.475 10.875Z",1,0)],
          [(6.875,6.875),(24.875,6.875),(24.875,20.875),(6.875,20.875)]),
 "import": ((2.875, 4.0606536865234375), [("M14.875 19.0607V7.06065",0,1),("M10.375 11.5607L14.875 7.06065L19.375 11.5607",0,0),("M6.875 18.0607V24.0607H22.875V18.0607",0,0)],
           [(14.875,7.06065),(6.875,24.0607),(22.875,24.0607)]),
 "undo": ((3.0606689453125, 1.53033447265625), [("M12.0607 6.53033L7.06067 11.5303L12.0607 16.5303",0,0),("M7.06067 11.5303H18.0607C21.0607 11.5303 23.0607 13.5303 23.0607 16.5303C23.0607 19.5303 21.0607 21.5303 18.0607 21.5303H14.0607",0,0)], [(7.06067,11.5303)]),
 "redo": ((2.75, 1.53033447265625), [("M17.75 6.53033L22.75 11.5303L17.75 16.5303",0,0),("M22.75 11.5303H11.75C8.75 11.5303 6.75 13.5303 6.75 16.5303C6.75 19.5303 8.75 21.5303 11.75 21.5303H15.75",0,0)], [(22.75,11.5303)]),
 "location": ((1.11614990234375, 2.4499969482421875), [("M13.1162 23.95L7.71617 16.05C6.51616 14.25 6.41616 11.85 7.51617 9.95C8.71617 7.95 10.8162 6.75 13.1162 6.75C15.4162 6.75 17.5162 7.95 18.7162 9.95C19.8162 11.85 19.7162 14.25 18.5162 16.05L13.1162 23.95Z",1,0),
            ("M15.7161 12.65C15.7161 14.086 14.5521 15.25 13.1161 15.25C11.6802 15.25 10.5161 14.086 10.5161 12.65C10.5161 11.214 11.6802 10.05 13.1161 10.05C14.5521 10.05 15.7161 11.214 15.7161 12.65Z",1,0)],
            [(13.1161,23.95)]),
}

# ---- the 62 icons the design chat drew in Figma on Dec 16 (page 02 · Components, "Icon / <Name>"), exact paths, from figma-set2.json
# (name -> viewBox origin, [path, round linecap, round linejoin], anchors [x, y, size] as top-left squares). Arcs became curves in Figma.
import json
SET2 = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "figma-set2.json")))

n = 0
for name, ((ox, oy), paths, anchors) in FIGMA.items():
    body = "".join(stroke(d, bool(c), bool(j)) for d, c, j in paths) + "".join(anchor(x, y) for x, y in anchors)
    write(name, f"{fmt(ox)} {fmt(oy)}", body); n += 1
import re
def dot(d):  # a dot is a straight stroke 0.5 long or less (palette, bot, keyboard, help): Figma left its ends square, so it all but vanishes
    m = re.fullmatch(r"M([\d.]+) ([\d.]+)([HV])([\d.]+)", d)
    return bool(m) and abs(float(m.group(4)) - float(m.group(2 if m.group(3) == "V" else 1))) <= 0.5
for title, spec in SET2.items():
    ox, oy = spec["vb"]
    body = "".join(stroke(d, bool(c) or dot(d), bool(j) or dot(d)) for d, c, j in spec["paths"]) + "".join(anchor(x + s / 2, y + s / 2, s) for x, y, s in spec["anchors"])
    write(title.lower().replace(" ", "-"), f"{fmt(ox)} {fmt(oy)}", body); n += 1
print(n, "icons")
