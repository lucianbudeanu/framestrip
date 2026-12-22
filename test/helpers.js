import { STEP } from "../src/capture.js";

/** Builds probe data by hand: `fn(ms)` gives each element's box and opacity. */
export function samples(elements, { ms = 500, animations = [], shift = 0 } = {}) {
  const times = Array.from({ length: Math.round(ms / STEP) + 1 }, (_, i) => i * STEP);
  return {
    times, truncated: false, scrollDriven: 0, shift: { score: shift, sources: [] },
    tracks: elements.map((e, id) => {
      const at = times.map((t) => e.at(t));
      return { id, label: e.label, parent: e.parent ?? null, boxes: at.map((v) => v && [v.x ?? 0, v.y ?? 0, v.w ?? 100, v.h ?? 40]), opacity: at.map((v) => v && (v.o ?? 1)), ...(at.some((v) => v?.a !== undefined) ? { angle: at.map((v) => v?.a ?? null) } : {}) };
    }),
    animations: animations.map((a, id) => ({ id, label: elements[a.track]?.label ?? "", pseudo: "", kind: "css-animation", name: "a", properties: ["transform"], start: 0, delay: 0, duration: 300, end: 300, iterations: 1, easing: "ease", ...a })),
  };
}
export const ramp = (t, from, to, t0 = 0, t1 = 300) => from + (to - from) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
export const rules = (a) => a.findings.map((f) => f.rule);
