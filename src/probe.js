// The probe. Serialised into the page after the clock: reads where every element is after each
// step, keeps the ones that changed, and hands back plain data for analyze.js.

/**
 * One element that changed. Arrays have one entry per sample; `null` = not rendered then.
 * @typedef {object} Track
 * @property {number} id
 * @property {string} label
 * @property {number | null} parent     the nearest ancestor that also changed
 * @property {([number, number, number, number] | null)[]} boxes   x, y, w, h in viewport px
 * @property {(number | null)[]} opacity
 * @property {number[]} [swapped]       samples in which its own text or children were replaced
 * @property {(number | null)[]} [angle]   degrees, for elements whose transform is animated by the browser
 */
/** @typedef {Omit<import("./clock.js").AnimationRecord, "el" | "end"> & { track: number | null, label: string, end: number | null }} Anim */
/** @typedef {{ times: number[], tracks: Track[], animations: Anim[], shift: { score: number, sources: string[] }, truncated: boolean, scrollDriven: number }} ProbeData */

export function installProbe() {
  const w = /** @type {any} */ (window);
  const clock = w.__framestrip;
  const MAX = 4000;
  const SKIP = new Set(["SCRIPT", "STYLE", "LINK", "META", "TITLE", "HEAD", "NOSCRIPT", "TEMPLATE", "BR", "SOURCE", "TRACK"]);

  /** @param {Element} el */
  const label = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id) return `#${el.id}`;
    const test = el.getAttribute("data-testid");
    if (test) return `[data-testid="${test}"]`;
    const cls = [...el.classList].filter((c) => /^[a-zA-Z][\w-]*$/.test(c)).slice(0, 2).map((c) => `.${c}`).join("");
    const text = (/** @type {HTMLElement} */ (el).innerText || "").trim().replace(/\s+/g, " ");
    const same = el.parentElement ? [...el.parentElement.children].filter((c) => c.tagName === el.tagName && c.className === el.className) : [];
    const nth = same.length > 1 ? `:nth(${same.indexOf(el) + 1})` : "";
    return `${tag}${cls}${nth}${text && text.length <= 24 ? ` "${text}"` : ""}`;
  };

  /** @typedef {{ el: Element, boxes: Track["boxes"], opacity: (number | null)[], angle: (number | null)[], swapped: number[], changed: boolean }} Raw */
  /** @type {Map<Element, Raw>} */
  const raws = new Map();
  /** @type {number[]} */
  const times = [];
  let truncated = false;
  /** @type {any[]} */
  let shifts = [];
  /** @type {PerformanceObserver | null} */
  let po = null;
  /** @type {Set<Node | null>} */
  const swapped = new Set();
  const noteSwaps = (/** @type {MutationRecord[]} */ list) => { for (const m of list) swapped.add(m.type === "characterData" ? m.target.parentNode : m.target); };
  const mo = new MutationObserver(noteSwaps);

  /** Rotation in the page's plane, from the computed transform and rotate. @param {CSSStyleDeclaration} cs */
  const angleOf = (cs) => {
    const m = /^matrix(3d)?\(([^)]+)\)/.exec(cs.transform), n = m ? m[2].split(",").map(Number) : [1, 0];
    const turn = /^(-?[\d.]+)deg$/.exec(cs.rotate || "");
    return (Math.atan2(n[1], n[0]) * 180) / Math.PI + (turn ? Number(turn[1]) : 0);
  };

  const sample = () => {
    clock.adopt();
    const i = times.length;
    times.push(clock.elapsed());
    noteSwaps(mo.takeRecords());
    let n = 0, dirty = false;
    const loops = clock.looping();
    const turning = new Set(clock.records.filter((/** @type {any} */ r) => !r.pseudo && r.properties.some((/** @type {string} */ p) => p === "transform" || p === "rotate")).map((/** @type {any} */ r) => r.el));
    const ambient = (/** @type {Element} */ el) => loops.some((/** @type {Element | null} */ l) => l?.contains(el));
    for (const el of document.querySelectorAll("body, body *")) {
      if (SKIP.has(el.tagName) || /** @type {any} */ (el).ownerSVGElement) continue;
      if (++n > MAX) { truncated = true; break; }
      const r = el.getBoundingClientRect();
      const shown = (r.width > 0 || r.height > 0) && el.checkVisibility({ visibilityProperty: true });
      let t = raws.get(el);
      if (!t) {
        if (!shown && i > 0) continue;
        t = { el, boxes: Array(i).fill(null), opacity: Array(i).fill(null), angle: [], swapped: [], changed: false };
        raws.set(el, t);
      }
      /** @type {[number, number, number, number] | null} */
      const box = shown ? [r.left, r.top, r.width, r.height] : null;
      const cs = shown ? getComputedStyle(el) : null;
      const op = cs ? Number(cs.opacity) : null;
      if (cs && turning.has(el)) t.angle[i] = angleOf(cs);
      if (i > 0) {
        const pb = t.boxes[i - 1], po = t.opacity[i - 1];
        const moved = !pb !== !box || (pb && box && pb.some((v, k) => Math.abs(v - box[k]) > 0.05)) || (po !== null && op !== null && Math.abs(po - op) > 0.002);
        if (moved) { t.changed = true; dirty ||= !loops.length || !ambient(el); }
      }
      t.boxes[i] = box;
      t.opacity[i] = op;
    }
    for (const t of raws.values()) if (t.boxes.length <= i) { // left the DOM
      if (t.boxes[i - 1]) { t.changed = true; dirty = true; }
      t.boxes[i] = null;
      t.opacity[i] = null;
    }
    for (const el of swapped) raws.get(/** @type {Element} */ (el))?.swapped.push(i);
    swapped.clear();
    return dirty;
  };

  w.__framestripProbe = {
    /** Call right before the action: this sample is the "before" state. */
    start() {
      raws.clear();
      times.length = 0;
      shifts = [];
      swapped.clear();
      mo.observe(document, { subtree: true, childList: true, characterData: true });
      try {
        po?.disconnect();
        po = new PerformanceObserver((l) => shifts.push(...l.getEntries()));
        po.observe({ type: "layout-shift", buffered: false });
      } catch { po = null; }
      sample();
    },
    sample,
    /** @returns {ProbeData} */
    finish() {
      if (po) shifts.push(...po.takeRecords());
      mo.disconnect();
      const animated = new Set(clock.records.map((/** @type {any} */ r) => r.el));
      const kept = [...raws.values()].filter((t) => t.changed || animated.has(t.el));
      const ids = new Map(kept.map((t, id) => [t.el, id]));
      const tracks = kept.map((t, id) => {
        let p = t.el.parentElement;
        while (p && !ids.has(p)) p = p.parentElement;
        return { id, label: label(t.el), parent: p ? ids.get(p) ?? null : null, boxes: t.boxes, opacity: t.opacity, ...(t.swapped.length ? { swapped: t.swapped } : {}), ...(t.angle.length ? { angle: times.map((_, i) => t.angle[i] ?? null) } : {}) };
      });
      return {
        times, tracks, truncated,
        animations: clock.records.map((/** @type {any} */ { el, ...r }) => ({ ...r, end: Number.isFinite(r.end) ? r.end : null, iterations: Number.isFinite(r.iterations) ? r.iterations : -1, track: ids.get(el) ?? null, label: el && !r.pseudo.startsWith("::view-transition") ? label(el) + r.pseudo : r.pseudo })),
        shift: {
          score: shifts.reduce((s, e) => s + e.value, 0),
          sources: [...new Set(shifts.flatMap((e) => (e.sources || []).map((/** @type {any} */ s) => (s.node?.nodeType === 1 ? label(s.node) : null)).filter(Boolean)))].slice(0, 6),
        },
        scrollDriven: document.getAnimations().filter((a) => a.timeline && a.timeline !== document.timeline).length,
      };
    },
  };
}
