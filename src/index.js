// framestrip as a library.
export { capture, STEP } from "./capture.js";
export { analyze } from "./analyze.js";
export { renderStrip, pickFrames, cropBox } from "./strip.js";
export { framestrip, summary, compact, toReport } from "./report.js";
export { saveBaseline, checkBaseline } from "./baseline.js";
export { toMarkdown } from "./comment.js";
export { parseAction } from "./actions.js";
export { launch } from "./browser.js";
export { UserError } from "./errors.js";

/** @typedef {import("./capture.js").CaptureOptions} CaptureOptions */
/** @typedef {import("./capture.js").Capture} Capture */
/** @typedef {import("./analyze.js").Motion} Motion */
/** @typedef {import("./analyze.js").Finding} Finding */
/** @typedef {import("./report.js").Report} Report */
/** @typedef {import("./baseline.js").Baseline} Baseline */
/** @typedef {import("./baseline.js").Change} Change */
