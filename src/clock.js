// The virtual clock. This function is serialised into the page and runs before any page script.
//
// Until `freeze()` the page runs in real time: timers and frames go to the browser, we only keep
// a list of what is pending. After `freeze()` nothing moves unless `step(ms)` moves it: timers,
// requestAnimationFrame, performance.now, Date, document.timeline, every CSS / Web Animation and
// every <video> advance by exactly that much, however long a screenshot takes.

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
    playVideo: HTMLMediaElement.prototype.play,
    pauseVideo: HTMLMediaElement.prototype.pause,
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

  // ---- videos: once frozen, each one is paused and moved by hand too, and the page is told that it plays
  /** @typedef {{ pos: number, last: number | null, seeking?: boolean, told: number }} Reel  pos: seconds, at virtual time `last` */
  /** @type {Map<HTMLVideoElement, Reel>} */
  const reels = new Map(); // playing, and held
  /** @type {Map<HTMLVideoElement, Reel>} */
  const starting = new Map(); // told to play, no frame yet
  /** @type {Set<HTMLVideoElement>} */
  const ending = new Set(); // on the way to the last frame
  /** @type {WeakMap<HTMLVideoElement, string[]>} */
  const hushed = new WeakMap(); // events that only our own pause and play cause
  /** @type {WeakSet<HTMLVideoElement>} */
  const waived = new WeakSet(); // waited for once in vain
  /** @type {Set<HTMLVideoElement>} */
  const live = new Set(), /** @type {Set<HTMLVideoElement>} */ late = new Set(); // cannot be moved; did not get there in time
  const media = HTMLMediaElement.prototype;
  const current = /** @type {any} */ (Object.getOwnPropertyDescriptor(media, "currentTime")), paused = /** @type {any} */ (Object.getOwnPropertyDescriptor(media, "paused"));
  const videos = () => /** @type {HTMLVideoElement[]} */ ([...document.getElementsByTagName("video")]);
  const hush = (/** @type {HTMLVideoElement} */ v, /** @type {string[]} */ ...types) => hushed.set(v, [...(hushed.get(v) ?? []), ...types]);
  const position = (/** @type {HTMLVideoElement} */ v, /** @type {Reel} */ h) => {
    const at = h.pos + ((now - (h.last ?? now)) / 1000) * v.playbackRate;
    if (!v.loop) return Math.min(at, v.duration);
    const left = at % v.duration;
    return v.duration - left < EPS / 1000 ? 0 : left; // the end of a round is the start of the next
  };
  // a millisecond further: file formats round the start of a frame, and exactly there the previous one may still show
  const show = (/** @type {HTMLVideoElement} */ v, /** @type {number} */ pos) => current.set.call(v, pos + 0.001 < v.duration ? pos + 0.001 : pos);
  /** @param {HTMLVideoElement} v @param {Reel} h */
  const holdVideo = (v, h) => {
    // a live stream has no other moment to go to, and neither has a file from a server without range requests
    if (!Number.isFinite(v.duration) || !v.seekable.length || !v.seekable.end(v.seekable.length - 1)) { live.add(v); return; }
    reels.set(v, { ...h, last: h.last ?? now });
    hush(v, "pause");
    native.pauseVideo.call(v);
  };
  const moveVideos = () => {
    for (const [v, h] of reels) {
      if (!v.isConnected) { reels.delete(v); continue; } // the browser stops it too
      h.pos = position(v, h);
      h.last = now;
      if (!v.loop && h.pos >= v.duration - EPS / 1000) { reels.delete(v); ending.add(v); hush(v, "seeking", "seeked"); show(v, v.duration); } else show(v, h.pos);
    }
  };
  const awaited = (/** @type {HTMLVideoElement} */ v) => !waived.has(v) && (v.seeking || starting.has(v) || ((reels.has(v) || ending.has(v)) && v.readyState < 2)
    || (v.autoplay && v.readyState > 0 && v.networkState === 2 && !v.played.length && paused.get.call(v))); // about to start by itself
  /** Waits until every video shows the frame of this step. */
  const seekVideos = async () => {
    const all = videos(), until = native.now() + 2000;
    if (!all.length) return;
    for (;;) {
      const missing = all.filter(awaited);
      if (!missing.length) break;
      if (native.now() > until) {
        for (const v of missing) { waived.add(v); if (reels.has(v)) late.add(v); const s = starting.get(v); if (s) s.last = null; }
        break;
      }
      const before = reels.size;
      await new Promise((r) => native.setTimeout(r, 1));
      if (reels.size > before) moveVideos(); // it started: on to where it is by now
    }
    for (const v of ending) { ending.delete(v); for (const type of ["timeupdate", "pause", "ended"]) v.dispatchEvent(new Event(type)); }
  };
  for (const type of ["play", "playing", "pause", "seeking", "seeked", "timeupdate", "emptied"]) window.addEventListener(type, (e) => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement) || !e.isTrusted) return;
    const mine = hushed.get(v) ?? [], i = mine.indexOf(type);
    if (i >= 0) { mine.splice(i, 1); e.stopImmediatePropagation(); return; }
    if (!frozen) return;
    const h = reels.get(v);
    if (type === "emptied") { reels.delete(v); starting.delete(v); live.delete(v); waived.delete(v); }
    else if (h && type === "timeupdate") { if (now - h.told < 250 - EPS) e.stopImmediatePropagation(); else h.told = now; } // as often as in real time
    else if (h && (type === "seeking" || type === "seeked")) { if (!h.seeking) e.stopImmediatePropagation(); else if (type === "seeked") h.seeking = false; }
    else if (!h && type === "play" && !starting.has(v)) starting.set(v, { pos: v.currentTime < 0.1 ? 0 : v.currentTime, last: now, told: now }); // autoplay, or the browser's own controls
    else if (!h && type === "playing") { const s = starting.get(v); starting.delete(v); if (!live.has(v)) holdVideo(v, s ?? { pos: v.currentTime, last: now, told: now }); }
  }, true);
  media.play = function () {
    const v = /** @type {HTMLVideoElement} */ (/** @type {unknown} */ (this));
    if (!frozen || !(v instanceof HTMLVideoElement) || v.getRootNode() !== document) return native.playVideo.call(this);
    if (reels.has(v)) return Promise.resolve();
    if (paused.get.call(v)) starting.set(v, { pos: v.ended ? 0 : v.currentTime, last: now, told: now });
    const p = native.playVideo.call(v);
    p.catch(() => starting.delete(v));
    return p;
  };
  media.pause = function () {
    const v = /** @type {HTMLVideoElement} */ (/** @type {unknown} */ (this)), h = reels.get(v);
    starting.delete(v);
    if (!h) return native.pauseVideo.call(this);
    reels.delete(v);
    hush(v, "seeking", "seeked");
    show(v, position(v, h));
    native.setTimeout(() => { for (const type of ["timeupdate", "pause"]) v.dispatchEvent(new Event(type)); }, 0);
  };
  Object.defineProperty(media, "paused", { ...paused, get() { return reels.has(this) ? false : paused.get.call(this); } });
  Object.defineProperty(media, "currentTime", {
    ...current,
    get() { const h = reels.get(this); return h ? position(this, h) : current.get.call(this); },
    set(t) {
      const h = reels.get(this);
      if (h) { h.pos = Math.min(Math.max(0, Number(t) || 0), this.duration); h.last = now; h.seeking = true; }
      // our own seek is dropped for this one, so the event at the end is the page's
      const mine = hushed.get(this), i = mine?.indexOf("seeked") ?? -1;
      if (i >= 0) mine?.splice(i, 1);
      current.set.call(this, t);
    },
  });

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
      for (const v of videos()) if (!v.paused && !v.ended && v.readyState > 2) holdVideo(v, { pos: v.currentTime, last: now, told: now }); // one that still loads is held when it plays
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
      for (const v of reels.keys()) { hush(v, "play", "playing"); native.playVideo.call(v).catch(() => {}); }
      reels.clear();
      starting.clear();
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
      moveVideos();
    },
    /** A real frame: lets the browser dispatch animation events and promises settle, and shows the videos' new frame. */
    settle: async () => { await seekVideos(); await new Promise((r) => native.raf(() => native.setTimeout(r, 0))); },
    /** Videos that could not follow the clock. */
    videos: () => ({ live: live.size, late: late.size }),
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
