// A <video> on the page's clock. test/frames.webm is one second at 30 fps, and every frame is a shade lighter than the last:
// ffmpeg -f lavfi -i "color=c=black:s=160x120:r=30:d=1,format=yuv420p,geq=lum='16+N*7':cb=128:cr=128" -c:v libvpx-vp9 -g 250 test/frames.webm
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { parseAction } from "../src/actions.js";
import { launch } from "../src/browser.js";
import { capture } from "../src/capture.js";
import { captureMotion, installFramestrip } from "../src/playwright.js";

const dir = mkdtempSync(join(tmpdir(), "framestrip-video-")), film = readFileSync("test/frames.webm");
const SRC = `data:video/webm;base64,${film.toString("base64")}`;
const html = (attrs, script = "", src = SRC) => `<!doctype html><button id="b">go</button><video id="v" muted preload="auto" ${attrs} src="${src}" style="position:absolute;left:0;top:100px;width:160px;height:120px"></video><script>${script}</script>`;
const page = (name, ...a) => { const f = join(dir, `${name}.html`); writeFileSync(f, html(...a)); return f; };
let browser, reader;
beforeAll(async () => { ({ browser } = await launch()); reader = await browser.newPage(); });
afterAll(() => browser?.close());

/** Which frame of the film each screenshot shows. */
const shown = (shots) => reader.evaluate(async (all) => {
  const out = [];
  for (const j of all) {
    const img = new Image(), x = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
    img.src = `data:image/jpeg;base64,${j}`;
    await img.decode();
    x.drawImage(img, 100, 280, 20, 20, 0, 0, 1, 1);
    out.push(Math.round(x.getImageData(0, 0, 1, 1).data[0] / 8.13));
  }
  return out;
}, shots.map((s) => s.jpeg.toString("base64")));
const film30 = (n, from = 0) => Array.from({ length: n }, (_, i) => Math.floor((i + from) / 2)); // two steps of 1/60 s per frame
const o = (more) => ({ browser, viewport: [400, 300], everyFrame: true, ...more });

it.concurrent("a video started by a click shows the right frame at every step, and the page sees it play and end", async ({ expect }) => {
  const f = page("click", "", `const L = []; for (const t of ["play", "playing", "pause", "seeking", "seeked", "ended"]) v.addEventListener(t, () => L.push(t));
    let ready = 0; for (const t of ["canplay", "canplaythrough", "waiting"]) v.addEventListener(t, () => ready++);
    b.onclick = () => { const t0 = performance.now(); v.play().then(() => L.push("resolved"));
      setTimeout(() => { L.push(v.paused, Math.abs(v.currentTime * 1000 - (performance.now() - t0)) < 1); }, 500);
      setTimeout(() => { L.push(v.paused, v.ended, ready); throw new Error(L.join(" ")); }, 1200); };`);
  const run = () => capture(f, o({ action: parseAction("click:#b"), duration: 1300 }));
  const a = await run(), frames = await shown(a.shots);
  expect(frames.slice(0, 60)).toEqual(film30(60));
  expect(frames.slice(60).every((n) => n === 29)).toBe(true);
  expect(a.notes).toEqual([expect.stringContaining("page error: play playing resolved false true pause ended true true 2")]); // thrown, to get it out of the page
  const again = await run();
  expect(again.shots.every((s, i) => s.jpeg.equals(a.shots[i].jpeg))).toBe(true);
});

it.concurrent("autoplay starts at the first frame, and a loop goes round on time", async ({ expect }) => {
  const c = await capture(page("auto", "autoplay loop"), o({ duration: 1300 }));
  expect((await shown(c.shots)).slice(0, 75)).toEqual([...film30(60), ...film30(15)]);
});

it.concurrent("follows a pause, two jumps in a row and another speed", async ({ expect }) => {
  const f = page("controls", "", `b.onclick = () => { v.play(); setTimeout(() => v.pause(), 200); setTimeout(() => { v.currentTime = 0.9; v.currentTime = 0.5; v.playbackRate = 2; v.play(); }, 300); };`);
  const frames = await shown((await capture(f, o({ action: parseAction("click:#b"), duration: 500 }))).shots);
  expect(frames.slice(0, 18)).toEqual([...film30(12), 6, 6, 6, 6, 6, 6]);
  expect(frames.slice(18, 28)).toEqual(Array.from({ length: 10 }, (_, i) => 15 + i));
});

it.concurrent("a page that stops a video and rewinds it gets its own events, and none of ours", async ({ expect }) => {
  const f = page("stop", "", `const L = []; for (const t of ["pause", "seeking", "seeked"]) v.addEventListener(t, () => L.push(t));
    b.onclick = () => { v.play(); setTimeout(() => { v.pause(); v.currentTime = 0; }, 200); setTimeout(() => { throw new Error([...L.sort(), v.currentTime].join(" ")); }, 300); };`);
  const c = await capture(f, o({ action: parseAction("click:#b"), duration: 400 })), frames = await shown(c.shots);
  expect(frames.slice(0, 12)).toEqual(film30(12));
  expect(frames.slice(12).every((n) => n === 0)).toBe(true);
  expect(c.notes).toEqual([expect.stringContaining("page error: pause seeked seeking 0")]);
});

it.concurrent("a page that moves a paused video itself is not a frame late", async ({ expect }) => {
  const f = page("scrub", "", `b.onclick = () => { const t0 = performance.now(), go = () => { const t = (performance.now() - t0) / 1000; v.currentTime = t + 0.001; if (t < 0.4) requestAnimationFrame(go); }; go(); };`);
  expect((await shown((await capture(f, o({ action: parseAction("click:#b"), duration: 400 }))).shots)).slice(0, 24)).toEqual(film30(24));
});

it.concurrent("a server without range requests: the video runs in real time, and the report says so", async ({ expect }) => {
  const server = createServer((q, r) => (q.url === "/film.webm" ? r.setHeader("content-type", "video/webm").setHeader("content-length", film.length).end(film) : r.setHeader("content-type", "text/html").end(html("", "b.onclick = () => v.play();", "film.webm"))));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const c = await capture(`http://127.0.0.1:${server.address().port}/`, o({ action: parseAction("click:#b"), duration: 200 }));
    expect(c.notes.join()).toContain("1 video(s) ran in real time");
  } finally { server.close(); }
});

it.concurrent("in a Playwright test the video goes on afterwards, and the page never hears of a pause", async ({ expect }) => {
  const p = await browser.newPage({ viewport: { width: 400, height: 300 } });
  try {
    await installFramestrip(p);
    await p.goto(`file:///${page("running", "loop", "window.L = []; for (const t of ['play', 'playing', 'pause']) v.addEventListener(t, () => { if (t !== L.at(-1)) L.push(t); }); v.play();").replace(/\\/g, "/").replace(/^\//, "")}`);
    await p.waitForFunction(() => window.L.includes("playing"));
    await captureMotion(p, () => p.evaluate(() => { b.style.marginLeft = "20px"; }), { duration: 200 });
    const at = () => p.evaluate(() => ({ paused: v.paused, t: v.currentTime, L: window.L.join(" ") })), x = await at();
    await p.waitForTimeout(150);
    const y = await at();
    // Chrome itself sends one more "playing" every time a loop goes round, so repeats are left out above
    expect([x.paused, y.paused, y.L]).toEqual([false, false, "play playing"]);
    expect(y.t).not.toBe(x.t);
  } finally { await p.close(); }
});
