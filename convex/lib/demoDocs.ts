// D212/D215 (Dec 4): the demo copy's own files, made fresh for each copy (nothing shared, nothing from a real business):
// a signed production agreement and a change order out for Maya to sign (Sign), Casey's and Maya's signature images,
// and Jordan's edit brief (Vendors). Plain Helvetica pages drawn here; the signed agreement's stamped copy is then made
// by Sign's own finish step, exactly as for a real document. Every name and figure is made up.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";
import { zlibSync } from "fflate";
import { sha256Bytes } from "./wsPdf";

const W = 612, H = 792, M = 72;
export type DemoBox = { id: string; signer: string; kind: "sign" | "date" | "name" | "title" | "initials"; page: number; x: number; y: number; w: number; h: number };
export type DemoPdf = { bytes: Uint8Array; sha: string; pages: Array<{ width: number; height: number; rotate: number }>; boxes: DemoBox[] };

/** The edit brief Jordan reads, shared by the builder page and its PDF. */
export const EDIT_BRIEF: { title: string; subtitle: string; sections: Array<[string, string]> } = {
  title: "Edit brief · Harbor Coffee · Spring launch",
  subtitle: "For Jordan Ellis · the edit",
  sections: [
    ["Story", "A slow morning at a neighborhood coffee shop, from the first light through the doors to the first cup. Warm, unhurried, a little nostalgic."],
    ["Cuts and lengths", "Hero film, 60 seconds, 16:9. Social cut, 15 seconds, 9:16, opening on the pour."],
    ["Music", "The licensed track is in the Music folder. Keep the voiceover clear of the strings."],
    ["Files", "Footage, the project file and the logo pack are in the shared Spring launch folder."],
    ["Deadlines", "First cut by the 14th. Revisions within two days of notes. Final delivery on the key date."],
  ],
};

type Para = { text: string; size?: number; bold?: boolean; gap?: number };

/** Lays out paragraphs over as many Letter pages as they need; returns the pages and where the text ended. */
async function write(paras: Para[]) {
  const doc = await PDFDocument.create();
  doc.setTitle(paras[0]?.text ?? "Document"); doc.setProducer("Juniper & Ash Films (demo)"); doc.setCreator("WranglerPortal demo");
  const fixed = new Date(Date.UTC(2026, 0, 1));
  doc.setCreationDate(fixed); doc.setModificationDate(fixed);
  const reg = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([W, H]), y = H - M;
  const lines = (t: string, f: PDFFont, size: number) => {
    const out: string[] = [];
    for (const para of t.split("\n")) {
      let cur = "";
      for (const word of para.split(" ")) {
        const next = cur ? `${cur} ${word}` : word;
        if (f.widthOfTextAtSize(next, size) > W - 2 * M && cur) { out.push(cur); cur = word; } else cur = next;
      }
      out.push(cur);
    }
    return out;
  };
  for (const p of paras) {
    const size = p.size ?? 10.5, f = p.bold ? bold : reg;
    y -= p.gap ?? 0;
    for (const l of lines(p.text, f, size)) {
      if (y - size < M) { page = doc.addPage([W, H]); y = H - M; }
      page.drawText(l, { x: M, y: y - size, size, font: f, color: rgb(0.1, 0.1, 0.12) });
      y -= size * 1.45;
    }
  }
  return { doc, page, y, reg, bold };
}

/** A signature block for each signer at the bottom of the text: a line to sign on, with the name, title and date
 *  boxes under it (fractions of the displayed page, top-left origin, as Sign stores them). */
function signatureBlocks(ctx: { doc: PDFDocument; page: PDFPage; y: number; reg: PDFFont }, signers: Array<{ key: string; label: string }>): DemoBox[] {
  const boxes: DemoBox[] = [];
  let { page, y } = ctx;
  if (y - 40 - signers.length * 110 < M) { page = ctx.doc.addPage([W, H]); y = H - M; }
  const pageIndex = ctx.doc.getPageCount() - 1;
  y -= 30;
  for (const s of signers) {
    page.drawText(s.label, { x: M, y: y - 10, size: 10, font: ctx.reg, color: rgb(0.35, 0.35, 0.4) });
    const lineY = y - 58;
    page.drawLine({ start: { x: M, y: lineY }, end: { x: M + 250, y: lineY }, thickness: 0.8, color: rgb(0.3, 0.3, 0.35) });
    page.drawLine({ start: { x: M + 300, y: lineY }, end: { x: M + 440, y: lineY }, thickness: 0.8, color: rgb(0.3, 0.3, 0.35) });
    page.drawText("Signature", { x: M, y: lineY - 12, size: 8, font: ctx.reg, color: rgb(0.45, 0.45, 0.5) });
    page.drawText("Date", { x: M + 300, y: lineY - 12, size: 8, font: ctx.reg, color: rgb(0.45, 0.45, 0.5) });
    const frac = (x: number, top: number, w: number, h: number) => ({ page: pageIndex, x: x / W, y: top / H, w: w / W, h: h / H });
    // boxes sit on the line: their bottom edge is the line
    const id = s.key === "heston" ? "owner" : s.key;
    boxes.push({ id: `${id}-sign`, signer: s.key, kind: "sign", ...frac(M, H - lineY - 34, 240, 34) });
    boxes.push({ id: `${id}-date`, signer: s.key, kind: "date", ...frac(M + 300, H - lineY - 16, 140, 16) });
    boxes.push({ id: `${id}-name`, signer: s.key, kind: "name", ...frac(M, H - lineY + 16, 240, 14) });
    y = lineY - 52;
  }
  return boxes;
}

