// The MCP server: one tool that returns the strip as an image and the measurements as text.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { relative, resolve, isAbsolute } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import { parseAction } from "./actions.js";
import { toUrl } from "./browser.js";
import { UserError } from "./errors.js";
import { compact, framestrip } from "./report.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const DESCRIPTION = `See an animation on a web page. Freezes the page's clock, performs one action (or the page load), steps time 1/60 s at a time and returns ONE image with the frames in order and their times, plus one line per likely bug (flicker, one-frame jump, animated layout property, layout shift, late response): selector, time window in ms, [CSS property to suspect], what happened, what to check.
Use it after writing or changing any transition, animation, menu, modal, toast, accordion or hover effect, and when someone says an animation looks wrong. A normal screenshot cannot show these. Run it again after the fix, with image: false, to confirm.`;

/** Pages on http(s), or .html files inside the working directory. @param {string} target @param {string} [cwd] */
export function allowed(target, cwd = process.cwd()) {
  const url = toUrl(target);
  if (/^https?:/i.test(url)) return url;
  const file = fileURLToPath(url), rel = relative(resolve(cwd), file);
  if (rel.startsWith("..") || isAbsolute(rel) || !/\.html?$/i.test(file)) throw new UserError("only http(s) URLs, or .html files inside the working directory");
  return url;
}

export function createServer() {
  const server = new McpServer({ name: "framestrip", version });
  server.registerTool("capture_motion", {
    title: "Capture motion",
    description: DESCRIPTION,
    inputSchema: z.object({
      url: z.string().describe("The page, e.g. http://localhost:3000/pricing, or an .html file in the working directory"),
      action: z.string().default("load").describe('What to capture: "load", "click:<selector>", "hover:<selector>", "focus:<selector>", "press:<key>", "scroll:<px or selector>", "fill:<selector>=<text>". Selectors are CSS or Playwright (text=Save).'),
      before: z.array(z.string()).optional().describe('Steps to reach the right state first, same grammar plus "wait:<ms>". To capture a menu closing: ["click:#menu"], then action "click:#menu".'),
      frames: z.number().int().min(2).max(16).optional().describe("Frames in the image (default 8)"),
      duration: z.number().min(50).max(10000).optional().describe("Capture exactly this many ms (default: until the motion ends)"),
      viewport: z.string().regex(/^\d{2,4}x\d{2,4}$/).optional().describe('Default "1280x800"; "390x844" for a phone'),
      dark: z.boolean().optional().describe("Use prefers-color-scheme: dark"),
      check_reduced_motion: z.boolean().optional().describe("Also run with prefers-reduced-motion: reduce and report what still moves"),
      full_page_view: z.boolean().optional().describe("Show the whole viewport in each frame (default: crop to where things move)"),
      image: z.boolean().optional().describe("Default true. false = text only, enough to confirm a fix"),
      detail: z.enum(["compact", "full"]).optional().describe('"full" lists every motion with its easing (default compact)'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    try {
      const r = await framestrip(allowed(a.url), {
        action: parseAction(a.action ?? "load"), before: a.before?.map(parseAction), frames: a.frames, duration: a.duration,
        viewport: a.viewport ? /** @type {[number, number]} */ (a.viewport.split("x").map(Number)) : undefined,
        colorScheme: a.dark ? "dark" : "light", checkReduced: a.check_reduced_motion, full: a.full_page_view,
      });
      const text = { type: /** @type {const} */ ("text"), text: a.detail === "full" ? r.text : compact(r.report) };
      return { content: a.image === false ? [text] : [text, { type: "image", data: r.png.toString("base64"), mimeType: "image/png" }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
    }
  });
  return server;
}

export function serve() {
  serveStdio(createServer, { onerror: (e) => console.error(`framestrip mcp: ${e.message}`) });
}
