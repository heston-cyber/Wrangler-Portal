#!/usr/bin/env python3 -I
"""Dec 23 (Messages, C-181 to C-192): the two icons Messages needed that the set didn't have, drawn its way (1.5 strokes,
square anchor points on a 24 px grid) with make-set2.py's own helpers: smile (react to a message, pick an emoji) and pin.
Stand-ins until they are drawn in Figma. Run from the repo root: python3 -I scripts/icons/make-messages.py"""
import os
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "make-set2.py")).read().split("# ---- the 13 Figma icons")[0]
exec(compile(src.replace("__file__", repr(os.path.abspath(__file__))), "make-set2.py", "exec"))

RING = "M24.75 15.875C24.75 20.846 20.721 24.875 15.75 24.875C10.779 24.875 6.75 20.846 6.75 15.875C6.75 10.904 10.779 6.875 15.75 6.875C20.721 6.875 24.75 10.904 24.75 15.875Z"
write("smile", "3.75 3.875", "".join(stroke(d) for d in (RING, "M12.75 13.125V13.625", "M18.75 13.125V13.625", "M11.75 18.125C13.25 20.875 18.25 20.875 19.75 18.125")) + anchor(15.75, 6.875) + anchor(15.75, 24.875))
write("pin", "3.75 3.875", "".join(stroke(d) for d in ("M10.75 6.875H20.75", "M12.25 6.875V13.375L8.75 17.875H22.75L19.25 13.375V6.875", "M15.75 17.875V24.875")) + anchor(10.75, 6.875) + anchor(20.75, 6.875) + anchor(15.75, 24.875))
