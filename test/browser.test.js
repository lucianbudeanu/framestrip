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

it.concurrent("waits for a late timer of the click, but not for one that is far off", async ({ expect }) => {
  const late = (name, js) => page(name, `<style>#p{opacity:0;transition:opacity .1s}#p.on{opacity:1}</style><button id="b">x</button><p id="p">hi</p><script>${js}</script>`);
  const run = (f) => capture(f, { browser, action: parseAction("click:#b"), shots: false });
  const [a, b] = await Promise.all([run(late("late", 'b.onclick = () => setTimeout(() => { p.className = "on"; }, 700);')), run(late("far", 'b.onclick = () => setTimeout(() => { p.className = "on"; }, 5000);'))]);
  expect(a.analysis.start).toBeGreaterThanOrEqual(690);
  expect(rules(a.analysis)).toEqual(["late-response"]);
  expect(rules(b.analysis)).toEqual(["nothing-moved"]);
  expect(b.analysis.findings[0].message).toBe("nothing changed within 250 ms after click #b");
});

it.concurrent("a slide that wraps around out of sight is fine, one that wraps in view is a jump", async ({ expect }) => {
  const f = (name, edge) => page(name, `<style>#v{position:relative;width:400px;height:90px;overflow:hidden}.s{position:absolute;width:200px;height:90px;background:#ccd}</style><button id="b">x</button><div id="v"><div class="s" id="s0"></div><div class="s" id="s1"></div><div class="s" id="s2"></div></div><script>
    const put = (d) => [...v.children].forEach((e, i) => { let x = i * 200 - d; if (x <= ${edge}) x += 600; e.style.transform = "translateX(" + x + "px)"; });
    put(0); b.onclick = () => { const t0 = performance.now(); requestAnimationFrame(function step(t) { const k = Math.min(1, (t - t0) / 400); put(330 * k); if (k < 1) requestAnimationFrame(step); }); };</script>`);
  const run = async (file) => rules((await capture(file, { browser, action: parseAction("click:#b"), shots: false })).analysis);
  expect(await run(f("wrap-ok", -200))).toEqual([]);
  expect(await run(f("wrap-bug", -90))).toContain("jump");
});

it.concurrent("an endless strip may start over in view when copies take its place, on both ends", async ({ expect }) => {
  // slides of 200 px in a 400 px window, going one way or the other past the point where the strip starts over
  const f = (name, slides, from, by) => page(name, `<style>#v{width:400px;height:90px;overflow:hidden}#t{display:flex;width:max-content}#t div{width:200px;height:90px;flex:none}</style><button id="b">x</button><div id="v"><div id="t"></div></div><script>
    t.innerHTML = [..."${slides}"].map((c) => "<div>" + c + "</div>").join("");
    const put = (d) => { t.style.transform = "translateX(" + -((d + 600) % 600) + "px)"; };
    put(${from}); b.onclick = () => { const t0 = performance.now(); requestAnimationFrame(function step(n) { const k = Math.min(1, (n - t0) / 500); put(${from} + ${by} * k); if (k < 1) requestAnimationFrame(step); }); };</script>`);
  const run = async (file) => rules((await capture(file, { browser, action: parseAction("click:#b"), shots: false })).analysis);
  const all = await Promise.all([f("strip-ok", "ABCABC", 420, 400), f("strip-back-ok", "ABCABC", 180, -400), f("strip-bug", "ABC", 420, 400), f("strip-back-bug", "ABCA", 180, -400), f("strip-other", "ABCXYZ", 420, 400)].map(run));
  expect(all).toEqual([[], [], ["jump"], ["jump"], ["jump"]]);
});

