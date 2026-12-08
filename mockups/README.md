# UI mockups

Clickable mockups of the v0 and v0.1 web UI. They're plain HTML, CSS, and
JavaScript with no build step. Open the files straight from disk:

- `v0/index.html`: the steel-thread UI.
- `v0.1/index.html`: the "make the traffic readable" UI.

Both mockups read the same hardcoded session from `sample-data.js`.

## The sample session

`sample-data.js` is a real capture of a short interactive Claude Code session
(version 2.1.339), anonymized and trimmed. It has eight exchanges:

| # | What it is | Response |
|---|---|---|
| 1 | Connectivity check: `HEAD /api/hello` | `200`, no body |
| 2 | Side call: quota check (`max_tokens: 1`, content `"quota"`) | `429` rate-limit error |
| 3 | Side call: title generation for the first prompt | `{"title":"Retry.js summary"}` |
| 4 | Main, request 1: "Read retry.js and summarize it in one sentence." | `Read` tool call |
| 5 | Main, request 2: same history plus the `tool_result` | thinking, text, `end_turn` |
| 6 | Side call: prompt suggestion, which resends request 5's conversation | `"make it handle async functions too"` |
| 7 | Main, request 3: the whole history plus a second prompt | text, `end_turn` |
| 8 | Side call: prompt suggestion, aborted when the session closed | partial stream |

Names, email addresses, paths, and IDs are replaced. The organization's own
MCP tools are replaced with one generic example, long texts such as the
system prompt are cut short, and thinking signatures are shortened. For what
the real traffic taught us, see
[`docs/traffic-notes.md`](../docs/traffic-notes.md).

The v0.1 mockup predates the real capture. It skips the exchanges it can't
read, such as the connectivity check and the error, and it doesn't know about
system messages or prompt suggestions. The real UI in `src/ui` handles all of
them.

## v0.1 design decisions

**The "What's new" tab is the default view for main-conversation requests.**
It answers the main lesson first: a banner says how many messages the request
resends and how many are new, and a strip shows one square per message, with
new messages in color. Below that, the system prompt, the tools, and the
earlier messages are listed as "resent unchanged", and only the new messages
are shown. The model's reply follows, with a note about which later request
it comes back in.

**Each new message says where it came from.** For example, "the response to
#3, sent back as history", or "Claude Code ran the tool locally and sends the
output back as a user message". This explains the loop without needing a
separate diagram.

**Conversation grouping (open question).** The mockup compares message
prefixes: a request continues a conversation if an earlier request's messages
are a prefix of its own. The comparison ignores `cache_control`, which would
otherwise break it. Each list row shows "Conversation A · turn N". The Request
tab points out that `metadata.user_id` seems to contain a session ID, which
might be a simpler signal. Real traffic should settle this.

**System prompt (open question).** Long system blocks are collapsed to a
preview of a few lines, with one click to show the full text. The choice is
remembered across requests. The preview stays visible because seeing the
prompt is part of the lesson. On the What's new tab, the system prompt is
listed as unchanged, with a link to view it.

**Side calls** are short, gray rows labeled "Side call" with a guessed purpose
(quota check, title generation). They have no What's new tab, and their detail
view explains why they aren't part of the conversation. A checkbox hides them
from the list.

**Save and load** are buttons in the top bar. Save shows a toast with the file
path it would write. Load opens a list of saved captures in
`~/.session-xray/captures/`. Picking one changes the source indicator from
"Capturing on localhost:8787" to "Viewing <file>", with a link back to live.
Neither one reads or writes files.

**No token counts or sizes**, as agreed for v0.1. The strip shows message
count only.

The URL hash holds the selected exchange and tab, for example
`v0.1/index.html#6/request`. The up and down arrow keys move through the list.
