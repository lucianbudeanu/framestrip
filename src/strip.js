// The image: frames on a grid, then one row per moving element on a shared time axis.
// It is laid out as HTML and photographed by the same browser, so there is no image library.
import { unwrap } from "./analyze.js";
import { describeMotion, groupMotions, pushedLine } from "./report.js";

/** @typedef {import("./capture.js").Capture} Capture */
/** @typedef {import("./capture.js").Shot} Shot */
/** @typedef {import("./analyze.js").Analysis} Analysis */
/** @typedef {{ x: number, y: number, w: number, h: number }} Box */

const WIDTH = 1568; // the longest edge vision models read without scaling the image down
const PAD = 28;

/** Evenly spaced frames from "before" to the end of the motion. @param {Shot[]} shots @param {number} end @param {number} n @returns {Shot[]} */
export function pickFrames(shots, end, n) {
  if (shots.length <= n) return shots;
  const past = shots.findIndex((s) => s.t >= end - 0.5);
  const usable = past < 0 ? shots : shots.slice(0, past + 1);
  if (usable.length <= n) return shots.slice(0, n);
  const last = usable[usable.length - 1].t;
  /** @type {Set<Shot>} */
  const out = new Set();
  for (let i = 0; i < n; i++) {
    const t = (last * i) / (n - 1);
    out.add(usable.filter((s) => !out.has(s)).reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)));
  }
  return [...out].sort((a, b) => a.t - b.t);
}

/** The part of the viewport where something happens, with room around it. @param {Capture} c @returns {Box} */
export function cropBox(c) {
  const [vw, vh] = c.viewport, full = { x: 0, y: 0, w: vw, h: vh };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const m of c.analysis.motions) for (const b of c.data.tracks[m.track]?.boxes ?? []) {
    if (!b) continue;
    const l = Math.max(0, b[0]), t = Math.max(0, b[1]), r = Math.min(vw, b[0] + b[2]), d = Math.min(vh, b[1] + b[3]);
    if (r <= l || d <= t) continue;
    x0 = Math.min(x0, l); y0 = Math.min(y0, t); x1 = Math.max(x1, r); y1 = Math.max(y1, d);
  }
  if (x1 < x0) return full;
  const grow = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ min, /** @type {number} */ max) => {
    const size = Math.min(max, Math.max(min, b - a + 72)), mid = (a + b) / 2;
    const from = Math.max(0, Math.min(max - size, mid - size / 2));
    return [Math.round(from), Math.round(size)];
  };
  const [x, w] = grow(x0, x1, 320, vw), [y, h] = grow(y0, y1, 200, vh);
  return w * h > vw * vh * 0.7 ? full : { x, y, w, h };
}

const esc = (/** @type {string} */ s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * @param {Capture} c
 * @param {import("playwright-core").Browser} browser
 * @param {{ frames?: number, full?: boolean }} [o]
 * @returns {Promise<Buffer>} PNG
 */
export async function renderStrip(c, browser, o = {}) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, deviceScaleFactor: 1 });
  try {
    await page.setContent(stripHtml(c, o), { waitUntil: "load" });
    return await page.locator("body").screenshot({ type: "png" });
  } finally {
    await page.close();
  }
}

