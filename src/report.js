// Capture + analysis → strip.png, report.json and the text a terminal or an agent reads.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { capture } from "./capture.js";
import { renderAnomaly } from "./anomaly.js";
import { checkBaseline, saveBaseline } from "./baseline.js";
import { launch } from "./browser.js";
import { problems, toMarkdown } from "./comment.js";
import { UserError } from "./errors.js";
import { renderStrip } from "./strip.js";
import { checkVideoName, writeVideo } from "./video.js";

/** @typedef {import("./capture.js").Capture} Capture */
/** @typedef {import("./capture.js").CaptureOptions} CaptureOptions */
/** @typedef {import("./analyze.js").Motion} Motion */
/** @typedef {import("./analyze.js").Finding} Finding */
/**
 * @typedef {object} Report
 * @property {string} url
 * @property {string} action
 * @property {[number, number]} viewport
 * @property {number | null} start   ms from the action to the first change
 * @property {number} end            ms from the action to the last change
 * @property {boolean} cut
 * @property {number} layoutShift
 * @property {Omit<Motion, "track">[]} motions
 * @property {Finding[]} findings
 * @property {import("./baseline.js").Change[]} [changes]   against the baseline, when there is one
 * @property {string[]} notes
 */

/** What to do with a finished capture.
 * @typedef {object} DeliverOptions
 * @property {string | null} [out]            write strip.png and report.json here
 * @property {number} [frames]
 * @property {boolean} [full]
 * @property {string} [saveBaseline]          a folder: this motion is the approved one from now on
 * @property {string} [compareBaseline]       a folder written by saveBaseline: report what moves differently
 * @property {boolean} [pr]                   also draw the frames around each problem, and write comment.md and anomaly.png
 */
/**
 * @typedef {object} Delivery
 * @property {Report} report
 * @property {Buffer} png
 * @property {Buffer | null} anomaly           the frames around each problem; null when there is none, or nobody asked
 * @property {string} text
 * @property {{ strip: string, report: string, anomaly?: string, comment?: string } | null} files
 */

/**
 * The whole thing: capture, analyse, draw. Writes strip.png and report.json when `out` is given.
 * @param {string} target  a URL or an .html file
 * @param {CaptureOptions & DeliverOptions & { checkReduced?: boolean, video?: string, slow?: number }} [o]  video: also write the frames as a clip; slow: 4 = four times slower
 * @returns {Promise<Delivery & { video: string | null }>}
 */
export async function framestrip(target, o = {}) {
  const { out, frames, full, saveBaseline, compareBaseline, pr, checkReduced, video, slow, ...opts } = o;
  if (video) checkVideoName(video);
  const browser = opts.browser ?? (await launch()).browser;
  try {
    const c = await capture(target, { ...opts, browser, everyFrame: !!video });
    if (checkReduced && !opts.reducedMotion) {
      const r = await capture(target, { ...opts, browser, reducedMotion: true, shots: false });
      const still = r.analysis.motions.filter(moves);
      if (still.length) c.analysis.findings.push({ rule: "reduced-motion", level: "warn", element: still[0].element, at: [Math.round(still[0].start), Math.round(still[0].end)], message: `still moves with prefers-reduced-motion: reduce${still.length > 1 ? ` (and ${still.length - 1} more)` : ""}`, fix: "drop the movement inside @media (prefers-reduced-motion: reduce); a fade is fine" });
    }
    const done = await deliver(c, browser, { out, frames, full, saveBaseline, compareBaseline, pr }, browser.version());
    const clip = video ? await writeVideo(c.shots.filter((s) => opts.duration || s.t <= c.analysis.end + 1000 / 60).map((s) => s.jpeg), video, { slow }) : null;
    return { ...done, video: clip };
  } finally {
    if (!opts.browser) await browser.close();
  }
}

