// Pure analysis: from the probe's samples to "what moved, how, and what looks wrong".
// No browser in here, so every rule is unit-tested on hand-written samples.

/** @typedef {import("./probe.js").ProbeData} ProbeData */
/** @typedef {import("./probe.js").Track} Track */
/** @typedef {import("./probe.js").Anim} Anim */

/**
 * @typedef {object} Channel
 * @property {"x" | "y" | "rotate" | "scale" | "width" | "height" | "opacity"} name
 * @property {number} from
 * @property {number} to
 * @property {number} overshoot   0.08 = goes 8 % past its final value, then comes back
 * @property {number | null} via   the extreme it reaches in between, when it turns back on the way (1 → 0 → 1)
 */
/**
 * @typedef {object} Motion
 * @property {string} element
 * @property {"css-transition" | "css-animation" | "web-animation" | "script" | "layout" | "instant" | "scroll"} driver
 *   script: moved over several frames with no browser animation on it (GSAP, rAF, ...);
 *   layout: pushed by something else; instant: changed within one frame;
 *   scroll: moved by the browser's own smooth scrolling, which does not run on the page's clock
 * @property {string[]} properties
 * @property {string | null} easing
 * @property {number} start       ms after the action
 * @property {number} end
 * @property {boolean} loops      runs forever
 * @property {"in" | "out" | null} appears
 * @property {Channel[]} channels
 * @property {number} track       index into the probe's tracks
 */
/**
 * @typedef {object} Finding
 * @property {string} rule
 * @property {"error" | "warn" | "info"} level
 * @property {string | null} element
 * @property {string} message
 * @property {string} fix
 * @property {[number, number]} [at]      the ms in which to look for it
 * @property {string} [property]          the CSS property to suspect
 * @property {string} [selector]          matches exactly that element, when it is still in the page
 */
/** @typedef {{ motions: Motion[], findings: Finding[], start: number | null, end: number, layoutShift: number }} Analysis */

const LAYOUT = /^(width|height|(min|max)(Width|Height)|top|left|right|bottom|inset.*|margin.*|padding.*|blockSize|inlineSize|gridTemplate.*|flexBasis|flexGrow|fontSize|lineHeight|border.*Width|gap|rowGap|columnGap)$/;
const camel = (/** @type {string} */ s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const kebab = (/** @type {string} */ s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
export const isLayoutProperty = (/** @type {string} */ p) => LAYOUT.test(camel(p));
const ms = (/** @type {number} */ v) => `${Math.round(v)} ms`;
const px = (/** @type {number} */ v) => `${Math.round(v)}px`;

/** True when the child only follows its ancestor (same offset, or same place in a scaled box). @param {Track} c @param {Track} p */
export function isCarried(c, p) {
  /** @type {number[] | null} */ let off = null;
  /** @type {number[] | null} */ let rel = null;
  let offset = true, scaled = true, seen = 0;
  for (let i = 0; i < c.boxes.length; i++) {
    const a = c.boxes[i], b = p.boxes[i];
    if (!a !== !b) return false;
    if (!a || !b) continue;
    seen++;
    const o = [a[0] - b[0], a[1] - b[1], a[2], a[3]];
    // a parent without a size (a portal's wrapper, for example) cannot scale anything
    if (!(b[2] > 0 && b[3] > 0)) scaled = false;
    const r = scaled ? [(a[0] - b[0]) / b[2], (a[1] - b[1]) / b[3], a[2] / b[2], a[3] / b[3]] : [0, 0, 0, 0];
    off ??= o;
    rel ??= r;
    const o0 = off, r0 = rel;
    if (o.some((v, k) => Math.abs(v - o0[k]) > 0.75)) offset = false;
    // relative drift, in px of the current parent box
    if (r.some((v, k) => Math.abs(v - r0[k]) * (k % 2 ? b[3] : b[2]) > 0.75)) scaled = false;
    if (!offset && !scaled) return false;
  }
  return seen > 0;
}

/** @param {(number | null)[]} s @returns {{ first: number, last: number } | null}  the samples between which the value changes */
function span(s, eps = 0.05) {
  let first = -1, last = -1;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1], b = s[i];
    if (a === null && b === null) continue;
    if (a === null || b === null || Math.abs(a - b) > eps) { if (first < 0) first = i - 1; last = i; }
  }
  return first < 0 ? null : { first, last };
}