/** @param {Capture} c @param {{ frames?: number, full?: boolean }} [o] */
export function stripHtml(c, o = {}) {
  const [vw, vh] = c.viewport, a = c.analysis;
  const end = a.end || c.duration;
  const frames = pickFrames(c.shots, end, o.frames ?? 8);
  const crop = o.full ? { x: 0, y: 0, w: vw, h: vh } : cropBox(c);
  const ratio = crop.w / crop.h;
  const cols = Math.min(frames.length, ratio > 2.4 ? 2 : ratio > 0.7 ? 4 : 8), gap = 14;
  const cw = (WIDTH - 2 * PAD - gap * (cols - 1)) / cols, k = cw / crop.w;
  const cell = (/** @type {Shot} */ s, /** @type {number} */ i) => `<figure><figcaption>${i ? `${Math.round(s.t)} <i>ms</i>` : `0 <i>ms, before</i>`}</figcaption>
    <div class="f" style="height:${(crop.h * k).toFixed(1)}px"><img src="data:image/jpeg;base64,${s.jpeg.toString("base64")}" style="width:${(vw * k).toFixed(1)}px;left:${(-crop.x * k).toFixed(1)}px;top:${(-crop.y * k).toFixed(1)}px"></div></figure>`;

  const pushed = a.motions.filter((m) => m.driver === "layout"), rest = groupMotions(a.motions.filter((m) => m.driver !== "layout"));
  const shown = rest.slice(0, 8), more = rest.length - shown.length;
  const span = Math.max(end, 1), W = 620, H = 40;
  const X = (/** @type {number} */ t) => (Math.min(span, Math.max(0, t)) / span) * W;
  const bad = new Set(a.findings.filter((f) => f.level !== "info").map((f) => f.element));
  const row = (/** @type {import("./analyze.js").Motion} */ m) => {
    const x0 = X(m.start), x1 = m.loops ? W : Math.max(x0 + 3, X(m.end));
    return `<div class="r${bad.has(m.element) ? " bad" : ""}"><div class="n"><b>${esc(m.element)}</b><span>${esc(describeMotion(m))}</span></div>
      <svg width="${W}" height="${H}">${frames.map((s) => `<line class="g" x1="${X(s.t)}" x2="${X(s.t)}" y1="0" y2="${H}"/>`).join("")}
      <rect class="b" x="${x0}" y="0" width="${x1 - x0}" height="${H}"/>${curve(c, m, X, H)}</svg>
      <div class="t">${m.loops ? "loops" : `${m.start} to ${m.end} ms`}</div></div>`;
  };
  return `<!doctype html><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0}
  body{width:${WIDTH}px;padding:${PAD}px;background:#fff;color:#16181d;font:17px/1.35 system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
  header{display:flex;align-items:baseline;gap:16px;margin-bottom:18px}
  header b{font-size:24px;font-weight:650}
  header span{color:#5b616e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  header em{margin-left:auto;font-style:normal;white-space:nowrap}
  .s{display:grid;grid-template-columns:repeat(${cols},1fr);gap:${gap}px}
  figcaption{font-size:18px;font-weight:650;margin-bottom:5px;font-variant-numeric:tabular-nums}
  figcaption i{font-style:normal;font-weight:400;color:#5b616e}
  .f{position:relative;overflow:hidden;border:1px solid #c9cdd6;border-radius:4px;background:#eceef2}
  .f img{position:absolute;max-width:none}
  .m{margin-top:24px;border-top:1px solid #d9dce3}
  .r{display:flex;align-items:center;gap:20px;padding:8px 0;border-bottom:1px solid #e8eaef}
  .n{flex:1;min-width:0}.n b{display:block;font:600 17px/1.3 ui-monospace,Consolas,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .n span{color:#4a505c;font-size:16px}
  .t{width:130px;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  svg{flex:none;overflow:visible}.g{stroke:#e1e4ea}.b{fill:#2457f514}.c{fill:none;stroke:#2457f5;stroke-width:2.5;stroke-linejoin:round}
  .bad .b{fill:#d4232314}.bad .c{stroke:#d42323}
  .also{margin-top:10px;color:#5b616e}
  .w{margin-top:18px;display:grid;gap:9px}
  .w p{padding-left:92px;position:relative}
  .w i{position:absolute;left:0;font-style:normal;font-weight:650}.w .error i{color:#d42323}.w .warn i{color:#a15c00}.w .info i{color:#5b616e}
  .w code{font:600 16px ui-monospace,Consolas,Menlo,monospace}.w u{text-decoration:none;color:#4a505c}
  </style><body>
  <header><b>${esc(c.action)}</b><span>${esc(shortUrl(c.url))}</span><em>${a.end ? `${Math.round(a.end)} ms` : "no motion"}, ${a.motions.length} element${a.motions.length === 1 ? "" : "s"}</em></header>
  <div class="s">${frames.map(cell).join("")}</div>
  ${shown.length ? `<div class="m">${shown.map(row).join("")}</div>` : ""}${more > 0 || pushed.length ? `<p class="also">${esc([more > 0 ? `${more} more in the report` : "", pushed.length ? pushedLine(pushed) : ""].filter(Boolean).join(". "))}</p>` : ""}
  ${a.findings.length ? `<div class="w">${a.findings.slice(0, 6).map((f) => `<p class="${f.level}"><i>${f.level}</i>${f.element ? `<code>${esc(f.element)}</code> ` : ""}${esc(f.message)}. <u>${esc(f.fix)}.</u></p>`).join("")}</div>` : ""}
  </body>`;
}

/** Progress of the channel that changes most, measured, drawn from the bottom (start) to the top (end). @param {Capture} c @param {import("./analyze.js").Motion} m @param {(t: number) => number} X @param {number} H */
function curve(c, m, X, H) {
  const t = c.data.tracks[m.track], times = c.data.times;
  if (!t || m.loops || !m.channels.length) return "";
  const read = { x: 0, y: 1, rotate: 2, scale: 2, width: 2, height: 3 };
  const angle = unwrap(t.angle ?? []);
  const main = [...m.channels].sort((a, b) => weight(b) - weight(a))[0];
  const v = t.boxes.map((b, i) => (main.name === "opacity" ? t.opacity[i] : main.name === "rotate" ? angle[i] : b ? b[read[main.name]] + (main.name === "x" ? b[2] / 2 : main.name === "y" ? b[3] / 2 : 0) : null));
  const real = /** @type {number[]} */ (v.filter((x) => x !== null)), first = real[0], last = real[real.length - 1];
  const lo = Math.min(...real), hi = Math.max(...real), size = hi - lo || 1, up = last >= first;
  let d = "", pen = false;
  v.forEach((y, i) => {
    if (y === null) { pen = false; return; }
    const p = (y - lo) / size;
    d += `${pen ? "L" : "M"}${X(times[i]).toFixed(1)} ${(3 + (H - 6) * (up ? 1 - p : p)).toFixed(1)}`;
    pen = true;
  });
  return `<path class="c" d="${d}"/>`;
}
/** @param {import("./analyze.js").Channel} c */
const weight = (c) => (c.name === "opacity" ? 20 * Math.abs(c.to - c.from) : c.name === "scale" ? 200 * Math.abs(c.to - c.from) : Math.abs(c.to - c.from) * (1 + c.overshoot));

/** @param {string} u */
const shortUrl = (u) => (u.startsWith("file:") ? decodeURIComponent(u.split("/").pop() ?? u) : u.replace(/^https?:\/\//, "").replace(/\/$/, ""));
