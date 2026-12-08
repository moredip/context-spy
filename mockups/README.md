# UI mockups

Clickable mockups of the v0 and v0.1 web UI. They're plain HTML, CSS, and
JavaScript with no build step. Open the files straight from disk:

- `v0/index.html`: the steel-thread UI.
- `v0.1/index.html`: the "make the traffic readable" UI.

Both mockups read the same hardcoded session from `sample-data.js`.

## The sample session

Six exchanges, all `POST /v1/messages?beta=true`:

| # | What it is | Response |
|---|---|---|
| 1 | Side call: quota check at startup (1 token, not streamed) | `max_tokens` |
| 2 | Side call: title generation for the first prompt | `{"isNewTopic": true, ...}` |
| 3 | Main, turn 1: "What does the retry logic in src/client.js do?" | thinking, text, `Read` tool call |
| 4 | Main, turn 2: same history plus the `tool_result` | text, `end_turn` |
| 5 | Side call: title generation for the second prompt | `{"isNewTopic": false, ...}` |
| 6 | Main, turn 3: the whole history plus a second prompt | thinking, text, `Edit` tool call |

The data is written from memory and isn't confirmed. Replace it with a real
capture once v0 works. Details to check against real traffic:

- Whether the quota check and the title call exist, and what they look like.
- Where CLAUDE.md content goes. The sample puts it in a `<system-reminder>`
  text block at the start of the first user message.
- How `cache_control` moves between requests. The sample moves the
  breakpoint to the last block of the newest message, so earlier messages
  aren't byte-for-byte identical between requests.
- The format of `metadata.user_id`, and whether it includes a session ID.

Responses are stored as raw SSE text, as the proxy would store them. The v0.1
mockup parses and reassembles that text, so `v0.1/app.js` is also a first
sketch of the parsing logic.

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
