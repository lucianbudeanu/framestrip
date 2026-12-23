<h1 align="center">framestrip</h1>

<p align="center"><b>See a web animation as one image.</b><br>
A CLI and MCP server that lets you, or your coding agent, look at motion frame by frame.</p>

<p align="center">
  <a href="https://github.com/lucianbudeanu/framestrip/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/lucianbudeanu/framestrip/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2457f5"></a>
  <img alt="Node 20.11 or newer" src="https://img.shields.io/badge/node-%3E%3D20.11-2457f5">
</p>

Coding agents check their work with screenshots, and a screenshot cannot show an animation. So the toast flickers, the card snaps back at the end, and the agent says it looks good.

framestrip clicks the thing, stops the page's clock, moves time forward 1/60 s at a time, and gives back this:

<p align="center"><img src="docs/demo.png" width="860" alt="Filmstrip of a checkout page after a click: eight frames from 0 to 383 ms, a motion curve for each of the three elements that move, and three findings: a card that jumps 70px in one frame, a toast that flickers, and a panel that animates height"></p>

## Quickstart

```sh
npx framestrip demo --open
```

That runs the page above, which has three broken animations in it. You need Node 20.11+ and Chrome or Edge. There is no account, API key or config.

Then try your own page:

```sh
npx framestrip localhost:3000 --click "#menu"
```

```
click #open on file:///.../examples/demo.html
6 elements changed, 0 to 370 ms

  #details  0-300 ms     height 0 → 64 px, ease-out, css transition
  #card     0-350 ms     y -5 → -70 → 0 px, ease-out, css animation
  #toast    0-370 ms     opacity 1 → 0.09 → 1, ease-out, css animation
  3 elements pushed by layout: div.item:nth(1) "Desk lamp 39.00", ...

  error  jump  #card
         moves 70px in a single frame at 350 ms
         fix: "slide" ends there and its last keyframe is dropped; add animation-fill-mode: forwards, or make the resting style match
  error  flicker  #toast
         visible, then drops to 9% at 133 ms, then comes back
         fix: the 120 ms delay shows the end state first; add animation-fill-mode: backwards (or both)
  ...
```

The strip is saved as `.framestrip/strip.png`, next to a `report.json` with the numbers.

## Give it to your agent

**Claude Code**

```sh
claude mcp add framestrip -- npx -y framestrip mcp
```

**Cursor, Windsurf, Claude Desktop** and other MCP clients:

```json
{
  "mcpServers": {
    "framestrip": {
      "command": "npx",
      "args": ["-y", "framestrip", "mcp"]
    }
  }
}
```