/** @param {(number | null)[]} s @returns {{ from: number, to: number, overshoot: number, via: number | null } | null} */
export function describe(s) {
  const v = /** @type {number[]} */ (s.filter((x) => x !== null));
  if (v.length < 2) return null;
  const from = v[0], to = v[v.length - 1], travel = to - from;
  const past = travel > 0 ? Math.max(...v) - to : travel < 0 ? to - Math.min(...v) : 0;
  const hi = Math.max(...v), lo = Math.min(...v), above = hi - Math.max(from, to), below = Math.min(from, to) - lo;
  const turn = Math.max(above, below), overshoot = travel ? past / Math.abs(travel) : 0;
  // a small excess past the target is an overshoot; anything bigger is a detour worth naming
  const detour = turn > 0 && turn > 0.5 * Math.abs(travel);
  return { from, to, overshoot: detour ? 0 : overshoot, via: detour ? (above > below ? hi : lo) : null };
}

/**
 * @param {ProbeData} data
 * @param {{ interaction?: boolean, action?: string, painted?: { t: number, settles: boolean } | null }} [o]
 *   interaction: there was a click / hover / key, so response time counts; action: which one;
 *   painted: when the picture first changed, for answers without geometry (a colour, a pressed state) and geometry nobody sees
 * @returns {Analysis}
 */
