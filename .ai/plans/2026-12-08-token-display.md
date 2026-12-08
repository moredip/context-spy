# Plan: show how many tokens each part of the context uses

This plan covers the "Token counts" item that `docs/ROADMAP.md` defers from
v0.1: a usage total for each request, and the size of each part of the
context. It also adds a context minimap: a narrow bar beside the detail pane
that shows the whole context to scale and marks the part you're
looking at.

## Goal

When you open a conversation request, you can see:

- How many tokens the whole request sends.
- About how many tokens each part takes up: each system block, the tool
  definitions, and each message.
- A minimap of the whole context, drawn to scale, with the part that's on
  screen marked. You click the minimap to jump to a part.

The lesson that this adds to v0.1's lesson: the new messages in a request are
a sliver at the bottom of a large context, and most of that context is the
system prompt and tool definitions, resent on every turn.

## Where the numbers come from

### Exact totals from the response

Every Messages API response reports `usage`, in `message_start` and again in
`message_delta`. `reassemble()` already merges both into
`response.message.usage`. From the sample capture (request 2):

```
input_tokens: 2, cache_creation_input_tokens: 37869,
cache_read_input_tokens: 18546, output_tokens: 79
```

The tokens the request sent are
`input_tokens + cache_creation_input_tokens + cache_read_input_tokens`. That
total is exact. It's there for complete responses, and also for aborted
streams, because `message_start` arrives first. It's missing for errors,
such as the `429` quota check, and for pending requests.

### Estimates for each part, scaled to the exact total

The API doesn't report how tokens are split across parts, so session-xray
estimates the split:

1. Estimate each part from its size: about 4 characters per token for prose,
   and about 3 for JSON such as tool schemas and tool inputs, which tokenize
   more densely.
2. If the response reports an exact total, scale every estimate by
   `exact / sum of estimates`, so that the parts add up to the real number.
   Only the ratios between parts depend on the heuristic.
3. If there's no exact total, show the raw estimates, marked as estimates.

Because of the scaling, a part's number is labeled `≈`, and only totals from
`usage` are shown without it. This meets the "fairly accurate, not exact"
bar.

Known gaps in the estimate, which the scaling hides in the totals but not in
each part:

- The API adds tokens of its own, such as the tool-use instructions it adds
  when `tools` is set. Scaling spreads those across all parts.
- Thinking blocks sent back as history hold only an encrypted signature. Its
  length is a poor guide to its token cost. Count the signature length, and
  treat thinking as the least reliable part.
- Images: estimate a fixed amount per image, such as 1,500 tokens, because
  the dimensions aren't easy to read from base64.

If the scale factor is far from 1, for example outside 0.5–2, the heuristic
is clearly off for this request. Still show the scaled numbers, but add a
note.

### Rejected: calling `count_tokens`

The API's `/v1/messages/count_tokens` endpoint gives exact counts for any
content. Calling it for each part would mean the UI server sends your
prompts to the API with your credentials, which the proxy never stores. It
also adds cost and latency to viewing a capture. The estimates are good
enough for teaching.

### Cache boundary

`cache_read_input_tokens` says how much of the start of the context was read
from the prompt cache. With the estimated breakdown, session-xray can place
that boundary within the context: "everything above this line came from the
cache". This is cheap once the breakdown exists, and it explains why
resending the whole conversation is affordable.

### No context window percentage

session-xray shows absolute token counts, not a percentage of the context
window. The request body names the model, but the same model can run with
more than one window size. Claude Code chooses the larger window with an
`anthropic-beta` request header, and the proxy doesn't store headers.
Storing that header only to show a percentage isn't worth a proxy change
yet. The lesson is about proportions inside the context, and those don't
need the window size. A percentage can come later if it turns out to be
useful.

## Order of the parts

The model reads the context in this order: tools, then system, then
messages. That's also the order of the cache prefix. The Request tab
currently shows the system prompt before the tools.

The plan changes the Request tab to the model's order (tools, system,
messages), so that the minimap, the cache boundary, and the page all read
top to bottom in the same order. Without that change, the minimap's "you are
here" marker would split into two pieces on the Request tab.

## Design

### New module: `src/ui/tokens.js`

No DOM code, like `analysis.js`, so it runs in the Node tests.

- `estimateTokens(value)`: the character heuristic, for a string or a JSON
  value.
- `usageOf(item)`: reads `response.message.usage` and returns
  `{ input, cacheRead, cacheWrite, uncached, output, thinking }`, or `null`.
