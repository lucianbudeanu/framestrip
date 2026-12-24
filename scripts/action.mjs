// What action.yml runs: `capture` plays the animation, `comment` tells the pull request about it.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { marker, problems, toMarkdown } from "../src/comment.js";

const CLI = fileURLToPath(new URL("../bin/framestrip.js", import.meta.url));

/** Splits like a shell does, and does nothing else that a shell does: `--click "text=Sign in"` is two arguments. @param {string} line */
export function split(line) {
  const out = [];
  let word = "", open = false, quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = ""; else word += c; continue; }
    if (c === '"' || c === "'") { quote = c; open = true; continue; }
    if (/\s/.test(c)) { if (open) out.push(word); word = ""; open = false; continue; }
    word += c === "\\" && i + 1 < line.length ? line[++i] : c;
    open = true;
  }
  if (quote) throw new Error(`args: a ${quote} is not closed in: ${line}`);
  return open ? [...out, word] : out;
}

/** @param {NodeJS.ProcessEnv} env */
export function capture(env) {
  const out = env.FS_OUT, baseline = env.FS_BASELINE, args = [env.FS_URL, ...split(env.FS_ARGS ?? ""), "--out", out, "--pr"];
  mkdirSync(out, { recursive: true });
  appendFileSync(env.GITHUB_OUTPUT, `dir=${out}\n`);
  const first = baseline && !existsSync(join(baseline, "baseline.json"));
  // the motion as it is now goes in the artifact too: recorded on this runner, ready to become the next baseline
  if (baseline) args.push("--save-baseline", join(out, "baseline"), ...(first ? [] : ["--compare-baseline", baseline]));
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", maxBuffer: 1 << 26 }), text = (r.stdout ?? "") + (r.stderr ?? "");
  // names and texts in there come from the page: a line that looks like a workflow command must stay a line
  const quiet = randomUUID();
  console.log(`::stop-commands::${quiet}\n${text}\n::${quiet}::`);
  const todo = `There is no baseline in ${baseline} yet. Download the artifact of this run and commit its baseline folder there.`;
  if (first && r.status === 0) console.log(`::error title=framestrip::${todo}`);
  const md = join(out, "comment.md");
  const report = existsSync(md) ? readFileSync(md, "utf8").replace(/!\[[^\]]*\]\([^)]*\)\n*/, "") : "";
  appendFileSync(env.GITHUB_STEP_SUMMARY, `${first ? `${todo}\n\n` : ""}${report}\n<details><summary>Output</summary>\n\n\`\`\`\`\n${text.replace(/`{3,}/g, "'''")}\n\`\`\`\`\n</details>\n\n`);
  writeFileSync(join(out, "output.txt"), text);
  if (existsSync(join(out, "anomaly.png"))) { // an artifact that is a single file is called like the file
    const file = `${out}-picture/${(env.FS_NAME ?? "framestrip").replace(/[^\w.-]/g, "_")}.png`;
    mkdirSync(`${out}-picture`, { recursive: true });
    copyFileSync(join(out, "anomaly.png"), file);
    appendFileSync(env.GITHUB_OUTPUT, `picture=${file}\n`);
  }
  return first ? r.status || 1 : r.status ?? 1;
}

/** Comments once per name, and keeps that comment up to date. Never throws and never fails the job: a pull request from a
 * fork has no right to comment, and the result is in the job summary and the artifact anyway. @param {NodeJS.ProcessEnv} env */
export async function comment(env) {
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")), number = event.pull_request?.number, dir = env.FS_OUT;
    if (!number) return "not a pull request";
    if (!existsSync(join(dir, "report.json"))) return "no report";
    const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")), bad = problems(report).length > 0, name = env.FS_NAME || "framestrip";
    const api = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {object} */ body) => {
      const r = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/issues/${path}`, {
        method, headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}${r.status === 403 ? "; the job needs `permissions: pull-requests: write`, and a pull request from a fork never has it" : ""}`);
      return r.status === 204 ? null : r.json();
    };
    // who this token is; the job's own token answers here too, while GET /user refuses it
    const plainName = (/** @type {string} */ s) => s.replace(/\[bot\]$/, "");
    const me = await fetch(env.GITHUB_GRAPHQL_URL ?? `${env.GITHUB_API_URL}/graphql`, { method: "POST", headers: { authorization: `Bearer ${env.GH_TOKEN}`, "content-type": "application/json" }, body: '{"query":"{viewer{login}}"}', signal: AbortSignal.timeout(20000) })
      .then(async (r) => plainName((await r.json()).data.viewer.login)).catch(() => "github-actions");
    const mine = async () => {
      const found = [];
      for (let page = 1; page <= 10; page++) {
        const list = await api("GET", `${number}/comments?per_page=100&page=${page}`);
        // only its own: anybody can paste the marker
        found.push(...list.filter((c) => plainName(c.user?.login ?? "") === me && c.body?.startsWith(marker(name))).map((c) => c.id));
        if (list.length < 100) break;
      }
      return found;
    };
    const old = await mine();
    if (!bad && !old.length) return "nothing to say";

    if (bad && existsSync(join(dir, "anomaly.png"))) {
      // the CLI can put the picture in the comment itself; when it cannot (an older one, a token without the right), a link does
      writeFileSync(join(dir, "comment.md"), toMarkdown(report, { name, image: "anomaly.png", link: env.FS_LINK }));
      const r = spawnSync(env.FS_GH || "gh", ["pr", "comment", String(number), "--repo", env.GITHUB_REPOSITORY, "--body-file", "comment.md", "--attach", "anomaly.png#The frames around each problem"], { cwd: dir, encoding: "utf8", env: { ...env, GH_PROMPT_DISABLED: "1" }, timeout: 60000 });
      if (r.status === 0) {
        for (const id of old) await api("DELETE", `comments/${id}`);
        return "commented with the picture";
      }
      console.log(`The picture is linked, not shown: ${(r.stderr || r.error?.message || "gh failed").trim().split("\n")[0]}`);
    }
    const body = toMarkdown(report, { name, link: env.FS_LINK, picture: bad ? env.FS_PICTURE : undefined }), now = await mine();
    if (now.length) await api("PATCH", `comments/${now[now.length - 1]}`, { body });
    else await api("POST", `${number}/comments`, { body });
    return now.length ? "updated the comment" : "commented";
  } catch (e) {
    console.log(`::warning title=framestrip::No comment on the pull request: ${String(e instanceof Error ? e.message : e).replace(/\s+/g, " ")}`);
    return "failed";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "capture") process.exitCode = capture(process.env);
  else console.log(await comment(process.env));
}
