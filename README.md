# context-spy

See what Claude Code is really doing.

context-spy is a small standalone Node.js app that sits between Claude Code and
the Anthropic API as a local proxy. It captures the traffic that passes through
it and shows that traffic in a web UI on `localhost`, so you can watch Claude
Code's work in real time.

![A tour of context-spy: pick a session, click blocks in the conversation stack, step through requests, hover the minimap, and open the Request and Response tabs.](docs/images/tour.gif)

## Try it now

1. Start Claude Code through context-spy:

   ```sh
   npx context-spy claude
   ```

   The web UI opens in your browser. If it doesn't, see [When the browser
   doesn't open](#when-the-browser-doesnt-open).

2. Use Claude Code as usual, and watch the traffic in the web UI. To see new
   requests, click the refresh icon at the top of the page.

## Why this exists

context-spy is a teaching tool. It's for engineers who want to know exactly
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

## Usage

You need Node.js 20 or later. context-spy has no dependencies, so `npx`
runs it without a separate install.

There are two ways to use it:

- [Run Claude Code through context-spy](#run-claude-code-through-context-spy)
  with one command. The proxy and the web UI stop when Claude Code exits.
- [Run context-spy on its own](#run-context-spy-on-its-own), so that it keeps
  running across Claude Code sessions, or to look at recorded sessions.

### Run Claude Code through context-spy

```sh
npx context-spy claude [args...]
```

This command starts the proxy and the web UI, prints the UI's address, and
then starts Claude Code with the proxy as its API address. Arguments after
`claude` go to Claude Code unchanged, for example
`npx context-spy claude --continue`.

- **Browser:** when an interactive session starts, the UI opens in your default
  browser. To turn that off, set `CONTEXT_SPY_NO_BROWSER=1`.
- **Ports:** each run uses free ports, so the UI's address changes every time
  and you can run several sessions at once. To choose the ports, see
  [Configuration](#configuration).
- **Output:** context-spy prints its own messages to stderr, so you can pipe
  the output of `npx context-spy claude -p "..."`.
- **Exit:** when Claude Code exits, the proxy and the UI stop, and context-spy
  exits with Claude Code's exit code. If a signal stopped Claude Code, the exit
  code is 128 plus the signal number. The session is recorded, so to see it
  again, run `npx context-spy`.

#### When the browser doesn't open

context-spy doesn't open the browser in these cases:

- You set `CONTEXT_SPY_NO_BROWSER`.
- The run isn't an interactive session in this terminal. Examples are
  `claude -p`, piped input or output, `--version`, `--bg`, and subcommands such
  as `claude mcp`.
- You're connected over SSH, where the browser would open on the remote machine.
- You're on Linux without a graphical display, or on an operating system other
  than macOS or Linux.

context-spy still prints the UI's address, but Claude Code's screen can cover
it. To know the address in advance, choose the port:

```sh
CONTEXT_SPY_UI_PORT=9000 npx context-spy claude
```

Then open `http://localhost:9000` while Claude Code is running. Over SSH,
forward the port first, for example with `ssh -L 9000:localhost:9000 <host>`.
Only one session at a time can use a given port.

If context-spy tries to open the browser and that fails, Claude Code isn't
affected, and context-spy prints the reason after Claude Code exits.

#### Unsupported setups

If `ANTHROPIC_BASE_URL` is already set, in your environment or in a Claude Code
settings file, the command tells you where and doesn't start Claude Code. It
doesn't check managed settings or a file that you pass with `--settings`. If
one of those sets the variable, Claude Code's traffic can bypass context-spy.

**Amazon Bedrock and Google Vertex AI aren't supported.** context-spy works with
the Anthropic API only. The command doesn't check whether Claude Code is set up
to use one of these providers, for example with `CLAUDE_CODE_USE_BEDROCK` or
`CLAUDE_CODE_USE_VERTEX`. If it is, context-spy might not capture its traffic.

### Run context-spy on its own

1. Start context-spy:

   ```sh
   npx context-spy
   ```

   To run it from a clone of this repository instead, run `npm start`.

   It starts two servers on `localhost`: the proxy on port 8787 and the web UI
   on port 8788.

2. In another terminal, start Claude Code with the proxy as its API address:

   ```sh
   ANTHROPIC_BASE_URL=http://localhost:8787 claude
   ```

3. Use Claude Code as usual. To see the captured traffic, open
   [http://localhost:8788](http://localhost:8788). To see new requests, click
   the refresh icon next to "context-spy" at the top of the page.
   context-spy records every exchange to disk, so you can look at it again
   after you stop context-spy. For details, see [Recorded
   sessions](#recorded-sessions).

### Read the traffic

The column on the left lists your recorded sessions, newest activity first.
Each row shows the session's first prompt, the time of its last activity, and
its number of exchanges. Click a session to see its conversation next to it.

The middle column shows the conversation as a stack of blocks, as it stands
at its latest request. The tool definitions come first, then the system
prompt, then one block per message, then the latest response. Each block
shows its role, a short description, a preview, and its token count. Blocks
are grouped by the exchange they came from, for example "#5 · request 2":

- A prompt or tool result belongs to the exchange that first sent it.
- An assistant reply belongs to the exchange whose response generated it,
  not to the next request, which only resends it.

Click a block to open its exchange. The stack highlights the blocks that the
exchange sent, marked **NEW**, and the reply it generated, marked
**RESPONSE**. Blocks above them are the history the exchange resent, and
faded blocks below them were added later. The conversation only grows at the
bottom, and each request resends everything above its own blocks. To move
along the conversation's requests, press the up and down arrow keys.

A session usually has one conversation, but a subagent or a compaction starts
a new one. When a session has more than one, a tab above the stack selects
each conversation. Requests that aren't conversation turns, such as title
generation and prompt suggestions, are listed under the stack. If a request
was retried, the stack shows only the requests that led to the latest one.

A thin minimap runs down the left of the stack. It shows every block to scale
with its tokens, and ticks such as 50k and 100k mark the scale:

- The selected exchange's blocks are wider, and dashed lines connect them to
  their cards.
- A box shows the part of the conversation that's on screen.
- Hold the pointer over the minimap to see what a block is, for example
  "Tool result · Read src/cli.js". Click it to select that block's exchange.

The detail pane on the right shows the selected exchange. Its **Summary** tab
shows that Claude Code resends the whole conversation on every request,
which parts are unchanged since the previous request, and which messages are
new. The other tabs show the decoded request, the response rebuilt from the
stream, and the raw bodies.

The **Request** tab lists the request in the order the model reads it: tools,
then the system prompt, then messages. This is also the order of the prompt
cache prefix.

#### Token counts

Some token numbers are exact, and some are estimates:

- **Exact:** the totals. The `usage` object in the response reports them, and
  context-spy shows them as they are. The detail header shows each request's
  total input and breaks it down, for example
  `57k in · 32 out · 57k from cache`. The response shows its output tokens
  and thinking tokens.
- **Estimated:** the size of each part. The API doesn't report a count per
  part, so context-spy estimates each tool, system block, and message from
  its text and marks the result with `≈`, such as "≈14.2k tokens". It
  assumes about 4 characters per token for prose, about 3 for JSON, and 1,500
  tokens per image. It then scales the estimates so they add up to the exact
  total. When the scaling is large, the **Request** tab says so. Treat the
  per-part numbers as approximate.

context-spy doesn't call the token counting API, and it doesn't show the
context as a percentage of the context window.

On the **Summary** tab, a sentence at the top turns the totals into a
lesson, for example "This request sends 57k tokens. Only ≈170 are new
since #5." Below it, a bar splits the exact input total by what the prompt
cache did with it: **Cache read**, **Cache write**, and **Not cached**. Each
"Resent unchanged" line also shows how many tokens it resends.

### Recorded sessions

context-spy records every exchange. There's no setting to turn it on and
nothing to save. When an exchange finishes, context-spy writes it to
`~/.context-spy/sessions/<session-id>/`, one JSON file per exchange. The file
name is `<start time>_<api id>.json`. To use another location, set
`CONTEXT_SPY_SESSIONS_DIR`.

`<session-id>` is Claude Code's own session ID. It's the same ID that names
the transcripts in `~/.claude/projects/`. Exchanges that don't belong to a
session, such as requests that don't come from Claude Code, go in
`_no-session/`.

context-spy doesn't record or show the connectivity check that Claude Code
makes each time it starts, a request to `/api/hello`. It still forwards the
check, so Claude Code isn't affected.

If you resume a session with `claude --continue`, the new exchanges go in the
same directory, so the session appears as one session in the UI, even when it
spans several runs of context-spy.

In the UI, click the refresh icon next to "context-spy" at the top of the
page to reload the session list and the selected session. To keep the
selection when you reload the page, context-spy puts the session ID in the
URL, as `?session=<id>`.

#### Privacy

The files contain your prompts, code, and file contents. context-spy creates
the directories with mode `0700` and the files with mode `0600`, so only you
can read them. Read a session before you share it. Auth headers are never
stored or shown.

#### Disk space

context-spy never deletes anything that it recorded. Every request resends
the whole conversation, so the directory grows fast. A sample session with 11
exchanges took 3.3 MB. To free space, delete session directories yourself.

#### Limits

- An exchange that's still in progress when you stop context-spy is lost. With
  `context-spy claude`, an exchange that's still in progress when Claude Code
  exits is recorded as aborted.
- If a write fails, for example because the disk is full, context-spy logs
  the error and keeps proxying. Claude Code isn't affected.

#### Files from earlier versions

context-spy used to be called session-xray, and it recorded sessions to
`~/.session-xray/sessions/`. context-spy can't open those sessions.

Earlier versions also had **Save capture**, **Load capture…**, and **Choose
file…** buttons. They're gone. Files that you saved to
`~/.session-xray/captures/` are still there, but the UI can't open them.

### Calls that Claude Code skips

Through context-spy, Claude Code skips a few calls that it makes only to
Anthropic's own API address, such as fetching managed settings and
organization policy. The conversation traffic is unaffected. For details, see
[How Claude Code behaves differently through
context-spy](docs/base-url-differences.md).

### Configuration

| Environment variable | Default | Purpose |
|---|---|---|
| `CONTEXT_SPY_PROXY_PORT` | `8787`, or a free port with `context-spy claude` | Port for the proxy. |
| `CONTEXT_SPY_UI_PORT` | `8788`, or a free port with `context-spy claude` | Port for the web UI. |
| `CONTEXT_SPY_NO_BROWSER` | Not set | With `context-spy claude`, any value, such as `1`, stops the web UI from opening in your browser. |
| `CONTEXT_SPY_UPSTREAM` | `https://api.anthropic.com` | Where the proxy forwards requests. |
| `CONTEXT_SPY_SESSIONS_DIR` | `~/.context-spy/sessions` | Where context-spy records sessions. |

Both servers listen on `127.0.0.1` only. Claude Code sends your credentials
to the proxy over plain HTTP, so the proxy must not be reachable from other
machines. The proxy's own connection to the Anthropic API uses HTTPS as usual.

### Run the tests

```sh
npm test
```

## Status

This project is in early development. v0.1, described in
[`docs/ROADMAP.md`](docs/ROADMAP.md), makes the traffic readable and records
every session to disk. For what Claude Code's traffic looks like, see
[`docs/traffic-notes.md`](docs/traffic-notes.md).