export function analyze(data, o = {}) {
  const { times, tracks, animations } = data;
  const step = times.length > 1 ? times[1] - times[0] : 1000 / 60;
  /** @type {Map<number, Anim[]>} */
  const byTrack = new Map();
  for (const a of animations) if (a.track !== null && !a.pseudo) byTrack.set(a.track, [...(byTrack.get(a.track) ?? []), a]);
  /** Properties a script rewrote again and again, the way a tween does. @param {Track} t */
  const tweened = (t) => Object.entries(t.scripted ?? {}).filter(([, n]) => n >= 4).map(([p]) => p);
  /** @param {number} id @param {number} from @param {number} to @returns {Pick<Finding, "at" | "selector">} */
  const where = (id, from, to) => ({ at: [Math.round(from), Math.round(to)], ...(tracks[id]?.selector ? { selector: tracks[id].selector } : {}) });
  /** @type {Finding[]} */
  const findings = [];
  /** @type {Motion[]} */
  const motions = [];

  for (const t of tracks) {
    const own = byTrack.get(t.id) ?? [];
    const carried = t.parent !== null && isCarried(t, tracks[t.parent]);
    const ownFade = span(t.opacity, 0.002);
    const fadesAlone = !!ownFade && t.opacity.some((v, i) => i > 0 && v !== null && t.opacity[i - 1] !== null && Math.abs(v - Number(t.opacity[i - 1])) > 0.002);
    if (carried && !own.length && !fadesAlone) continue;

    /** @type {Record<string, (number | null)[]>} */
    const s = {
      x: t.boxes.map((b) => (b ? b[0] + b[2] / 2 : null)), y: t.boxes.map((b) => (b ? b[1] + b[3] / 2 : null)),
      width: t.boxes.map((b) => (b ? b[2] : null)), height: t.boxes.map((b) => (b ? b[3] : null)), opacity: t.opacity,
    };
    /** @type {Channel[]} */
    const channels = [];
    if (!carried) {
      const w = describe(s.width), h = describe(s.height), x = describe(s.x), y = describe(s.y);
      const wide = !!span(s.width, 0.05), tall = !!span(s.height, 0.05);
      const uniform = wide && tall && s.width.every((v, i) => { const a = s.height[i], w1 = w?.to, h1 = h?.to; return v === null || a === null || !w1 || !h1 || Math.abs(v / w1 - a / h1) < 0.02; });
      const byTransform = own.some((a) => a.properties.some((p) => p === "transform" || p === "scale"));
      // boxes that grow from an edge also move their centre: report top / left for those instead
      const edgeX = wide && !uniform ? describe(t.boxes.map((b) => (b ? b[0] : null))) : x, edgeY = tall && !uniform ? describe(t.boxes.map((b) => (b ? b[1] : null))) : y;
      const big = (/** @type {ReturnType<typeof describe>} */ d, /** @type {(number | null)[]} */ q, eps = 0.5) => d && (Math.abs(d.to - d.from) > eps || range(q) > eps);
      if (edgeX && big(edgeX, wide && !uniform ? t.boxes.map((b) => (b ? b[0] : null)) : s.x)) channels.push({ name: "x", ...edgeX });
      if (edgeY && big(edgeY, tall && !uniform ? t.boxes.map((b) => (b ? b[1] : null)) : s.y)) channels.push({ name: "y", ...edgeY });
      const angle = unwrap(t.angle ?? []), turn = describe(angle);
      if (turn && range(angle) > 1) channels.push({ name: "rotate", ...turn }); // the box of a turning element says little about its size
      else if (uniform && byTransform && w && w.to > 0) {
        const last = t.boxes[t.boxes.length - 1] ? w.to : w.from; // 1 = its size at rest
        const d = describe(s.width.map((v) => (v === null ? null : v / last)));
        if (d && big(d, s.width.map((v) => (v === null ? null : v / last)), 0.004)) channels.push({ name: "scale", ...d });
      } else {
        if (w && big(w, s.width)) channels.push({ name: "width", ...w });
        if (h && big(h, s.height)) channels.push({ name: "height", ...h });
      }
    }
    const op = describe(t.opacity);
    if (op && range(t.opacity) > 0.01) channels.push({ name: "opacity", ...op });

    const spans = [carried ? null : span(s.x, 0.05), carried ? null : span(s.y, 0.05), carried ? null : span(s.width, 0.05), carried ? null : span(s.height, 0.05), ownFade].filter((v) => !!v);
    const loops = own.some((a) => a.end === null);
    const finite = own.filter((a) => a.end !== null);
    if (!spans.length && !own.length) continue;
    const first = spans.length ? Math.min(...spans.map((v) => v.first)) : 0, last = spans.length ? Math.max(...spans.map((v) => v.last)) : 0;
    const start = Math.max(0, Math.min(...(spans.length ? [times[first]] : []), ...own.map((a) => a.start + a.delay)));
    const end = Math.max(...(spans.length && !loops ? [times[last]] : []), ...finite.map((a) => Number(a.end)), start);
    const had = !!t.boxes[0], has = !!t.boxes[t.boxes.length - 1];
    const byScript = tweened(t);
    const layoutMover = !byScript.length && tracks.some((q) => q !== t && ((byTrack.get(q.id) ?? []).some((a) => a.properties.some(isLayoutProperty)) || tweened(q).some(isLayoutProperty)));
    /** @type {Motion["driver"]} */
    const driver = own.length ? (finite[0] ?? own[0]).kind : (t.rides?.length ?? 0) >= 0.8 * (last - first || 1) ? "scroll" : last - first <= 1 ? "instant" : layoutMover && !fadesAlone ? "layout" : "script";
    motions.push({
      element: t.label, driver, properties: [...new Set([...own.flatMap((a) => a.properties), ...(driver === "script" ? byScript : [])])].map(kebab), easing: shortEasing((finite[0] ?? own[0])?.easing),
      start: round(start), end: round(end), loops, appears: !had && has ? "in" : had && !has ? "out" : null, channels, track: t.id,
    });

    // ---- rules on one element
    if (loops) continue;
    const seen = t.boxes.map((b, i) => (b ? Number(t.opacity[i]) : 0));
    const dip = findDip(seen, step, hidden(t)), flicker = dip > 0;
    if (flicker) {
      const delayed = own.find((a) => a.delay > 0 && Math.abs(times[dip] - (a.start + a.delay)) <= 2 * step);
      let back = dip; // the first sample in which it is as good as before
      while (back < seen.length - 1 && seen[back] < 0.7 * seen[dip - 1]) back++;
      findings.push({ ...where(t.id, times[dip - 1], times[back]), property: t.boxes[dip] ? "opacity" : "display", rule: "flicker", level: "error", element: t.label, message: `visible, then drops to ${Math.round(seen[dip] * 100)}% at ${ms(times[dip])}, then comes back`,
        fix: delayed ? `the ${ms(delayed.delay)} delay shows the end state first; add animation-fill-mode: backwards (or both)` : "check for two animations or state changes fighting over opacity / display" });
    }
    const jump = carried ? null : findJump(t, times, own, step);
    if (jump && !flicker) findings.push({ ...where(t.id, ...jump.at), ...jump, property: own.flatMap((a) => a.properties).find((p) => MOVER.test(p)) ?? byScript.find((p) => MOVER.test(p)) ?? "position" });
  }

  // ::before, ::after and ::view-transition-* have no box to read: report their timing
  /** @type {Map<string, Anim[]>} */
  const pseudos = new Map();
  for (const a of animations) if (a.pseudo) pseudos.set(a.label, [...(pseudos.get(a.label) ?? []), a]);
  for (const [element, own] of pseudos) {
    const loops = own.some((a) => a.end === null), ends = own.flatMap((a) => (a.end === null ? [] : [a.end])), start = Math.max(0, Math.min(...own.map((a) => a.start + a.delay)));
    motions.push({ element, driver: own[0].kind, properties: [...new Set(own.flatMap((a) => a.properties))].map(kebab), easing: shortEasing(own[0].easing), start: round(start), end: round(Math.max(start, ...ends)), loops, appears: null, channels: [], track: -1 });
  }

  // a container that only grows around what moves inside it is not news
  const inside = (/** @type {number} */ child, /** @type {number} */ parent) => { for (let p = tracks[child]?.parent ?? null; p !== null; p = tracks[p].parent) if (p === parent) return true; return false; };
  for (let i = motions.length - 1; i >= 0; i--) {
    const m = motions[i];
    if ((m.driver === "layout" || m.driver === "instant") && !m.appears && m.channels.every((c) => c.name === "width" || c.name === "height") && motions.some((q) => q !== m && inside(q.track, m.track))) motions.splice(i, 1);
  }

  // ---- rules on the whole capture
  const finite = motions.filter((m) => !m.loops);
  const active = finite.filter((m) => m.driver !== "layout");
  const start = finite.length ? Math.min(...finite.map((m) => m.start)) : null;
  const end = finite.length ? Math.max(...finite.map((m) => m.end)) : 0;

  for (const m of motions) {
    if (m.driver === "layout" || m.driver === "instant") continue;
    const props = m.properties.filter(isLayoutProperty);
    const changed = props.length && m.channels.some((c) => c.name !== "opacity");
    if (!changed) continue;
    const pushed = motions.filter((q) => q.driver === "layout").length;
    if (m.driver === "script" && !pushed) continue; // measured, not declared: only worth a warning when it really moves others
    findings.push({ ...where(m.track, m.start, m.end), property: props.join(", "), rule: "layout-property", level: "warn", element: m.element, message: `animates ${props.join(", ")}, so the browser redoes layout on every frame${pushed ? ` and ${pushed} other element${pushed > 1 ? "s get" : " gets"} pushed` : ""}`,
      fix: props.some((p) => /height|block-?size|grid/i.test(p)) ? `animate transform or clip-path${pushed ? "; if the content below has to slide along, this is the cost, so keep it short" : ""}` : "animate transform instead" });
  }
  const surprise = unexpectedShift(data, /^(click|press|fill)$/.test(o.action ?? ""));
  if (surprise.score > 0.1) findings.push({ ...where(surprise.worst?.tracks[0] ?? -1, times[(surprise.worst?.sample ?? 1) - 1], times[surprise.worst?.sample ?? times.length - 1]), rule: "layout-shift", level: "warn", element: surprise.sources[0] ?? null, message: `layout shift score ${surprise.score.toFixed(2)} (over 0.1 counts as poor)${surprise.sources.length ? `: ${surprise.sources.join(", ")}` : ""}`, fix: "reserve the space up front, or take the new element out of the flow" });
  const answer = start !== null && o.painted && (o.painted.settles || o.painted.t > start) ? o.painted.t : start;
  if (o.interaction && answer !== null && answer > 100) {
    // a tooltip waits for the pointer to rest, a search box for the typing to stop: that delay can be right, a late answer to a click is not
    const waits = o.action === "hover" || o.action === "fill";
    findings.push({ ...where(active[0]?.track ?? -1, 0, answer), rule: "late-response", level: waits ? "info" : "warn", element: active[0]?.element ?? null, message: `nothing changes for ${ms(answer)} after the action`,
      fix: waits ? "fine for a tooltip or a search box that waits on purpose; anything else should answer within 100 ms" : "start some feedback within 100 ms, even if the main motion waits" });
  }
  if (o.interaction && end - (start ?? 0) > 1000) {
    const slow = [...finite].sort((a, b) => b.end - a.end)[0];
    findings.push({ ...where(slow.track, slow.start, slow.end), rule: "slow", level: "info", element: slow.element, message: `the motion takes ${ms(end - (start ?? 0))} to finish`, fix: "most interface motion reads well at 150 to 400 ms" });
  }
  const rank = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => rank[a.level] - rank[b.level]);
  motions.sort((a, b) => Number(a.driver === "layout") - Number(b.driver === "layout") || Number(a.loops) - Number(b.loops) || a.start - b.start || a.track - b.track);
  return { motions, findings, start, end, layoutShift: round(data.shift.score, 3) };
}