/** Draws, compares and writes. @param {Capture} c @param {import("./capture.js").Opener} opener @param {DeliverOptions} o @param {string} [version]  of the browser @returns {Promise<Delivery>} */
export async function deliver(c, opener, o, version = "") {
  if (o.saveBaseline && o.compareBaseline && resolve(o.saveBaseline) === resolve(o.compareBaseline)) throw new UserError("compare with a baseline or replace it, not both at once");
  const checked = o.compareBaseline ? await checkBaseline(o.compareBaseline, c, opener) : null;
  const png = await renderStrip(c, opener, { frames: o.frames, full: o.full });
  const report = toReport(c);
  if (checked) { report.changes = checked.changes; report.notes = [...report.notes, ...checked.notes]; }
  const bad = problems(report);
  const anomaly = (o.pr || checked) && bad.length && c.shots.length ? await renderAnomaly(c, opener, bad, checked) : null;
  if (o.saveBaseline) await saveBaseline(c, o.saveBaseline, opener, version);
  /** @type {Delivery["files"]} */
  let files = null;
  if (o.out) {
    const dir = resolve(o.out);
    mkdirSync(dir, { recursive: true });
    files = { strip: join(dir, "strip.png"), report: join(dir, "report.json") };
    writeFileSync(files.strip, png);
    writeFileSync(files.report, JSON.stringify(report, null, 2) + "\n");
    for (const f of ["anomaly.png", "comment.md"]) rmSync(join(dir, f), { force: true }); // from the run before
    if (anomaly) writeFileSync(files.anomaly = join(dir, "anomaly.png"), anomaly);
    if (o.pr || checked) writeFileSync(files.comment = join(dir, "comment.md"), toMarkdown(report, { image: anomaly ? "anomaly.png" : undefined }));
  }
  return { report, png, anomaly, text: summary(report), files };
}

/** Animated movement (not a fade, a colour, or an instant change). @param {Motion} m */
export function moves(m) {
  // A loop has no end, and a slow one (or one on ::before) hardly shows in the captured time: what it animates tells.
  if (m.loops && m.properties.some((p) => MOVES.test(p))) return true;
  if (m.driver === "instant" || m.driver === "layout" || (m.driver !== "scroll" && m.end - m.start <= 50)) return false;
  // `via`: it went somewhere and came back, so from and to can be the same
  return m.channels.some((c) => c.name !== "opacity" && Math.max(Math.abs(c.to - c.from), c.via === null ? 0 : Math.abs(c.via - c.from)) > (c.name === "scale" ? 0.02 : 2));
}
const MOVES = /^(transform|translate|rotate|scale|offset-(distance|path)|top|right|bottom|left|inset.*|margin.*|width|height)$/;

/** @param {Capture} c @returns {Report} */
export function toReport(c) {
  const a = c.analysis;
  return {
    url: c.url, action: c.action, viewport: c.viewport, start: a.start, end: a.end, cut: c.cut, layoutShift: a.layoutShift,
    motions: a.motions.map(({ track, ...m }) => ({ ...m, channels: m.channels.map((ch) => ({ ...ch, from: r2(ch.from), to: r2(ch.to), overshoot: r2(ch.overshoot), via: ch.via === null ? null : r2(ch.via) })) })),
    findings: a.findings, notes: c.notes,
  };
}
const r2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;

/** "y -16 → 0 px, opacity 0 → 1, ease-out, css transition" @param {Omit<Motion, "track">} m */
export function describeMotion(m) {
  const parts = m.channels.map((c) => {
    if (m.loops) return c.name;
    const over = c.overshoot > 0.02 ? `, overshoots ${Math.round(c.overshoot * 100)}%` : "";
    const path = (/** @type {(v: number) => number} */ f) => [c.from, ...(c.via === null ? [] : [c.via]), c.to].map(f).join(" → ");
    if (c.name === "opacity" || c.name === "scale") return `${c.name} ${path(r2)}${over}`;
    if (c.name === "rotate") return `rotate ${path(Math.round)}°${over}`;
    if (c.name === "width" || c.name === "height") return `${c.name} ${path(Math.round)} px${over}`;
    const rest = m.appears === "out" ? c.from : c.to; // positions are relative to where it rests
    return `${c.name} ${path((v) => Math.round(v - rest) || 0)} px${over}`;
  });
  const quiet = [...new Set(m.properties.map((p) => p.replace(/^border-(top|right|bottom|left)-(color|width)$/, "border-$2").replace(/^(padding|margin)-.*/, "$1").replace(/^border-.*-radius$/, "border-radius")))]
    .filter((p) => !["transform", "opacity", "translate", "scale", "rotate", "mix-blend-mode"].includes(p));
  if (!parts.length && quiet.length) parts.push(quiet.join(", "));
  if (m.appears && !parts.length) parts.push(m.appears === "in" ? "appears" : "disappears");
  const how = { "css-transition": "css transition", "css-animation": "css animation", "web-animation": "web animation", script: "moved by script", layout: "pushed by layout", instant: "in one frame", scroll: "smooth scroll, in real time" }[m.driver];
  return [...parts, ...(m.easing ? [m.easing] : []), how].join(", ");
}

/** Elements of one kind doing the same thing at the same time become one line: "li.row ×12".
 * @template {Omit<Motion, "track">} M @param {M[]} motions @returns {M[]} */
