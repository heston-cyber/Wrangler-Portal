// @vitest-environment jsdom
// Dec 19 (C-030): the canvas Style panel's own colour picker.
//   CP1 hex and HSV convert both ways; short and lower-case hex are cleaned; junk is refused
//   CP2 recent colours: newest first, no repeats, at most six, junk in storage is dropped
//   CP3 typing a hex and pressing Use colour applies it once and remembers it; Cancel applies nothing
//   CP4 the field moves by keyboard (arrows) and by pointer (touch), and the colour is applied only on Use colour
//   CP5 the Style panel no longer relies on the browser's colour input (it does nothing in the iPhone app's page view)
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ColorPicker, addRecent, cleanHex, hexToHsv, hsvToHex, readRecent } from "../src/modules/creative/ColorPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement; let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => { localStorage.clear(); host = document.createElement("div"); document.body.appendChild(host); });
afterEach(() => { act(() => root?.unmount()); root = null; host.remove(); });
const render = (el: React.ReactElement) => act(() => { root = createRoot(host); root.render(el); });
const typeInto = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;

describe("C-030 canvas colour picker", () => {
  it("CP1 converts hex and HSV both ways and cleans hex", () => {
    for (const c of ["#E10600", "#3A994C", "#56A2E8", "#000000", "#FFFFFF", "#808080", "#B76100"]) expect(hsvToHex(hexToHsv(c)!)).toBe(c);
    expect(hexToHsv("#ff0000")).toEqual({ h: 0, s: 1, v: 1 });
    expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe("#00FF00");
    expect(cleanHex("abc")).toBe("#AABBCC");
    expect(cleanHex(" #a1b2c3 ")).toBe("#A1B2C3");
    for (const bad of ["", "#12", "#GGGGGG", "red", "#1234567", "url(x)"]) expect(cleanHex(bad)).toBeNull();
    expect(hexToHsv("nope")).toBeNull();
  });

  it("CP2 keeps recent colours newest first, without repeats, at most six", () => {
    for (const c of ["#111111", "#222222", "#333333", "#111111", "#444444", "#555555", "#666666", "#777777"]) addRecent(c);
    expect(readRecent()).toEqual(["#777777", "#666666", "#555555", "#444444", "#111111", "#333333"]);
    localStorage.setItem("wp.cv.recent", JSON.stringify(["#abcdef", 4, "javascript:x", null]));
    expect(readRecent()).toEqual(["#ABCDEF"]);
    localStorage.setItem("wp.cv.recent", "{not json");
    expect(readRecent()).toEqual([]);
  });

  it("CP3 Use colour applies a typed hex once and remembers it; Cancel applies nothing", () => {
    const used: string[] = []; let cancelled = 0;
    render(<ColorPicker label="Stroke colour" value="#D3D3D3" onUse={(c) => used.push(c)} onCancel={() => cancelled++} />);
    const hex = host.querySelector<HTMLInputElement>(".cv-pick-hex")!;
    expect(hex.value).toBe("#D3D3D3");
    typeInto(hex, "e10600");
    expect(used).toEqual([]);                                   // typing alone applies nothing
    click(button("Use colour"));
    expect(used).toEqual(["#E10600"]);
    expect(readRecent()[0]).toBe("#E10600");
    click(button("Cancel"));
    expect(cancelled).toBe(1);
    expect(used).toHaveLength(1);
  });

  it("CP4 the field moves by keyboard and by pointer; nothing applies until Use colour", () => {
    const used: string[] = [];
    render(<ColorPicker label="Background colour" value="#808080" onUse={(c) => used.push(c)} onCancel={() => {}} />);
    const field = host.querySelector<HTMLDivElement>(".cv-pick-field")!;
    expect(field.getAttribute("role")).toBe("slider");
    const hex = () => host.querySelector<HTMLInputElement>(".cv-pick-hex")!.value;
    const before = hex();
    act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
    expect(hex()).not.toBe(before);                            // brighter
    // A touch at the field's top right corner = full saturation and brightness of the current hue.
    field.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON() {} });
    (field as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
    act(() => { field.dispatchEvent(Object.assign(new MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 0 }), { pointerId: 1 })); });
    const hsv = hexToHsv(hex())!;
    expect(hsv.v).toBeCloseTo(1, 2);
    expect(used).toEqual([]);
    click(button("Use colour"));
    expect(used).toEqual([hex()]);
  });

  it("CP5 the Style panel uses the page's own picker, not the browser's colour input", () => {
    const src = readFileSync("src/modules/creative/Canvas.tsx", "utf8");
    expect(src).not.toMatch(/type="color"/);
    expect(src).toMatch(/<ColorPicker /);
    const css = readFileSync("src/newlook.css", "utf8");
    expect(css).toMatch(/\.cv-pick-field \{[^}]*touch-action: none/);
    expect(css).toMatch(/\.cv-pick-hex \{ font-size: 16px; \}/);    // no iPhone zoom on focus
  });
});
