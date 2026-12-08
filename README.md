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
   [http://localhost:8788](http://localhost:8788). To see new requests, click
   **Refresh**.

### Read the traffic

The list on the left shows every request, newest first. Requests that belong
to the same conversation are labeled, for example "Conversation A · request
3". Requests that aren't conversation turns are labeled as side calls, such
as title generation and prompt suggestions. To hide them, select
**Conversations only**.

Click a conversation request to open its **What's new** tab. It shows that
Claude Code resends the whole conversation on every request, which parts are
unchanged since the previous request, and which messages are new. The other
tabs show the decoded request, the response rebuilt from the stream, and the
raw bodies.

The **Request** tab lists the request in the order the model reads it: tools,
then the system prompt, then messages. Each section heading, tool, system
block, and message shows an estimated token count, such as "≈14.2k tokens". The
API reports only a total for the whole request, so session-xray estimates each
part from its text and scales the estimates to match that total. Treat the
per-part numbers as approximate. When the scaling is large, the tab says so.

### Save and load captures

Captures are kept in memory until you save them. To keep a session after you
stop session-xray, click **Save capture**. session-xray writes the capture to
`~/.session-xray/captures/` as a JSON file that only you can read.

To view a saved capture, click **Load capture…** and pick it from the list,
or click **Choose file…** to open a capture file from anywhere on disk. To
return to the live capture, click **Back to live**.

Captures contain your prompts, code, and file contents, so read a capture
before you share it. Auth headers are never stored or shown.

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
| `XRAY_CAPTURE_DIR` | `~/.session-xray/captures` | Where saved captures go. |

Both servers listen on `127.0.0.1` only. Claude Code sends your credentials
to the proxy over plain HTTP, so the proxy must not be reachable from other
machines. The proxy's own connection to the Anthropic API uses HTTPS as usual.

### Run the tests

```sh
npm test
```

## Status

This project is in early development. v0.1, described in
[`docs/ROADMAP.md`](docs/ROADMAP.md), makes the traffic readable and lets you
save captures. For what Claude Code's traffic looks like, see
[`docs/traffic-notes.md`](docs/traffic-notes.md).