export function groupMotions(motions) {
  /** @type {Map<string, { m: M, n: number }>} */
  const groups = new Map();
  for (const m of motions) {
    const kind = m.element.replace(/(:nth\(\d+\))?( ".*")?$/, ""), key = [kind, m.start, m.end, m.loops, describeMotion(m)].join("|");
    const g = groups.get(key);
    if (g) g.n++; else groups.set(key, { m, n: 1 });
  }
  return [...groups.values()].map(({ m, n }) => (n === 1 ? m : { ...m, element: `${m.element.replace(/(:nth\(\d+\))?( ".*")?$/, "")} ×${n}` }));
}

/** "5 elements pushed by layout: ul.list, footer" @param {Omit<Motion, "track">[]} pushed */
export function pushedLine(pushed) {
  const names = pushed.slice(0, 3).map((m) => m.element).join(", ");
  return `${pushed.length} element${pushed.length > 1 ? "s" : ""} pushed by layout: ${names}${pushed.length > 3 ? ", ..." : ""}`;
}

/** @param {Report} r */
export function summary(r) {
  const lines = [`${r.action} on ${r.url}`];
  lines.push(r.motions.length ? `${r.motions.length} element${r.motions.length > 1 ? "s" : ""} changed, ${Math.round(r.start ?? 0)} to ${Math.round(r.end)} ms` : "no element changed");
  if (r.motions.length) lines.push("");
  const pushed = r.motions.filter((m) => m.driver === "layout"), rest = groupMotions(r.motions.filter((m) => m.driver !== "layout"));
  const shown = rest.slice(0, 12), w = Math.min(34, Math.max(0, ...shown.map((m) => m.element.length)));
  for (const m of shown) lines.push(`  ${m.element.padEnd(w)}  ${(m.loops ? "loops" : `${m.start}-${m.end} ms`).padEnd(11)}  ${describeMotion(m)}`);
  if (rest.length > shown.length) lines.push(`  and ${rest.length - shown.length} more in the report`);
  if (pushed.length) lines.push(`  ${pushedLine(pushed)}`);
  if (r.findings.length) lines.push("");
  for (const f of r.findings) lines.push(`  ${f.level.padEnd(5)}  ${f.rule}${f.element ? `  ${f.element}` : ""}\n         ${f.message}\n         fix: ${f.fix}`);
  if (r.changes) {
    const real = r.changes.filter((c) => c.level !== "info");
    lines.push("", real.length ? `  ${real.length} change${real.length > 1 ? "s" : ""} from the baseline` : "  moves like the baseline");
    for (const c of r.changes) lines.push(`  ${c.kind.padEnd(7)}  ${c.kind === "new" ? `${c.rule}  ` : ""}${c.element ?? "the picture"}  ${c.at[0]}-${c.at[1]} ms\n           ${c.message}`);
  }
  if (r.notes.length) lines.push("", ...r.notes.map((n) => `  note: ${n}`));
  return lines.join("\n");
}

/** The same facts for an agent's loop, as few characters as they take: one line for the capture, and per finding where, when,
 * which property to suspect and what to check. @param {Report} r */
export function compact(r) {
  const n = (/** @type {string} */ l) => r.findings.filter((f) => f.level === l).length, still = !r.motions.length;
  const lines = [`${r.action}: ${still ? "nothing moved" : `${r.motions.length} moved, ${Math.round(r.start ?? 0)}-${Math.round(r.end)}ms`}; ${n("error")} error, ${n("warn")} warn`];
  for (const f of r.findings.slice(0, 8)) {
    const at = f.at ?? [0, Math.round(r.end)];
    lines.push(`${f.level[0].toUpperCase()} ${f.rule} ${f.selector ?? f.element ?? "page"} @${at[0]}-${at[1]}ms${f.property ? ` [${f.property}]` : ""}: ${f.message}. Check: ${f.fix}`);
  }
  if (r.findings.length > 8) lines.push(`and ${r.findings.length - 8} more; fix these first`);
  // what else moved, briefly: enough to see that the right thing was captured
  const told = new Set(r.findings.map((f) => f.element));
  const shown = groupMotions(r.motions.filter((m) => m.driver !== "layout" && !told.has(m.element))).slice(0, r.findings.length ? 3 : 6);
  if (shown.length) lines.push(`Moves: ${shown.map((m) => `${m.element} ${m.loops ? "loops" : `${m.start}-${m.end}ms`} ${describeMotion({ ...m, easing: null })}`).join("; ")}`);
  for (const note of r.notes.slice(0, 3)) lines.push(`Note: ${note}`);
  return lines.join("\n");
}
