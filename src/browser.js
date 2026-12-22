// Starts a browser without downloading one when Chrome or Edge is already installed.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { UserError } from "./errors.js";

/** @typedef {import("playwright-core").Browser} Browser */

/** @returns {Promise<{ browser: Browser, name: string }>} */
export async function launch() {
  const { chromium } = await import("playwright-core");
  const custom = process.env.CHROMIUM_PATH;
  /** @type {{ name: string, opts: import("playwright-core").LaunchOptions }[]} */
  const tries = custom
    ? [{ name: custom, opts: { executablePath: custom } }]
    : [{ name: "Playwright Chromium", opts: {} }, { name: "Google Chrome", opts: { channel: "chrome" } }, { name: "Microsoft Edge", opts: { channel: "msedge" } }];
  const why = [];
  for (const t of tries) {
    try {
      return { browser: await chromium.launch({ ...t.opts, args: ["--hide-scrollbars"] }), name: t.name };
    } catch (e) {
      why.push(`${t.name}: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}`);
    }
  }
  throw new UserError(`no browser started.\n  ${why.join("\n  ")}\nInstall Google Chrome, or run: npx playwright-core install chromium\nor point CHROMIUM_PATH at a Chromium binary.`);
}

/**
 * "localhost:3000", "https://…" or a path to an .html file, as a URL.
 * @param {string} target
 */
export function toUrl(target) {
  if (/^https?:\/\//i.test(target)) return target;
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(target)) return `http://${target}`;
  if (/^file:/i.test(target)) return target;
  const [path, hash] = target.split("#");
  const file = resolve(path);
  if (existsSync(file)) return pathToFileURL(file).href + (hash ? `#${hash}` : "");
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(target) && !/\.html?$/i.test(target)) return `https://${target}`;
  throw new UserError(`"${target}" is neither a URL nor a file that exists`);
}
