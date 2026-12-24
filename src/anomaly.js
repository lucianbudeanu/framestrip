// The picture for a pull request: for each problem, the frames around it, marked, with the approved ones underneath.
import { STEP } from "./capture.js";
import { series } from "./baseline.js";
import { cropBox } from "./strip.js";

/** @typedef {import("./capture.js").Capture} Capture */
/** @typedef {import("./capture.js").Shot} Shot */
/** @typedef {import("./strip.js").Box} Box */
/** @typedef {{ rule: string, level: "error" | "warn" | "info", element: string | null, message: string, at: [number, number] }} Problem */
/** @typedef {{ base: import("./baseline.js").Baseline, frames: Shot[] }} Approved */

const WIDTH = 1200, PAD = 24, GAP = 10, COLS = 6;
const esc = (/** @type {string} */ s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Up to `n` frames that show the window [from, to] with what comes right before and after. @param {Shot[]} shots @param {[number, number]} at @param {number} [n] @returns {Shot[]} */
export function framesAround(shots, [from, to], n = COLS) {
  const near = shots.filter((s) => s.t >= from - 2.1 * STEP && s.t <= to + 2.1 * STEP);
  const pool = near.length >= Math.min(3, shots.length) ? near : [...shots].sort((a, b) => Math.abs(a.t - from) - Math.abs(b.t - from)).slice(0, 3).sort((a, b) => a.t - b.t);
  if (pool.length <= n) return pool;
  return Array.from({ length: n }, (_, i) => pool[Math.round((i * (pool.length - 1)) / (n - 1))]);
}

/** @param {Capture} c @param {import("./capture.js").Opener} opener @param {Problem[]} problems @param {Approved | null} [approved] @returns {Promise<Buffer>} PNG */
export async function renderAnomaly(c, opener, problems, approved = null) {
  const page = await opener.newPage();
  try {
    await page.setViewportSize({ width: WIDTH, height: 800 });
    await page.setContent(anomalyHtml(c, problems.slice(0, 3), approved), { waitUntil: "load" });
    return await page.locator("body").screenshot({ type: "png" });
  } finally {
    await page.close();
  }
}

/** @param {Capture} c @param {Problem[]} problems @param {Approved | null} approved */
export function anomalyHtml(c, problems, approved) {
  const [vw, vh] = c.viewport;
  /** @param {Shot} s @param {Box} crop @param {{ mark?: string, box?: [number, number, number, number] | null, small?: boolean }} o */
  const cell = (s, crop, { mark = "", box = null, small = false }) => {
    const w = (WIDTH - 2 * PAD - GAP * (COLS - 1)) / COLS, k = w / crop.w;
    const at = box && `<i class="box" style="left:${(box[0] - crop.x) * k - 3}px;top:${(box[1] - crop.y) * k - 3}px;width:${box[2] * k + 6}px;height:${box[3] * k + 6}px"></i>`;
    return `<figure class="${mark}" style="width:${w}px"><figcaption>${Math.round(s.t)} ms</figcaption><div class="f" style="height:${crop.h * k}px"><img src="data:image/jpeg;base64,${s.jpeg.toString("base64")}" style="width:${vw * k}px;left:${-crop.x * k}px;top:${-crop.y * k}px">${small ? "" : at ?? ""}</div></figure>`;
  };
  const section = (/** @type {Problem} */ p) => {
    const m = c.analysis.motions.find((q) => q.element === p.element), track = m ? c.data.tracks[m.track] : undefined;
    const index = (/** @type {number} */ t) => c.data.times.findIndex((x) => Math.abs(x - t) < 1);
    const frames = framesAround(c.shots, p.at), bad = (/** @type {Shot} */ s) => s.t > p.at[0] + 1 && s.t <= p.at[1] + 1;
    const crop = tight(frames.map((s) => track?.boxes[index(s.t)] ?? null), c);
    const old = approved ? [...new Set(frames.map((s) => approved.frames.reduce((a, b) => (Math.abs(b.t - s.t) < Math.abs(a.t - s.t) ? b : a), approved.frames[0])))].filter((s) => !!s) : [];
    return `<section><h2><b class="${p.level}">${esc(p.rule)}</b>${p.element ? `<code>${esc(p.element)}</code>` : ""}<span>${p.at[0]} to ${p.at[1]} ms</span></h2><p>${esc(p.message)}</p>
      ${old.length ? "<h3>now</h3>" : ""}<div class="row">${frames.map((s) => cell(s, crop, { mark: bad(s) ? `bad ${p.level}` : "", box: track?.boxes[index(s.t)] })).join("")}</div>
      ${old.length ? `<h3>approved</h3><div class="row">${old.map((s) => cell(s, crop, { small: true })).join("")}</div>` : ""}${m ? chart(c, m, p, approved) : ""}</section>`;
  };
  return `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0}
  body{width:${WIDTH}px;padding:${PAD}px;background:#fff;color:#16181d;font:16px/1.4 system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
  section+section{margin-top:26px;padding-top:22px;border-top:1px solid #d9dce3}
  h2{display:flex;align-items:center;gap:12px;font-size:17px;font-weight:400}h2 span{margin-left:auto;color:#4a505c;font-variant-numeric:tabular-nums}
  h2 b{padding:3px 10px;border-radius:4px;color:#fff;background:#a15c00}h2 b.error{background:#c51f1f}code{font:600 16px ui-monospace,Consolas,Menlo,monospace}
  p{margin:6px 0 10px;color:#33383f}h3{margin:12px 0 4px;font-size:15px;font-weight:600;color:#4a505c}
  .row{display:flex;gap:${GAP}px}figcaption{font-size:15px;font-variant-numeric:tabular-nums;margin-bottom:3px;color:#4a505c}
  .f{position:relative;overflow:hidden;border-radius:3px;outline:1px solid #c9cdd6;background:#eceef2}.f img{position:absolute;max-width:none}
  .bad figcaption{font-weight:700;color:#a15c00}.bad .f{outline:3px solid #a15c00}.bad.error figcaption{color:#c51f1f}.bad.error .f{outline-color:#c51f1f}
  .box{position:absolute;border:2px dashed #2457f5;border-radius:3px}
  svg{display:block;margin-top:12px}text{font:14px system-ui,"Segoe UI",sans-serif;fill:#4a505c}</style><body>${problems.map(section).join("")}</body>`;
}

/** The element in all its places, with some room, in a readable shape. @param {([number, number, number, number] | null)[]} boxes @param {Capture} c @returns {Box} */
function tight(boxes, c) {
  const [vw, vh] = c.viewport, real = /** @type {[number, number, number, number][]} */ (boxes.filter((b) => b && b[0] < vw && b[1] < vh && b[0] + b[2] > 0 && b[1] + b[3] > 0));
  if (!real.length) return cropBox(c);
  const x0 = Math.max(0, Math.min(...real.map((b) => b[0])) - 24), y0 = Math.max(0, Math.min(...real.map((b) => b[1])) - 24);
  const x1 = Math.min(vw, Math.max(...real.map((b) => b[0] + b[2])) + 24), y1 = Math.min(vh, Math.max(...real.map((b) => b[1] + b[3])) + 24);
  const w = Math.min(vw, Math.max(x1 - x0, 240, (y1 - y0) * 0.8)), h = Math.min(vh, Math.max(y1 - y0, w * 0.5));
  return { x: Math.max(0, Math.min(vw - w, (x0 + x1 - w) / 2)), y: Math.max(0, Math.min(vh - h, (y0 + y1 - h) / 2)), w, h };
}

/** The channel that changes most, over time: approved dashed, now solid. @param {Capture} c @param {import("./analyze.js").Motion} m @param {Problem} p @param {Approved | null} approved */
function chart(c, m, p, approved) {
  const old = approved?.base.motions.find((q) => q.element === m.element);
  const big = (/** @type {import("./analyze.js").Channel} */ ch) => Math.max(Math.abs(ch.to - ch.from), ch.via === null ? 0 : Math.abs(ch.via - ch.from)) * (ch.name === "opacity" || ch.name === "scale" ? 100 : 1);
  const name = [...m.channels].sort((a, b) => big(b) - big(a))[0]?.name;
  if (!name || m.loops) return "";
  const now = series(c, m, name), path = old?.paths[name], times = c.data.times;
  const then = path ? now.map((_, i) => path.v[Math.min(path.v.length - 1, Math.max(0, i - path.from))] ?? null) : [];
  const all = /** @type {number[]} */ ([...now, ...then].filter((v) => v !== null)), lo = Math.min(...all), size = Math.max(...all) - lo || 1;
  const W = WIDTH - 2 * PAD, H = 90, L = 120, end = Math.max(c.analysis.end, approved?.base.end ?? 0, p.at[1], 1);
  const X = (/** @type {number} */ t) => L + (Math.min(end, t) / end) * (W - L - 4);
  const line = (/** @type {(number | null)[]} */ v) => { let d = "", pen = false; v.forEach((y, i) => { if (y === null || times[i] > end + 1) { pen = false; return; } d += `${pen ? "L" : "M"}${X(times[i]).toFixed(1)} ${(5 + (H - 10) * (name === "y" || name === "x" ? (y - lo) / size : 1 - (y - lo) / size)).toFixed(1)}`; pen = true; }); return d; };
  return `<svg width="${W}" height="${H + 20}"><rect x="${X(p.at[0])}" width="${Math.max(3, X(p.at[1]) - X(p.at[0]))}" height="${H}" fill="${p.level === "error" ? "#c51f1f" : "#a15c00"}" fill-opacity=".14"/>
    <text x="0" y="20">${name}, now</text><path d="M0 28H60" stroke="#2457f5" stroke-width="3"/>${path ? `<text x="0" y="56">approved</text><path d="M0 64H60" stroke="#6a717e" stroke-width="2.5" stroke-dasharray="6 5"/><path d="${line(then)}" fill="none" stroke="#6a717e" stroke-width="2.5" stroke-dasharray="6 5"/>` : ""}
    <path d="${line(now)}" fill="none" stroke="#2457f5" stroke-width="3" stroke-linejoin="round"/><text x="${L}" y="${H + 15}">0 ms</text><text x="${W}" y="${H + 15}" text-anchor="end">${Math.round(end)} ms</text></svg>`;
}
