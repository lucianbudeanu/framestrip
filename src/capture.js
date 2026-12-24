// One capture: open the page, get it to the right state, freeze the clock, do the action, then
// step 1/60 s at a time, reading the DOM after every step and taking a screenshot of most.
import { analyze } from "./analyze.js";
import { launch, toUrl } from "./browser.js";
import { installClock } from "./clock.js";
import { UserError } from "./errors.js";
import { installProbe } from "./probe.js";
import { showAction } from "./actions.js";
import { firstPaint, markStill } from "./picture.js";

/** @typedef {import("playwright-core").Page} Page */
/** @typedef {import("./actions.js").Action} Action */
/** @typedef {{ t: number, jpeg: Buffer }} Shot */

/**
 * @typedef {object} CaptureOptions
 * @property {Action} [action]          default: the page load
 * @property {Action[]} [before]        steps to reach the right state, in real time
 * @property {[number, number]} [viewport]
 * @property {number} [duration]        capture exactly this many ms (default: until the motion ends)
 * @property {number} [max]             give up waiting for the end after this many ms (default 3000)
 * @property {number} [settle]          real ms to wait after load, before an action (default 500)
 * @property {"light" | "dark"} [colorScheme]
 * @property {boolean} [reducedMotion]  emulate prefers-reduced-motion: reduce
 * @property {boolean} [shots]          default true
 * @property {boolean} [everyFrame]     a screenshot of every step, at higher quality, for a video
 * @property {string} [storageState]    Playwright storage state (a logged-in session)
 * @property {import("playwright-core").Browser} [browser]  reuse a running browser
 */
/**
 * @typedef {object} Capture
 * @property {string} url
 * @property {string} action
 * @property {[number, number]} viewport
 * @property {number} duration      ms captured
 * @property {boolean} cut          true when it was still moving at `max`
 * @property {Shot[]} shots
 * @property {import("./probe.js").ProbeData} data
 * @property {import("./analyze.js").Analysis} analysis
 * @property {[number, number] | null} pointer  where a click or hover landed, in viewport px
 * @property {string[]} notes
 */

export const STEP = 1000 / 60;
const QUIET = 250; // ms without any change that count as "finished"
const PATIENCE = 1000; // ms to wait for the first change, while a timer set by the action is still due

/** @param {string} target @param {CaptureOptions} [o] @returns {Promise<Capture>} */
export async function capture(target, o = {}) {
  const url = toUrl(target), action = o.action ?? { type: "load" }, viewport = o.viewport ?? [1280, 800], onLoad = action.type === "load";
  if (action.type === "wait") throw new UserError("wait is a step for --before, not something to capture");
  if (onLoad && o.before?.length) throw new UserError("--before runs after the page has loaded, so it needs an action to capture (--click, --hover, ...)");
  const browser = o.browser ?? (await launch()).browser;
  /** @type {string[]} */
  const notes = [];
  const ctx = await browser.newContext({
    viewport: { width: viewport[0], height: viewport[1] }, colorScheme: o.colorScheme ?? "light", reducedMotion: o.reducedMotion ? "reduce" : "no-preference", deviceScaleFactor: 2,
    ...(o.storageState ? { storageState: o.storageState } : {}),
  });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => { if (notes.length < 5) notes.push(`page error: ${e.message.split("\n")[0]}`); });
    await page.addInitScript(installClock, { frozen: onLoad });
    await open(page, url, onLoad, o.settle ?? 500);
    for (const b of o.before ?? []) { await perform(page, b); await page.waitForTimeout(b.type === "wait" ? 0 : 400); }

    const run = await prepare(page, action);
    if (run.note) notes.push(run.note);
    const r = await record(page, { ...run, type: action.type, name: showAction(action) }, { ...o, viewport, opener: browser });
    return { url, action: showAction(action), viewport, ...r, pointer: run.at ?? null, notes: [...notes, ...r.notes] };
  } finally {
    await ctx.close();
    if (!o.browser) await browser.close();
  }
}

/** Opens helper pages: a browser, or anything else with a `newPage`. @typedef {Pick<import("playwright-core").Browser, "newPage">} Opener */

/** The part that needs only a page with the clock in it: freeze, act, step, measure. The page stays frozen afterwards.
 * @param {Page} page
 * @param {{ type: string, name: string, fire: () => Promise<unknown> }} run  what to do once time stands still
 * @param {Pick<CaptureOptions, "shots" | "everyFrame" | "duration" | "max"> & { viewport: [number, number], opener: Opener }} o
 * @returns {Promise<Pick<Capture, "duration" | "cut" | "shots" | "data" | "analysis" | "notes">>} */
