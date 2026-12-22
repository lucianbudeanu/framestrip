# Security

Please report security problems through [private vulnerability reporting](https://github.com/lucianbudeanu/framestrip/security/advisories/new), not in a public issue. Include the steps to reproduce it.

## What to know before you point it at something

- framestrip opens the page in a real browser and really clicks. Do not capture a "Delete" or "Pay" button on a live account.
- Each run uses a fresh, headless profile. Your own cookies and logins are not used unless you pass `--storage-state`. Treat that file like a password and keep it out of git.
- The MCP server opens `http(s)` pages, and `.html` files inside the folder it was started in. It refuses other local files.
- Text on a captured page ends up in what the agent reads (element labels, and the image). As with any browsing tool, a hostile page could try to instruct the agent. Capture pages you trust.
- Nothing is uploaded, and there is no telemetry.

Fixes go into the latest release.
