// End to end, in a real browser.
import { installClock } from "../src/clock.js";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { capture } from "../src/capture.js";
import { launch } from "../src/browser.js";
import { parseAction } from "../src/actions.js";
import { framestrip } from "../src/report.js";
import { rules } from "./helpers.js";

const dir = mkdtempSync(join(tmpdir(), "framestrip-"));
const page = (name, html) => { const f = join(dir, `${name}.html`); writeFileSync(f, `<!doctype html><meta charset="utf-8">${html}`); return f; };
const size = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];
let browser;
beforeAll(async () => { ({ browser } = await launch()); });
afterAll(() => browser?.close());

it.concurrent("finds the three bugs in the demo, draws the strip, and gives the same report twice", async ({ expect }) => {
  const o = { browser, action: parseAction("click:#open"), viewport: [760, 440] };
  const [a, b] = await Promise.all([framestrip("examples/demo.html", { ...o, out: dir }), capture("examples/demo.html", { ...o, shots: false })]);
  expect(a.report.findings.map((f) => [f.rule, f.element])).toEqual([["jump", "#card"], ["flicker", "#toast"], ["layout-property", "#details"]]);
  expect(b.analysis.motions).toEqual((await capture("examples/demo.html", { ...o, shots: false })).analysis.motions);
  expect(size(a.png)[0]).toBe(1568);
  expect(size(a.png)[1]).toBeGreaterThan(600);
});

it.concurrent("is quiet about the fixed demo", async ({ expect }) => {
  const r = await capture(`file:///${process.cwd().replace(/\\/g, "/").replace(/^\//, "")}/examples/demo.html?fixed`, { browser, action: parseAction("click:#open"), viewport: [760, 440], shots: false });
  expect(rules(r.analysis)).toEqual([]);
  expect(r.analysis.motions.length).toBeGreaterThan(2);
});

it.concurrent("runs the page's timers, frames and dates on the virtual clock", async ({ expect }) => {
  const f = page("clock", `<button id="b">go</button><div id="x" style="width:50px;height:50px"></div><script>
    b.onclick = () => { const t0 = performance.now(), d0 = Date.now(); setTimeout(() => {
      x.dataset.t = Math.round(performance.now() - t0); x.dataset.d = Date.now() - d0; x.dataset.i = new Date() instanceof Date && new Date(0).getTime() === 0;
      x.animate([{ transform: "none" }, { transform: "translateX(100px)" }], { duration: 100, fill: "forwards" }).finished.then(() => { x.id = "finished"; });
    }, 200); };</script>`);
  const r = await capture(f, { browser, action: parseAction("click:#b"), shots: false });
  const m = r.analysis.motions[0];
  expect(m).toMatchObject({ element: "#finished", driver: "web-animation", start: 200, end: 300 });
  expect(rules(r.analysis)).toEqual(["late-response"]);
});

it.concurrent("holds a short animation that starts between two steps", async ({ expect }) => {
  // React and friends mount from message channels, so an animation can start while no step is running.
  // Real time passes here on purpose: without the watch in the clock it would play out unseen.
  const p = await browser.newPage();
  try {
    await p.addInitScript(installClock, { frozen: false });
    await p.goto(pathToFileURL(page("between", "<style>.in{animation:f .1s linear}@keyframes f{from{opacity:0}}</style>")).href);
    await p.evaluate(() => {
      window.__framestrip.freeze();
      const d = document.createElement("div");
      d.className = "in";
      document.body.append(d);
    });
    await new Promise((r) => setTimeout(r, 400));
    const seen = await p.evaluate(() => { window.__framestrip.step(50); return { records: window.__framestrip.records.length, opacity: getComputedStyle(document.querySelector(".in")).opacity }; });
    expect(seen).toEqual({ records: 1, opacity: "0.5" });
  } finally {
    await p.close();
  }
});

it.concurrent("reports a slide inside a wrapper without height, like a React portal", async ({ expect }) => {
  const f = page("portal", `<style>#s{position:fixed;right:0;top:0;width:200px;height:300px;transition:translate .2s,opacity .2s;@starting-style{translate:40px;opacity:0}}</style><button id="b">x</button><script>
    b.onclick = () => { const w = document.createElement("div"); w.id = "portal"; w.innerHTML = '<div id="s">sheet</div>'; document.body.append(w); };</script>`);
  const m = (await capture(f, { browser, action: parseAction("click:#b"), shots: false })).analysis.motions.find((m) => m.element === "#s");
  expect(m.channels.map((c) => c.name)).toEqual(["x", "opacity"]);
});