- `contextBreakdown(item)`: returns
  `{ segments, total, exact, scale, cacheBoundary }`. Each segment is
  `{ id, kind, label, tokens, isNew }`:
  - One segment for each tool definition, so that a large tool, such as an
    MCP tool with a long description, stands out.
  - One segment for each system block.
  - One segment for each message. `isNew` comes from `item.newFrom`.
  - `id` matches an anchor in the rendered page, for example `seg-tool-3`,
    `seg-system-1`, or `seg-msg-12`.

`analyze()` attaches the breakdown to each main and side item as
`item.tokens`, so it's computed once for each capture load.

### Token labels in the views (`views.js`)

- **List rows:** the request's total, for example `57k`, at the right of the
  top line of each conversation row and side call row.
- **Detail header meta:** `56.8k in · 79 out`, plus `56.4k from cache` when
  it's not zero.
- **What's new lesson:** "This request sends ≈56.8k tokens. Only ≈170 are
  new since #5." This is the token version of the existing message-count
  sentence.
- **What's new, "Resent unchanged" list:** a token count on each line: the
  system prompt, the tool definitions, and the earlier messages.
- **Request tab:** a token count on each section heading
  (`Tools · 25 · ≈14.2k tokens`), each tool's summary row, each system
  block's label, and each message head.
- **Response:** output tokens, and thinking tokens from
  `output_tokens_details.thinking_tokens` when it's there.

Format numbers as `840`, `4.2k`, or `57k`. Exact totals have no `≈`.

### The context minimap

A vertical bar, about 64px wide, on the right edge of the detail pane. It
stays in place while the detail pane scrolls. It's shown on the What's new
and Request tabs for main requests, and for side calls that resend a
conversation, such as prompt suggestions.

- **Header:** the request's total, for example `57k`.
- **Bar:** one segment for each part, from top to bottom in model order, and
  each segment's height in proportion to its tokens. The bar's full height
  is the request's own total, so small contexts stay readable. Colors reuse the
  existing variables: `--tool` for tool definitions, `--system` for the
  system prompt, and the message colors from the strip for messages.
  Unchanged parts are faded and new parts are full color, as in the strip.
- **Tiny parts:** at 57k tokens in a 600px bar, 1px is about 95 tokens, so a
  short prompt is invisible. Draw tiny segments at true scale, but give new
  messages a marker on the bar's edge so they can always be found.
- **Cache boundary:** a dashed line at `cacheBoundary`, labeled "cached
  above".
- **Viewport marker:** a translucent box over the segments that are visible
  in the detail pane, like the box on VS Code's minimap. Hovering a segment
  shows its label and token count.
- **Click:** scrolls the detail pane to the segment. On the What's new tab,
  some segments aren't on the page: clicking an earlier message turns on
  "Show" for earlier messages and scrolls to it, and clicking a tool or
  system segment switches to the Request tab and scrolls there.

`views.js` renders the minimap HTML from `item.tokens` (testable in Node).
`app.js` does the DOM work: it lays out the segments against the bar's
height, updates the viewport box on scroll and resize with a
`requestAnimationFrame`-throttled handler, and handles clicks. It finds the
on-screen segments through the `data-seg` anchors that the views add to each
message, system block, and tool.

Below the narrow-screen breakpoint, hide the minimap and keep the inline
labels.

## Steps

Each step is a working commit with tests, per `AGENTS.md`.

1. **`tokens.js` and tests.** The heuristic, `usageOf`, `contextBreakdown`,
   and scaling. Attach `item.tokens` in `analyze()`. Tests use small
   synthetic requests with known sizes, not only the sample capture: the
   sample's long texts are trimmed but its `usage` numbers are real, so its
   scale factors are far from 1.
2. **Totals.** Usage in the list rows, the detail header, and the response
   section.
3. **Request tab in model order, with labels and anchors.** Reorder the
   sections to tools, system, messages. Add token labels and `data-seg`
   anchors. Update the README's description of the tabs.
4. **What's new labels.** The token lesson sentence and the counts in the
   "Resent unchanged" list.
5. **Minimap, static.** Rendered segments, colors, new-message markers, the
   cache boundary, hover text, and click-to-scroll.
6. **Minimap, viewport marker.** Scroll syncing, and the What's new click
   behavior for parts that aren't on the page.
7. **Docs.** Update the README and the roadmap.

Steps 1–4 are useful by themselves. The minimap (5–6) can follow.

## Out of scope

- A chart of context size over time across a conversation. The roadmap
  lists it with token counts, and `item.tokens` makes it straightforward, so
  it's a good follow-up.
- Cost estimates.
- Exact counts from `count_tokens`.
- A percentage of the context window. See
  [No context window percentage](#no-context-window-percentage).