const MOVER = /^(transform|translate|rotate|scale|offset.*|top|left|right|bottom|inset.*|margin.*)$/;

/** Samples in which it changed and nobody could tell. @param {Track} t */
const hidden = (t) => [...(t.unseen ?? []), ...(t.still ?? [])];

/** Visible, gone, back again. A fade out and in is a choice; what reads as a flicker is a cut: most of the opacity lost or
 * regained in one frame, or all of it gone and back before anyone can read it as a fade.
 * @param {number[]} seen  opacity per sample, 0 = not rendered @param {number} step @param {number[]} [unseen] @returns {number}  the sample it drops in, or -1 */
export function findDip(seen, step, unseen = []) {
  const before = running(seen, Math.max), after = running([...seen].reverse(), Math.max).reverse();
  const low = seen.map((v, i) => Math.min(before[i], after[i]) - v > 0.3);
  /** One frame, or two in a row, that change far more than the frames around them, in the same direction. @param {number} i @param {1 | -1} way */
  const cut = (i, way) => {
    const d = (/** @type {number} */ k) => (k > 0 && k < seen.length ? Math.max(0, way * (seen[k] - seen[k - 1])) : 0);
    if (unseen.includes(i)) return false;
    return (d(i) > 0.3 && d(i) >= 3 * Math.max(d(i - 1), d(i + 1))) || (d(i) + d(i + 1) > 0.6 && d(i) + d(i + 1) >= 6 * Math.max(d(i - 1), d(i + 2)));
  };
  for (let a = 0; a < seen.length; a++) {
    if (!low[a]) continue;
    let b = a;
    while (low[b + 1]) b++;
    const floor = Math.min(...seen.slice(a, b + 1)), length = (b - a + 1) * step;
    const steady = Math.max(...seen.slice(a, b + 1)) - floor < 0.02;
    // dimmed and kept there, like a disabled button: a state, not a flicker
    const state = floor > 0.1 && steady && length >= 100;
    let from = a, to = b + 1; // the whole way down, and the whole way back up
    while (from > 1 && seen[from - 1] < seen[from - 2]) from--;
    while (to < seen.length - 1 && seen[to + 1] > seen[to]) to++;
    const bottom = seen.indexOf(floor, a);
    let sharp = floor <= 0.1 && length <= 4 * step + 0.01 && !unseen.includes(a);
    for (let i = from; i <= to && !sharp; i++) sharp = cut(i, i <= bottom ? -1 : 1);
    if (sharp && !state) return a;
    a = b;
  }
  return -1;
}

