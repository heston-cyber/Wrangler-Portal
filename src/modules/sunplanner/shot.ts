// C-184 (Heston, Dec 23: "the gallery holds all the saved images from all of the different Scout tools"): the map as one
// picture for the Gallery: what's on the screen now, without the page's panels, with the compass letters, a line saying
// where and when, and the credit the map data asks for.
import type { SunMap } from "./engine/scene";

export type Shot = { full: Blob; small: Blob; w: number; h: number };
const W = 2560, H = 1440, FOOT = 132, PAD = 40, SMALL = 480;
const jpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("The picture couldn't be made. Try again."))), "image/jpeg", q));
const sheet = (w: number, h: number) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d"); if (!g) throw new Error("The picture couldn't be made. Try again."); return { c, g }; };

export async function shotOf(map: SunMap, words: { title: string; line: string; credit: string }): Promise<Shot> {
  const { c, g } = sheet(W, H + FOOT), face = getComputedStyle(document.body).fontFamily || "sans-serif";
  const text = (s: string, x: number, y: number, size: number, weight: number, color: string, room: number, align: CanvasTextAlign = "left") => {
    g.font = `${weight} ${size}px ${face}`; g.fillStyle = color; g.textAlign = align; g.textBaseline = "alphabetic";
    let t = s; while (t.length > 1 && g.measureText(t).width > room) t = `${t.slice(0, -2).trimEnd()}…`;
    g.fillText(t, x, y);
  };
  const done = map.picture(W, H, (drawn, sky, labels) => {
    const back = g.createLinearGradient(0, 0, 0, H); back.addColorStop(0, sky[0]); back.addColorStop(0.55, sky[1]); g.fillStyle = back; g.fillRect(0, 0, W, H);
    g.drawImage(drawn, 0, 0, W, H);
    for (const k of ["N", "E", "S", "W"] as const) {
      const p = labels[k]; if (!p || p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) continue;
      g.beginPath(); g.arc(p[0], p[1], 24, 0, 2 * Math.PI); g.fillStyle = "rgba(16,16,18,.72)"; g.fill(); text(k, p[0], p[1] + 9, 26, 600, "#fff", 48, "center");
    }
  });
  if (!done) throw new Error("The map isn't drawn yet. Try again in a moment.");
  g.fillStyle = "#101012"; g.fillRect(0, H, W, FOOT);
  text(words.title, PAD, H + 58, 38, 600, "#fff", W * 0.55); text(words.line, PAD, H + 102, 28, 400, "#c9c9cf", W * 0.55); text(words.credit, W - PAD, H + 102, 22, 400, "#9a9aa2", W * 0.4, "right");
  const little = sheet(SMALL, Math.round((SMALL * (H + FOOT)) / W)); little.g.imageSmoothingQuality = "high"; little.g.drawImage(c, 0, 0, little.c.width, little.c.height);
  return { full: await jpeg(c, 0.9), small: await jpeg(little.c, 0.8), w: W, h: H + FOOT };
}
