// The probe. Serialised into the page after the clock: reads where every element is after each
// step, keeps the ones that changed, and hands back plain data for analyze.js.

/**
 * One element that changed. Arrays have one entry per sample; `null` = not rendered then.
 * @typedef {object} Track
 * @property {number} id
 * @property {string} label
 * @property {string} [selector]        a CSS selector that matches only this element, when it is still in the page
 * @property {number | null} parent     the nearest ancestor that also changed
 * @property {([number, number, number, number] | null)[]} boxes   x, y, w, h in viewport px
 * @property {(number | null)[]} opacity
 * @property {number[]} [swapped]       samples in which its own text or children were replaced
 * @property {number[]} [unseen]        samples in which it changed and nobody could tell: clipped, off screen or transparent before and after, or an endless strip starting over on a copy
 * @property {Record<number, [number, number, number, number][]>} [reach]  per sample with a sudden change: where it showed before and after, children outside its own box included
 * @property {number[]} [rides]         samples in which nothing but the browser's own smooth scrolling moved it; that runs in real time, not on the clock
 * @property {number[]} [still]         samples in which it changed but the picture did not, see picture.js
 * @property {Record<string, number>} [scripted]   inline style properties a script rewrote, and in how many samples
 * @property {(number | null)[]} [angle]   degrees, for elements whose transform is animated by the browser
 */
