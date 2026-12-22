// The little action grammar shared by the CLI and the MCP server: "click:#menu", "fill:#q=shoes".
import { UserError } from "./errors.js";

/** @typedef {{ type: "load" } | { type: "click" | "hover" | "focus", selector: string } | { type: "press", key: string } | { type: "scroll", to: string } | { type: "fill", selector: string, text: string } | { type: "wait", ms: number }} Action */

const HELP = "use click:<selector>, hover:<selector>, focus:<selector>, press:<key>, scroll:<px or selector>, fill:<selector>=<text>, wait:<ms> or load";

/** @param {string} s @returns {Action} */
export function parseAction(s) {
  if (s === "load") return { type: "load" };
  const i = s.indexOf(":"), type = s.slice(0, i), rest = s.slice(i + 1).trim();
  if (i < 1 || !rest) throw new UserError(`cannot read the action "${s}": ${HELP}`);
  switch (type) {
    case "click": case "hover": case "focus": return { type, selector: rest };
    case "press": return { type, key: rest };
    case "scroll": return { type, to: rest };
    case "wait": {
      const n = Number(rest);
      if (!(n >= 0 && n <= 30000)) throw new UserError(`wait takes 0 to 30000 ms, got "${rest}"`);
      return { type, ms: n };
    }
    case "fill": {
      // split on the first "=" outside brackets, so [name=q]=text works
      const m = /^((?:\[[^\]]*\]|[^=[])+)=([\s\S]*)$/.exec(rest);
      if (!m) throw new UserError(`fill needs a selector and a text: fill:#email=me@example.com`);
      return { type, selector: m[1].trim(), text: m[2] };
    }
    default: throw new UserError(`unknown action "${type}": ${HELP}`);
  }
}

/** @param {Action} a */
export function showAction(a) {
  switch (a.type) {
    case "load": return "page load";
    case "press": return `press ${a.key}`;
    case "scroll": return `scroll ${a.to}`;
    case "wait": return `wait ${a.ms} ms`;
    default: return `${a.type} ${a.selector}`;
  }
}