If your client installs `.mcpb` bundles, there is one on the [latest release](https://github.com/lucianbudeanu/framestrip/releases/latest).

On Windows, use `"command": "cmd"` and put `"/c", "npx"` in front of the arguments.

Then ask for something like *"open the menu on localhost:3000 with framestrip and fix whatever looks off"*. The server has one tool, `capture_motion`. It returns the strip as an image and the measurements as text, so the agent can see the bug, change the CSS and check again.

## What it catches

| Finding | Level | What happened |
|---|---|---|
| `flicker` | error | An element is visible, is cut to transparent or gone in one frame, and comes back (or fades out and snaps back). Often a delay without `animation-fill-mode: backwards` |
| `jump` | error | Most of the distance is covered in one frame, in view. Often a missing `forwards` |
| `nothing-moved` | error | The action changed nothing: wrong selector, a handler that never ran, or an answer that still waits for the network |
| `layout-property` | warn | `height`, `top`, `margin` and friends are animated, by CSS or by a script, with a count of the elements they push |
| `layout-shift` | warn | The browser's layout shift score went over 0.1, without what a click or a key opened in the first 500 ms |
| `late-response` | warn | Nothing changes in the first 100 ms after the action. Only a note on hover and typing, where waiting can be right |
| `reduced-motion` | warn | With `--reduced-motion`: it still moves for people who asked for less motion |
| `slow` | info | The motion takes over a second |

It also reports what is not a bug: the start, end, easing, distance and overshoot of everything that changed. Movement made by GSAP or your own `requestAnimationFrame` loop is measured from the page, so it shows up too.

## Save it as a video

```sh
npx framestrip localhost:3000 --click "#menu" --video menu.mp4
```

<p align="center"><img src="docs/demo.gif" width="560" alt="The demo page three times slower: the panel opens, the toast blinks, and the card slides up and then snaps back down"></p>

Time stands still between frames, so the clip is an even 60 fps even if the laptop was not. `--slow 3` makes it three times slower, like the one above, and a name ending in `.gif` or `.webm` works too. This part needs [ffmpeg](https://ffmpeg.org/download.html).

loudscene's [ShipFilm](https://www.loudscene.com/shipfilm), which I also make, films live apps with it.

## On every pull request

```yaml
- run: npm start &
- run: npx -y wait-on http://localhost:3000
- uses: lucianbudeanu/framestrip@v1.2.1
  with:
    url: http://localhost:3000
    args: --click "#menu" --fail-on error
```

The findings go in the job summary and the strip is kept as an artifact. `--fail-on error` stops the merge when something flickers or jumps. Visual regression tools usually pause animations before they take the screenshot, so this covers the part they skip.

## How is this different from a recording?

| | Screenshot | Screen recording | framestrip |
|---|---|---|---|
| Shows motion | no | yes | yes |
| An agent can read it | yes | rarely | yes, it is one PNG |
| Frame times | none | whenever the recorder got a frame | exact, every 16.7 ms |
| Slow machine | same | dropped frames | same frames, longer wait |
| Numbers | none | none | position, size, opacity, rotation, easing |

## How it works

```mermaid
flowchart LR
  A["your page"] --> B["do the action"]
  B --> C["virtual clock<br>+16.7 ms"]
  C --> D["read every element"]
  D --> E["take a screenshot"]
  E -->|still moving| C
  E -->|settled| F["analyze"]
  F --> G["strip.png"]
  F --> H["report.json"]
  F --> I["MCP image + text"]
```

A small script replaces the page's timers, `requestAnimationFrame`, `Date` and `performance.now` before any of its own code runs. CSS and Web Animations are paused and moved by hand. The page loads in real time, then the clock stops right before the action. From there a screenshot can take as long as it needs, because no time passes on the page.

Positions come from the DOM after each step. Children that only ride along with a parent are left out, so a dialog is one row and not forty.

## Recipes

```sh
# a menu closing: open it first, then capture the second click
framestrip localhost:3000 --before click:#menu --click "#menu"

# a hover effect, on a phone-sized dark page
framestrip localhost:3000 --hover ".card" --viewport 390x844 --dark

# the entrance animation of a page
framestrip https://example.com

# fail a build when something flickers or jumps
framestrip localhost:3000 --click "#menu" --fail-on error

# a page behind a login, with a Playwright storage state
framestrip localhost:3000/app --click "text=New" --storage-state auth.json
```

`framestrip --help` lists everything. (`npm install -g framestrip` gives you the short command.)

As a library:

```js
import { framestrip, parseAction } from "framestrip";

const { report, png } = await framestrip("http://localhost:3000", { action: parseAction("click:#menu") });
```

## Known limits

- Videos and content inside iframes keep running in real time.
- Canvas and WebGL are in the frames, but there are no elements in them to measure.
- Scroll-driven animations follow the scroll position. `--scroll` jumps there in one step.
- View transitions work. Their first frame can land one step earlier or later, because the browser prepares them on its own clock.
- A loop is measured but not judged, so a pulse that snaps back at every round is not reported.
- An app that needs a message channel or an observer between two states can show the first one for a frame longer than it does in real time.
- It uses Chromium. Safari and Firefox may draw the same animation differently.
- It finds mistakes you can measure. Whether the motion feels right is still up to you.

## Roadmap

- [ ] `framestrip compare`: two versions of a page, on one timeline
- [ ] Scroll as a gesture, for scroll-driven animations
- [ ] An npm package, for a shorter command
- [ ] Saved baselines, so a pull request shows only the motion that changed

Issues marked [good first issue](https://github.com/lucianbudeanu/framestrip/labels/good%20first%20issue) are small and have the files to change listed.

All of this is free and stays MIT. If you want it for a team and something is missing, [say what](https://github.com/lucianbudeanu/framestrip/issues/new?template=at_work.yml): that decides what gets built next.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The most useful report is an animation that framestrip gets wrong: a link or a small HTML file is enough.

This repository used to hold loudscene-film-kit, which turned HTML pages into video. The clock here started there. That code is still available at the [`film-kit-v0.1.0`](https://github.com/lucianbudeanu/framestrip/tree/film-kit-v0.1.0) tag.

## License

[MIT](LICENSE). Made by [Lucian Budeanu](https://github.com/lucianbudeanu); new releases show up there.
