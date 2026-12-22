# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [semver](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/lucianbudeanu/framestrip/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/lucianbudeanu/framestrip/releases/tag/v1.0.0