it.concurrent("the picture decides: a change that leaves it as it was is not reported, the same change in view is", async ({ expect }) => {
  const run = async (name, html) => rules((await capture(page(name, html), { browser, action: parseAction("click:#b"), viewport: [500, 300] })).analysis);
  // a top layer fades in, then hands over to the layer below, which shows the same colour, or does not
  const layers = (below) => `<style>.l{position:absolute;left:0;top:60px;width:200px;height:90px;background:#2457f5}#top{background:#b3261e;opacity:0;transition:opacity .2s}#top.in{opacity:1}#top.off{opacity:0;transition:none}</style><button id="b">x</button><div class="l" id="base"></div><div class="l" id="top"></div><script>
    const top_ = document.getElementById("top"); let n = 0;
    top_.ontransitionend = () => { if (n++) return; base.style.background = "${below}"; top_.className = "l off"; setTimeout(() => { top_.className = "l in"; }, 60); };
    b.onclick = () => { top_.classList.add("in"); };</script>`;
  // the page is laid out again 540 ms after the click, behind a cover or in plain sight
  const cover = (color) => `<style>#c{position:fixed;inset:0;background:${color};opacity:0;transition:opacity .2s;pointer-events:none}#c.on{opacity:1}#a{height:40px;background:#fc6}#a.big{height:160px}#t{height:120px;background:#cde}</style><button id="b">x</button><div id="a"></div><div id="t">text</div><div id="c"></div><script>
    b.onclick = () => { c.className = "on"; setTimeout(() => { a.className = "big"; }, 540); setTimeout(() => { c.className = ""; }, 620); };</script>`;
  // the answer waits for an animation, on something invisible or on something people see
  const wait = (css) => `<style>#o{width:100px;height:60px;background:#b3261e;${css}}#n{opacity:0;transition:opacity .1s}#n.on{opacity:1}</style><button id="b">x</button><div id="o"></div><p id="n">new</p><script>
    b.onclick = async () => { await o.animate({ translate: ["0 0", "0 20px"] }, { duration: 300, fill: "forwards" }).finished; n.className = "on"; };</script>`;
  expect(await Promise.all([run("layer-ok", layers("#b3261e")), run("layer-bug", layers("#14643c")), run("cover-ok", cover("#14213d")), run("cover-bug", cover("transparent"))])).toEqual([[], ["flicker"], [], ["layout-shift", "late-response"]]); // a transparent cover is no answer to a click either
  expect(await Promise.all([run("wait-ok", wait("")), run("wait-bug", wait("visibility:hidden"))])).toEqual([[], ["late-response"]]);
});

