// An approved motion as files (baseline.json and a few small frames), and what a new capture does differently.
// Only files: they live in git or in a CI artifact, and there is no server.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { STEP } from "./capture.js";
import { UserError } from "./errors.js";
import { compareFrames, shrink } from "./picture.js";
import { cropBox, pickFrames } from "./strip.js";

/** @typedef {import("./capture.js").Capture} Capture */
/** @typedef {import("./capture.js").Opener} Opener */
/** @typedef {import("./analyze.js").Motion} Motion */
/** @typedef {import("./analyze.js").Finding} Finding */
/** @typedef {import("./strip.js").Box} Box */
/** Values per sample, starting at sample `from`; before and after that it stands still. @typedef {{ from: number, v: (number | null)[] }} Path */
/** @typedef {Pick<Motion, "element" | "driver" | "easing" | "start" | "end" | "loops" | "appears"> & { channels: Record<string, [from: number, to: number]>, paths: Record<string, Path> }} BaseMotion */
/**
 * @typedef {object} Baseline
 * @property {1} version
 * @property {string} action
 * @property {[number, number]} viewport
 * @property {string} platform      where it was recorded; text is drawn differently elsewhere
 * @property {string} browser
 * @property {number} end
 * @property {Box} area
 * @property {BaseMotion[]} motions
 * @property {{ rule: string, element: string | null, level: Finding["level"] }[]} findings
 * @property {{ t: number, file: string }[]} frames
 */
/**
 * @typedef {object} Change
 * @property {"new" | "missing" | "added" | "motion" | "picture" | "fixed"} kind
 * @property {"error" | "warn" | "info"} level   info does not fail a comparison
 * @property {string | null} element
 * @property {string} message
 * @property {string} fix
 * @property {[number, number]} at
 * @property {string} [rule]
 * @property {string} [property]
 * @property {string} [selector]
 */

const FILE = "baseline.json", KEY_FRAMES = 10, TIME = 2 * STEP + 1;
/** The smallest difference that counts, per channel. */
const TOL = /** @type {Record<string, number>} */ ({ x: 2, y: 2, width: 2, height: 2, rotate: 1, scale: 0.02, opacity: 0.05 });
const r2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;

/** One channel over time, relative to where the element rests, so that a longer text or another font does not count as motion.
 * @param {Capture} c @param {Motion} m @param {string} name @returns {(number | null)[]} */
export function series(c, m, name) {
  const t = c.data.tracks[m.track];
  if (!t) return [];
  if (name === "opacity") return t.opacity;
  if (name === "rotate") return t.angle ?? [];
  const raw = t.boxes.map((b) => (!b ? null : name === "x" ? b[0] + b[2] / 2 : name === "y" ? b[1] + b[3] / 2 : name === "height" ? b[3] : b[2]));
  const real = /** @type {number[]} */ (raw.filter((v) => v !== null)), rest = m.appears === "out" ? real[0] : real[real.length - 1];
  return raw.map((v) => (v === null ? null : name === "scale" ? v / (rest || 1) : name === "width" || name === "height" ? v : v - rest));
}

/** @param {(number | null)[]} s @returns {Path} */
function toPath(s) {
  let a = 0, b = s.length - 1;
  while (a < b && s[a + 1] === s[0]) a++;
  while (b > a && s[b - 1] === s[s.length - 1]) b--;
  return { from: a, v: s.slice(a, b + 1).map((v) => (v === null ? null : r2(v))) };
}
const at = (/** @type {Path} */ p, /** @type {number} */ i) => p.v[Math.min(p.v.length - 1, Math.max(0, i - p.from))] ?? null;

/** @param {Capture} c @param {string} browser @returns {Baseline} */
export function toBaseline(c, browser = "") {
  return {
    version: 1, action: c.action, viewport: c.viewport, platform: process.platform, browser, end: Math.round(c.analysis.end), area: cropBox(c),
    motions: c.analysis.motions.slice(0, 80).map((m) => ({
      element: m.element, driver: m.driver, easing: m.easing, start: m.start, end: m.end, loops: m.loops, appears: m.appears,
      channels: Object.fromEntries(m.channels.map((ch) => { const v = /** @type {number[]} */ (series(c, m, ch.name).filter((x) => x !== null)); return [ch.name, [r2(v[0] ?? ch.from), r2(v[v.length - 1] ?? ch.to)]]; })),
      paths: m.loops ? {} : Object.fromEntries(m.channels.map((ch) => [ch.name, toPath(series(c, m, ch.name))])),
    })),
    findings: c.analysis.findings.filter((f) => f.level !== "info").map((f) => ({ rule: f.rule, element: f.element, level: f.level })), frames: [],
  };
}