it.concurrent("a digit that rolls and is swapped at the end is not a jump, the same roll without the swap is", async ({ expect }) => {
  const roll = (name, swap) => page(name, `<style>#d{display:inline-block;font-size:30px}</style><button id="b">x</button><p><span id="d">1</span></p><script>
    b.onclick = () => { d.animate([{ transform: "none" }, { transform: "translateY(-40px)" }], 300).onfinish = () => { ${swap ? 'd.textContent = "2";' : ""} }; };</script>`);
  const run = async (f) => (await capture(f, { browser, action: parseAction("click:#b"), shots: false })).analysis.findings.map((x) => x.rule);
  expect(await run(roll("roll-swap", true))).toEqual([]);
  expect(await run(roll("roll-bug", false))).toEqual(["jump"]);
});

it.concurrent("captures the page load from time zero, and loops do not hold it open", async ({ expect }) => {
  const f = page("load", `<style>h1{animation:up .3s both}@keyframes up{from{opacity:0;translate:0 30px}}i{display:block;width:20px;height:20px;animation:s 1s linear infinite}@keyframes s{to{rotate:360deg}}</style><h1>Title</h1><i></i>`);
  const r = await capture(f, { browser, shots: false });
  expect(r.cut).toBe(false);
  expect(r.analysis.motions.find((m) => m.element.startsWith("h1"))).toMatchObject({ start: 0, end: 300 });
  expect(r.analysis.motions.find((m) => m.element === "i").loops).toBe(true);
});

it.concurrent("fires transitionend, so exit animations can unmount", async ({ expect }) => {
  const f = page("exit", `<style>#d{transition:opacity .15s}#d.out{opacity:0}</style><button id="b">x</button><div id="d">bye</div><script>b.onclick=()=>{d.className="out";d.addEventListener("transitionend",()=>d.remove())}</script>`);
  const m = (await capture(f, { browser, action: parseAction("click:#b"), shots: false })).analysis.motions[0];
  expect(m).toMatchObject({ element: "#d", appears: "out", start: 0 });
});

it.concurrent("reaches a state first, hovers, and sees pseudo-elements", async ({ expect }) => {
  const f = page("hover", `<style>a{position:relative}a::after{content:"";position:absolute;inset:auto 0 0;height:2px;background:red;transform:scaleX(0);transition:transform .2s}a:hover::after{transform:none}</style><button id="b" onclick="n.hidden=false">menu</button><p id="n" hidden><a id="l">link</a></p>`);
  const r = await capture(f, { browser, before: [parseAction("click:#b")], action: parseAction("hover:#l"), shots: false });
  expect(r.analysis.motions).toMatchObject([{ element: "#l::after", end: 200 }]);
});

it.concurrent("reports what still moves with reduced motion", async ({ expect }) => {
  const css = (extra) => `<style>#d{transition:translate .2s}.on #d{translate:80px 0}${extra}</style><button id="b" onclick="document.body.className='on'">x</button><div id="d" style="width:40px;height:40px"></div>`;
  const run = async (name, extra) => (await framestrip(page(name, css(extra)), { browser, action: parseAction("click:#b"), checkReduced: true })).report.findings.map((f) => f.rule);
  expect(await run("rm-bad", "")).toEqual(["reduced-motion"]);
  expect(await run("rm-ok", "@media (prefers-reduced-motion:reduce){#d{transition:none}}")).toEqual([]);
});

