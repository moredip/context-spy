# Handoff: UI mockups for v0 and v0.1

## Context

session-xray is a small Node.js app that runs as a local proxy between Claude
Code and the Anthropic API. It captures the traffic and shows it in a web UI on
`localhost`. It's a teaching tool: it shows engineers how Claude Code manages
context, sessions, compaction, and subagents.

Read these first:

- `README.md`: what the project is and why it exists.
- `docs/ROADMAP.md`: the scope of v0 and v0.1. The mockups should match it.

No application code exists yet. The repo has only the README, the roadmap, and
this directory.

## The task

Build two clickable UI mockups in this directory (`mockups/`):

1. **v0 mockup:** the steel-thread UI.
2. **v0.1 mockup:** the "make the traffic readable" UI.

The goal is to settle what the UI looks like and how it behaves before writing
the real app. The mockups aren't production code.

## Suggested approach

- Plain static HTML, CSS, and JavaScript, with no build step and no framework,
  so that you can open each file straight from disk. For example,
  `mockups/v0/index.html` and `mockups/v0.1/index.html`.
- Use hardcoded sample data in a shared file, for example
  `mockups/sample-data.js`, so both mockups show the same session.
- Make the sample data realistic. It should look like real Messages API
  traffic from a short Claude Code session. See "Sample data" below.

## v0 mockup

From the roadmap, v0 is deliberately minimal:

- A list of captured exchanges, newest first. Each row shows the method, path,
  timestamp, and status.
- Click a row to see the raw request body and the raw response body.
- The response is shown raw. For streaming calls, that means the SSE event
  text, not a reassembled message.
- No parsing, styling beyond basic readability, or live updates.

## v0.1 mockup

From the roadmap, v0.1 makes the traffic readable. The main lesson is that
**every request resends the whole conversation**. Mock up these items:

1. **Decoded request view.** Split each request into model, system prompt,
   tool definitions, and messages. Show the messages as a readable
   conversation, not JSON.
2. **Reassembled responses.** Show the final message rebuilt from the SSE
   stream: text, tool calls, and stop reason.
3. **"What's new" diff.** For each request, highlight only the messages added
   since the previous request in the same conversation.
4. **Basic classification.** Label side calls that aren't part of the main
   conversation, such as title generation, so they don't clutter the list.
5. **Saving captures.** Show where saving and loading would appear in the UI,
   for example a "Load capture" control. It doesn't need to work.

Token counts are out of scope for v0.1. Don't add token or size displays.

## Sample data

Each exchange is a `POST /v1/messages` request and its response. The request
body has these top-level fields:

- `model`, `max_tokens`, `stream: true`
- `system`: an array of text blocks
- `tools`: an array of `{ name, description, input_schema }`
- `messages`: an array of `{ role, content }`, where `content` is an array of
  blocks such as `text`, `tool_use`, `tool_result`, and `thinking`

A realistic short session has these exchanges:

1. A small side call, such as generating a session title.
2. The user's first message. The assistant replies with a `tool_use`, for
   example reading a file.
3. The same conversation plus the `tool_result`. The assistant replies with
   text and `stop_reason: "end_turn"`.
4. A second user message, which repeats the whole history again.

Streaming responses are SSE events: `message_start`, `content_block_start`,
`content_block_delta`, `content_block_stop`, `message_delta`, and
`message_stop`.

The exact shape of Claude Code's traffic isn't confirmed yet. Things like where
CLAUDE.md content goes, `<system-reminder>` tags, and which side calls Claude
Code makes are from memory. Treat the sample data as a plausible stand-in, and
expect to update it once v0 captures real traffic.

## Open questions to keep in mind

- How should the UI show which requests belong to the same conversation?
- Should the system prompt be shown in full, or collapsed by default? It's
  long, but seeing it is part of the lesson.