it.concurrent("names a height tweened by a script, and accepts a colour as an answer to a click", async ({ expect }) => {
  const tween = page("tween", `<button id="b">x</button><div id="p" style="height:0;overflow:hidden">text</div><footer>f</footer><script>b.onclick = () => { const t0 = performance.now(); requestAnimationFrame(function s(t) { const k = Math.min(1, (t - t0) / 300); p.style.height = 90 * k + "px"; if (k < 1) requestAnimationFrame(s); }); };</script>`);
  expect((await capture(tween, { browser, action: parseAction("click:#b"), shots: false })).analysis.findings.map((x) => [x.rule, x.element])).toEqual([["layout-property", "#p"]]);
  const pressed = page("pressed", `<style>#p{opacity:0;transition:opacity .1s}#p.on{opacity:1}</style><button id="b">x</button><p id="p">hi</p><script>b.onclick = () => { b.style.background = "navy"; setTimeout(() => { p.className = "on"; }, 200); };</script>`);
  expect(rules((await capture(pressed, { browser, action: parseAction("click:#b"), viewport: [400, 300] })).analysis)).toEqual([]);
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
    const { tools } = (await ask(2, "tools/list", {})).result;
    expect(tools.map((t) => t.name)).toEqual(["capture_motion"]);
    const ok = (await ask(3, "tools/call", { name: "capture_motion", arguments: { url: "examples/demo.html", action: "click:#open", viewport: "760x440" } })).result;
    expect(ok.content[0].text).toMatch(/^E flicker #toast @117-250ms \[opacity\]: /m);
    expect(ok.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    // an agent pays for every character, on every turn: the definition once, the answer each time
    const [quiet, full] = await Promise.all([{ image: false }, { image: false, detail: "full" }].map(async (o, i) => (await ask(10 + i, "tools/call", { name: "capture_motion", arguments: { url: "examples/demo.html", action: "click:#open", viewport: "760x440", ...o } })).result));
    const size = { definition: JSON.stringify(tools[0]).length, compact: quiet.content[0].text.length, full: full.content[0].text.length, reply: JSON.stringify(quiet).length };
    expect(quiet.content).toEqual([ok.content[0]]);
    expect(size.compact).toBeLessThan(850); // three findings, each with selector, window, property, message and check
    expect(size.reply).toBeLessThan(size.compact + 100); // no second copy of the same facts
    expect(size.compact).toBeLessThan(size.full);
    expect(size.definition).toBeLessThan(3600);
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

// What people can see must not be taken for something nobody can see.
const BACK = "@keyframes m{from{translate:0 0}to{translate:200px 0}}.go{animation:m .3s}", FLICK = "@keyframes f{from{opacity:0}to{opacity:1}}.go{animation:f .2s .1s}";
const BLUE = "width:100px;height:80px;background:#36c";
const visible = {
  "a jump in a wrapper without a height": ["jump", `<style>${BACK}#t{position:relative}#k{position:absolute;${BLUE}}</style>`, `<div id="t"><div id="k"></div></div>`],
  "a jump that shows only outside the wrapper": ["jump", `<style>${BACK}#t{position:relative;height:20px;width:200px}#k{position:absolute;top:40px;${BLUE}}</style>`, `<div id="t"><div id="k"></div></div>`],
  "a flicker in a wrapper without a height": ["flicker", `<style>${FLICK}#t{position:relative}#k{position:absolute;${BLUE}}</style>`, `<div id="t"><div id="k"></div></div>`],
  "a flicker below a header that clips on one axis": ["flicker", `<style>${FLICK}#h{overflow-x:clip;height:40px;position:relative;background:#eee}#t{position:absolute;top:50px;${BLUE}}</style>`, `<div id="h"><div id="t">menu</div></div>`],
  "a flicker of HTML inside an SVG": ["flicker", `<style>${FLICK}#t{${BLUE}}</style>`, `<svg width="300" height="200"><foreignObject width="300" height="200"><div id="t">x</div></foreignObject></svg>`],
  "a flicker in a hidden parent": ["flicker", `<style>${FLICK}#h{overflow:hidden;visibility:hidden}#t{visibility:visible;${BLUE}}</style>`, `<div id="h"><div id="t">x</div></div>`],
  "a flicker of a very pale panel": ["flicker", `<style>${FLICK}#t{width:300px;height:180px;background:#f9fafb}</style>`, `<div id="t"></div>`],
};
for (const [name, [rule, css, html]] of Object.entries(visible)) it.concurrent(`sees ${name}`, async ({ expect }) => {
  const f = page(`seen-${name.replace(/\W/g, "-")}`, `${css}<button id="b">x</button>${html}<script>b.onclick=()=>t.classList.add("go")</script>`);
  expect(rules((await capture(f, { browser, action: parseAction("click:#b"), settle: 100, viewport: [600, 500] })).analysis)).toContain(rule);
});

it.concurrent("an endless strip whose copies look different does not start over unnoticed", async ({ expect }) => {
  const strip = (hot) => page(`strip-${hot}`, `<style>#v{width:400px;height:90px;overflow:hidden}#s{display:flex;width:max-content}#s div{box-sizing:border-box;width:200px;height:90px;flex:none;background:#eee}#s .hot{border:12px solid #c00}</style>
    <button id="b">x</button><div id="v"><div id="s">${[0, 1, 2, 3, 4, 5].map((i) => `<div${i === hot ? ' class="hot"' : ""}></div>`).join("")}</div></div><script>const put=d=>{s.style.transform="translateX("+-(d%600)+"px)"};put(420);
    b.onclick=()=>{const t0=performance.now();requestAnimationFrame(function f(n){const k=Math.min(1,(n-t0)/500);put(420+400*k);if(k<1)requestAnimationFrame(f)})}</script>`);
  const o = { browser, action: parseAction("click:#b"), settle: 100, viewport: [600, 500] };
  const [bad, good] = await Promise.all([capture(strip(3), o), capture(strip(-1), o)]);
  expect(rules(bad.analysis)).toContain("jump");
  expect(rules(good.analysis)).not.toContain("jump");
});

it.concurrent("a timer that is due on a frame always fires in that frame", async ({ expect }) => {
  const f = page("due", `<button id="b">x</button><div id="t" style="width:50px;height:50px"></div><script>b.onclick=()=>{for(const [d,x] of [[50,20],[200,60],[350,100]])setTimeout(()=>{t.style.marginLeft=x+"px"},d)}</script>`);
  const runs = await Promise.all([0, 13, 27, 41, 58].map((settle) => capture(f, { browser, action: parseAction("click:#b"), settle, shots: false })));
  const steps = runs.map((r) => { const t = r.data.tracks.find((q) => q.label === "#t"); return r.data.times.filter((_, i) => i > 0 && t.boxes[i][0] !== t.boxes[i - 1][0]).map(Math.round).join(); });
  expect(new Set(steps)).toEqual(new Set(["50,200,350"]));
});
