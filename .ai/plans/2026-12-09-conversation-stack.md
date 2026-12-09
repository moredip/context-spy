# Plan: show the session as a conversation stack

This plan replaces the time-sorted exchange list with a view of the whole
conversation. The conversation is shown as a vertical stack of blocks. Each
block is a tool-definitions block, the system prompt, or one message. Click a
block to open the exchange that produced it.

**Mockup:** `.ai/mockups/2026-12-09-conversation-stack.html`. Open it in a
browser. It's a self-contained static file with fake data. Treat it as the
spec for layout, styling, and interactions. Its JavaScript is throwaway, but
the CSS and the zoom and hover logic can be adapted. Ignore the mockup's
Readable / To scale toggle and its To scale mode. The real app has only the
Readable view. Also ignore the mockup's links between a `Task` call and the
subagent conversation it started.

## Goal

In the middle column, you see the conversation as it stands at its latest
request. Selecting an exchange shows the following:

- In the stack, the blocks that the exchange added are highlighted, along
  with the reply it generated. The history it resent is shown normally, and
  blocks that were added later are faded.
- On the left, a thin minimap shows every block to scale with its tokens. The
  selected blocks are widened, and dashed "zoom" lines connect them to their
  cards. A viewport box shows which part of the context is on screen.
- The detail pane works as it does now.

The lesson this view adds: the conversation only grows at the bottom, and
each request resends everything above its own blocks.

## Rules for attributing blocks

- A user prompt or tool result belongs to the exchange that **first sent**
  it.
- An assistant reply belongs to the exchange whose **response generated** it.
  It doesn't belong to the next request, which only resends it.
- The tool definitions and system prompt belong to the conversation's first
  exchange.
- The latest exchange's response is the last block in the stack, even though
  no request has resent it yet.

## Steps

Each step is one or more small commits on a feature branch. Run `npm test`
before each commit.

### 1. Build the stack data: `conversationBlocks(conv)` in `analysis.js`

Write this as a pure function, and test it in `test/analysis.test.js`.

- **Use one chain of requests.** Start from the conversation's last item and
  follow `prev` back to the first. Don't use `conv.items`. Several items can
  share one `prev`, for example retries or aborted requests. Those items
  aren't on the chain, so the stack doesn't show them.
- **Make the blocks.**
  - One block for all the tool definitions, and one for the system prompt.
    Combine the per-tool and per-system segments of
    `contextBreakdown()`.
  - One block per message in the last item's request.
  - One block for the last item's response message, if it has one.
- **Attribute each block by position, oldest item first.** Message positions
  `[item.newFrom, item.msgIds.length)` were introduced by `item`. If a later
  item has `changedCount > 0`, it rewrote some positions. Those positions
  belong to the later item, so it overrides the earlier attribution.
- **Attribute assistant messages.** If the message is at
  `item.prevReplyIndex`, attribute it to `item.prev`, the exchange that
  generated it. Otherwise, attribute it to the item that sent it, and mark it
  `inferred: true`.
- **Count tokens.** Take the counts from the last item's `tokens.segments`,
  which are already scaled to the exact total. For the final reply, use its
  `output_tokens`.
- **Give each exchange on the chain its range:** `{ first, replyIndex }`. The
  stack uses these to work out the selected exchange's three states:
  history, current, and later.
- **Test these cases:**
  - The sample fixture.
  - A retry branch.
  - A request with changed messages.
  - A compaction, which starts a new conversation.
  - A response that isn't complete or has an error, so there's no final
    reply.

### 2. Render the stack in `views.js` and replace the exchange list

- Add `renderStack(blocks, state)`.
  - Give each group of blocks a label: `#id · request n`.
  - Each card shows its role, a short descriptor, its token count, a
    two-line preview, and a token bar.
  - Add a **NEW** tag to blocks the selected exchange sent, and a
    **RESPONSE** tag to the reply it generated.
- Show one tab per conversation above the stack, as in the mockup. Selecting
  an exchange switches to its conversation.
- Move side calls to chips under the stack. Keep the existing `forkOf` link
  text in the detail pane.
- In `app.js`:
  - Clicking a block calls `select(key)` and doesn't scroll the stack.
  - Selecting an exchange from anywhere else, such as the detail pane or the
    arrow keys, scrolls its group into view.
  - The up and down arrows move along the chain.
- If the selected item isn't on the chain, such as a retry, or is a side
  call, show the stack with no highlight.
- Remove `renderList` and its CSS when this is done. Update the tests in
  `test/views.test.js`.

### 3. Add the left minimap and the zoom lines

- **Render the minimap in `views.js`.** Use one segment per block, with
  heights in pixels: `tokens / total × (height − gaps)`, with 1px gaps.
  Rendering needs the column height, so pass it in.
- **Add the zoom overlay in `app.js`.** It's an SVG over the column: a faint
  fan and two dashed lines from the selected segments to the first and last
  selected cards. Clamp the lines to the visible area. Redraw at most once
  per frame when the stack scrolls, the window resizes, or the selection
  changes. Copy the `scheduleViewport` pattern in `app.js`.
- **Add the viewport box.** Reuse `viewportBox()` from `tokens.js`, which
  already maps visible card fractions onto bar segments.
- **Add the hover card.**
  - It snaps to the nearest segment within 12px, because many segments are
    1px tall, and widens that segment.
  - It sits at the cursor's height, to the right of the line.
  - It shows only the block type and a short descriptor:
    - A tool result names the call it answers, for example
      `Read src/cli.js`.
    - An assistant block names what it calls, for example
      `calls Edit src/server.js`, or `answer` for plain text.
    - A prompt shows its first 40 characters in quotes.
    - The system prompt shows no descriptor.
  - Clicking the minimap selects the nearest segment.
  - Hovering a card widens its segment.

### 4. Remove the detail pane's minimap

The new minimap replaces the context bar on the right of the detail pane.
Remove it, and everything that only it uses:

- In `views.js`: `renderMinimap()`, the `detail-layout` wrapper in
  `renderDetail()`, and the `data-seg` ids that only the minimap targets.
- In `app.js`: `updateViewport()`, `scheduleViewport()` and their listeners,
  and `scrollToSegment()` with its `[data-target]` click handler.
- In `tokens.js`: `tickStep()`. Keep `viewportBox()`, because the new
  minimap uses it.
- In `styles.css`: the `.minimap`, `.mm-*` and `.detail-layout` rules.
- Their tests in `test/views.test.js` and `test/tokens.test.js`.

The Summary tab's cache bar still shows what the cache read, so losing the
"cached above" line is fine.

### 5. Update the docs

- Rewrite "Read the traffic" in `README.md`.
- In `docs/ROADMAP.md`, mark "Organize the UI around conversations" as done.
  Note that "Link the message strip to the blocks" may no longer apply.

## Out of scope

- A To scale mode or a mode toggle. The stack has only the Readable view.
- Links between a `Task` call and the subagent conversation it started.
- Changes to the detail pane's tabs.
- Showing retries and branches inside the stack.
- Tracking changes to the tool definitions or system prompt within a
  conversation.

## Decisions

- The exchange list is removed entirely. It isn't kept behind a toggle.
- The detail pane's minimap is removed. The new minimap replaces it.
