// The script behind action.yml, against a stand-in for GitHub: the API as a local server, `gh` as a small program.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, cpSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { capture, comment, split } from "../scripts/action.mjs";

const root = mkdtempSync(join(tmpdir(), "framestrip-action-")), url = (q = "") => `file:///${process.cwd().replace(/\\/g, "/").replace(/^\//, "")}/examples/demo.html${q}`;
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");

it("splits arguments like a shell and runs nothing", () => {
  expect(split(`--click "text=Sign in" --before 'click:#a b'  --max 500`)).toEqual(["--click", "text=Sign in", "--before", "click:#a b", "--max", "500"]);
  expect(split(`--click $(rm -rf /) \`x\` ; "" a\\ b`)).toEqual(["--click", "$(rm", "-rf", "/)", "`x`", ";", "", "a b"]);
  expect(split("  ")).toEqual([]);
  expect(() => split('--click "a')).toThrow("not closed");
});

const env = (name, more = {}) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return { ...process.env, FS_NAME: name, FS_OUT: join(dir, "out"), FS_ARGS: '--click "#open" --viewport 760x440', GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary.md"), ...more };
};

it("fails without a baseline and leaves one to commit; then the same passes and a broken one fails", () => {
  const approved = join(root, "approved"), first = env("first", { FS_URL: url("?fixed"), FS_BASELINE: approved });
  expect(capture(first)).toBe(1);
  expect(read(first.GITHUB_STEP_SUMMARY)).toContain("commit its baseline folder");
  cpSync(join(first.FS_OUT, "baseline"), approved, { recursive: true });

  const same = env("same", { FS_URL: url("?fixed"), FS_BASELINE: approved });
  expect(capture(same)).toBe(0);
  expect(read(same.GITHUB_STEP_SUMMARY)).toContain("moves like the approved version");
  expect(read(same.GITHUB_OUTPUT)).not.toContain("picture=");

  const broken = env("broken", { FS_URL: url(), FS_BASELINE: approved });
  expect(capture(broken)).toBe(1);
  expect(read(broken.GITHUB_OUTPUT)).toMatch(/dir=.*\npicture=.*broken\.png\n/);
  expect(read(broken.GITHUB_STEP_SUMMARY)).toContain("| 🔴 jump | <code>#card</code> | 333–350 ms |");
  expect(existsSync(join(broken.FS_OUT, "anomaly.png"))).toBe(true);
});

/** The comments of one pull request, as GitHub keeps them. */
let server, api, comments = [], status = 0, viewer = "github-actions[bot]";
beforeAll(async () => {
  server = createServer(async (q, r) => {
    let body = "";
    for await (const c of q) body += c;
    const send = (code, v) => { r.writeHead(code, { "content-type": "application/json" }); r.end(v === undefined ? "" : JSON.stringify(v)); };
    if (q.url === "/graphql") return viewer ? send(200, { data: { viewer: { login: viewer } } }) : send(403, {});
    if (status) return send(status, {});
    const id = Number(/comments\/(\d+)$/.exec(q.url)?.[1]);
    if (q.method === "GET") return send(200, comments.slice((Number(/[?&]page=(\d+)/.exec(q.url)[1]) - 1) * 100).slice(0, 100));
    if (q.method === "POST") { comments.push({ id: comments.length + 1000, user: { login: viewer || "github-actions[bot]" }, body: JSON.parse(body).body }); return send(201, {}); }
    if (q.method === "PATCH") { comments.find((c) => c.id === id).body = JSON.parse(body).body; return send(200, {}); }
    if (q.method === "DELETE") { comments = comments.filter((c) => c.id !== id); return send(204); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const report = (bad) => ({ url: "", action: "click #menu", viewport: [1280, 800], start: 0, end: 300, cut: false, layoutShift: 0, motions: [], notes: [], findings: [], changes: bad ? [{ kind: "motion", level: "warn", element: "#menu", message: "ends at 450 ms, was 300", fix: "look", at: [0, 450] }] : [] });
const pr = (bad, more = {}) => {
  const e = env("menu", { GITHUB_EVENT_PATH: join(root, "event.json"), GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: api, GITHUB_GRAPHQL_URL: `${api}/graphql`, GH_TOKEN: "t", FS_LINK: "https://x/artifact", FS_PICTURE: "https://x/picture", FS_GH: join(root, "no-such-gh"), ...more });
  mkdirSync(e.FS_OUT, { recursive: true });
  writeFileSync(e.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { number: 7 } }));
  writeFileSync(join(e.FS_OUT, "report.json"), JSON.stringify(report(bad)));
  writeFileSync(join(e.FS_OUT, "anomaly.png"), "png");
  return e;
};

it("comments once, updates its own comment, and touches nobody else's", async () => {
  const person = { id: 1, user: { login: "someone" }, body: "<!-- framestrip:menu --> pasted" }, other = { id: 2, user: { login: "other[bot]" }, body: "<!-- framestrip:menu --> quoted" };
  comments = [person, other, ...Array.from({ length: 120 }, (_, i) => ({ id: i + 10, user: { login: "someone" }, body: "talk" }))];
  const n = comments.length;
  expect(await comment(pr(false))).toBe("nothing to say");
  expect(comments).toHaveLength(n);
  expect(await comment(pr(true))).toBe("commented");
  expect(comments).toHaveLength(n + 1);
  expect(comments.at(-1).body).toMatch(/^<!-- framestrip:menu -->\n\n### ⚠️ framestrip: menu: 1 change/);
  expect(comments.at(-1).body).toContain("(https://x/picture)");
  expect(await comment(pr(true))).toBe("updated the comment");
  expect(await comment(pr(false))).toBe("updated the comment"); // fixed: the comment says so
  expect(comments).toHaveLength(n + 1);
  expect(comments.at(-1).body).toContain("moves like the approved version");
  expect(comments.slice(0, 2)).toEqual([person, other]);
  for (const who of ["a-person", ""]) { // a personal token, and a server that does not say who it is
    viewer = who;
    comments = [];
    for (let i = 0; i < 3; i++) await comment(pr(true));
    expect(comments).toHaveLength(1);
  }
  viewer = "github-actions[bot]";
});

it("a fork without the right to comment does not fail the job", async () => {
  status = 403;
  try { expect(await comment(pr(true))).toBe("failed"); } finally { status = 0; }
  const e = pr(true);
  writeFileSync(e.GITHUB_EVENT_PATH, JSON.stringify({ ref: "refs/heads/main" }));
  expect(await comment(e)).toBe("not a pull request");
});

it("with a gh that takes pictures, the picture is in the comment and the older one goes", async () => {
  comments = [{ id: 5, user: { login: "github-actions[bot]" }, body: "<!-- framestrip:menu --> old" }];
  // `node pr comment 7 ...` runs the file called pr, on every system
  const e = pr(true, { FS_GH: process.execPath }), log = join(root, "gh.json");
  writeFileSync(join(e.FS_OUT, "pr"), `require("fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), body: require("fs").readFileSync("comment.md", "utf8"), token: process.env.GH_TOKEN }))`);
  expect(await comment(e)).toBe("commented with the picture");
  const said = JSON.parse(read(log));
  expect(said.args).toEqual(["comment", "7", "--repo", "o/r", "--body-file", "comment.md", "--attach", "anomaly.png#The frames around each problem"]);
  expect(said.body).toContain("![The frames around each problem](anomaly.png)");
  expect(said.token).toBe("t");
  expect(comments).toEqual([]);
});
