import { describe as group, expect, it } from "vitest";
import { analyze, describe as path, findDip, isCarried, isLayoutProperty, unexpectedShift, unwrap } from "../src/analyze.js";
import { STEP } from "../src/capture.js";
import { ramp, rules, samples } from "./helpers.js";

group("what moved", () => {
  it("reports from, to, timing and driver, and stays quiet about a clean slide", () => {
    const a = analyze(samples([{ label: "#menu", at: (t) => ({ y: ramp(t, 80, 100), o: ramp(t, 0, 1) }) }], { animations: [{ track: 0 }] }), { interaction: true });
    expect(a.motions).toHaveLength(1);
    expect(a.motions[0]).toMatchObject({ element: "#menu", driver: "css-animation", start: 0, end: 300, appears: null });
    expect(a.motions[0].channels.map((c) => [c.name, c.from, c.to])).toEqual([["y", 100, 120], ["opacity", 0, 1]]);
    expect(a.findings).toEqual([]);
  });
  it("calls motion with no browser animation behind it script, and measures the overshoot", () => {
    const a = analyze(samples([{ label: "#x", at: (t) => ({ x: t < 200 ? ramp(t, 0, 110, 0, 200) : ramp(t, 110, 100, 200, 300) }) }]));
    expect(a.motions[0].driver).toBe("script");
    expect(a.motions[0].channels[0].overshoot).toBeCloseTo(0.1, 1);
  });
  it("leaves out children that only ride along, by offset or by scale", () => {
    const parent = { label: "dialog", at: (t) => { const k = ramp(t, 0.5, 1); return { x: 500 - 200 * k, y: 300 - 100 * k, w: 400 * k, h: 200 * k }; } };
    const child = { label: "h2", parent: 0, at: (t) => { const p = parent.at(t); return { x: p.x + p.w * 0.1, y: p.y + p.h * 0.1, w: p.w * 0.5, h: p.h * 0.2 }; } };
    const a = analyze(samples([parent, child], { animations: [{ track: 0 }] }));
    expect(a.motions.map((m) => m.element)).toEqual(["dialog"]);
    expect(a.motions[0].channels).toMatchObject([{ name: "scale", from: 0.5, to: 1 }]);
  });
  it("keeps a child that moves on its own inside a moving parent", () => {
    const d = samples([{ label: "p", at: (t) => ({ y: ramp(t, 0, 50), w: 300, h: 300 }) }, { label: "c", parent: 0, at: (t) => ({ y: ramp(t, 0, 90) }) }]);
    expect(isCarried(d.tracks[1], d.tracks[0])).toBe(false);
  });
  it("reads rotation as rotation, not as a size change", () => {
    const a = analyze(samples([{ label: "svg", at: (t) => { const deg = ramp(t, 0, 180), s = 20 + 8 * Math.sin((deg / 90) * Math.PI) ** 2; return { x: 100 - s / 2, y: 100 - s / 2, w: s, h: s, a: deg > 90 ? deg : deg }; } }], { animations: [{ track: 0 }] }));
    expect(a.motions[0].channels).toMatchObject([{ name: "rotate", from: 0, to: 180 }]);
  });
  it("marks loops and keeps them out of the end time", () => {
    const a = analyze(samples([{ label: "spin", at: (t) => ({ x: Math.sin(t / 50) * 10 }) }, { label: "#m", at: (t) => ({ x: ramp(t, 0, 50, 0, 200) }) }], { animations: [{ track: 0, end: null, iterations: -1 }] }));
    expect(a.motions.find((m) => m.element === "spin").loops).toBe(true);
    expect(a.end).toBe(200);
  });
});