it.concurrent("reports loops that keep moving with reduced motion", async ({ expect }) => {
  const css = (rule) => `<style>@keyframes k{to{translate:80px 0}}@keyframes f{to{opacity:.4}}#d,i{display:block;width:40px;height:40px}i::before{content:"";display:block;width:9px;height:9px}${rule}</style><button id="b" onclick="document.body.className='on'">x</button><div id="d"></div><i></i>`;
  const run = async (name, rule) => (await framestrip(page(name, css(rule)), { browser, action: parseAction("click:#b"), checkReduced: true })).report.findings.filter((f) => f.rule === "reduced-motion").map((f) => f.element);
  const off = "@media (prefers-reduced-motion:reduce){.on #d{animation:none}}";
  const [loop, slow, pseudo, fade, none] = await Promise.all([
    run("rl-loop", ".on #d{animation:k 1s linear infinite}"), run("rl-slow", ".on #d{animation:k 60s linear infinite}"), run("rl-pseudo", ".on i::before{animation:k 1s infinite}"),
    run("rl-fade", ".on #d{animation:f 1s infinite alternate}"), run("rl-off", `.on #d{animation:k 1s infinite}${off}`),
  ]);
  expect([loop, slow, fade, none]).toEqual([["#d"], ["#d"], [], []]);
  expect(pseudo).toEqual([expect.stringContaining("::before")]);
});

it.concurrent("says what is wrong when it cannot capture", async ({ expect }) => {
  const f = page("plain", `<button id="b">x</button><a id="go" href="load.html">go</a><p id="h" hidden>x</p>`);
  const run = (a) => capture(f, { browser, action: parseAction(a), shots: false });
  expect(rules((await run("click:#b")).analysis)).toEqual(["nothing-moved"]);
  await expect(run("click:#h")).rejects.toThrow(/none of them visible/);
  await expect(run("click:#go")).rejects.toThrow(/opened another page/);
  await expect(run("click:#missing")).rejects.toThrow(/nothing on the page matches/);
  await expect(capture("http://localhost:1", { browser })).rejects.toThrow(/dev server|could not open/);
});

it.concurrent("serves the tool over MCP and returns an image", async ({ expect }) => {
  const child = spawn(process.execPath, ["bin/framestrip.js", "mcp"], { stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let buf = "";
  child.stdout.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); waiting.get(m.id)?.(m); } });
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const ask = (id, method, params) => new Promise((r) => { waiting.set(id, r); send({ id, method, params }); });
  try {
    const init = await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.result.serverInfo.name).toBe("framestrip");
    send({ method: "notifications/initialized" });
    expect((await ask(2, "tools/list", {})).result.tools.map((t) => t.name)).toEqual(["capture_motion"]);
    const ok = (await ask(3, "tools/call", { name: "capture_motion", arguments: { url: "examples/demo.html", action: "click:#open", viewport: "760x440" } })).result;
    expect(ok.content[0].text).toMatch(/flicker {2}#toast/);
    expect(ok.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    const bad = (await ask(4, "tools/call", { name: "capture_motion", arguments: { url: "package.json" } })).result;
    expect(bad.isError).toBe(true);
  } finally { child.kill(); }
});

const hasFfmpeg = spawnSync("ffprobe", ["-version"]).status === 0;
it.concurrent.skipIf(!hasFfmpeg)("saves the motion as a 60 fps video with every frame in it", async ({ expect }) => {
  const f = page("video", `<button id="b">go</button><div id="x" style="width:50px;height:50px;background:red"></div><script>b.onclick = () => x.animate([{ transform: "none" }, { transform: "translateX(200px)" }], { duration: 300, fill: "forwards" });</script>`);
  const probe = (file) => JSON.parse(spawnSync("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=width,r_frame_rate,nb_read_frames", "-of", "json", file], { encoding: "utf8" }).stdout).streams[0];
  const o = { browser, action: parseAction("click:#b"), viewport: [400, 300] };
  const [a, b] = await Promise.all([framestrip(f, { ...o, video: join(dir, "a.mp4") }), framestrip(f, { ...o, video: join(dir, "b.mp4"), slow: 2 })]);
  const one = probe(a.video), two = probe(b.video), held = 1.2 * 60;
  expect(one).toMatchObject({ width: 800, r_frame_rate: "60/1" });
  // 300 ms is 18 steps, plus the frame before the click and at most one after the end
  expect(Number(one.nb_read_frames) - held).toBeGreaterThanOrEqual(19);
  expect(Number(one.nb_read_frames) - held).toBeLessThanOrEqual(21);
  expect(two.r_frame_rate).toBe("30/1");
});

it.concurrent("says which video names work before it starts", async ({ expect }) => {
  await expect(framestrip("examples/demo.html", { browser, video: "clip.avi" })).rejects.toThrow(".mp4, .webm or .gif");
});
