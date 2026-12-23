// Capture + analysis → strip.png, report.json and the text a terminal or an agent reads.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { capture } from "./capture.js";
import { launch } from "./browser.js";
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
 * @property {string[]} notes
 */

/**
 * The whole thing: capture, analyse, draw. Writes strip.png and report.json when `out` is given.
 * @param {string} target  a URL or an .html file
 * @param {CaptureOptions & { out?: string | null, frames?: number, full?: boolean, checkReduced?: boolean, video?: string, slow?: number }} [o]  video: also write the frames as a clip; slow: 4 = four times slower
 * @returns {Promise<{ report: Report, png: Buffer, text: string, files: { strip: string, report: string } | null, video: string | null }>}
 */
export async function framestrip(target, o = {}) {
  const { out = null, frames, full, checkReduced, video, slow, ...opts } = o;
  if (video) checkVideoName(video);
  const browser = opts.browser ?? (await launch()).browser;
  try {
    const c = await capture(target, { ...opts, browser, everyFrame: !!video });
    if (checkReduced && !opts.reducedMotion) {
      const r = await capture(target, { ...opts, browser, reducedMotion: true, shots: false });
      const still = r.analysis.motions.filter(moves);
      if (still.length) c.analysis.findings.push({ rule: "reduced-motion", level: "warn", element: still[0].element, message: `still moves with prefers-reduced-motion: reduce${still.length > 1 ? ` (and ${still.length - 1} more)` : ""}`, fix: "drop the movement inside @media (prefers-reduced-motion: reduce); a fade is fine" });
    }
    const png = await renderStrip(c, browser, { frames, full });
    const report = toReport(c);
    let files = null;
    if (out) {
      const dir = resolve(out);
      mkdirSync(dir, { recursive: true });
      files = { strip: join(dir, "strip.png"), report: join(dir, "report.json") };
      writeFileSync(files.strip, png);
      writeFileSync(files.report, JSON.stringify(report, null, 2) + "\n");
    }
    const clip = video ? await writeVideo(c.shots.filter((s) => opts.duration || s.t <= c.analysis.end + 1000 / 60).map((s) => s.jpeg), video, { slow }) : null;
    return { report, png, text: summary(report), files, video: clip };
  } finally {
    if (!opts.browser) await browser.close();
  }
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
  if (r.notes.length) lines.push("", ...r.notes.map((n) => `  note: ${n}`));
  return lines.join("\n");
}