group("what looks wrong", () => {
  it("flicker: shown during the delay, then hidden, then faded in", () => {
    const a = analyze(samples([{ label: "#toast", at: (t) => (t === 0 ? null : { o: t < 120 ? 1 : ramp(t, 0, 1, 120, 370) }) }], { animations: [{ track: 0, delay: 120, duration: 250, end: 370, properties: ["opacity"] }] }));
    expect(rules(a)).toEqual(["flicker"]);
    expect(a.findings[0].fix).toMatch(/backwards/);
  });
  it("jump: the last keyframe is dropped when the animation ends", () => {
    const a = analyze(samples([{ label: "#card", at: (t) => ({ y: t < 300 ? ramp(t, 90, 0) : 90 }) }], { animations: [{ track: 0 }] }));
    expect(rules(a)).toEqual(["jump"]);
    expect(a.findings[0].fix).toMatch(/forwards/);
  });
  it("does not call a fast ease-out a jump", () => {
    const a = analyze(samples([{ label: "#card", at: (t) => ({ y: 300 * (1 - (1 - Math.min(1, t / 250)) ** 5) }) }], { animations: [{ track: 0 }] }));
    expect(rules(a)).toEqual([]);
  });
  it("layout-property: counts what gets pushed", () => {
    const a = analyze(samples([{ label: "#panel", at: (t) => ({ h: ramp(t, 0, 90) }) }, { label: "footer", at: (t) => ({ y: 200 + ramp(t, 0, 90) }) }], { animations: [{ track: 0, kind: "css-transition", properties: ["height"] }] }));
    expect(rules(a)).toEqual(["layout-property"]);
    expect(a.findings[0].message).toMatch(/1 other element gets pushed/);
    expect(a.motions.find((m) => m.element === "footer").driver).toBe("layout");
    // the advice must not send people to another property this rule reports
    const advised = a.findings[0].fix.match(/[a-z]+(-[a-z]+)+|transform/g);
    expect(advised).toContain("transform");
    expect(advised.filter(isLayoutProperty)).toEqual([]);
  });
  it("late-response and slow need an interaction", () => {
    const d = samples([{ label: "#m", at: (t) => ({ y: ramp(t, 0, 50, 250, 1500) }) }], { ms: 1700 });
    expect(rules(analyze(d, { interaction: true }))).toEqual(["late-response", "slow"]);
    expect(rules(analyze(d))).toEqual([]);
  });
  it("layout-shift: over 0.1", () => {
    const el = [{ label: "p", at: (t) => ({ y: t ? 60 : 0 }) }];
    expect(rules(analyze(samples(el, { shift: 0.3 })))).toEqual(["layout-shift"]);
    expect(rules(analyze(samples(el, { shift: 0.05 })))).toEqual([]);
  });
});

