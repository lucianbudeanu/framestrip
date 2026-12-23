// The virtual clock. This function is serialised into the page and runs before any page script.
//
// Until `freeze()` the page runs in real time: timers and frames go to the browser, we only keep
// a list of what is pending. After `freeze()` nothing moves unless `step(ms)` moves it: timers,
// requestAnimationFrame, performance.now, Date, document.timeline and every CSS / Web Animation
// advance by exactly that much, however long a screenshot takes.

/**
 * @typedef {object} AnimationRecord
 * @property {number} id
 * @property {Element | null} el
 * @property {string} pseudo
 * @property {"css-transition" | "css-animation" | "web-animation"} kind
 * @property {string} name          the keyframes name, or the transitioned property
 * @property {string[]} properties
 * @property {number} start         virtual ms after the freeze
 * @property {number} delay
 * @property {number} duration      one iteration
 * @property {number} end           virtual ms after the freeze; Infinity when it loops forever
 * @property {number} iterations
 * @property {string} easing
 */

/** @param {{ frozen: boolean }} opts  frozen: stop the clock from the very first instant (page load) */
export function installClock(opts) {
  if (window !== window.top) return; // iframes keep real time
  const w = /** @type {any} */ (window);
  if (w.__framestrip) return;

  const native = {
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    raf: window.requestAnimationFrame.bind(window),
    caf: window.cancelAnimationFrame.bind(window),
    now: performance.now.bind(performance),
    Date: window.Date,
    pause: Animation.prototype.pause,
    play: Animation.prototype.play,
    reverse: Animation.prototype.reverse,
  };

  const EPS = 0.01; // three steps of 1000/60 are 50 ms, whatever the last decimals say: a timer due then fires in that frame, always
  let frozen = false;
  let now = 0; // virtual performance.now(), once frozen
  let epoch = 0; // Date.now() at virtual now = 0
  let origin = 0; // virtual now at freeze
  let skew = 0; // virtual minus real time, once a page goes on after a capture
  let nextId = 1;
  let markId = 0; // timers from here on were set after the action
  /** @typedef {{ id: number, at: number, fn: any, args: any[], every?: number, handle?: number }} Timer */
  /** @type {Map<number, Timer>} */
  const timers = new Map();
  /** @type {Map<number, { fn: (t: number) => void, handle?: number }>} */
  const frames = new Map();
  const time = () => (frozen ? now : native.now() + skew);

  /** @param {any} fn @param {any[]} args */
  const call = (fn, args) => {
    try {
      if (typeof fn === "function") fn.apply(window, args);
      else (0, eval)(String(fn));
    } catch (e) {
      native.setTimeout(() => { throw e; }, 0); // still reaches window.onerror, like the real thing
    }
  };

  /** @param {Timer} t */
  const arm = (t) => {
    t.handle = native.setTimeout(() => {
      if (!timers.has(t.id)) return;
      if (t.every !== undefined) { t.at = time() + t.every; arm(t); } else timers.delete(t.id);
      call(t.fn, t.args);
    }, Math.max(0, t.at - time()));
  };
  /** @param {any} fn @param {any} delay @param {any[]} args @param {boolean} repeat */
  const schedule = (fn, delay, args, repeat) => {
    const ms = Math.max(repeat ? 4 : 0, Number(delay) || 0);
    /** @type {Timer} */
    const t = { id: nextId++, at: time() + ms, fn, args, every: repeat ? ms : undefined };
    timers.set(t.id, t);
    if (!frozen) arm(t);
    return t.id;
  };
  w.setTimeout = (/** @type {any} */ fn, /** @type {any} */ d, /** @type {any[]} */ ...a) => schedule(fn, d, a, false);
  w.setInterval = (/** @type {any} */ fn, /** @type {any} */ d, /** @type {any[]} */ ...a) => schedule(fn, d, a, true);
  w.clearTimeout = w.clearInterval = (/** @type {any} */ id) => {
    const t = timers.get(Number(id));
    if (t?.handle !== undefined) native.clearTimeout(t.handle);
    timers.delete(Number(id));
  };
  /** @param {number} id @param {{ fn: (t: number) => void, handle?: number }} f */
  const paint = (id, f) => { f.handle = native.raf((t) => { if (frames.delete(id)) call(f.fn, [t + skew]); }); };
  w.requestAnimationFrame = (/** @type {(t: number) => void} */ fn) => {
    const id = nextId++;
    /** @type {{ fn: (t: number) => void, handle?: number }} */
    const f = { fn };
    frames.set(id, f);
    if (!frozen) paint(id, f);
    return id;
  };
  w.cancelAnimationFrame = (/** @type {number} */ id) => {
    const f = frames.get(id);
    if (f?.handle !== undefined) native.caf(f.handle);
    frames.delete(id);
  };
  performance.now = time;
  const dateNow = () => (frozen ? Math.round(epoch + now) : Math.round(native.Date.now() + skew));
  w.Date = new Proxy(native.Date, {
    construct: (D, args, target) => Reflect.construct(D, args.length ? args : [dateNow()], target === w.Date ? D : target),
    apply: () => new native.Date(dateNow()).toString(),
    get: (D, k, r) => (k === "now" ? dateNow : Reflect.get(D, k, r)),
  });
  const tl = Object.getOwnPropertyDescriptor(AnimationTimeline.prototype, "currentTime");
  Object.defineProperty(document.timeline, "currentTime", { configurable: true, get: () => (frozen ? now : tl?.get?.call(document.timeline) + skew) });
  // after a capture the page counts from the virtual clock, and an animation may be started at that time
  const st = Object.getOwnPropertyDescriptor(Animation.prototype, "startTime");
  if (st?.get && st.set) Object.defineProperty(Animation.prototype, "startTime", {
    configurable: true, enumerable: true,
    get() { const v = st.get?.call(this); return typeof v === "number" && !frozen ? v + skew : v; },
    set(v) { st.set?.call(this, typeof v === "number" && !frozen ? v - skew : v); },
  });

  // ---- animations: once frozen, each one is paused and moved by hand
  /** @typedef {{ base: number, rec: AnimationRecord, done?: boolean }} Held */
  /** @type {WeakMap<Animation, Held>} */
  const held = new WeakMap();
  /** @type {WeakSet<Animation>} */
  const pagePaused = new WeakSet(); // paused by the page itself: leave those alone
  /** @type {AnimationRecord[]} */
  const records = [];
  Animation.prototype.pause = function () { pagePaused.add(this); held.delete(this); return native.pause.call(this); };
  Animation.prototype.play = function () { pagePaused.delete(this); held.delete(this); return native.play.call(this); };
  Animation.prototype.reverse = function () { pagePaused.delete(this); held.delete(this); return native.reverse.call(this); };

  /** Takes over animations that appeared since the last look; they start at the current virtual time. */
  const adopt = (/** @type {boolean} */ fresh) => {
    for (const an of document.getAnimations()) {
      if (held.has(an) || pagePaused.has(an) || an.playState !== "running") continue;
      if (an.timeline !== document.timeline) continue; // scroll-driven: follows the scroll, not the clock
      // `fresh` = created while frozen: the few real milliseconds it already ran do not count
      const at = fresh ? (an.playbackRate < 0 ? Number(an.effect?.getComputedTiming().endTime) || 0 : 0) : Number(an.currentTime) || 0;
      native.pause.call(an);
      try { an.currentTime = at; } catch { continue; }
      const eff = /** @type {KeyframeEffect | null} */ (an.effect);
      const timing = eff?.getComputedTiming();
      const kf = eff && "getKeyframes" in eff ? eff.getKeyframes() : [];
      const meta = new Set(["offset", "computedOffset", "easing", "composite"]);
      const props = [...new Set(kf.flatMap((k) => Object.keys(k).filter((p) => !meta.has(p))))];
      const css = /** @type {any} */ (an);
      const kind = typeof css.transitionProperty === "string" ? "css-transition" : typeof css.animationName === "string" ? "css-animation" : "web-animation";
      const rate = Math.abs(an.playbackRate) || 1;
      const end = Number(timing?.endTime ?? 0) / rate;
      const keyEasing = kf.find((k) => k.easing && k.easing !== "linear")?.easing;
      /** @type {AnimationRecord} */
      const rec = {
        id: records.length, el: eff?.target ?? null, pseudo: eff?.pseudoElement ?? "", kind,
        name: css.transitionProperty ?? css.animationName ?? an.id ?? "", properties: props,
        start: now - at / rate - origin, delay: Number(timing?.delay ?? 0) / rate, duration: Number(timing?.duration ?? 0) / rate,
        end: now - at / rate - origin + end, iterations: Number(timing?.iterations ?? 1),
        easing: timing?.easing && timing.easing !== "linear" ? timing.easing : keyEasing ?? "linear",
      };
      records.push(rec);
      held.set(an, { base: now - at / an.playbackRate, rec });
    }
  };
  const moveAnimations = () => {
    for (const an of document.getAnimations()) {
      const h = held.get(an);
      if (!h || h.done) continue;
      const t = (now - h.base) * an.playbackRate;
      const end = Number(an.effect?.getComputedTiming().endTime ?? 0);
      try {
        // finish() rather than currentTime = end: it fires transitionend / animationend / onfinish
        if (an.playbackRate >= 0 ? t >= end - EPS : t <= EPS) { h.done = true; an.finish(); } else an.currentTime = t;
      } catch { h.done = true; }
    }
  };

  w.__framestrip = {
    records,
    freeze() {
      if (frozen) return;
      now = time();
      origin = now;
      epoch = dateNow() - now;
      for (const t of timers.values()) if (t.handle !== undefined) { native.clearTimeout(t.handle); t.handle = undefined; }
      for (const f of frames.values()) if (f.handle !== undefined) { native.caf(f.handle); f.handle = undefined; }
      frozen = true;
      if (document.documentElement) adopt(false);
      // Frameworks also start animations between steps, from promises and message channels. Without
      // this watch they would run in real time until the next step, and a short one would be over by then.
      const watch = () => { if (frozen) { adopt(true); native.raf(watch); } };
      native.raf(watch);
    },
    /** Back to real time, from where the virtual clock stands: for a page that goes on after the capture. */
    thaw() {
      if (!frozen) return;
      skew = now - native.now();
      frozen = false;
      for (const t of timers.values()) arm(t);
      for (const [id, f] of frames) paint(id, f);
      for (const an of document.getAnimations()) {
        const h = held.get(an);
        if (!h) continue;
        held.delete(an);
        if (!h.done) native.play.call(an); // from its current position
      }
    },
    adopt: () => adopt(true),
    /** @param {number} ms */
    step(ms) {
      adopt(true);
      const end = now + ms;
      for (let guard = 0; guard < 2000; guard++) {
        /** @type {Timer | undefined} */
        let next;
        for (const t of timers.values()) if (t.at <= end + EPS && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
        if (!next) break;
        now = Math.min(end, Math.max(now, next.at));
        if (next.every !== undefined) next.at = now + next.every; else timers.delete(next.id);
        call(next.fn, next.args);
        adopt(true); // an animation started by this timer starts at the timer's time
      }
      now = end;
      moveAnimations();
      const due = [...frames.entries()];
      for (const [id, f] of due) if (frames.delete(id)) call(f.fn, [now]);
      adopt(true);
    },
    /** A real frame: lets the browser dispatch animation events and promises settle. */
    settle: () => new Promise((r) => native.raf(() => native.setTimeout(r, 0))),
    elapsed: () => now - origin,
    /** Re-bases "0 ms": called right before the action. What is already running keeps its record. */
    mark() {
      markId = nextId;
      const shift = now - origin;
      origin = now;
      const live = document.getAnimations().map((a) => held.get(a)).filter((h) => h && !h.done).map((h) => /** @type {Held} */ (h).rec);
      records.length = 0;
      for (const r of new Set(live)) { r.start -= shift; r.end -= shift; records.push(r); }
    },
    /** Elements moved by a loop: they never settle, so they do not hold the capture open. */
    looping: () => document.getAnimations().filter((a) => held.get(a)?.rec.end === Infinity).map((a) => /** @type {KeyframeEffect} */ (a.effect).target),
    /** Finite animations still running, timers due within `ms`, and timers the action set that are due within `late`. */
    busy: (/** @type {number} */ ms, /** @type {number} */ late) => ({
      animations: document.getAnimations().filter((a) => { const h = held.get(a); return h && !h.done && Number.isFinite(h.rec.end); }).length,
      timers: [...timers.values()].filter((t) => t.every === undefined && t.at <= now + ms).length,
      late: [...timers.values()].filter((t) => t.every === undefined && t.id >= markId && t.at <= now + late).length,
    }),
  };
  if (opts.frozen) w.__framestrip.freeze();
}
