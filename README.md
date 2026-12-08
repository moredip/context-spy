# session-xray

See what Claude Code is really doing.

session-xray is a small standalone Node.js app that sits between Claude Code and
the Anthropic API as a local proxy. It captures the traffic that passes through
it and shows that traffic in a web UI on `localhost`, so you can watch Claude
Code's work in real time.

## Why this exists

session-xray is a teaching tool. It's for engineers who want to know exactly
what Claude Code sends to the model and why. With it, you can see the
following:

- **Context management:** what goes into each request, how the context window
  fills up, and what that costs.
- **Session management:** how a conversation is carried from one turn to the
  next.
- **Compaction:** what happens when the context gets too large, and what
  survives in the summary.
- **Subagents:** when Claude Code starts a subagent, what context the subagent
  gets, and what comes back to the main conversation.

When you can see how context is built and managed, you can see why it matters,
and you can work with Claude Code more effectively.

## How it works

1. Start session-xray with `npm`. It starts a local proxy and a web UI.
2. Point Claude Code at the proxy instead of the Anthropic API.
3. Use Claude Code as usual, and watch the traffic in your browser.

## Usage

You need Node.js 20 or later. session-xray has no dependencies, so there's
nothing to install.

1. Start session-xray:

   ```sh
   npm start
   ```

   It starts two servers on `localhost`: the proxy on port 8787 and the web UI
   on port 8788.

2. In another terminal, start Claude Code with the proxy as its API address:

   ```sh
   ANTHROPIC_BASE_URL=http://localhost:8787 claude
   ```

3. Use Claude Code as usual. To see the captured traffic, open
   [http://localhost:8788](http://localhost:8788) and refresh the page to see
   new requests.

Captures are kept in memory only, so they're lost when you stop session-xray.
Auth headers are never stored or shown.

Through session-xray, Claude Code skips a few calls that it makes only to
Anthropic's own API address, such as fetching managed settings and
organization policy. The conversation traffic is unaffected. For details, see
[How Claude Code behaves differently through
session-xray](docs/base-url-differences.md).

### Configuration

| Environment variable | Default | Purpose |
|---|---|---|
| `XRAY_PROXY_PORT` | `8787` | Port for the proxy. |
| `XRAY_UI_PORT` | `8788` | Port for the web UI. |
| `XRAY_UPSTREAM` | `https://api.anthropic.com` | Where the proxy forwards requests. |

Both servers listen on `127.0.0.1` only. Claude Code sends your credentials
to the proxy over plain HTTP, so the proxy must not be reachable from other
machines. The proxy's own connection to the Anthropic API uses HTTPS as usual.

### Run the tests

```sh
npm test
```

## Status

This project is in early development. v0, the steel thread described in
[`docs/ROADMAP.md`](docs/ROADMAP.md), shows raw traffic without interpreting it.