export async function record(page, run, o) {
  const onLoad = run.type === "load", viewport = o.viewport;
  /** @type {string[]} */
  const notes = [];
  await page.evaluate(installProbe);
  await page.evaluate(async () => { const w = /** @type {any} */ (window); w.__framestrip.freeze(); w.__framestrip.mark(); w.__framestripProbe.start(); await w.__framestrip.seekVideos(); });
  const wantShots = o.shots !== false;
  const shoot = () => page.screenshot({ type: "jpeg", quality: o.everyFrame ? 96 : 85, caret: "hide", animations: "allow" });
  /** @type {Shot[]} */
  const shots = wantShots ? [{ t: 0, jpeg: await shoot() }] : [];
  const nav = page.url();
  await run.fire();

  const limit = o.duration ?? o.max ?? 3000, steps = Math.max(1, Math.round(limit / STEP));
  let quietFrom = 0, i = 1, done = false, moved = false;
  for (; i <= steps; i++) {
    const s = await page.evaluate(async ([ms, late]) => {
      const w = /** @type {any} */ (window);
      if (!w.__framestripProbe) return null;
      w.__framestrip.step(ms);
      await w.__framestrip.settle();
      return { dirty: w.__framestripProbe.sample(), busy: w.__framestrip.busy(100, late) };
    }, [STEP, onLoad ? -1 : PATIENCE - i * STEP]).catch(() => null);
    if (!s) throw new UserError(`the action opened another page (${page.url() === nav ? "it reloaded" : page.url()}). Capture that page's load instead: framestrip <url>`);
    // every frame early on, where most interface motion happens; sparser later
    const every = o.everyFrame || i <= 60 ? 1 : 6;
    if (wantShots && i % every === 0) shots.push({ t: i * STEP, jpeg: await shoot() });
    moved ||= s.dirty || s.busy.animations > 0;
    if (s.dirty || s.busy.animations || (i * STEP < 1000 && s.busy.timers) || (!moved && s.busy.late)) quietFrom = i;
    if (!o.duration && (i - quietFrom) * STEP >= QUIET) { done = true; break; }
  }
  /** @type {import("./probe.js").ProbeData} */
  const data = await page.evaluate(() => /** @type {any} */ (window).__framestripProbe.finish());
  const about = { interaction: !onLoad, action: run.type, painted: firstPaint(shots) };
  let analysis = analyze(data, about);
  if (analysis.findings.some((f) => /^(flicker|jump|layout-shift)$/.test(f.rule)) && await markStill(o.opener, shots, data, viewport, new Set(analysis.findings.map((f) => f.element)))) analysis = analyze(data, about);
  if (data.truncated) notes.push("the page has over 4000 elements; only the first 4000 were measured");
  if (data.scrollDriven) notes.push(`${data.scrollDriven} scroll-driven animation(s) follow the scroll position, not the clock`);
  const { live, late } = await page.evaluate(() => /** @type {any} */ (window).__framestrip.videos());
  if (live) notes.push(`${live} video(s) ran in real time: a live stream, or a server that does not answer range requests`);
  if (late) notes.push(`${late} video(s) took too long to show a frame, so the strip may have an older one`);
  const cut = !o.duration && !done, duration = Math.round(Math.min(i, steps) * STEP);
  if (cut) notes.push(`still moving after ${limit} ms; raise --max to see the end`);
  if (!analysis.motions.length) {
    const painted = shots.some((s) => !s.jpeg.equals(shots[0].jpeg));
    analysis.findings.unshift(painted
      ? { rule: "paint-only", level: "info", element: null, message: "pixels changed but no element moved (canvas, video, or an instant colour change)", fix: "read the strip; there is no geometry to measure" }
      : onLoad ? { rule: "nothing-moved", level: "info", element: null, message: "nothing moves while the page loads", fix: "to see an interaction, name it: click, hover, focus, press, scroll or fill" }
      : { rule: "nothing-moved", level: "error", element: null, message: `nothing changed within ${duration} ms after ${run.name}`, at: [0, duration], fix: "check the selector, and that the handler or :hover rule applies at this viewport; if it waits for the network, capture longer with a duration" });
  }
  return { duration, cut, shots, data, analysis, notes };
}

