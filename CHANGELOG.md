# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [semver](https://semver.org/).

## [Unreleased]

### Added

- Baselines: `--save-baseline <dir>` keeps an approved motion as plain files, and `--compare-baseline <dir>` exits with 1 when it moves differently: another time, distance or path, an element that stopped or started, a new finding, or another picture when the numbers agree.
- `anomaly.png`, the frames around each problem with the approved ones underneath, and `comment.md`, the same for a pull request. `--pr` writes them without a baseline.
- The GitHub Action takes `baseline`, and keeps one comment on the pull request up to date.
- `framestrip/playwright`: `installFramestrip(page)` and `captureMotion(page, action)` for a page that a Playwright test already has open. The page's clock goes on afterwards.
- Findings carry `at` (the time window), `selector` and `property`.
- MCP: `image: false` for a cheap second look, and `detail: "full"`.
- A `<video>` moves with the page's clock, so every screenshot shows the frame of that moment. It played on in real time before.

### Changed

- The blinking text caret is left out of the frames. It runs in real time, so two captures of the same page could differ.
- MCP: the text is one line per finding, with the selector, the window and the property. It had every motion with its easing, which `detail: "full"` still gives.

- framestrip is on npm, so `npx framestrip` works without git.
- Every frame of the first second gets a screenshot (it was every second one after 400 ms), so a long capture takes a little longer.
- `late-response` is a note, not a warning, on `hover` and `fill`: a tooltip or a search box can wait on purpose.

### Fixed

- `flicker` was reported for deliberate fades: press feedback, a tab that fades out and in, a button dimmed while it saves. It now needs a cut: most of the opacity lost or regained in one frame or two, or all of it gone and back within four frames.
- `jump` was reported for moves nobody could see, such as a carousel slide that wraps around outside its frame, an endless strip that starts over on a copy of itself, or an item that is still transparent.
- `flicker`, `jump` and `layout-shift` were judged on geometry alone. When the frames right before and after are the same picture where the element was and where it went, the change is no longer reported: a layer that hands over to the same image below, a page laid out again behind a cover. This works for the first second, where every frame has a screenshot.
- `layout-shift` counted what a click opens or closes. Shifts within 500 ms of a click or a key are now expected, as in Chrome, measured on the page's clock. Content that changes above the view and moves what you read is still reported.
- `late-response` ignored a click that was answered by a colour or a pressed state, and counted an animation nobody can see as an answer.
- `nothing-moved` gave up after 250 ms, although a timer set by the click was still due. It now waits up to a second for the first change, and says how long it waited.
- A script that tweens `height`, `margin` or `top` and pushes the page is reported as `layout-property`, like the CSS version.

- `jump` could be reported for the browser's own smooth scrolling on a busy computer, because that runs in real time. Such a move is now called what it is.
- A timer that was due exactly on a frame fired in that frame or in the next one, depending on the last decimals of the clock. It is always that frame now.

## [1.2.1] - 2026-12-23

### Fixed

- `--reduced-motion` missed animations that loop forever, including slow ones and loops on `::before` and `::after`. Script movement that ends where it started is reported too.

## [1.2.0] - 2026-12-22

### Added

- `--video <file>` saves the captured motion as an .mp4, .webm or .gif, one frame per 1/60 s, and `--slow <n>` stretches it. Needs ffmpeg on the PATH.
- A GitHub Action, `uses: lucianbudeanu/framestrip@v1.2.0`: runs a capture, keeps the strip as an artifact, and can fail the job.
- Library: `everyFrame` for a screenshot of every step, and `pointer`, where a click or hover landed.

## [1.1.0] - 2026-12-22

### Added

- `framestrip.mcpb` on every release: the MCP server with its dependencies in one file, for clients that install bundles. It still needs Chrome or Edge.
- An entry in the MCP Registry, `io.github.lucianbudeanu/framestrip`.

### Fixed

- Movement was left out for elements inside a wrapper with no height, which is how many React libraries mount dialogs and side panels. Only the fade was reported.
- Rolling digits that swap their text when the animation ends were reported as a `jump`.

## [1.0.0] - 2026-12-22

First release of framestrip. The repository was loudscene-film-kit before; that code is at the `film-kit-v0.1.0` tag.

### Added

- `framestrip <url or file>` with `--click`, `--hover`, `--focus`, `--press`, `--scroll`, `--fill`, or the page load. It writes one PNG with the frames and motion curves, and a JSON report.
- `framestrip mcp`: an MCP server on stdio with one tool, `capture_motion`, that returns the image and the measurements.
- `framestrip demo`: a page with three broken animations, for trying it without a project.
- A virtual clock for timers, `requestAnimationFrame`, `Date`, `performance.now`, CSS transitions, CSS animations and the Web Animations API.
- Findings: `flicker`, `jump`, `nothing-moved`, `layout-property`, `layout-shift`, `late-response`, `reduced-motion`, `slow`.
- `--before` for reaching a state first, `--storage-state` for pages behind a login, `--fail-on` for CI.
- Uses the Chrome or Edge you already have, so there is no browser to download.

### Removed

- The HTML-to-video renderer, the audio mixer, the sound effects and the voice-over engines of loudscene-film-kit.

[Unreleased]: https://github.com/lucianbudeanu/framestrip/compare/v1.2.1...HEAD
[1.2.1]: https://github.com/lucianbudeanu/framestrip/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/lucianbudeanu/framestrip/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/lucianbudeanu/framestrip/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/lucianbudeanu/framestrip/releases/tag/v1.0.0
