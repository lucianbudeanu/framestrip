# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [semver](https://semver.org/).

## [Unreleased]

### Changed

- framestrip is on npm, so `npx framestrip` works without git.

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
