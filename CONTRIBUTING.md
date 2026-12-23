# Contributing

Bug reports, odd animations and pull requests are welcome.

## Set up

```sh
git clone https://github.com/lucianbudeanu/framestrip && cd framestrip
pnpm install
pnpm typecheck && pnpm test
node bin/framestrip.js demo --open
```

You need Node 20.11+ and Chrome, Edge, or `npx playwright-core install chromium`.

## Where things are

| File | What it does |
|---|---|
| `src/clock.js` | Runs inside the page: the virtual clock |
| `src/probe.js` | Runs inside the page: reads boxes, opacity and rotation after each step |
| `src/capture.js` | Opens the page, does the action, steps the clock, takes screenshots |
| `src/analyze.js` | Turns samples into motions and findings. No browser, so it is easy to test |
| `src/picture.js` | Compares frames: did a change show at all, and does a frame look like the approved one |
| `src/baseline.js` | Saves an approved motion as files, and says what a new capture does differently |
| `src/strip.js` | Lays out the image as HTML and photographs it |
| `src/anomaly.js`, `src/comment.js` | The picture and the Markdown for a pull request |
| `src/report.js` | The text, the JSON, and `framestrip()` that ties it together |
| `src/cli.js`, `src/mcp.js`, `src/playwright.js` | The three ways in |
| `action.yml`, `scripts/action.mjs` | The GitHub Action. The script runs without GitHub in `test/action.test.js` |

`clock.js` and `probe.js` are serialised into the page, so their functions cannot use anything from outside themselves.

## Ground rules

- Plain JavaScript with JSDoc types, checked by `tsc` in strict mode. There is no build step.
- A new rule needs two tests: one animation it catches, and one similar animation it leaves alone. A false alarm is worse than a missed bug, because an agent will "fix" code that was fine.
- Every finding says what to change.
- Keep the dependencies to `playwright-core`, the MCP SDK and `zod`, unless there is a strong reason.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `fix: keep reversed animations on the clock`.

If users can see the change, add a line under "Unreleased" in `CHANGELOG.md`.

## Releasing

Move the "Unreleased" notes under a version in `CHANGELOG.md`, set the same version in `package.json`, and push a tag such as `v1.1.0`. The release workflow runs the tests and publishes the notes.
