// framestrip inside a Playwright test: the test's own page and browser, nothing new is started.
import { record, prepare } from "./capture.js";
import { parseAction, showAction } from "./actions.js";
import { installClock } from "./clock.js";
import { problems } from "./comment.js";
import { UserError } from "./errors.js";
import { deliver } from "./report.js";

/** @typedef {import("playwright-core").Page} Page */
/** @typedef {import("playwright-core").BrowserContext} BrowserContext */
/**
 * @typedef {object} MotionOptions
 * @property {string} [name]             shown in the report when the action is a function
 * @property {string} [baseline]         a folder with the approved motion; what moves differently ends up in `problems`
 * @property {boolean} [updateBaseline]  write that folder instead of comparing with it
 * @property {number} [duration]         capture exactly this many ms (default: until the motion ends)
 * @property {number} [max]              stop waiting for the end after this many ms (default 3000)
 * @property {number} [frames]           frames in the strip (default 8)
 * @property {string} [out]              also write strip.png and report.json here
 */
/**
 * @typedef {object} MotionResult
 * @property {ReturnType<typeof problems>} problems   errors and warnings, or the changes when there is a baseline: empty is good
 * @property {import("./report.js").Report} report
 * @property {string} text               the report, for the message of a failing test
 * @property {Buffer} strip              PNG
 * @property {Buffer | null} anomaly     PNG, the frames around each problem
 */

/** Puts the clock in the page. Call it before `page.goto`, or once for a whole context: a page that has already loaded kept
 * the browser's own timers, and those cannot be stopped any more. @param {Page | BrowserContext} target */
export async function installFramestrip(target) {
  await target.addInitScript(installClock, { frozen: false });
}

/**
 * Stops the page's clock, does the action, plays the motion frame by frame and starts the clock again, so the test can go on.
 * @param {Page} page
 * @param {string | (() => Promise<unknown>)} action  "click:#menu" (the CLI's grammar), or your own steps: () => page.getByRole("button").click()
 * @param {MotionOptions} [o]
 * @returns {Promise<MotionResult>}
 */
export async function captureMotion(page, action, o = {}) {
  const browser = page.context().browser(), kind = browser?.browserType().name() ?? "chromium";
  if (kind !== "chromium") throw new UserError(`framestrip reads Chromium only, and this page is in ${kind}: skip the test there`);
  if (!(await page.evaluate(() => "__framestrip" in window))) throw new UserError("framestrip is not in this page: call installFramestrip(page) before page.goto()");
  const size = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  const viewport = /** @type {[number, number]} */ ([size.width, size.height]), opener = browser ?? { newPage: () => page.context().newPage() };
  const step = typeof action === "string" ? parseAction(action) : null;
  if (step?.type === "load" || step?.type === "wait") throw new UserError(`"${action}" is not something to capture in a page that is open; for a page load use the CLI`);
  const run = step ? { ...(await prepare(page, step)), type: step.type, name: showAction(step) } : { type: "click", name: o.name ?? "test step", fire: /** @type {() => Promise<unknown>} */ (action) };
  try {
    const r = await record(page, run, { viewport, opener, duration: o.duration, max: o.max });
    const c = { url: page.url(), action: run.name, viewport, ...r, pointer: ("at" in run && run.at) || null, notes: [...("note" in run && run.note ? [run.note] : []), ...r.notes] };
    const done = await deliver(c, opener, { out: o.out, frames: o.frames, pr: true, ...(o.baseline ? (o.updateBaseline ? { saveBaseline: o.baseline } : { compareBaseline: o.baseline }) : {}) }, browser?.version());
    return { problems: problems(done.report), report: done.report, text: done.text, strip: done.png, anomaly: done.anomaly };
  } finally {
    await page.evaluate(() => { const w = /** @type {any} */ (window); w.__framestrip?.thaw(); }).catch(() => {}); // the page may be gone
  }
}
