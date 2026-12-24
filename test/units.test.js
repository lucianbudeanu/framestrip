import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAction, showAction } from "../src/actions.js";
import { toUrl } from "../src/browser.js";
import { main } from "../src/cli.js";
import { allowed } from "../src/mcp.js";
import { compact, describeMotion, groupMotions, summary } from "../src/report.js";
import { cropBox, pickFrames } from "../src/strip.js";

describe("parseAction", () => {
  it("reads every action", () => {
    expect(parseAction("click:#menu > a:first-child")).toEqual({ type: "click", selector: "#menu > a:first-child" });
    expect(parseAction("fill:input[name=q]=a=b")).toEqual({ type: "fill", selector: "input[name=q]", text: "a=b" });
    expect(parseAction("wait:300")).toEqual({ type: "wait", ms: 300 });
    expect(showAction(parseAction("load"))).toBe("page load");
  });
  it.each(["#menu", "tap:#x", "click:", "wait:soon", "fill:#q"])("explains what is wrong with %s", (s) => expect(() => parseAction(s)).toThrow(/click:|0 to 30000|fill:/));
});

describe("toUrl", () => {
  it("accepts hosts, URLs and files", () => {
    expect(toUrl("localhost:3000/a")).toBe("http://localhost:3000/a");
    expect(toUrl("example.com/x")).toBe("https://example.com/x");
    expect(toUrl("examples/demo.html")).toMatch(/^file:.*demo\.html$/);
    expect(() => toUrl("missing.html")).toThrow(/neither/);
  });
});

describe("the MCP server only opens web pages and .html files under its folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "framestrip-")), other = mkdtempSync(join(tmpdir(), "framestrip-"));
  for (const f of [join(dir, "a.html"), join(dir, "secret.txt"), join(other, "b.html")]) writeFileSync(f, "x");
  it("allows", () => {
    expect(allowed("http://localhost:3000", dir)).toBe("http://localhost:3000");
    expect(allowed(join(dir, "a.html"), dir)).toMatch(/a\.html$/);
  });
  it("refuses", () => {
    expect(() => allowed(join(dir, "secret.txt"), dir)).toThrow(/only http/);
    expect(() => allowed(join(other, "b.html"), dir)).toThrow(/only http/);
    expect(() => allowed(`file:///${join(other, "b.html").replace(/\\/g, "/")}`, dir)).toThrow(/only http/);
  });
});

describe("strip", () => {
  const shots = Array.from({ length: 30 }, (_, i) => ({ t: i * 20, jpeg: Buffer.alloc(0) }));
  it("spreads the frames from before to the end of the motion", () => {
    expect(pickFrames(shots, 300, 4).map((s) => s.t)).toEqual([0, 100, 200, 300]);
    expect(pickFrames(shots, 40, 6)).toHaveLength(6);
    expect(new Set(pickFrames(shots, 580, 16)).size).toBe(16);
  });
  it("crops to the motion, and gives up on cropping when it covers the page", () => {
    const c = (box) => ({ viewport: [1000, 800], analysis: { motions: [{ track: 0 }] }, data: { tracks: [{ boxes: [box] }] } });
    const b = cropBox(c([900, 700, 80, 80]));
    expect(b.x + b.w).toBe(1000);
    expect(b.w).toBe(320);
    expect(cropBox(c([0, 0, 1000, 800]))).toEqual({ x: 0, y: 0, w: 1000, h: 800 });
  });
});

describe("text", () => {
  const m = { element: "li.row:nth(1) \"a\"", driver: "css-transition", properties: ["transform"], easing: "ease", start: 0, end: 200, loops: false, appears: null, channels: [{ name: "y", from: 84, to: 100, overshoot: 0.08, via: null }] };
  it("describes positions relative to where the element rests", () => expect(describeMotion(m)).toBe("y -16 → 0 px, overshoots 8%, ease, css transition"));
  it("folds elements that do the same thing", () => expect(groupMotions([m, { ...m, element: "li.row:nth(2) \"b\"" }, { ...m, start: 40 }]).map((g) => g.element)).toEqual(["li.row ×2", m.element]));
});

describe("cli", () => {
  it.each([[["x.html"], 2], [["demo", "--click", "a", "--hover", "b"], 2], [["demo", "--nope"], 2], [["demo", "--frames", "99"], 2], [["--version"], 0], [["--help"], 0], [[], 2]])("%j exits %i", async (args, code) => expect(await main(args)).toBe(code));
});

describe("the text an agent gets", () => {
  const flicker = (i) => ({ rule: "flicker", level: "error", element: `li.row:nth(${i}) "Item number ${i}"`, selector: `#list > li:nth-of-type(${i})`, property: "opacity", at: [117, 250], message: "visible, then drops to 9% at 133 ms, then comes back", fix: "the 120 ms delay shows the end state first; add animation-fill-mode: backwards (or both)" });
  const row = (i) => ({ element: `li.row:nth(${i}) "Item number ${i}"`, driver: "css-animation", easing: "ease-out", properties: ["opacity"], start: 40 * i, end: 40 * i + 250, loops: false, appears: null, channels: [{ name: "opacity", from: 0, to: 1, overshoot: 0, via: null }] });
  const report = (n) => ({ url: "http://localhost:3000/", action: "click #open", viewport: [1280, 800], start: 0, end: 2000, cut: false, layoutShift: 0, motions: Array.from({ length: 50 }, (_, i) => row(i + 1)), findings: Array.from({ length: n }, (_, i) => flicker(i + 1)), notes: [] });
  it("names the selector, the window, the property and the check on one line", () => {
    expect(compact(report(1)).split("\n")[1]).toBe("E flicker #list > li:nth-of-type(1) @117-250ms [opacity]: visible, then drops to 9% at 133 ms, then comes back. Check: the 120 ms delay shows the end state first; add animation-fill-mode: backwards (or both)");
  });
  it("stays small on a page where fifty things move and all of them are wrong", () => {
    const text = compact(report(50));
    expect(text.length).toBeLessThan(2400);
    expect(text).toContain("and 42 more");
    expect(text.length).toBeLessThan(summary(report(50)).length / 4);
  });
});
