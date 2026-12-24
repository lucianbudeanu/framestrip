// framestrip on a page that a test already has open: no second browser, and the test goes on afterwards.
import { mkdtempSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { launch } from "../src/browser.js";
import { captureMotion, installFramestrip } from "../src/playwright.js";

const PAGE = `<!doctype html><style>
  #menu{width:200px;height:120px;background:#36c;opacity:0;transform:translateY(20px);transition:.2s}#menu.on{opacity:1;transform:none}
  #menu.bad{animation:f .2s .1s}@keyframes f{from{opacity:0}}
  #bar{width:0;height:10px;background:#c33}#bar.go{width:300px;transition:width 5s linear}</style>
  <button id="b">Menu</button><b id="n">0</b><div id="menu"></div><div id="bar"></div>
  <script>let n=0;setInterval(()=>{document.querySelector("#n").dataset.n=++n},50);
  b.onclick=()=>{menu.classList.toggle("on");if(location.search==="?bad")menu.classList.add("bad");setTimeout(()=>{document.title="later"},4000)}</script>`;
const dir = mkdtempSync(join(tmpdir(), "framestrip-pw-"));
let browser, server, base;
beforeAll(async () => {
  ({ browser } = await launch());
  server = createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(PAGE); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/`;
});
afterAll(async () => { await browser?.close(); server?.close(); });
const open = async (q = "", install = true) => { const page = await browser.newPage({ viewport: { width: 600, height: 400 } }); if (install) await installFramestrip(page); await page.goto(base + q); return page; };

it.concurrent("captures a step of the test, twice, and time goes on in between", async ({ expect }) => {
  const page = await open();
  try {
    const n = () => page.evaluate(() => Number(document.querySelector("#n").dataset.n ?? 0));
    const before = await n();
    await page.waitForTimeout(200);
    expect(await n()).toBeGreaterThan(before); // running before
    const a = await captureMotion(page, () => page.getByRole("button", { name: "Menu" }).click(), { name: "open the menu" });
    expect(a.problems, a.text).toEqual([]);
    expect(a.report.action).toBe("open the menu");
    expect(a.report.motions[0]).toMatchObject({ element: "#menu", start: 0, end: 200 });
    expect(a.strip.readUInt32BE(16)).toBe(1568);
    const mid = await n();
    await page.waitForTimeout(300);
    expect(await n()).toBeGreaterThan(mid + 2); // and after, at the usual speed
    expect(await n()).toBeLessThan(mid + 12);
    const b = await captureMotion(page, "click:#b");
    expect(b.report.motions[0]).toMatchObject({ element: "#menu", appears: null, end: 200 });
    await page.waitForFunction(() => document.title === "later", null, { timeout: 6000 }); // a timer from the captured click still fires
    expect(await page.locator("#menu").evaluate((e) => getComputedStyle(e).opacity)).toBe("0");
  } finally { await page.close(); }
});

it.concurrent("an animation that was running goes on from where it was held", async ({ expect }) => {
  const page = await open();
  try {
    await captureMotion(page, () => page.evaluate(() => document.querySelector("#bar").classList.add("go")), { duration: 300 });
    const width = () => page.evaluate(() => document.querySelector("#bar").getBoundingClientRect().width), w = await width();
    expect(w).toBeGreaterThan(10);
    expect(w).toBeLessThan(120);
    await page.waitForTimeout(400);
    expect(await width()).toBeGreaterThan(w + 12);
    // libraries start an animation at the time of the frame, so all of the page's clocks have to agree
    const t = await page.evaluate(async () => { const a = document.querySelector("#menu").animate({ opacity: [0, 1] }, 1000); await a.ready; a.startTime = document.timeline.currentTime; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return { at: a.currentTime, off: Math.abs(document.timeline.currentTime - performance.now()) }; });
    expect(t.at).toBeLessThan(300);
    expect(t.at).toBeGreaterThanOrEqual(0);
    expect(t.off).toBeLessThan(100);
  } finally { await page.close(); }
});

it.concurrent("compares with a baseline and says what broke", async ({ expect }) => {
  const [good, again, bad] = await Promise.all([open(), open(), open("?bad")]), baseline = join(dir, "menu");
  try {
    expect((await captureMotion(good, "click:#b", { baseline, updateBaseline: true })).problems).toEqual([]);
    expect(readdirSync(baseline)).toContain("baseline.json");
    const same = await captureMotion(again, "click:#b", { baseline });
    expect(same.problems, same.text).toEqual([]);
    const r = await captureMotion(bad, "click:#b", { baseline });
    expect(r.problems.map((p) => [p.rule, p.element, p.selector])).toEqual([["flicker", "#menu", "#menu"]]);
    expect(r.anomaly.readUInt32BE(16)).toBe(1200);
    expect(r.text).toContain("change from the baseline");
  } finally { await Promise.all([good, again, bad].map((p) => p.close())); }
});

it.concurrent("says what is missing, and leaves the page running when a step fails", async ({ expect }) => {
  const [plain, page] = await Promise.all([open("", false), open()]);
  try {
    await expect(captureMotion(plain, "click:#b")).rejects.toThrow("call installFramestrip(page) before page.goto()");
    await expect(captureMotion(page, "load")).rejects.toThrow("use the CLI");
    await expect(captureMotion(page, async () => { throw new Error("my step broke"); })).rejects.toThrow("my step broke");
    const n = () => page.evaluate(() => Number(document.querySelector("#n").dataset.n ?? 0)), a = await n();
    await page.waitForTimeout(200);
    expect(await n()).toBeGreaterThan(a);
  } finally { await Promise.all([plain.close(), page.close()]); }
});
