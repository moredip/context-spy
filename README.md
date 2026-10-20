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

## Status

This project is in early development. Setup and usage instructions will follow.