/** One layout shift: `top` is the highest edge that moved. @typedef {{ value: number, sample: number, top: number, sources: string[], tracks: number[], still?: boolean }} Shift */
/** @typedef {Omit<import("./clock.js").AnimationRecord, "el" | "end"> & { track: number | null, label: string, end: number | null }} Anim */
/** @typedef {{ times: number[], tracks: Track[], animations: Anim[], shift: { score: number, sources: string[], entries?: Shift[] }, truncated: boolean, scrollDriven: number }} ProbeData */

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

  /** A CSS selector that matches this element and nothing else, as short as it gets. @param {Element} el @returns {string | undefined} */
  const selectorOf = (el) => {
    if (!el.isConnected) return undefined;
    const only = (/** @type {string} */ s) => { const all = document.querySelectorAll(s); return all.length === 1 && all[0] === el; };
    const near = (/** @type {Element} */ e) => {
      const tag = CSS.escape(e.localName), test = e.getAttribute("data-testid");
      return /** @type {string[]} */ ([e.id && `#${CSS.escape(e.id)}`, test && `[data-testid=${JSON.stringify(test)}]`, [...e.classList].slice(0, 3).reduce((s, c) => `${s}.${CSS.escape(c)}`, tag)].filter(Boolean));
    };
    for (const s of near(el)) if (only(s)) return s;
    let path = "";
    for (let e = /** @type {Element | null} */ (el); e && e !== document.documentElement; e = e.parentElement) {
      const at = e;
      const same = [...(at.parentElement?.children ?? [])].filter((c) => c.localName === at.localName);
      const own = CSS.escape(at.localName) + (same.length > 1 ? `:nth-of-type(${same.indexOf(at) + 1})` : "");
      if (path) for (const s of near(at)) if (only(`${s} > ${path}`)) return `${s} > ${path}`;
      path = path ? `${own} > ${path}` : own;
      if (only(path)) return path;
    }
    return undefined;
  };

  /** @typedef {{ el: Element, boxes: Track["boxes"], opacity: (number | null)[], angle: (number | null)[], swapped: number[], unseen: number[], rides: number[], reach?: Track["reach"], scripted: Record<string, number>, inline: Record<string, string>, changed: boolean }} Raw */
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
  /** @type {Set<Node>} */
  const styled = new Set();
  /** Where everything that can scroll stood in the last sample, and how far it went since. @type {Map<Element, { x: number, y: number, dx: number, dy: number }>} */
  const scrollers = new Map();
  let smooth = false; // the page asked for `behavior: "smooth"` during this capture
  for (const [on, names] of /** @type {[any, string[]][]} */ ([[Element.prototype, ["scrollIntoView", "scrollTo", "scrollBy", "scroll"]], [w, ["scrollTo", "scrollBy", "scroll"]]])) for (const name of names) {
    const native = on[name];
    if (native.framestrip) continue; // a second capture in the same page
    on[name] = Object.assign(/** @this {unknown} @param {any[]} a */ function (...a) { if (a[0]?.behavior === "smooth") w.__framestripProbe?.smooth(); return native.apply(this, a); }, { framestrip: true });
  }
  const readScroll = () => { for (const [el, s] of scrollers) { const { scrollLeft: x, scrollTop: y } = el; s.dx = x - s.x; s.dy = y - s.y; s.x = x; s.y = y; } };
  /** Moved exactly as far as the browser scrolled it. @param {Raw} t @param {number} i */
  const rides = (t, i) => {
    const a = t.boxes[i - 1], b = t.boxes[i];
    let dx = 0, dy = 0;
    for (const [el, s] of scrollers) if ((s.dx || s.dy) && el !== t.el && el.contains(t.el) && (smooth || getComputedStyle(el).scrollBehavior === "smooth")) { dx += s.dx; dy += s.dy; }
    if (t.el === document.documentElement || !a || !b || !(dx || dy)) return false;
    return Math.abs(b[0] - a[0] + dx) <= 1 && Math.abs(b[1] - a[1] + dy) <= 1;
  };
  const noteSwaps = (/** @type {MutationRecord[]} */ list) => { for (const m of list) if (m.type === "attributes") styled.add(m.target); else swapped.add(m.type === "characterData" ? m.target.parentNode : m.target); };
  const mo = new MutationObserver(noteSwaps);
  const noteShifts = (/** @type {any[]} */ list) => { for (const e of list) shifts.push({ e, sample: times.length - 1 }); };

  /** Whether somebody could see an element at sample k: inside the viewport and every box that clips it, and not transparent. @param {number} k */
  const sight = (k) => {
    /** @typedef {[number, number, number, number]} Edges   left, top, right, bottom */
    /** @type {Map<Element, Edges>} */
    const inner = new Map();
    /** @type {Map<Element, number>} */
    const alphas = new Map();
    /** @type {Edges} */
    const screen = [0, 0, innerWidth, innerHeight];
    const cut = (/** @type {Edges} */ a, /** @type {Edges} */ b) => /** @type {Edges} */ ([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
    const edges = (/** @type {Element} */ el) => { const b = raws.get(el)?.boxes[k]; return b ? /** @type {Edges} */ ([b[0], b[1], b[0] + b[2], b[1] + b[3]]) : null; };
    /** The box that clips it: an absolute element escapes the parents that are not positioned. @param {Element} el @returns {Edges} */
    const clip = (el) => {
      const pos = getComputedStyle(el).position;
      const p = pos === "fixed" ? null : pos === "absolute" ? /** @type {HTMLElement} */ (el).offsetParent : el.parentElement;
      if (!p || p === document.body || p === document.documentElement) return screen; // their overflow is the viewport's
      let c = inner.get(p);
      if (!c) {
        const cs = getComputedStyle(p);
        c = clip(p);
        const e = edges(p); // none for a parent that was not measured: its children can still show
        if (e && cs.overflowX !== "visible") c = cut(c, [e[0], c[1], e[2], c[3]]);
        if (e && cs.overflowY !== "visible") c = cut(c, [c[0], e[1], c[2], e[3]]); // `clip` works on one axis alone
        inner.set(p, c);
      }
      return c;
    };
    /** @param {Element} el @returns {number} */
    const alpha = (el) => {
      let a = alphas.get(el);
      if (a === undefined) alphas.set(el, a = (raws.get(el)?.opacity[k] ?? 1) * (el.parentElement ? alpha(el.parentElement) : 1));
      return a;
    };
    /** The part of its own box that shows. @param {Element} el @param {[number, number]} shift @returns {Edges | null} */
    const part = (el, [dx, dy]) => {
      const b = edges(el);
      if (!b || alpha(el) <= 0.1) return null;
      const v = cut([b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy], clip(el));
      return v[2] - v[0] > 1 && v[3] - v[1] > 1 ? v : null;
    };
    /** Children can show outside their parent: a wrapper without a height is still something people see.
     * @param {Element} el @param {[number, number]} shift @returns {boolean} */
    const seen = (el, shift) => !!part(el, shift) || [...el.children].some((k) => seen(k, shift));
    /** All that shows of it and of what is in it. @param {Element} el @returns {Edges | null} */
    const reach = (el) => {
      let all = part(el, [0, 0]);
      for (const k of el.querySelectorAll("*")) { const v = raws.has(k) ? part(k, [0, 0]) : null; if (v) all = all ? [Math.min(all[0], v[0]), Math.min(all[1], v[1]), Math.max(all[2], v[2]), Math.max(all[3], v[3])] : v; }
      return all;
    };
    return { seen, reach };
  };

  /** What an element shows, whatever its id or position. @param {Element} el */
  const looks = (el) => [el.innerHTML, ...[el, ...el.querySelectorAll("*")].slice(0, 40).map((e) => {
    const cs = getComputedStyle(e);
    return [e.tagName, /** @type {HTMLImageElement} */ (e).currentSrc ?? "", cs.color, cs.backgroundColor, cs.backgroundImage, cs.opacity, cs.boxShadow, cs.borderRadius,
      cs.borderTopWidth, cs.borderTopColor, cs.borderRightWidth, cs.borderRightColor, cs.borderBottomWidth, cs.borderBottomColor, cs.borderLeftWidth, cs.borderLeftColor].join("|");
  })].join("||");
  /** An endless strip starts over while a copy of the same content is in view: the element leaps, the picture just moves on.
   * True when everything in view after the leap was already there one ordinary step before it, and the other way around.
   * @param {Raw} t @param {number} i @param {number} vx @param {number} vy @param {ReturnType<typeof sight>} before @param {ReturnType<typeof sight>} after */
  const seamless = (t, i, vx, vy, before, after) => {
    const a = t.boxes[i - 1], b = t.boxes[i], speed = Math.hypot(vx, vy);
    if (!a || !b || Math.hypot(b[0] - a[0], b[1] - a[1]) < 12 + 3 * speed || t.opacity[i - 1] !== t.opacity[i]) return false;
    if ([...t.el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue?.trim())) return false; // its own text leaps with it
    const kids = [...t.el.children].flatMap((el) => { const was = raws.get(el)?.boxes[i - 1], is = raws.get(el)?.boxes[i]; return was && is ? [{ el, was, is }] : []; });
    // what this very step brings into view, or takes out of it, has no copy
    const shown = kids.filter((k) => after.seen(k.el, [-vx, -vy])), left = kids.filter((k) => before.seen(k.el, [vx, vy]));
    const same = (/** @type {typeof kids[0]} */ p, /** @type {typeof kids[0]} */ q, /** @type {number} */ dx, /** @type {number} */ dy) =>
      Math.abs(q.is[0] - p.was[0] - dx) < 1 && Math.abs(q.is[1] - p.was[1] - dy) < 1 && Math.abs(q.is[2] - p.was[2]) < 1 && Math.abs(q.is[3] - p.was[3]) < 1 && looks(p.el) === looks(q.el);
    return shown.length > 0 && kids.some((k) => {
      const dx = shown[0].is[0] - k.was[0], dy = shown[0].is[1] - k.was[1];
      return Math.hypot(dx, dy) <= 2 * speed + 2 && shown.every((q) => kids.some((p) => same(p, q, dx, dy))) && left.every((p) => kids.some((q) => same(p, q, dx, dy)));
    });
  };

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
    /** @type {Raw[]} */
    const now = []; // changed in this sample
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
        t = { el, boxes: Array(i).fill(null), opacity: Array(i).fill(null), angle: [], swapped: [], unseen: [], rides: [], scripted: {}, inline: {}, changed: false };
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
        if (moved) { t.changed = true; now.push(t); dirty ||= !loops.length || !ambient(el); }
      }
      t.boxes[i] = box;
      t.opacity[i] = op;
    }
    for (const t of raws.values()) if (t.boxes.length <= i) { // left the DOM
      if (t.boxes[i - 1]) { t.changed = true; now.push(t); dirty = true; }
      t.boxes[i] = null;
      t.opacity[i] = null;
    }
    for (const el of swapped) raws.get(/** @type {Element} */ (el))?.swapped.push(i);
    swapped.clear();
    readScroll();
    if (now.length) {
      for (const t of now) if (rides(t, i)) t.rides.push(i);
      const before = sight(i - 1), after = sight(i);
      for (const t of now) {
        // a slide that wraps around was leaving the view in this very frame: judge it one step of its own speed further
        const a = t.boxes[i - 2], b = t.boxes[i - 1], vx = a && b ? b[0] - a[0] : 0, vy = a && b ? b[1] - a[1] : 0;
        if ((!before.seen(t.el, [vx, vy]) && !after.seen(t.el, [-vx, -vy])) || seamless(t, i, vx, vy, before, after)) t.unseen.push(i);
        // a sudden change is also judged by its pixels: say where to look when more shows than its own box
        const c = t.boxes[i];
        if (t.el.firstElementChild && (!b || !c || Math.hypot(c[0] - b[0], c[1] - b[1]) >= 12 || Math.abs((t.opacity[i] ?? 0) - (t.opacity[i - 1] ?? 0)) > 0.3)) {
          const all = [before.reach(t.el), after.reach(t.el)].flatMap((e) => (e ? [/** @type {[number, number, number, number]} */ ([e[0], e[1], e[2] - e[0], e[3] - e[1]])] : []));
          if (all.length) (t.reach ??= {})[i] = all;
        }
      }
    }
    for (const el of styled) {
      const t = raws.get(/** @type {Element} */ (el)), style = /** @type {HTMLElement} */ (el).style;
      if (t && style) for (const p of style) { const v = style.getPropertyValue(p); if (t.inline[p] !== v) { t.inline[p] = v; t.scripted[p] = (t.scripted[p] ?? 0) + 1; } }
    }
    styled.clear();
    noteShifts(po?.takeRecords() ?? []);
    return dirty;
  };

  w.__framestripProbe = {
    /** Call right before the action: this sample is the "before" state. */
    start() {
      raws.clear();
      times.length = 0;
      shifts = [];
      swapped.clear();
      styled.clear();
      smooth = false;
      scrollers.clear();
      for (const el of document.querySelectorAll("*")) if (el === document.scrollingElement || ((el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth) && getComputedStyle(el).overflow !== "visible")) scrollers.set(el, { x: el.scrollLeft, y: el.scrollTop, dx: 0, dy: 0 });
      mo.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["style"] });
      try {
        po?.disconnect();
        po = new PerformanceObserver((l) => noteShifts(l.getEntries()));
        po.observe({ type: "layout-shift", buffered: false });
      } catch { po = null; }
      sample();
    },
    sample,
    smooth() { smooth = true; },
    /** @returns {ProbeData} */
    finish() {
      if (po) noteShifts(po.takeRecords());
      mo.disconnect();
      const names = (/** @type {any} */ e) => [...(e.sources ?? [])].map((s) => (s.node?.nodeType === 1 ? label(s.node) : null)).filter((s) => s !== null);
      const animated = new Set(clock.records.map((/** @type {any} */ r) => r.el));
      const kept = [...raws.values()].filter((t) => t.changed || animated.has(t.el));
      const ids = new Map(kept.map((t, id) => [t.el, id]));
      const tracks = kept.map((t, id) => {
        let p = t.el.parentElement;
        while (p && !ids.has(p)) p = p.parentElement;
        const selector = id < 300 ? selectorOf(t.el) : undefined; // a page where more moves is read by label
        return { id, label: label(t.el), ...(selector ? { selector } : {}), parent: p ? ids.get(p) ?? null : null, boxes: t.boxes, opacity: t.opacity, ...(t.swapped.length ? { swapped: t.swapped } : {}), ...(t.unseen.length ? { unseen: t.unseen } : {}), ...(t.reach ? { reach: t.reach } : {}), ...(t.rides.length ? { rides: t.rides } : {}), ...(Object.keys(t.scripted).length ? { scripted: t.scripted } : {}), ...(t.angle.length ? { angle: times.map((_, i) => t.angle[i] ?? null) } : {}) };
      });
      return {
        times, tracks, truncated,
        animations: clock.records.map((/** @type {any} */ { el, ...r }) => ({ ...r, end: Number.isFinite(r.end) ? r.end : null, iterations: Number.isFinite(r.iterations) ? r.iterations : -1, track: ids.get(el) ?? null, label: el && !r.pseudo.startsWith("::view-transition") ? label(el) + r.pseudo : r.pseudo })),
        shift: {
          score: shifts.reduce((s, { e }) => s + e.value, 0),
          sources: [...new Set(shifts.flatMap(({ e }) => names(e)))].slice(0, 6),
          entries: shifts.map(({ e, sample }) => ({ value: e.value, sample, sources: names(e), tracks: [...(e.sources ?? [])].map((/** @type {any} */ s) => ids.get(s.node)).filter((id) => id !== undefined), top: Math.min(...[...(e.sources ?? [])].flatMap((/** @type {any} */ s) => [s.previousRect.top, s.currentRect.top])) })),
        },
        scrollDriven: document.getAnimations().filter((a) => a.timeline && a.timeline !== document.timeline).length,
      };
    },
  };
}
