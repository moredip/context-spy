# Roadmap

## v0: Steel thread

**Status:** Complete.

A proof of concept: the smallest end-to-end path from Claude Code, through the
proxy, to something you can see in a browser. Nothing is parsed or interpreted.

### Scope

- `npm start` starts one local process that runs two servers, each on its
  own port:
  - A pass-through proxy to `https://api.anthropic.com`. You point Claude Code
    at it with `ANTHROPIC_BASE_URL=http://localhost:<port> claude`.
  - A web UI, on a separate port so that UI routes never clash with API
    paths.
- The proxy forwards every request and response unchanged, including streamed
  (SSE) responses, so Claude Code behaves exactly as it would without the
  proxy.
- Each exchange is kept in memory: method, path, timestamp, request body, and
  raw response body.
- The web UI lists the captured exchanges, newest first. Click one to see the
  raw request and response.
- Auth headers (`x-api-key`, `authorization`) are never stored or displayed.

### Out of scope

Parsing, persistence, live updates (refreshing the page is fine), and styling.

### Done when

You can run a short Claude Code session through the proxy, open the UI, and
read the raw JSON that Claude Code sent for each turn.

## v0.1: Make the traffic readable

**Status:** Complete.

In v0.1, the UI starts explaining the traffic instead of only showing it. The
main thing to teach is that **every request resends the whole conversation**.
The context window is rebuilt from scratch on every turn, and it keeps growing.

### Scope

1. **Decoded request view.** Split each request into its parts: model, system
   prompt, tool definitions, and messages. Show the messages as a readable
   conversation instead of raw JSON.
2. **Reassembled responses.** Rebuild each streamed SSE response into the
   final message: text, tool calls, and stop reason.
3. **"What's new" diff.** For each request, show only the messages added since
   the previous request in the same conversation. This makes the turn-by-turn
   loop visible: user message, then tool call, then tool result, then the next
   request.
4. **Basic classification.** Label requests that aren't part of the main
   conversation, such as the small side calls that Claude Code makes to
   generate titles or check quotas. Without labels, these calls make the
   request list confusing.
5. **Saving captures.** Write captured exchanges to disk, so a session
   survives a restart and can be loaded and viewed again later.

### Deferred to later versions

- ~~A wrapper command~~ **Done.** `npx context-spy claude [args...]` starts the
  proxy and the web UI, and then runs Claude Code through them. For details,
  see the [README](../README.md#run-claude-code-through-context-spy).
- Support for an existing `ANTHROPIC_BASE_URL` in the wrapper command. Today,
  `context-spy claude` reports an error if the variable is already set.
  Instead, it could use that address as the proxy's upstream.
- Grouping requests into sessions, and showing subagents as a tree under the
  conversation that started them.
- Detecting compaction and showing what the context looked like before and
  after.
- ~~Token counts~~ **Done.** The detail header and the response show exact
  usage totals. The **Request** and **Summary** tabs and the conversation
  stack show estimated token counts for each part, and a minimap beside the
  stack shows the whole conversation to scale. For details, see the
  [README](../README.md#token-counts).
- Cost estimates.
- A chart of context size over time. The UI shows each request's token counts
  but not how they change across a conversation.
- Exact per-part token counts, using the `count_tokens` API. The per-part
  numbers are estimates scaled to the exact total in the response's `usage`.
- Context size as a percentage of the context window.
- Live updates in the UI.
- Transparent mode: an optional `HTTPS_PROXY` mode with a restricted local
  certificate authority, so that Claude Code behaves exactly as it does
  without context-spy. See
  [How Claude Code behaves differently through
  context-spy](base-url-differences.md).

### Answered questions

- **How do we tell which requests belong to the same conversation?** By
  comparing message prefixes, with two differences ignored: the
  `cache_control` breakpoint, which moves on every request, and content that
  switches between a string and a list of blocks. Requests must also have
  the same `session_id` in `metadata.user_id`. Prompt-suggestion side calls
  also resend the conversation, so they're detected by their
  `[SUGGESTION MODE` instruction and kept out. For details, see
  [What Claude Code's traffic looks like](traffic-notes.md).
- **Should v0.1 show the full system prompt?** It shows a preview of each
  long system block, with one click to show the full text. The What's new
  tab lists the system prompt as resent unchanged, with a link to it.

## Ideas

Ideas that aren't scheduled for a version yet.

### Save captures automatically

**Status:** Done.

context-spy now writes every exchange to `~/.context-spy/sessions/` as it
finishes, in a directory for its Claude Code session. For details, see
[Recorded sessions](../README.md#recorded-sessions).

### Summarize sessions in an index file

The session list reads at least one exchange file for each session to find
its first prompt, so it gets slower as sessions pile up. Instead,
context-spy could keep an `index.json` with a summary of each session. The
file holds only derived data, so context-spy can rebuild it from the
exchange files when it's missing or out of date.

### Compress recorded exchanges

Every request resends the whole conversation, so recorded sessions grow fast.
If disk use becomes a problem, context-spy could compress each exchange
file with `zlib`. The format version lets the reader handle both kinds.

### Import old capture files

Files that you saved with the old **Save capture** button are still in
`~/.session-xray/captures/`, but the UI can't open them. A one-time import
into the sessions directory is possible if they turn out to matter.

### Link the message strip to the blocks

The message strip at the top of the detail pane shows every block in the
current exchange. Make each square a link that scrolls to its block.

This might no longer apply. The conversation stack already shows every block,
and the detail pane's minimap, which this idea copied, is gone.

### Organize the UI around conversations

**Status:** Done.

The exchange list is replaced by a conversation stack: one tab per
conversation, and the conversation's blocks, grouped by the exchange that
added them. For details, see [Read the traffic](../README.md#read-the-traffic).

### Merge request and response into one tab

The detail pane has separate tabs for the request and the response. Instead,
show the response at the bottom of the request section, so you can read what
the model was given and what it said back in one place.

### Rethink how you move from the session list to a session

The UI shows three columns side by side: sessions, the selected session's
exchanges, and the detail pane. Once you pick a session and start reading
its exchanges, the session column takes up space without helping. Instead,
treat the session list and a single session as separate views. Picking a
session opens it full width, and a back link or breadcrumb returns you to
the list.

### Cut the wordy text in the UI

The UI has a lot of explanatory text, such as long labels, tooltips, and
paragraphs that describe what a view shows. Much of it repeats what the
layout already makes clear. Go through each view, remove text that doesn't
earn its place, and shorten the rest.

### Time the session API with Server-Timing

When a session is slow to open, it isn't clear where the time goes. The
session API could send a `Server-Timing` header that breaks the request into
steps: reading the exchange files, merging the in-progress exchanges,
sorting, and serializing the JSON. Chrome DevTools shows these steps in the
request's **Timing** tab. To separate disk time from parse time,
`sessions.read()` would need to take an optional object that collects
timings. The header only covers the server, so measuring the browser's work
would also need `performance.mark` calls in `app.js`.

### Show how sessions relate

Some sessions are related to others. A subagent runs its own conversation
for a parent session, and a resumed session continues an earlier one. The UI
shows each session on its own. Instead, show how sessions relate, and let you
move between them, for example from a subagent to its parent and back.
