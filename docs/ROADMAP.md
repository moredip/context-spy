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

- A wrapper command, so you can run Claude Code through session-xray without
  changing environment variables or Claude Code settings. For example,
  `npx session-xray claude` starts the proxy and the web UI, and then starts
  Claude Code with `ANTHROPIC_BASE_URL` pointing at the proxy. Arguments after
  `claude` are passed through unchanged.
- Grouping requests into sessions, and showing subagents as a tree under the
  conversation that started them.
- Detecting compaction and showing what the context looked like before and
  after.
- ~~Token counts~~ **Done.** The list, the detail header, and the response
  show exact usage totals. The **Request** and **What's new** tabs show
  estimated token counts for each part, and a context minimap shows the
  whole context to scale. For details, see the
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
  without session-xray. See
  [How Claude Code behaves differently through
  session-xray](base-url-differences.md).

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
