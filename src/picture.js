/** @typedef {import("playwright-core").Browser} Browser */
/** @typedef {import("./capture.js").Shot} Shot */
/** @typedef {import("./probe.js").ProbeData} ProbeData */
/** @typedef {import("./probe.js").Track} Track */
/** @typedef {[number, number, number, number]} Box */

/** Geometry is not what people see: a layer can go while the one below shows the same picture, a page can be laid out again
 * behind a curtain. Marks (`still`) the sudden changes that left the picture as it was, where the element was and where it went.
 * Only an exact pair of frames, right before and right after, can prove that.
 * @param {Browser} browser @param {Shot[]} shots @param {ProbeData} data @param {[number, number]} viewport
 * @param {Set<string | null>} [first]  the elements to check before the others, because there is a limit @returns {Promise<boolean>}  true when something was marked */
export async function markStill(browser, shots, data, viewport, first = new Set()) {
  const at = new Map(shots.map((s) => [data.times.findIndex((t) => Math.abs(t - s.t) < 1), s.jpeg]));
  /** @type {{ i: number, boxes: Box[], mark: () => void }[]} */
  const checks = [];
  const boxes = (/** @type {Track} */ t, /** @type {number} */ i) => /** @type {Box[]} */ ([t.boxes[i - 1], t.boxes[i], ...(t.reach?.[i] ?? [])].filter(Boolean));
  const ask = (/** @type {number} */ i, /** @type {Box[]} */ b, /** @type {() => void} */ mark) => { if (at.has(i - 1) && at.has(i) && checks.length < 400) checks.push({ i, boxes: b, mark }); };
  for (const t of [...data.tracks].sort((a, b) => Number(first.has(b.label)) - Number(first.has(a.label)))) for (let i = 1; i < t.boxes.length; i++) {
    const a = t.boxes[i - 1], b = t.boxes[i], fade = Math.abs((b ? t.opacity[i] ?? 1 : 0) - (a ? t.opacity[i - 1] ?? 1 : 0));
    if (fade > 0.3 || (a && b && Math.hypot(b[0] + b[2] / 2 - a[0] - a[2] / 2, b[1] + b[3] / 2 - a[1] - a[3] / 2) >= 12)) ask(i, boxes(t, i), () => (t.still ??= []).push(i));
  }
  for (const s of data.shift.entries ?? []) {
    const moved = s.tracks.map((id) => data.tracks[id]);
    let i = s.sample; // reported up to a frame or two after the change
    while (i > 0 && !moved.some((t) => String(t.boxes[i]) !== String(t.boxes[i - 1]))) i--;
    if (moved.length && moved.length === s.sources.length) ask(i, moved.flatMap((t) => boxes(t, i)), () => (s.still = true));
  }
  if (!checks.length) return false;
  const page = await browser.newPage({ viewport: { width: viewport[0], height: viewport[1] } });
  try {
    let any = false;
    for (const i of new Set(checks.map((c) => c.i))) {
      const mine = checks.filter((c) => c.i === i);
      const same = await page.evaluate(async ({ pair, boxes, w, h }) => {
        const [a, b] = await Promise.all(pair.map(async (src) => {
          const img = new Image(), c = new OffscreenCanvas(w, h).getContext("2d");
          img.src = `data:image/jpeg;base64,${src}`;
          await img.decode();
          c?.drawImage(img, 0, 0, w, h);
          return /** @type {ImageData} */ (c?.getImageData(0, 0, w, h)).data;
        }));
        return boxes.map((list) => {
          let changed = 0, tinted = 0; // a handful of pixels is JPEG noise
          // a pale panel on white differs by a few levels only, but over a whole area
          for (const [x, y, bw, bh] of list) for (let r = Math.max(0, Math.floor(y)); r + 8 <= Math.min(h, y + bh); r += 8) for (let q = Math.max(0, Math.floor(x)); q + 8 <= Math.min(w, x + bw); q += 8) {
            const sum = [0, 0, 0];
            for (let k = 0; k < 64; k++) { const p = ((r + (k >> 3)) * w + q + (k & 7)) * 4; for (let n = 0; n < 3; n++) sum[n] += a[p + n] - b[p + n]; }
            if (sum.some((v) => Math.abs(v) > 64 * 2.5) && ++tinted > 6) return false;
          }
          for (const [x, y, bw, bh] of list) for (let r = Math.max(0, Math.floor(y)); r < Math.min(h, y + bh); r++) for (let q = Math.max(0, Math.floor(x)); q < Math.min(w, x + bw); q++) {
            const p = (r * w + q) * 4;
            if (Math.abs(a[p] - b[p]) > 12 || Math.abs(a[p + 1] - b[p + 1]) > 12 || Math.abs(a[p + 2] - b[p + 2]) > 12) if (++changed > 8) return false;
          }
          return true;
        });
      }, { pair: [i - 1, i].map((k) => /** @type {Buffer} */ (at.get(k)).toString("base64")), boxes: mine.map((c) => c.boxes), w: viewport[0], h: viewport[1] });
      same.forEach((s, k) => { if (s) { mine[k].mark(); any = true; } });
    }
    return any;
  } finally {
    await page.close();
  }
}

/** When the picture first changed. `settles`: something else on the page was still, so that change was the answer to the action.
 * @param {Shot[]} shots @returns {{ t: number, settles: boolean } | null} */
export function firstPaint(shots) {
  const at = shots.findIndex((s) => !s.jpeg.equals(shots[0].jpeg));
  return at > 0 ? { t: shots[at].t, settles: shots.some((s, k) => k > at && s.jpeg.equals(shots[k - 1].jpeg)) } : null;
}