/** The browser's layout shifts, minus the ones the user asked for. Like Chrome, a shift within 500 ms of a click or a key is
 * expected, but on the page's own clock. One case stays: content that changed out of sight, above what moved, because then
 * nothing on screen explains the move (lost scroll anchoring).
 * @param {ProbeData} data @param {boolean} input @returns {{ score: number, sources: string[], worst?: import("./probe.js").Shift }} */
export function unexpectedShift({ shift, tracks, times }, input) {
  if (!shift.entries) return shift;
  const left = shift.entries.filter((s) => !s.still && (!input || times[s.sample] > 500 || hiddenCause(tracks, s)));
  return { score: left.reduce((sum, s) => sum + s.value, 0), sources: [...new Set(left.flatMap((s) => s.sources))].slice(0, 6), worst: left.reduce((a, b) => (b.value > a.value ? b : a), left[0]) };
}
/** @param {Track[]} tracks @param {import("./probe.js").Shift} s */
function hiddenCause(tracks, s) {
  // the shift is reported up to a frame or two after the change
  for (let i = s.sample; i > 0 && i >= s.sample - 2; i--) {
    const resized = tracks.filter((t) => { const a = t.boxes[i - 1], b = t.boxes[i]; return !a !== !b || (a && b && (Math.abs(a[2] - b[2]) > 1 || Math.abs(a[3] - b[3]) > 1)); });
    const causes = resized.filter((t) => !resized.some((q) => { for (let p = q.parent; p !== null; p = tracks[p].parent) if (p === t.id) return true; return false; })); // not the parents that grow with it
    if (causes.length) return causes.every((t) => t.unseen?.includes(i)) && causes.some((t) => { const b = t.boxes[i] ?? t.boxes[i - 1]; return b && b[1] + b[3] <= s.top + 1; });
  }
  return false;
}