/** Writes baseline.json and its frames, and removes the frames of the one it replaces. @param {Capture} c @param {string} dir @param {Opener} opener @param {string} browser */
export async function saveBaseline(c, dir, opener, browser) {
  const out = resolve(dir), base = toBaseline(c, browser);
  // the last one too: a colour can still change after everything has stopped moving
  const shots = [...new Set([...pickFrames(c.shots, c.analysis.end || c.duration, KEY_FRAMES), ...c.shots.slice(-1)])], small = await shrink(opener, shots, c.viewport);
  mkdirSync(out, { recursive: true });
  for (const f of readdirSync(out)) if (/^frame-\d+\.jpg$/.test(f)) rmSync(join(out, f));
  base.frames = shots.map((s, i) => {
    const file = `frame-${String(Math.round(s.t)).padStart(4, "0")}.jpg`;
    writeFileSync(join(out, file), small[i]);
    return { t: r2(s.t), file };
  });
  // one line per list of numbers, so that a diff in git can be read
  writeFileSync(join(out, FILE), JSON.stringify(base, null, 2).replace(/\[[\s\d.,\-enul]*\]/g, (s) => s.replace(/\s+/g, " ").replace(/^\[ /, "[").replace(/ \]$/, "]")) + "\n");
  return join(out, FILE);
}

export const hasBaseline = (/** @type {string} */ dir) => existsSync(join(resolve(dir), FILE));

/** @param {string} dir @returns {{ base: Baseline, frames: import("./capture.js").Shot[] }} */
export function loadBaseline(dir) {
  const file = join(resolve(dir), FILE);
  if (!existsSync(file)) throw new UserError(`there is no baseline in ${dir}. Record one from a version you like: the same command with --save-baseline ${dir}, or updateBaseline: true in a Playwright test`);
  /** @type {Baseline} */
  let base;
  try { base = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new UserError(`${file} is not valid JSON: ${e instanceof Error ? e.message : e}`); }
  if (base.version !== 1 || !Array.isArray(base.motions) || !Array.isArray(base.frames)) throw new UserError(`${file} was not written by this version of framestrip; record it again with --save-baseline`);
  const frames = base.frames.flatMap((f) => (/^frame-\d+\.jpg$/.test(f.file) && existsSync(join(resolve(dir), f.file)) ? [{ t: f.t, jpeg: readFileSync(join(resolve(dir), f.file)) }] : []));
  return { base, frames };
}

const kindOf = (/** @type {string | null} */ s) => (s ?? "").replace(/ ".*"$/s, "");
/** Pairs by name, then by name without the text in it. @template {{ element: string | null }} A @template {{ element: string | null }} B @param {A[]} a @param {B[]} b @param {(x: A, y: B) => boolean} [ok] @returns {{ pairs: [A, B][], onlyA: A[], onlyB: B[] }} */
function pair(a, b, ok = () => true) {
  const left = [...b];
  /** @type {[A, B][]} */ const pairs = [];
  let rest = a;
  for (const key of [(/** @type {string | null} */ s) => s ?? "", kindOf]) rest = rest.filter((x) => {
    const i = left.findIndex((y) => key(x.element) === key(y.element) && ok(x, y));
    if (i >= 0) pairs.push([x, left.splice(i, 1)[0]]);
    return i < 0;
  });
  return { pairs, onlyA: rest, onlyB: left };
}

const unit = (/** @type {string} */ n, /** @type {number} */ v) => (n === "opacity" || n === "scale" ? `${r2(v)}` : `${Math.round(v)}${n === "rotate" ? "°" : " px"}`);
const travel = (/** @type {[number, number]} */ c) => c[1] - c[0];
/** Positions are relative to where the element rests, so for those only the distance means something. */
const span = (/** @type {string} */ n, /** @type {[number, number]} */ c) => (n === "x" || n === "y" ? unit(n, travel(c)) : `${r2(c[0])} → ${unit(n, c[1])}`);

const n0 = (/** @type {string} */ n) => (n === "x" || n === "y" ? "travels" : "goes");