async function done(doc: PDFDocument, boxes: DemoBox[]): Promise<DemoPdf> {
  const bytes = await doc.save({ useObjectStreams: false });
  return { bytes, sha: await sha256Bytes(bytes), pages: doc.getPages().map((p) => ({ width: p.getWidth(), height: p.getHeight(), rotate: 0 })), boxes };
}

/** The Spring launch production agreement: Casey (the owner, Sign's "heston" key) and Maya (the client). */
export async function agreementPdf(): Promise<DemoPdf> {
  const w = await write([
    { text: "Production agreement", size: 20, bold: true },
    { text: "Harbor Coffee · Spring launch", size: 12, gap: 4 },
    { text: "This agreement is between Juniper & Ash Films LLC (\"the studio\") and Harbor Coffee (\"the client\"). Both are made up for this demo.", gap: 18 },
    { text: "1. The work", bold: true, gap: 14 },
    { text: "The studio will plan, shoot and edit a 60-second hero film and a 15-second social cut for the client's spring launch, from one shoot day at the client's shop." },
    { text: "2. Schedule", bold: true, gap: 10 },
    { text: "The shoot is planned for the first week of the project. A first cut follows within ten working days, and final delivery is on the date in the client's portal." },
    { text: "3. Fee and payment", bold: true, gap: 10 },
    { text: "The fee is $9,000. Half is due as a deposit when this agreement is signed, and half on final delivery. Invoices are paid through the client's portal." },
    { text: "4. Revisions", bold: true, gap: 10 },
    { text: "Two rounds of revisions are included. Each extra round is $350 and is agreed in writing first." },
    { text: "5. Use of the films", bold: true, gap: 10 },
    { text: "Once paid in full, the client may use the finished films anywhere, for as long as it likes. The studio may show them in its own portfolio." },
    { text: "6. Cancelling", bold: true, gap: 10 },
    { text: "Either side may cancel in writing. The deposit covers work already done and is not refunded once the shoot has happened." },
  ]);
  const boxes = signatureBlocks(w, [{ key: "heston", label: "For Juniper & Ash Films LLC" }, { key: "client", label: "For Harbor Coffee" }]);
  return done(w.doc, boxes);
}

/** A change order for Maya to sign: a 6-second bumper, $250 (a draft invoice is made when she signs). */
export async function changeOrderPdf(): Promise<DemoPdf> {
  const w = await write([
    { text: "Change order 1", size: 20, bold: true },
    { text: "Harbor Coffee · Spring launch", size: 12, gap: 4 },
    { text: "This adds to the production agreement between Juniper & Ash Films LLC and Harbor Coffee (both made up for this demo).", gap: 18 },
    { text: "What's added", bold: true, gap: 14 },
    { text: "A 6-second bumper cut from the hero film's footage, 9:16, for paid social. One round of revisions is included." },
    { text: "Fee", bold: true, gap: 10 },
    { text: "$250, invoiced when this change order is signed and due in 14 days." },
    { text: "Everything else", bold: true, gap: 10 },
    { text: "The rest of the production agreement stays as it is." },
  ]);
  const boxes = signatureBlocks(w, [{ key: "client", label: "For Harbor Coffee" }]);
  return done(w.doc, boxes);
}

/** Jordan's edit brief, as the vendor reads it. */
export async function briefPdf(): Promise<DemoPdf> {
  const w = await write([
    { text: EDIT_BRIEF.title, size: 18, bold: true },
    { text: EDIT_BRIEF.subtitle, size: 11, gap: 4 },
    ...EDIT_BRIEF.sections.flatMap(([h, t]) => [{ text: h, bold: true, size: 12, gap: 14 }, { text: t }]),
  ]);
  return done(w.doc, []);
}

// ---------- signature images ----------

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Uint8Array) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A handwritten-looking scribble (a seeded wave), dark ink on transparent, as a PNG Sign's checks accept. */
export function scribblePng(seed: number, w = 360, h = 90): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
  const loops = 5 + Math.floor(rnd() * 3), amp = h * 0.28, phase = rnd() * 6;
  const dot = (cx: number, cy: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = Math.round(cx + dx), y = Math.round(cy + dy);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = (y * w + x) * 4; px[i] = 20; px[i + 1] = 30; px[i + 2] = 90; px[i + 3] = 255;
    }
  };
  for (let t = 0; t <= 1; t += 1 / (w * 6)) {
    const x = 12 + t * (w - 24);
    const y = h / 2 + Math.sin(t * Math.PI * 2 * loops + phase) * amp * (0.6 + 0.4 * Math.sin(t * 7)) + Math.cos(t * Math.PI * loops * 1.3) * amp * 0.35;
    dot(x, y);
  }
  const raw = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) raw.set(px.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlibSync(raw)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
