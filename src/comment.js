// The report as Markdown, for a pull request comment. Names and texts come from the page, so nothing in them may turn into markup.

/** @typedef {import("./report.js").Report} Report */

/** GitHub turns an address into a link by itself. @param {string} s */
const unlink = (s) => s.replace(/:\/\//g, ":\u200b//").replace(/www\./gi, (m) => `${m.slice(0, 3)}\u200b.`);
/** @param {string} s */
const plain = (s) => unlink(s).replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/[\\`*_[\]()<>|~#!]/g, "\\$&").replace(/@/g, "@\u200b");
/** @param {string} s */
const code = (s) => `<code>${unlink(s).replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\|/g, "&#124;").replace(/[`*_[\]~\\@:]/g, (c) => `&#${c.charCodeAt(0)};`)}</code>`;
const LEVEL = { error: "🔴", warn: "🟠", info: "⚪" };

/** What the comparison (or the capture alone) complains about. @param {Report} r */
export function problems(r) {
  const list = r.changes ?? r.findings;
  return list.filter((f) => f.level !== "info").map((f) => ({ ...f, rule: "kind" in f && f.kind !== "new" ? f.kind : f.rule ?? "", at: f.at ?? /** @type {[number, number]} */ ([0, Math.round(r.end)]) }));
}

/** @param {Report} r @param {{ name?: string, image?: string, picture?: string, link?: string }} [o]  image: path or URL of anomaly.png, to show; picture: a page to open it on; link: where the files are */
export function toMarkdown(r, o = {}) {
  const bad = problems(r), title = o.name ? `framestrip: ${plain(o.name)}` : "framestrip";
  const what = `${code(r.action)} at ${r.viewport.join("×")}`;
  const lines = [marker(o.name), ""];
  if (!bad.length) lines.push(`### ✅ ${title}`, "", r.changes ? `${what} moves like the approved version.` : `Nothing flickers or jumps on ${what}.`);
  else {
    const n = `${bad.length} ${r.changes ? "change" : "finding"}${bad.length > 1 ? "s" : ""}`;
    lines.push(`### ${bad.some((p) => p.level === "error") ? "❌" : "⚠️"} ${title}: ${n}`, "", r.changes ? `${what}, compared with the approved version.` : `${what}.`, "");
    if (o.image) lines.push(`![The frames around each problem](${o.image})`, "");
    if (o.picture) lines.push(`**[See the frames around each problem](${o.picture})**`, "");
    lines.push("| | Element | When | What happened | What to check |", "|---|---|---|---|---|");
    for (const p of bad.slice(0, 12)) lines.push(`| ${LEVEL[p.level]} ${p.rule} | ${p.element ? code(p.element) : ""} | ${p.at[0]}–${p.at[1]} ms | ${plain(p.message)} | ${plain(p.fix)} |`);
    if (bad.length > 12) lines.push("", `And ${bad.length - 12} more in the report.`);
  }
  const fixed = (r.changes ?? []).filter((c) => c.kind === "fixed");
  if (fixed.length) lines.push("", `Fixed since the approved version: ${fixed.map((c) => `${c.rule}${c.element ? ` ${code(c.element)}` : ""}`).join(", ")}.`);
  if (r.notes.length) lines.push("", ...r.notes.map((n) => `- ${plain(n)}`));
  if (o.link) lines.push("", `[Filmstrip and report](${o.link})`);
  return lines.join("\n") + "\n";
}

/** Finds the comment again on the next push. @param {string} [name] */
export const marker = (name = "") => `<!-- framestrip:${name.replace(/[^\w.-]/g, "_")} -->`;