/** @param {Page} page @param {string} url @param {boolean} onLoad @param {number} settle */
async function open(page, url, onLoad, settle) {
  try {
    await page.goto(url, { waitUntil: onLoad ? "commit" : "load", timeout: 30000 });
  } catch (e) {
    const m = e instanceof Error ? e.message.split("\n")[0] : String(e);
    throw new UserError(/ERR_CONNECTION_REFUSED/.test(m) ? `nothing is listening at ${url}. Is the dev server running?` : `could not open ${url}: ${m}`);
  }
  if (!onLoad) {
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {}); // dev servers keep sockets open
    await page.waitForTimeout(settle);
    return;
  }
  // the clock stands at 0 while the network works; zero-delay timers and frames still run, so the app can boot
  const t0 = Date.now();
  let loaded = false;
  page.waitForLoadState("load", { timeout: 30000 }).then(() => (loaded = true), () => (loaded = true));
  for (let after = 0; after < 12; ) {
    await page.evaluate(() => { const w = /** @type {any} */ (window); if (document.body) w.__framestrip?.step(0); });
    await page.waitForTimeout(16);
    if (loaded) after++;
    if (Date.now() - t0 > 30000) break;
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Everything that may take real time happens here, before the freeze. @param {Page} page @param {Action} a
 * @returns {Promise<{ fire: () => Promise<void>, at?: [number, number], note?: string }>} */
export async function prepare(page, a) {
  if (a.type === "load") return { fire: async () => {} };
  if (a.type === "press") return { fire: () => page.keyboard.press(a.key) };
  if (a.type === "wait") return { fire: async () => {} };
  if (a.type === "scroll") {
    const y = await scrollTarget(page, a.to);
    return { fire: () => page.evaluate((y) => window.scrollTo({ top: y }), y) };
  }
  const el = await find(page, a.selector);
  await el.scrollIntoViewIfNeeded();
  if (a.type === "focus") return { fire: () => el.evaluate((e) => /** @type {HTMLElement} */ (e).focus()) };
  if (a.type === "fill") return { fire: () => el.evaluate((e, text) => { const i = /** @type {HTMLInputElement} */ (e); i.focus(); document.execCommand("selectAll"); document.execCommand("insertText", false, text); }, a.text) };
  const box = await el.boundingBox();
  if (!box) throw new UserError(`"${a.selector}" matches an element that is not visible`);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const cover = await el.evaluate((e, [x, y]) => { const t = document.elementFromPoint(x, y); return !t || e.contains(t) || t.contains(e) ? null : `${t.tagName.toLowerCase()}${t.id ? `#${t.id}` : t.classList[0] ? `.${t.classList[0]}` : ""}`; }, [x, y]);
  const note = cover ? `"${a.selector}" is covered by ${cover}, which gets the pointer instead` : undefined;
  if (a.type === "hover") return { note, at: [x, y], fire: () => page.mouse.move(x, y) };
  // the pointer arrives first and its hover effect finishes, so only the click's own motion is captured
  await page.mouse.move(x, y);
  await page.waitForTimeout(400);
  return { note, at: [x, y], fire: async () => { await page.mouse.down(); await page.mouse.up(); } };
}

/** @param {Page} page @param {Action} a */
async function perform(page, a) {
  if (a.type === "wait") return page.waitForTimeout(a.ms);
  if (a.type === "fill") return (await find(page, a.selector)).fill(a.text);
  await (await prepare(page, a)).fire();
}

/** @param {Page} page @param {string} selector */
async function find(page, selector) {
  const all = page.locator(selector);
  let n = 0;
  try { await all.first().waitFor({ state: "attached", timeout: 5000 }); n = await all.count(); } catch (e) {
    if (e instanceof Error && !/Timeout/.test(e.message)) throw new UserError(`"${selector}" is not a selector the browser understands`);
  }
  if (!n) throw new UserError(`nothing on the page matches "${selector}"`);
  for (let i = 0; i < Math.min(n, 20); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  throw new UserError(`"${selector}" matches ${n} element(s), none of them visible`);
}

/** @param {Page} page @param {string} to */
async function scrollTarget(page, to) {
  if (/^-?\d+$/.test(to)) return Number(to);
  const el = await find(page, to);
  return el.evaluate((e) => e.getBoundingClientRect().top + scrollY - 80);
}
