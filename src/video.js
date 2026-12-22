// The captured frames as a clip: an .mp4, .webm or .gif at a true 60 fps, however slow the machine was.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { UserError } from "./errors.js";

const CODEC = /** @type {Record<string, string[]>} */ ({
  ".mp4": ["-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
  ".webm": ["-c:v", "libvpx-vp9", "-crf", "24", "-b:v", "0", "-pix_fmt", "yuv420p"],
  ".gif": ["-loop", "0"],
});

/** @param {string} file */
export function checkVideoName(file) {
  if (!(extname(file).toLowerCase() in CODEC)) throw new UserError(`--video takes a name ending in .mp4, .webm or .gif, got "${file}"`);
}

/**
 * Writes one frame per 1/60 s, with the first and last held for a moment.
 * @param {Buffer[]} frames  JPEG @param {string} file @param {{ slow?: number, hold?: [number, number] }} [o]  slow: 4 = four times slower
 * @returns {Promise<string>}
 */
export async function writeVideo(frames, file, { slow = 1, hold = [0.4, 0.8] } = {}) {
  checkVideoName(file);
  const out = resolve(file), ext = extname(out).toLowerCase();
  mkdirSync(dirname(out), { recursive: true });
  const held = `tpad=start_mode=clone:start_duration=${hold[0]}:stop_mode=clone:stop_duration=${hold[1]}`;
  // a gif cannot do 60 fps (players round its delays), and it needs its own palette to look right
  const vf = ext === ".gif" ? `${held},fps=25,scale='min(1000,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4` : `${held},scale=trunc(iw/2)*2:trunc(ih/2)*2`;
  const ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(60 / slow), "-i", "-", "-vf", vf, ...CODEC[ext], out], { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  ff.stderr.on("data", (d) => (err += d));
  ff.stdin.on("error", () => {}); // ffmpeg stopped early; its exit code says why
  const code = new Promise((ok, no) => {
    ff.on("error", (e) => no("code" in e && e.code === "ENOENT" ? new UserError("--video needs ffmpeg on your PATH: https://ffmpeg.org/download.html") : e));
    ff.on("close", ok);
  });
  const feed = async () => { for (const f of frames) if (!ff.stdin.write(f)) await Promise.race([new Promise((r) => ff.stdin.once("drain", r)), code]); ff.stdin.end(); };
  const [exit] = await Promise.all([code, feed()]);
  if (exit !== 0) throw new Error(`ffmpeg failed: ${err.trim().split("\n").pop()}`);
  return out;
}
