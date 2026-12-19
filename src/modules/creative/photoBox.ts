// Dec 19 (C-034, Heston: "Photos don't size properly when imported to canvas").
/** C-034: a photo's box on the board: its own shape, no bigger than it is, and at most 90% of the open part of the view (board units)
    and 1600 on its longer side. */
export function photoBox(nw: number, nh: number, viewW: number, viewH: number): { w: number; h: number } {
  if (!(nw > 0 && nh > 0)) return { w: 400, h: 300 };
  const s = Math.min(1, 1600 / Math.max(nw, nh), (viewW * 0.9) / nw, (viewH * 0.9) / nh);
  return { w: Math.max(4, Math.round(nw * s)), h: Math.max(4, Math.round(nh * s)) };
}
