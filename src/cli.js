// The command line.
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseAction } from "./actions.js";
import { launch } from "./browser.js";
import { UserError } from "./errors.js";
import { framestrip } from "./report.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const DEMO = fileURLToPath(new URL("../examples/demo.html", import.meta.url));

const HELP = `framestrip ${version}: see a web animation as one image

  framestrip <url or file.html> [what to capture] [options]
  framestrip demo          a page with three broken animations; no setup
  framestrip mcp           MCP server on stdio, for Claude Code, Cursor and others
  framestrip doctor        check that a browser starts

What to capture (default: the page load)
  --click <selector>       --hover <selector>      --focus <selector>
  --press <key>            --scroll <px|selector>  --fill <selector>=<text>
  --before <step>          a step to do first, repeatable: click:#open, wait:300

Options
  --frames <n>             frames in the strip (default 8)
  --duration <ms>          capture exactly this long (default: until the motion ends)
  --max <ms>               stop waiting for the end after this long (default 3000)
  --viewport <WxH>         default 1280x800
  --dark                   prefers-color-scheme: dark
  --reduced-motion         also run with prefers-reduced-motion and report what still moves
  --full                   show the whole viewport instead of cropping to the motion
  --storage-state <file>   a Playwright storage state, for pages behind a login
  --out <dir>              where strip.png and report.json go (default .framestrip)
  --video <file>           also save it as an .mp4, .webm or .gif at a true 60 fps (needs ffmpeg)
  --slow <n>               slow the video down n times
  --json                   print the report as JSON
  --open                   open the strip when done
  --fail-on error|warn     exit 1 when a finding is at least this bad, for CI

Baseline (plain files, for git or a CI artifact)
  --save-baseline <dir>    this motion is the approved one: write it there
  --compare-baseline <dir> exit 1 when it moves differently now, and show the frames where
  --pr                     also write anomaly.png and comment.md, ready for a pull request

Selectors are CSS, or Playwright's: "text=Save", "role=button[name=Save]".`;

/** @param {string[]} argv @returns {Promise<number>} the exit code */
export async function main(argv) {
  try {
    return await run(argv);
  } catch (e) {
    const usage = e instanceof Error && "code" in e && String(e.code).startsWith("ERR_PARSE_ARGS");
    if (e instanceof UserError || usage) { console.error(`framestrip: ${/** @type {Error} */ (e).message}`); return 2; }
    console.error(e);
    return 1;
  }
}

/** @param {string[]} argv */
async function run(argv) {
  const str = /** @type {const} */ ({ type: "string" }), bool = /** @type {const} */ ({ type: "boolean" });
  const { values: v, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      click: str, hover: str, focus: str, press: str, scroll: str, fill: str, before: { type: "string", multiple: true },
      frames: str, duration: str, max: str, viewport: str, dark: bool, "reduced-motion": bool, full: bool, "storage-state": str,
      out: str, video: str, slow: str, json: bool, open: bool, "save-baseline": str, "compare-baseline": str, pr: bool, "fail-on": str, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
    },
  });
  if (v.version) { console.log(version); return 0; }
  const [target, extra] = positionals;
  if (v.help || !target) { console.log(HELP); return v.help ? 0 : 2; }
  if (extra) throw new UserError(`unexpected "${extra}"; to capture a click use --click "${extra}"`);
  if (target === "mcp") { (await import("./mcp.js")).serve(); return 0; }
  if (target === "doctor") {
    const { browser, name } = await launch();
    console.log(`node     ${process.version}\nbrowser  ${name} ${browser.version()}\nok`);
    await browser.close();
    return 0;
  }

  const kinds = /** @type {const} */ (["click", "hover", "focus", "press", "scroll", "fill"]);
  const given = kinds.filter((k) => v[k] !== undefined);
  if (given.length > 1) throw new UserError(`one capture, one action: got ${given.map((g) => `--${g}`).join(" and ")}. Put the earlier ones in --before`);
  const demo = target === "demo";
  const action = given.length ? parseAction(`${given[0]}:${v[given[0]]}`) : demo ? parseAction("click:#open") : undefined;
  const level = v["fail-on"];
  if (level !== undefined && level !== "error" && level !== "warn") throw new UserError(`--fail-on takes error or warn, got "${level}"`);
  /** @type {[number, number] | undefined} */
  let viewport;
  if (v.viewport) {
    const m = /^(\d{2,4})x(\d{2,4})$/.exec(v.viewport);
    if (!m) throw new UserError(`--viewport looks like 1280x800, got "${v.viewport}"`);
    viewport = [Number(m[1]), Number(m[2])];
  }

  if (demo) viewport ??= [760, 440];

  const r = await framestrip(demo ? DEMO : target, {
    action, before: v.before?.map(parseAction), viewport, frames: num(v.frames, "frames", 2, 16), duration: num(v.duration, "duration", 50, 30000), max: num(v.max, "max", 50, 30000),
    colorScheme: v.dark ? "dark" : "light", checkReduced: v["reduced-motion"], full: v.full, storageState: v["storage-state"], out: v.out ?? ".framestrip",
    saveBaseline: v["save-baseline"], compareBaseline: v["compare-baseline"], pr: v.pr,
    video: v.video, slow: num(v.slow, "slow", 1, 20),
  });
  if (v.json) console.log(JSON.stringify(r.report, null, 2));
  else console.log([`${r.text}\n`, r.files?.strip, r.files?.report, r.files?.anomaly, r.files?.comment, r.video, v["save-baseline"] && `baseline saved in ${v["save-baseline"]}`].filter(Boolean).join("\n"));
  if (v.open && r.files) openFile(r.files.anomaly ?? r.files.strip);
  const bad = r.report.findings.some((f) => f.level === "error" || (level === "warn" && f.level === "warn"));
  const changed = !!r.report.changes?.some((c) => c.level !== "info");
  return changed || (level && bad) ? 1 : 0;
}

/** @param {string | undefined} s @param {string} name @param {number} min @param {number} max */
function num(s, name, min, max) {
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!(n >= min && n <= max)) throw new UserError(`--${name} takes ${min} to ${max}, got "${s}"`);
  return n;
}

/** @param {string} file */
function openFile(file) {
  const [cmd, args] = process.platform === "win32" ? ["explorer.exe", [file]] : process.platform === "darwin" ? ["open", [file]] : ["xdg-open", [file]];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}