group("what only looks like a bug", () => {
  const dips = (f, ms = 400) => findDip(Array.from({ length: Math.round(ms / STEP) + 1 }, (_, i) => f(i * STEP)), STEP) > 0;
  it("a fade out and in is a choice, a cut to nothing or back is a flicker", () => {
    expect(dips((t) => (t < 100 ? ramp(t, 1, 0, 0, 100) : ramp(t, 0, 1, 100, 300)))).toBe(false);
    expect(dips((t) => (t < 70 ? ramp(t, 1, 0.55, 0, 70) : ramp(t, 0.55, 1, 70, 180)))).toBe(false);
    expect(dips((t) => (t < 50 ? 1 : ramp(t, 0, 1, 50, 300)))).toBe(true); // cut out
    expect(dips((t) => (t < 150 ? ramp(t, 1, 0, 0, 150) : 1))).toBe(true); // cut back in: an exit without forwards
    expect(dips((t) => (t < 100 ? ramp(t, 1, 0, 0, 33) : ramp(t, 0, 1, 150, 183)))).toBe(true); // two frames down, two frames up: nobody reads that as a fade
  });
  it("dimmed and kept there is a state, dimmed for two frames is a flicker", () => {
    expect(dips((t) => (t > 20 && t < 220 ? 0.45 : 1))).toBe(false);
    expect(dips((t) => (t > 20 && t < 60 ? 0.45 : 1))).toBe(true);
    expect(dips((t) => (t > 20 && t < 220 ? 0 : 1))).toBe(true); // gone is gone, however long
  });
  it("a jump counts only when somebody could see it", () => {
    const d = () => samples([{ label: "#slide", at: (t) => ({ x: t < 150 ? -t : 800 - t }) }], { ms: 300 });
    expect(rules(analyze(d()))).toEqual(["jump"]);
    const hidden = d();
    hidden.tracks[0].unseen = [9];
    expect(rules(analyze(hidden))).toEqual([]);
    const scrolled = d(); // the browser scrolls in real time, so a busy computer skips a part of the way
    scrolled.tracks[0].rides = [9];
    expect(rules(analyze(scrolled))).toEqual([]);
  });
  it("a delay on hover or while typing is a note, on a click it is a warning, and a colour change is an answer", () => {
    const d = samples([{ label: "#tip", at: (t) => ({ o: ramp(t, 0, 1, 300, 450) }) }]);
    const levels = (o) => analyze(d, { interaction: true, ...o }).findings.map((f) => `${f.level} ${f.rule}`);
    expect(levels({ action: "click" })).toEqual(["warn late-response"]);
    expect(levels({ action: "hover" })).toEqual(["info late-response"]);
    expect(levels({ action: "click", painted: { t: STEP, settles: true } })).toEqual([]);
    expect(levels({ action: "click", painted: { t: 200, settles: true } })).toEqual(["warn late-response"]);
  });
  it("layout shifts: what a click opens is expected, late or unexplained ones are not", () => {
    const open = (y, at = 0) => {
      const d = samples([{ label: "#new", at: (t) => (t > at ? { y, h: 200 } : null) }, { label: "p", at: (t) => ({ y: t > at ? 300 : 100 }) }], { ms: 900, shift: 0.3 });
      const sample = d.times.findIndex((t) => t > at);
      d.shift.entries = [{ value: 0.3, sample, top: 100, sources: ["p"] }];
      if (y < 0) d.tracks[0].unseen = [sample];
      return d;
    };
    expect(unexpectedShift(open(100), true).score).toBe(0);
    expect(unexpectedShift(open(100), false).score).toBe(0.3); // nobody clicked
    expect(unexpectedShift(open(100, 600), true).score).toBe(0.3); // too late to belong to the click
    expect(unexpectedShift(open(-300), true)).toMatchObject({ score: 0.3, sources: ["p"] }); // came in above the view
  });
  it("layout-property: a script that tweens height is named when it pushes others, not when it moves alone", () => {
    const d = (n) => { const s = samples([{ label: "#panel", at: (t) => ({ h: ramp(t, 0, 90) }) }, { label: "footer", at: (t) => ({ y: 200 + ramp(t, 0, 90) }) }].slice(0, n)); s.tracks[0].scripted = { height: 18 }; return analyze(s); };
    expect(rules(d(2))).toEqual(["layout-property"]);
    expect(d(2).motions.map((m) => m.driver)).toEqual(["script", "layout"]);
    expect(rules(d(1))).toEqual([]);
  });
});

group("helpers", () => {
  it("isLayoutProperty", () => {
    expect(["height", "margin-top", "marginTop", "inset-inline-start", "grid-template-rows"].every(isLayoutProperty)).toBe(true);
    expect(["transform", "opacity", "clip-path", "background-color", "border-color"].some(isLayoutProperty)).toBe(false);
  });
  it("names a detour instead of a huge overshoot", () => {
    expect(path([1, 0, 0.5, 1])).toEqual({ from: 1, to: 1, overshoot: 0, via: 0 });
    expect(path([0, 110, 100])).toMatchObject({ via: null, overshoot: expect.closeTo(0.1) });
  });
  it("unwraps angles", () => expect(unwrap([170, -170, null, -150])).toEqual([170, 190, null, 210]));
});
