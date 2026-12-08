# What Claude Code's traffic looks like

These notes come from real captures of Claude Code 2.1.339, taken through
session-xray in December 2026. One capture is a `claude -p` run with a
follow-up (`--continue`). The other is a short interactive session, which is
the basis for [`test/fixtures/sample-data.js`](../test/fixtures/sample-data.js). Claude
Code changes often, so treat these notes as a snapshot.

## Endpoints

- `HEAD /api/hello`: a connectivity check, with no body. Claude Code sends it
  at startup, and the interactive session sent it several times.
- `POST /v1/messages?beta=true`: everything else, including side calls. All
  of it is streamed (SSE) except the quota check.

## Side calls

Only interactive sessions make side calls. A `claude -p` run makes none.

- **Quota check.** `max_tokens: 1`, one user message with the content
  `"quota"`, no system prompt, no tools, not streamed. In our capture it got a
  `429` `rate_limit_error`, and Claude Code carried on normally.
- **Title generation.** A system prompt that starts "You are naming a coding
  session", `tools: []`, and one user message that wraps your first prompt in
  `<session>` tags. `output_config.format` asks for JSON with a `title` field.
- **Prompt suggestion.** After a turn ends, Claude Code resends the whole
  conversation, with the same system prompt and tools, plus one user message
  that starts `[SUGGESTION MODE: …]`. The reply is the grey suggestion in the
  prompt box. It's never added to the conversation, and the next real request
  continues from the request before the suggestion. Because it has tools, a
  plain "has tools" rule counts it as a conversation turn, so session-xray
  checks for the `[SUGGESTION MODE` prefix.

## The main conversation

- **Top-level fields:** `model`, `messages`, `system`, `tools`, `metadata`,
  `max_tokens`, `thinking`, `context_management`, `output_config`, `stream`,
  and in interactive sessions `safeguards`.
- **`system`** has three text blocks: a billing header
  (`x-anthropic-billing-header: cc_version=…`), a one-line identity, and the
  main system prompt.
- **System messages.** `messages` contains messages with `role: "system"`, not
  only `user` and `assistant`. The second message is a system message that
  starts with `# Environment` (working directory, platform, model) and also
  holds MCP server instructions. Some system messages carry extra fields such
  as `output_config`.
- **Tool changes.** When tools are added or removed mid-session, Claude Code
  sends a system message with `tool_addition` or `tool_removal` blocks instead
  of changing the `tools` list, probably so that the cached prefix stays
  valid.
- **Context in the first user message.** The first user message has
  `<system-reminder>` text blocks before your prompt: one with your email and
  the git status, and one with attribution instructions. The test project had
  no CLAUDE.md, so we haven't seen where its content goes.
- **Thinking** is `{"type": "adaptive", "display": "omitted"}` in `claude -p`
  and `{"type": "adaptive", "display": "updates"}` in an interactive session.
  In both captures, the response streamed thinking blocks with empty text and
  only a signature, so there was nothing to read.

## Telling conversations apart

- `metadata.user_id` is a JSON string:
  `{"device_id": "…", "account_uuid": "…", "session_id": "…"}`. A `--continue`
  run keeps the same `session_id`.
- Each request resends the earlier messages, but not byte for byte:
  - The `cache_control` breakpoint moves to the newest messages on every
    request.
  - A message's content can be a list with one text block in one request and
    a plain string in the next.

  session-xray ignores both differences when it compares messages. With
  those differences ignored, each request's messages start with the previous
  request's messages, so prefix matching works. session-xray also requires
  the same `session_id`, so two sessions that start with the same prompt stay
  apart.