/** One frame that covers most of the distance, in an element that otherwise moves smoothly.
 * @param {Track} t @param {number[]} times @param {Anim[]} own @param {number} step @returns {Finding & { at: [number, number] } | null} */
function findJump(t, times, own, step) {
  const pos = t.boxes.map((b) => (b ? [b[0] + b[2] / 2, b[1] + b[3] / 2] : null)), out = [...hidden(t), ...(t.rides ?? [])];
  const d = pos.map((p, i) => { const q = pos[i - 1]; return p && q && !out.includes(i) ? Math.hypot(p[0] - q[0], p[1] - q[1]) : 0; });
  const moving = d.filter((v) => v > 0.05).length, total = d.reduce((a, b) => a + b, 0), worst = Math.max(...d), i = d.indexOf(worst);
  if (moving < 4 || worst < 12) return null;
  const near = Math.max(d[i - 1] ?? 0, d[i + 1] ?? 0);
  if (worst < total * 0.3 || worst < near * 3) return null;
  if (t.swapped?.includes(i)) return null; // a rolling digit: new content takes over where the old one ended
  const ended = own.find((a) => a.end !== null && Math.abs(times[i] - a.end) <= 1.5 * step);
  const began = own.find((a) => a.delay > 0 && Math.abs(times[i] - (a.start + a.delay)) <= 1.5 * step);
  return { at: [Math.round(times[i - 1]), Math.round(times[i])], rule: "jump", level: "error", element: t.label, message: `moves ${px(worst)} in a single frame at ${ms(times[i])}`,
    fix: ended ? `"${ended.name}" ends there and its last keyframe is dropped; add animation-fill-mode: forwards, or make the resting style match` : began ? "it shows its resting place during the delay; add animation-fill-mode: backwards" : "a class or inline style changes mid-animation; animate from the current position" };
}

/** 170 → -170 is 20 degrees, not 340. @param {(number | null)[]} s */
export function unwrap(s) {
  let add = 0;
  /** @type {number | null} */ let prev = null;
  return s.map((v) => {
    if (v === null) return null;
    if (prev !== null) { if (v - prev > 180) add -= 360; else if (v - prev < -180) add += 360; }
    prev = v;
    return v + add;
  });
}
/** Springs arrive as linear() with a hundred stops. @param {string | undefined} e */
const shortEasing = (e) => (!e ? null : /^linear\(/.test(e) && e.length > 60 ? "linear() curve" : e);
const round = (/** @type {number} */ v, d = 0) => Number(v.toFixed(d));
/** @param {(number | null)[]} s */
function range(s) {
  const v = /** @type {number[]} */ (s.filter((x) => x !== null));
  return v.length ? Math.max(...v) - Math.min(...v) : 0;
}
/** @param {number[]} s @param {(a: number, b: number) => number} f */
function running(s, f) { let a = -Infinity; return s.map((v) => (a = f(a, v))); }
