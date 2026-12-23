// An approved motion, the same motion again, and versions that broke on the way.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { parseAction } from "../src/actions.js";
import { analyze } from "../src/analyze.js";
import { compare, toBaseline } from "../src/baseline.js";
import { launch } from "../src/browser.js";
import { main } from "../src/cli.js";
import { problems, toMarkdown } from "../src/comment.js";
import { framestrip } from "../src/report.js";
import { ramp, samples } from "./helpers.js";

/** A capture without a browser. */
const cap = (elements, o) => { const data = samples(elements, o); return { url: "", action: "click #b", viewport: [800, 600], duration: 500, cut: false, shots: [], data, analysis: analyze(data), pointer: null, notes: [] }; };
const slide = (o = {}) => ({ label: "#menu", at: (t) => ({ x: 100, y: ramp(t, o.from ?? 40, 0, o.t0 ?? 0, o.t1 ?? 300), o: ramp(t, 0, 1, o.t0 ?? 0, o.t1 ?? 300) }) });
const diff = (a, b) => compare(toBaseline(cap(a)), cap(b)).map((c) => `${c.level} ${c.kind} ${c.element}: ${c.message}`);

describe("numbers", () => {
  it("the same motion has no differences, and neither has one that is a hair off", ({ expect }) => {
    expect(diff([slide()], [slide()])).toEqual([]);
    expect(diff([slide()], [slide({ from: 41, t1: 316 })])).toEqual([]);
    const survives = JSON.parse(JSON.stringify(toBaseline(cap([slide()]))));
    expect(compare(survives, cap([slide()]))).toEqual([]);
  });
  it("where the element rests does not matter, how it gets there does", ({ expect }) => {
    const at = (x) => ({ label: "#menu", at: (t) => ({ x, y: 300 + ramp(t, 40, 0) }) });
    expect(diff([at(0)], [at(250)])).toEqual([]);
  });
  it("says what changed: when, how far, how long", ({ expect }) => {
    expect(diff([slide()], [slide({ t1: 450 })])[0]).toMatch(/^warn motion #menu: ends at 4\d\d ms, was 300/);
    expect(diff([slide()], [slide({ from: 90 })])).toEqual(["warn motion #menu: y travels -90 px, was -40 px"]);
    expect(diff([slide()], [{ label: "#menu", at: (t) => ({ x: 100, y: 0, o: ramp(t, 0, 1) }) }])).toEqual(["warn motion #menu: y does not change any more"]);
  });
  it("another easing takes another path, with the window where it does", ({ expect }) => {
    const eased = { label: "#menu", at: (t) => { const k = 1 - (1 - Math.min(1, t / 300)) ** 4; return { x: 100, y: 200 * (1 - k) }; } }, linear = { label: "#menu", at: (t) => ({ x: 100, y: ramp(t, 200, 0) }) };
    const [c] = compare(toBaseline(cap([linear])), cap([eased]));
    expect(c.message).toMatch(/^y takes another path: \d+ px off at \d+ ms$/);
    expect(c.at[0]).toBeLessThan(c.at[1]);
    expect(c.property).toBe("y");
  });
  it("a sudden step may come one frame later; a flash of one frame may not be there", ({ expect }) => {
    const push = (when) => ({ label: "#s", at: (t) => ({ x: ramp(t, 0, 90), y: t < when ? 0 : 200 }) }), flash = { label: "#s", at: (t) => ({ x: ramp(t, 0, 90), y: t < 90 ? 0 : t > 105 && t < 125 ? 120 : 200 }) };
    expect(diff([push(95)], [push(110)])).toEqual([]);
    expect(diff([push(95)], [push(160)])).toEqual([expect.stringContaining("y takes another path")]);
    expect(diff([push(95)], [flash]).length).toBeGreaterThan(0);
  });
  it("an element that stopped moving, one that started, and a list as one line", ({ expect }) => {
    const row = (i, t1) => ({ label: `li.row:nth(${i})`, at: (t) => ({ y: 50 * i + ramp(t, 20, 0, 0, t1) }) });
    expect(diff([slide(), row(1, 200)], [slide()])).toEqual([expect.stringMatching(/^warn missing li\.row:nth\(1\)/)]);
    expect(diff([slide()], [slide(), row(1, 200)])).toEqual([expect.stringMatching(/^warn added li\.row:nth\(1\)/)]);
    expect(diff([1, 2, 3].map((i) => row(i, 200)), [1, 2, 3].map((i) => row(i, 400)))).toEqual([expect.stringMatching(/^warn motion li\.row ×3: ends at/)]);
  });
  it("a changed text is still the same element", ({ expect }) => {
    const card = (text) => ({ label: `div.card "${text}"`, at: (t) => ({ y: ramp(t, 40, 0) }) });
    expect(diff([card("3 items")], [card("4 items")])).toEqual([]);
  });
  it("a new finding fails, a known one does not, and one that is gone is only a note", ({ expect }) => {
    const bad = { label: "#menu", at: (t) => ({ o: t > 50 && t < 90 ? 0 : 1 }) }, good = { label: "#menu", at: (t) => ({ o: ramp(t, 0, 1) }) };
    expect(diff([good], [bad])).toEqual([expect.stringMatching(/^error new #menu: visible, then/)]);
    expect(diff([bad], [bad])).toEqual([]);
    expect(diff([bad], [good]).filter((s) => s.startsWith("info"))).toEqual(["info fixed #menu: flicker is gone"]);
  });
});

it("the comment cannot be written by the page", ({ expect }) => {
  const evil = '<img src=x onerror=1> | `a` @team &commat;team www.x.com ](http://x) <!-- framestrip:x -->';
  const report = { url: "", action: `click ${evil}`, viewport: [1, 1], start: 0, end: 100, cut: false, layoutShift: 0, motions: [], notes: [evil], findings: [{ rule: "jump", level: "error", element: evil, message: evil, fix: evil, at: [0, 17] }] };
  const md = toMarkdown(report, { name: "menu", image: "anomaly.png" }), row = md.split("\n").find((l) => l.startsWith("| 🔴"));
  expect(md.startsWith("<!-- framestrip:menu -->\n")).toBe(true);
  expect(md.match(/<!--/g)).toHaveLength(1);
  expect(md.replace(/<\/?code>/g, "").replace("<!--", "")).not.toMatch(/(^|[^\\])<|@team|\]\(http|&commat|www\.|:\/\//);
  expect(row.replace(/\\\|/g, "").split("|")).toHaveLength(7);
});

describe("in a browser", () => {
  const dir = mkdtempSync(join(tmpdir(), "framestrip-base-")), DEMO = `file:///${process.cwd().replace(/\\/g, "/").replace(/^\//, "")}/examples/demo.html`;
  let browser;
  beforeAll(async () => { ({ browser } = await launch()); });
  afterAll(() => browser?.close());
  const o = () => ({ browser, action: parseAction("click:#open"), viewport: [760, 440] });
  const changes = (r) => problems(r.report).map((c) => `${c.rule} ${c.element}`);

  it.concurrent("identical passes; broken fails with the diff, the frames and a comment", async ({ expect }) => {
    const base = join(dir, "demo");
    await framestrip(`${DEMO}?fixed`, { ...o(), saveBaseline: base });
    const files = readdirSync(base);
    expect(files).toContain("baseline.json");
    expect(files.filter((f) => /^frame-\d{4}\.jpg$/.test(f)).length).toBeGreaterThan(5);
    const text = readFileSync(join(base, "baseline.json"), "utf8");
    expect(text).toContain('"height": [0, 64]'); // a list of numbers on one line
    expect(text).not.toContain("file://");

    const [same, broken] = await Promise.all([framestrip(`${DEMO}?fixed`, { ...o(), compareBaseline: base, out: join(dir, "same") }), framestrip(DEMO, { ...o(), compareBaseline: base, out: join(dir, "broken") })]);
    expect(same.report.changes).toEqual([]);
    expect(same.anomaly).toBe(null);
    expect(same.text).toContain("moves like the baseline");
    expect(changes(broken)).toEqual(["jump #card", "flicker #toast", "layout-property #details"]);
    expect(broken.report.changes[0]).toMatchObject({ kind: "new", at: [333, 350], property: "transform", selector: "#card" });
    expect(broken.report.changes[0].message).toMatch(/moves 70px in a single frame at 350 ms; compared with the approved version: y travels/);
    expect(readdirSync(join(dir, "broken")).sort()).toEqual(["anomaly.png", "comment.md", "report.json", "strip.png"]);
    expect(broken.anomaly.readUInt32BE(16)).toBe(1200);
    expect(readFileSync(join(dir, "broken", "comment.md"), "utf8")).toContain("![The frames around each problem](anomaly.png)");
  });

  it.concurrent("sees a colour that nobody measured, and leaves a loop alone", async ({ expect }) => {
    const page = (name, colour, delay) => { const f = join(dir, `${name}.html`); writeFileSync(f, `<!doctype html><style>#m{width:300px;height:150px;background:${colour};transition:transform .2s;margin:20px}.on{transform:translateX(100px)}#l{width:30px;height:30px;background:#c33;animation:s 1s linear infinite -${delay}s}@keyframes s{to{transform:rotate(1turn)}}</style><button id="open">x</button><div id="m"></div><div id="l"></div><script>open.onclick=0;document.querySelector("#open").onclick=()=>m.classList.add("on")</script>`); return f; };
    const base = join(dir, "colour"), a = { ...o(), settle: 100 };
    await framestrip(page("c1", "#36c", 0), { ...a, saveBaseline: base });
    const [loop, other] = await Promise.all([framestrip(page("c2", "#36c", 0.4), { ...a, compareBaseline: base }), framestrip(page("c3", "#3c6", 0), { ...a, compareBaseline: base })]);
    expect(changes(loop)).toEqual([]);
    expect(changes(other)).toEqual([]); // different before the click as well: not this motion's business, and it says so
    expect(other.report.notes.join()).toContain("already looked different before the action");
    // on a page load there is no "before", so the picture counts
    const l = { browser, viewport: [500, 300] }, onLoad = (name, c) => { const f = join(dir, `${name}.html`); writeFileSync(f, `<!doctype html><style>div{width:300px;height:150px;background:${c};animation:i .3s}@keyframes i{from{opacity:0}}</style><div></div>`); return f; };
    const lb = join(dir, "load");
    await framestrip(onLoad("l1", "#36c"), { ...l, saveBaseline: lb });
    const [same, recoloured] = await Promise.all([framestrip(onLoad("l2", "#36c"), { ...l, compareBaseline: lb }), framestrip(onLoad("l3", "#3c6"), { ...l, compareBaseline: lb })]);
    expect(changes(same)).toEqual([]);
    expect(changes(recoloured)).toEqual(["picture null"]);
  });

  it.concurrent("smooth scrolling runs in real time: the place counts, the way there does not", async ({ expect }) => {
    const page = (name, h) => { const f = join(dir, `${name}.html`); writeFileSync(f, `<!doctype html><button id="open" onclick="sec.scrollIntoView({behavior:'smooth'})">Pricing</button><div style="height:${h}px"></div><section id="sec" style="height:900px;background:#dfe7ff">Pricing</section>`); return f; };
    const base = join(dir, "scroll");
    const first = await framestrip(page("s1", 1200), { ...o(), saveBaseline: base });
    expect(first.report.motions[0].driver).toBe("scroll");
    const [same, further] = await Promise.all([framestrip(page("s2", 1200), { ...o(), compareBaseline: base }), framestrip(page("s3", 1700), { ...o(), compareBaseline: base })]);
    expect(changes(same)).toEqual([]);
    expect(same.report.notes.join()).toContain("in real time");
    expect(changes(further).length).toBeGreaterThan(0);
  });

  it.concurrent("pictures: coloured text and a caret are the same twice, a colour that comes after the motion is not", async ({ expect }) => {
    const page = (name, css, js = "") => { const f = join(dir, `${name}.html`); writeFileSync(f, `<!doctype html><style>body{background:#fff;font:14px Arial}#m{width:300px;background:#fff;opacity:0;transition:opacity .3s,padding .3s}#m.on{opacity:1;padding:20px}#m a{display:block;color:#2563eb}input{font-size:32px}${css}</style><button id="open">x</button><div id="m"><a>Pricing and plans</a><a>Documentation</a><a>Customers</a><input id="i" value="text"></div><script>document.querySelector("#open").onclick=()=>{m.classList.add("on");i.focus();${js}}</script>`); return f; };
    const a = { ...o(), settle: 100 }, base = join(dir, "text"), loop = join(dir, "loop"), wide = "@keyframes bg{to{background:#eef}}body{animation:bg 1s infinite alternate}";
    await Promise.all([framestrip(page("p1", ""), { ...a, saveBaseline: base }), framestrip(page("p3", wide), { ...a, saveBaseline: loop })]);
    const [same, red, covered] = await Promise.all([framestrip(page("p1", ""), { ...a, compareBaseline: base }), framestrip(page("p2", "", 'setTimeout(()=>{m.style.background="#d22"},380)'), { ...a, compareBaseline: base }), framestrip(page("p3", wide), { ...a, compareBaseline: loop })]);
    expect(changes(same), same.text).toEqual([]);
    expect(changes(red)).toEqual(["picture null"]);
    expect(covered.report.notes.join()).toContain("something that loops covers the picture");
  });

  it("the command line: 0 for the same, 1 for a change, 2 for a question it cannot answer", async ({ expect }) => {
    const base = join(dir, "cli"), out = join(dir, "cli-out"), run = (...a) => main([...a, "--viewport", "760x440", "--out", out]);
    expect(await run(`${DEMO}?fixed`, "--click", "#open", "--compare-baseline", base)).toBe(2); // none yet
    expect(await run(`${DEMO}?fixed`, "--click", "#open", "--save-baseline", base)).toBe(0);
    expect(await run(`${DEMO}?fixed`, "--click", "#open", "--compare-baseline", base)).toBe(0);
    expect(await run(DEMO, "--click", "#open", "--compare-baseline", base)).toBe(1);
    expect(await run(DEMO, "--hover", "#open", "--compare-baseline", base)).toBe(2); // for another action
    expect(await run(DEMO, "--click", "#open", "--compare-baseline", base, "--save-baseline", base)).toBe(2);
  });
});