/** What moves differently now. Numbers only, no browser. @param {Baseline} base @param {Capture} c @returns {Change[]} */
export function compare(base, c) {
  const now = toBaseline(c), times = c.data.times, found = c.analysis.findings.filter((f) => f.level !== "info");
  const selector = (/** @type {string} */ element) => { const m = c.analysis.motions.find((q) => q.element === element), s = m && c.data.tracks[m.track]?.selector; return s ? { selector: s } : {}; };
  const accept = "if this is what you want, record the baseline again";
  /** @type {Change[]} */
  const out = [];

  const f = pair(base.findings, found, (x, y) => x.rule === y.rule);
  for (const n of f.onlyB) out.push({ kind: "new", level: n.level, element: n.element, message: n.message, fix: n.fix, at: n.at ?? [0, now.end], rule: n.rule, ...(n.property ? { property: n.property } : {}), ...(n.selector ? { selector: n.selector } : {}) });
  for (const o of f.onlyA) out.push({ kind: "fixed", level: "info", element: o.element, message: `${o.rule} is gone`, fix: "record the baseline again to keep it that way", at: [0, now.end], rule: o.rule });

  const m = pair(base.motions, now.motions);
  /** @type {Change[]} */
  const moved = [];
  for (const o of m.onlyA) moved.push({ kind: "missing", level: "warn", element: o.element, message: `does not change any more; it did from ${o.start} to ${o.end} ms`, fix: `check that its animation still starts; ${accept}`, at: [o.start, o.end] });
  for (const n of m.onlyB) moved.push({ kind: "added", level: "warn", element: n.element, message: `changes from ${n.start} to ${n.end} ms, and did not before`, fix: accept, at: [n.start, n.end], ...selector(n.element) });
  for (const [o, n] of m.pairs) {
    /** @type {string[]} */
    const says = [];
    /** @type {string[]} */
    const props = [];
    /** @type {[number, number]} */
    let when = [Math.min(o.start, n.start), Math.max(o.end, n.end)];
    const scrolls = o.driver === "scroll" && n.driver === "scroll"; // in real time: only where it ends can be compared
    if (o.loops !== n.loops) says.push(n.loops ? "loops now" : "does not loop any more");
    else if ((o.driver === "instant") !== (n.driver === "instant")) says.push(n.driver === "instant" ? "changes in one frame, without the animation" : "is animated now");
    const late = Math.abs(o.start - n.start) > TIME, long = Math.abs(o.end - n.end) > TIME;
    if (!n.loops && !scrolls && late) says.push(`starts at ${n.start} ms, was ${o.start}`);
    if (!n.loops && !scrolls && long) says.push(`ends at ${n.end} ms, was ${o.end}`);
    // where a loop stands when the capture starts is chance, so its values say nothing
    for (const name of n.loops || o.loops ? [] : new Set([...Object.keys(o.channels), ...Object.keys(n.channels)])) {
      const a = o.channels[name], b = n.channels[name], tol = TOL[name] ?? 2;
      if (!b) { if (Math.abs(travel(a)) > tol) { says.push(`${name} does not change any more`); props.push(name); } continue; }
      if (!a) { if (Math.abs(travel(b)) > tol) { says.push(`${name} changes too: ${span(name, b)}`); props.push(name); } continue; }
      if (Math.abs(travel(a) - travel(b)) > Math.max(tol, 0.03 * Math.abs(travel(a)))) { says.push(`${name} ${n0(name)} ${span(name, b)}, was ${span(name, a)}`); props.push(name); continue; }
      if (scrolls || late || long || !o.paths[name] || !n.paths[name]) continue;
      const p = o.paths[name], q = n.paths[name], real = /** @type {number[]} */ (p.v.filter((v) => v !== null)), size = Math.max(...real) - Math.min(...real);
      const off = times.map((_, i) => { const x = at(p, i), y = at(q, i); return x === null || y === null ? (x === y ? 0 : size || 1) : Math.abs(x - y); });
      const limit = Math.max(2 * tol, 0.1 * size);
      // a sudden step that comes one frame sooner or later: off in that frame only, and each has the value of the other's neighbour
      const near = (/** @type {Path} */ a, /** @type {Path} */ b, /** @type {number} */ i) => [i - 1, i + 1].some((k) => { const x = at(a, i), y = at(b, k); return x === y || (x !== null && y !== null && Math.abs(x - y) <= limit); });
      const step = off.map((v, i) => v > limit && !(off[i - 1] > limit) && !(off[i + 1] > limit) && near(p, q, i) && near(q, p, i));
      step.forEach((s, i) => { if (s) off[i] = 0; });
      const worst = Math.max(...off), i = off.indexOf(worst);
      if (worst <= limit) continue;
      let k = i, l = i;
      while (k > 0 && off[k - 1] > limit) k--;
      while (l < off.length - 1 && off[l + 1] > limit) l++;
      says.push(`${name} takes another path: ${unit(name, worst)} off at ${Math.round(times[i])} ms`);
      props.push(name);
      when = [Math.round(times[Math.max(0, k - 1)]), Math.round(times[l])];
    }
    if (says.length) moved.push({ kind: "motion", level: "warn", element: n.element, message: says.join("; "), fix: `compare its ${n.easing ? "duration, easing and end values" : "script"} with the approved version; ${accept}`, at: when, ...(props.length ? { property: props.join(", ") } : {}), ...selector(n.element) });
  }
  // one entry per element: what a new finding says already covers how its motion differs, and what a layout animation pushes
  const covered = out.filter((x) => x.kind === "new" && x.element), pushes = out.some((x) => x.rule === "layout-property" && x.kind === "new");
  const layout = new Set(now.motions.filter((x) => x.driver === "layout").map((x) => x.element));
  for (let i = moved.length - 1; i >= 0; i--) {
    const x = moved[i], f = covered.find((y) => y.element === x.element);
    if (f && x.kind === "motion") f.message += `; compared with the approved version: ${x.message}`;
    if (f || (pushes && x.element && layout.has(x.element))) moved.splice(i, 1);
  }
  // a list that moves differently is one change
  /** @type {Map<string, Change & { n: number }>} */
  const groups = new Map();
  for (const x of moved) {
    const key = [x.kind, x.message, kindOf(x.element).replace(/:nth\(\d+\)$/, "")].join("|"), g = groups.get(key);
    if (g) g.n++; else groups.set(key, { ...x, n: 1 });
  }
  for (const { n, ...x } of groups.values()) out.push(n === 1 ? x : { ...x, element: `${kindOf(x.element).replace(/:nth\(\d+\)$/, "")} ×${n}` });
  const rank = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

/** The whole comparison: numbers first, and when they agree, the approved frames against the same moments now.
 * @param {string} dir @param {Capture} c @param {Opener} opener
 * @returns {Promise<{ base: Baseline, frames: import("./capture.js").Shot[], changes: Change[], notes: string[] }>} */
export async function checkBaseline(dir, c, opener) {
  const { base, frames } = loadBaseline(dir);
  if (base.action !== c.action || String(base.viewport) !== String(c.viewport)) throw new UserError(`the baseline in ${dir} is for "${base.action}" at ${base.viewport.join("x")}, not "${c.action}" at ${c.viewport.join("x")}`);
  const changes = compare(base, c);
  /** @type {string[]} */
  const notes = [];
  if (changes.some((x) => x.level !== "info") || !frames.length || !c.shots.length) return { base, frames, changes, notes };
  if (base.platform !== process.platform) {
    notes.push(`the baseline was recorded on ${base.platform}, where text is drawn differently, so only the motion was compared and not the pictures`);
    return { base, frames, changes, notes };
  }
  if (c.analysis.motions.some((m) => m.driver === "scroll")) {
    notes.push("the browser's own smooth scrolling runs in real time, so only where it ends was compared, not the pictures on the way");
    return { base, frames, changes, notes };
  }
  const near = (/** @type {number} */ t) => c.shots.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  const x = Math.min(base.area.x, cropBox(c).x), y = Math.min(base.area.y, cropBox(c).y), now = cropBox(c);
  const area = { x, y, w: Math.max(base.area.x + base.area.w, now.x + now.w) - x, h: Math.max(base.area.y + base.area.h, now.y + now.h) - y };
  const loops = c.analysis.motions.filter((m) => m.loops).flatMap((m) => (/^(body|html)$/.test(kindOf(m.element).split(/[.:]/)[0]) ? [/** @type {[number, number, number, number]} */ ([0, 0, ...c.viewport])] : c.data.tracks[m.track]?.boxes.filter((b) => !!b) ?? [])); // where a loop stands is chance, and the background of the body is painted everywhere
  const mine = await shrink(opener, frames.map((f) => near(f.t)), c.viewport); // saved the same way, or coloured text would differ
  const share = await compareFrames(opener, frames.map((f, i) => [f.jpeg, mine[i]]), area, loops, c.viewport);
  if (share.some((s) => s === null)) {
    notes.push("something that loops covers the picture, so only the motion was compared and not the pictures");
    return { base, frames, changes, notes };
  }
  if (c.action !== "page load" && Number(share[0]) > 0) notes.push("the page already looked different before the action, so only the motion was compared and not the pictures");
  else {
    const worst = Math.max(...share.map(Number)), i = share.indexOf(worst);
    if (worst > 0) changes.push({ kind: "picture", level: "warn", element: null, message: `everything moves as approved, but at ${Math.round(frames[i].t)} ms ${worst < 0.01 ? "under 1" : Math.round(worst * 100)}% of the picture is different`, fix: "look for a colour, a text or the order of layers; if this is what you want, record the baseline again", at: [Math.round(frames[Math.max(0, i - 1)].t), Math.round(frames[i].t)] });
  }
  return { base, frames, changes, notes };
}
