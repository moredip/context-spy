// Renders the analyzed capture as HTML strings. No DOM access, so the tests
// can render every view in Node. All captured text is escaped with `esc`.

import { blocksOf, msgKind, stripReminders, systemBlocks } from './analysis.js';
import { formatTokens, tickStep, usageOf } from './tokens.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Minimal inline markdown: `code` and **bold**.
const inline = (s) =>
  esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');

const pad = (n, width = 2) => String(n).padStart(width, '0');
const clock = (iso, ms = false) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const base = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return ms ? `${base}.${pad(d.getMilliseconds(), 3)}` : base;
};
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const link = (key, text) => `<a class="go" data-go="${esc(key)}">${text}</a>`;

// Text longer than this is shown in a scrolling box.
const LONG_TEXT = 3000;

const KIND_TITLE = {
  u: 'Your prompt',
  a: 'Assistant',
  t: 'Tool result (sent as a user message)',
  s: 'System message from Claude Code',
};

// A session usually has one conversation, so it's only named when there are
// several, for example when a subagent starts its own.
function convLabel(item) {
  return item.conv.count > 1 ? `Conversation ${esc(item.conv.name)} · request ${item.turn}` : `Request ${item.turn}`;
}

// "conversation B", or "the conversation" when it's the only one.
function convRef(conv) {
  return conv.count > 1 ? `conversation ${esc(conv.name)}` : 'the conversation';
}

function toolNameFor(id, item) {
  const all = (item.request?.messages ?? []).flatMap((m) => blocksOf(m.content));
  return all.find((b) => (b.type === 'tool_use' || b.type === 'server_tool_use') && b.id === id)?.name ?? 'unknown tool';
}

// ---------------------------------------------------------------------------
// Message strip
// ---------------------------------------------------------------------------

export function strip(item) {
  const squares = item.request.messages
    .map((m, i) => {
      const k = msgKind(m);
      const isNew = i >= item.newFrom;
      return `<span class="sq ${k}${isNew ? ' new' : ''}" title="Message ${i + 1}: ${KIND_TITLE[k]}${isNew ? ' (new)' : ''}">${k.toUpperCase()}</span>`;
    })
    .join('');
  return `<div class="strip">${squares}</div>`;
}

const LEGEND = `<div class="legend">
  <span><i class="u"></i>U: your prompt</span>
  <span><i class="a"></i>A: assistant</span>
  <span><i class="t"></i>T: tool result</span>
  <span><i class="s"></i>S: system message</span>
  <span><i class="old"></i>Resent unchanged</span>
</div>`;

// ---------------------------------------------------------------------------
// Content blocks
// ---------------------------------------------------------------------------

// Sections that Claude Code adds to a user message. A local command, such as
// /clear, is recorded as a caveat, then the command (name, message and
// arguments), then its output.
const ADDED_RE = new RegExp(
  [
    '<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr)>([\\s\\S]*?)<\\/\\1>',
    '<command-name>([\\s\\S]*?)<\\/command-name>(?:\\s*<command-message>[\\s\\S]*?<\\/command-message>)?(?:\\s*<command-args>([\\s\\S]*?)<\\/command-args>)?',
  ].join('|'),
  'g',
);

// Splits text into plain parts and the parts Claude Code added. Added parts
// are { type: 'added', tag, text }, where `text` is what's inside the tag,
// or the whole command for a command.
function splitAdded(text) {
  const parts = [];
  let last = 0;
  let m;
  ADDED_RE.lastIndex = 0;
  while ((m = ADDED_RE.exec(text))) {
    if (m.index > last) parts.push({ type: 'text', text: text.slice(last, m.index) });
    if (m[1]) {
      parts.push({ type: 'added', tag: m[1], text: m[2].trim() });
    } else {
      parts.push({ type: 'added', tag: 'command-name', name: m[3].trim(), args: (m[4] ?? '').trim(), text: m[0].replace(/\n\s+/g, '\n') });
    }
    last = ADDED_RE.lastIndex;
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
  return parts.filter((p) => p.type === 'added' || p.text.trim());
}

function reminderTitle(text) {
  if (/# claudeMd/.test(text)) return 'CLAUDE.md contents';
  if (/# userEmail|# gitStatus/.test(text)) return 'your account and git status';
  if (/^Attribution for git commits/.test(text)) return 'commit attribution';
  return 'context';
}

// The collapsed label for an added part, after its tag.
function addedTitle(p) {
  switch (p.tag) {
    case 'system-reminder':
      return `${esc(reminderTitle(p.text))}, added by Claude Code`;
    case 'local-command-caveat':
      return 'a note that the next part is a command you ran in Claude Code';
    case 'command-name':
      return `you ran <code>${esc([p.name, p.args].filter(Boolean).join(' '))}</code> in Claude Code`;
    case 'local-command-stdout':
      return p.text ? 'the command’s output' : 'the command had no output';
    default:
      return p.text ? 'the command’s errors' : 'the command had no errors';
  }
}

function renderText(text) {
  return splitAdded(text)
    .map((p) => {
      if (p.type === 'added') {
        const body = p.text ? `<pre>${esc(p.text)}</pre>` : '<pre class="muted">(empty)</pre>';
        return `<details class="reminder block"><summary><b>&lt;${p.tag}&gt;</b> · ${addedTitle(p)}</summary>${body}</details>`;
      }
      const t = p.text.trim();
      return `<div class="text block${t.length > LONG_TEXT ? ' long' : ''}">${inline(t)}</div>`;
    })
    .join('');
}

function renderInput(input) {
  if (typeof input !== 'object' || input === null) return `<pre>${esc(String(input ?? ''))}</pre>`;
  const entries = Object.entries(input);
  if (!entries.length) return '<span class="muted">No input.</span>';
  const rows = entries
    .map(([k, v]) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      return `<dt>${esc(k)}</dt><dd>${s.includes('\n') || s.length > 80 ? `<pre>${esc(s)}</pre>` : `<code>${esc(s)}</code>`}</dd>`;
    })
    .join('');
  return `<dl class="kv">${rows}</dl>`;
}

const toolHead = (kind, name, extra = '') =>
  `<div class="tool-head"><span class="kind">${kind}</span><span class="name">${esc(name)}</span>${extra}</div>`;

function renderToolDefinition(def) {
  if (!def) return '';
  return `<details class="tool-def"><summary>Definition</summary><div class="tool-body">
    ${def.description ? `<p class="full">${esc(def.description)}</p>` : ''}
    ${def.input_schema ? `<pre>${esc(JSON.stringify(def.input_schema, null, 2))}</pre>` : ''}
  </div></details>`;
}

function renderBlock(block, item) {
  switch (block?.type) {
    case 'text':
      return renderText(block.text ?? '');
    case 'thinking':
      if (!block.thinking) {
        return `<div class="thinking block"><b>Thinking</b> <span class="muted">· The thinking text wasn’t sent back, only an encrypted signature. The <code>thinking</code> parameter controls this.</span></div>`;
      }
      return `<details class="thinking block"><summary>Thinking</summary><div>${esc(block.thinking)}</div></details>`;
    case 'redacted_thinking':
      return `<div class="thinking block"><b>Redacted thinking</b></div>`;
    case 'tool_use':
    case 'server_tool_use':
      return `<div class="tool block">
        ${toolHead(block.type === 'tool_use' ? 'Tool call' : 'Server tool call', block.name, `<span class="id">${esc(block.id ?? '')}</span>`)}
        <div class="tool-body">${renderInput(block.input)}</div></div>`;
    case 'tool_result': {
      const content = blocksOf(block.content)
        .map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : JSON.stringify(b)))
        .join('\n');
      return `<div class="tool block">
        ${toolHead('Tool result', toolNameFor(block.tool_use_id, item), `${block.is_error ? '<span class="kind">error</span>' : ''}<span class="id">${esc(block.tool_use_id ?? '')}</span>`)}
        <div class="tool-body"><pre class="result">${esc(content)}</pre></div></div>`;
    }
    case 'tool_addition': {
      const def = block.tool?.definition;
      return `<div class="tool block">${toolHead('Tool added', def?.name ?? block.tool?.name ?? '?')}${renderToolDefinition(def)}</div>`;
    }
    case 'tool_removal':
      return `<div class="tool block">${toolHead('Tool removed', block.tool?.name ?? block.tool?.definition?.name ?? '?')}</div>`;
    case 'image':
      return `<div class="block muted">[image]</div>`;
    default:
      return `<details class="block other-block"><summary><code>${esc(block?.type ?? 'unknown')}</code> block</summary><pre>${esc(JSON.stringify(block, null, 2))}</pre></details>`;
  }
}

function renderBlocks(content, item) {
  const blocks = blocksOf(content);
  // A run of tool_addition or tool_removal blocks is collapsed after a few.
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length > 3) {
      out.push(`<details class="block tool-run"><summary>${plural(run.length, run[0].type === 'tool_addition' ? 'tool added' : 'tool removed', run[0].type === 'tool_addition' ? 'tools added' : 'tools removed')}</summary>${run.map((b) => renderBlock(b, item)).join('')}</details>`);
    } else {
      out.push(...run.map((b) => renderBlock(b, item)));
    }
    run = [];
  };
  for (const b of blocks) {
    if (b?.type === 'tool_addition' || b?.type === 'tool_removal') {
      if (run.length && run[0].type !== b.type) flush();
      run.push(b);
    } else {
      flush();
      out.push(renderBlock(b, item));
    }
  }
  flush();
  return out.join('');
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

// Explains where a message came from. This is the core of the lesson.
function originOf(msg, index, item) {
  const k = msgKind(msg);
  const blocks = blocksOf(msg.content);
  if (k === 'a') {
    if (item.prev && index === item.prevReplyIndex) {
      return `The response to ${link(item.prev.ex.key, `#${item.prev.ex.id}`)}, sent back as history`;
    }
    return 'An earlier response, sent back as history';
  }
  if (k === 't') return 'Claude Code ran the tool locally and sends the output back as a user message';
  if (k === 's') {
    const added = blocks.some((b) => b.type === 'tool_addition');
    if (blocks.some((b) => /^\s*# Environment/.test(b.text ?? ''))) {
      return `Claude Code describes your environment${added ? ' and announces more tools' : ''}`;
    }
    if (added) return 'Claude Code announces tools that just became available';
    if (blocks.some((b) => b.type === 'tool_removal')) return 'Claude Code announces tools that are no longer available';
    return 'Context that Claude Code adds as a system message';
  }
  const parts = blocks.filter((b) => b.type === 'text').flatMap((b) => splitAdded(b.text ?? ''));
  const typed = parts.some((p) => p.type === 'text');
  if (parts.some((p) => p.tag === 'command-name')) {
    return typed ? 'A command you ran in Claude Code, plus your prompt' : 'A command you ran in Claude Code';
  }
  const hasReminder = parts.some((p) => p.tag === 'system-reminder');
  return hasReminder ? 'Your prompt, plus context that Claude Code added' : 'Your prompt';
}

// Maps segment id to segment for one item's token breakdown, so renderers
// can look up a part's tokens without searching the array. Empty when the
// item has no breakdown.
const segmentMap = (item) => new Map((item.tokens?.segments ?? []).map((s) => [s.id, s]));

// Per-part numbers are estimates, even when scaled to the exact total.
const tokenLabel = (seg, suffix = '') =>
  seg ? `<span class="tok-est">≈${formatTokens(seg.tokens)}${suffix}</span>` : '';

function renderMessage(msg, index, item, { markNew, segs }) {
  const id = `seg-msg-${index}`;
  const isNew = index >= item.newFrom;
  const cls = [esc(msg.role), markNew && isNew ? 'is-new' : '', markNew && !isNew ? 'is-old' : ''].join(' ');
  return `<div class="msg ${cls}" data-seg="${id}">
    <div class="msg-head">
      <span class="role">${esc(msg.role)}</span>
      <span class="idx">message ${index + 1}</span>
      ${tokenLabel(segs.get(id), ' tokens')}
      <span class="origin">${originOf(msg, index, item)}</span>
      ${markNew && isNew ? '<span class="badge-new">NEW</span>' : ''}
    </div>
    ${renderBlocks(msg.content, item)}
  </div>`;
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

const STOP_REASONS = {
  tool_use: 'The model wants to use a tool. Claude Code runs it and sends the result in the next request.',
  end_turn: 'The model is done. Claude Code waits for your next prompt.',
  max_tokens: 'The response hit the max_tokens limit.',
  stop_sequence: 'The response hit a stop sequence.',
  pause_turn: 'The model paused a long-running turn. Claude Code sends the conversation back so it can continue.',
  refusal: 'The model declined to continue.',
};

function stopReason(message) {
  const r = message.stop_reason;
  if (!r) return '';
  return `<div class="block"><span class="stop ${esc(r)}">stop_reason: ${esc(r)}</span> <span class="hint">${esc(STOP_REASONS[r] ?? '')}</span></div>`;
}

function responseNote(item) {
  const { ex, response } = item;
  if (ex.state === 'pending') return `<div class="callout">Waiting for the response. Refresh to see it.</div>`;
  const notes = [];
  if (ex.error) notes.push(`<div class="callout warn"><b>Proxy error.</b> ${esc(ex.error)}</div>`);
  if (response.error) {
    notes.push(`<div class="callout warn"><b>The API returned an error${ex.status ? ` (${esc(ex.status)})` : ''}:</b> <code>${esc(response.error.type ?? 'error')}</code> ${esc(response.error.message ?? '')}</div>`);
  }
  if (response.streamed && !response.complete) {
    notes.push(`<div class="callout warn"><b>The stream ended early${ex.state === 'aborted' ? ', because Claude Code closed the connection' : ''}.</b> This is the part that arrived.</div>`);
  }
  return notes.join('');
}

// "79 output tokens · 52 thinking", or '' when the response has no usage.
function outputUsage(item) {
  const usage = usageOf(item);
  if (!usage) return '';
  const parts = [`${usage.output.toLocaleString('en-US')} output tokens`];
  if (usage.thinking > 0) parts.push(`${usage.thinking.toLocaleString('en-US')} thinking`);
  return `<div class="usage muted">${parts.join(' · ')}</div>`;
}

export function renderResponseMessage(item) {
  const m = item.response.message;
  const note = responseNote(item);
  if (!m) return note || `<p class="muted">This response has no message.</p>`;
  return `${note}<div class="msg assistant">
    <div class="msg-head"><span class="role">assistant</span><span class="origin">${item.response.streamed ? 'Reassembled from the streamed response' : 'The response, as returned'}</span></div>
    ${renderBlocks(m.content, item) || '<span class="muted">No content.</span>'}
  </div>${stopReason(m)}${outputUsage(item)}`;
}

// ---------------------------------------------------------------------------
// Conversation stack
// ---------------------------------------------------------------------------

const ROLE = { tools: 'Tools', system: 'System prompt', u: 'You', a: 'Assistant', t: 'Tool result', s: 'System' };

const shorten = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const textOf = (content) =>
  content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n');
const resultText = (block) =>
  blocksOf(block.content)
    .map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : ''))
    .join('\n');
const toolUses = (content) => content.filter((b) => b.type === 'tool_use' || b.type === 'server_tool_use');

// A tool call in a few words: its name and what it works on, for example
// "Read src/cli.js" or "Bash npm test".
export function toolBrief(use) {
  const input = use.input && typeof use.input === 'object' ? use.input : {};
  let target = input.file_path ?? input.notebook_path ?? input.path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.description ?? '';
  target = String(target).split('\n')[0];
  if (input.file_path || input.notebook_path) target = target.split('/').slice(-2).join('/');
  return shorten(`${use.name ?? 'tool'}${target ? ` ${target}` : ''}`, 60);
}

// Finds the tool call each tool result answers, across the whole stack.
function toolCallIndex(stack) {
  if (!stack.calls) {
    stack.calls = new Map();
    for (const b of stack.blocks) if (b.kind === 'a') for (const use of toolUses(b.content)) stack.calls.set(use.id, use);
  }
  return stack.calls;
}

const answeredCalls = (block, stack) =>
  block.content
    .filter((b) => b.type === 'tool_result')
    .map((b) => toolCallIndex(stack).get(b.tool_use_id) ?? { name: 'unknown tool' });

const hasAdded = (content) => textOf(content) !== stripReminders(textOf(content));

// The short descriptor next to a card's role.
function blockSub(block, stack) {
  switch (block.kind) {
    case 'tools':
      return plural(block.content.length, 'definition');
    case 'system':
      return plural(block.content.length, 'block');
    case 'u':
      return stripReminders(textOf(block.content)) ? 'prompt' : 'context';
    case 't':
      return [...new Set(answeredCalls(block, stack).map((c) => c.name))].join(', ');
    case 'a': {
      const names = [...new Set(toolUses(block.content).map((u) => u.name))];
      return names.length ? `calls ${names.join(', ')}` : 'answer';
    }
    default:
      return 'system message';
  }
}

// What the minimap's hover card says about a block, after its role.
export function blockHint(block, stack) {
  switch (block.kind) {
    case 'tools':
      return plural(block.content.length, 'definition');
    case 'system':
      return '';
    case 'u': {
      const text = stripReminders(textOf(block.content)).replace(/\s+/g, ' ');
      return text ? `“${shorten(text, 40)}”` : 'context added by Claude Code';
    }
    case 't':
      return answeredCalls(block, stack).map(toolBrief).join(', ');
    case 'a': {
      const uses = toolUses(block.content);
      return uses.length ? `calls ${uses.map(toolBrief).join(', ')}` : 'answer';
    }
    default:
      return 'system message';
  }
}

function blockPreview(block) {
  const faint = (text) => `<span class="faint">${text}</span>`;
  switch (block.kind) {
    case 'tools':
      return esc(block.content.map((t) => t?.name ?? t?.type ?? '?').join(', '));
    case 'system':
      return esc(textOf(block.content).trim().split('\n')[0].slice(0, 300));
    case 'u': {
      const text = stripReminders(textOf(block.content));
      if (!text) return faint('Context that Claude Code added');
      return `${inline(text.slice(0, 300))}${hasAdded(block.content) ? ` ${faint('+ context from Claude Code')}` : ''}`;
    }
    case 't':
      return esc(block.content.filter((b) => b.type === 'tool_result').map(resultText).join(' ').slice(0, 300));
    case 'a': {
      const parts = block.content
        .map((b) => (b.type === 'text' ? inline((b.text ?? '').slice(0, 300)) : b.type === 'tool_use' || b.type === 'server_tool_use' ? `<span class="tu">⚙ ${esc(toolBrief(b))}</span>` : ''))
        .filter(Boolean);
      return parts.length ? parts.join(' ') : faint('Thinking');
    }
    default: {
      const text = textOf(block.content).trim();
      if (text) return esc(text.slice(0, 300));
      const added = block.content.filter((b) => b.type === 'tool_addition').length;
      return faint(added ? `${plural(added, 'tool')} added` : 'No text');
    }
  }
}

// Where the selected exchange's range puts a block: 'cur' for the blocks it
// sent and the reply it generated, 'hist' for what it resent, and 'future'
// for blocks added later. '' when nothing on the chain is selected.
export function blockState(block, stack, selected) {
  const sel = stack.ranges.get(selected);
  if (!sel) return '';
  if (block.item === selected) return 'cur';
  return stack.ranges.get(block.item).index < sel.index ? 'hist' : 'future';
}

// The chain item whose key is selected, or null.
const selectedItem = (stack, state) => stack.chain.find((it) => it.ex.key === state.selected) ?? null;

function blockTitle(block) {
  const { item } = block;
  const req = `#${item.ex.id} · request ${item.turn}`;
  if (block.inferred) return `Sent as history in ${req}. The response that generated it wasn’t found.`;
  return `${block.kind === 'a' ? 'Generated by' : 'First sent in'} ${req}`;
}

// The conversation as a stack of cards, top to bottom in model order. Each
// group of cards starts with the exchange it belongs to.
export function renderStack(stack, state) {
  if (!stack.blocks.length) return '<div class="empty">This conversation has no blocks to show.</div>';
  const sel = selectedItem(stack, state);
  const replyIndex = sel ? stack.ranges.get(sel).replyIndex : -1;
  const max = Math.max(1, ...stack.blocks.map((b) => b.tokens));
  let prevItem = null;
  return `<div class="stack">${stack.blocks
    .map((b, i) => {
      const st = blockState(b, stack, sel);
      const start = b.item !== prevItem;
      prevItem = b.item;
      const tag = st !== 'cur' ? '' : i === replyIndex ? '<span class="tag resp">response</span>' : '<span class="tag new">new</span>';
      const gutter = start ? `<div class="gutter">#${b.item.ex.id}<span class="req"> · request ${b.item.turn}</span></div>` : '';
      return `<div class="blk-row${st ? ` ${st}` : ''}${start ? ' gstart' : ''}" data-key="${esc(b.item.ex.key)}" data-block="${i}" title="${esc(blockTitle(b))}">
        ${gutter}<div class="blk ${b.kind}">
          <div class="blk-head"><span class="role">${ROLE[b.kind]}</span><span class="sub">${esc(blockSub(b, stack))}</span>${tag}<span class="tok" title="${b.tokens.toLocaleString('en-US')} tokens${b.reply ? '' : ' (estimated)'}">${b.reply ? '' : '≈'}${formatTokens(b.tokens)}</span></div>
          <div class="blk-preview">${blockPreview(b)}</div>
          <div class="blk-bar"><i style="width: ${((b.tokens / max) * 100).toFixed(2)}%"></i></div>
        </div>
      </div>`;
    })
    .join('')}</div>`;
}

// The minimap left of the stack: one segment per block, top to bottom,
// with heights in pixels to scale with tokens. `height` is the space the
// segments have. Segments are 1px apart, and each is at least 1px tall so
// that small blocks stay visible; the rest of the height is shared by
// tokens. Each segment carries its block index, role and hover hint.
export function renderContextMap(stack, state, height) {
  const n = stack.blocks.length;
  if (!n || !(height > 0)) return '';
  const sel = selectedItem(stack, state);
  const usable = Math.max(0, height - (n - 1));
  const floor = usable >= n ? 1 : usable / n;
  const share = usable - floor * n;
  const segs = stack.blocks
    .map((b, i) => {
      const h = floor + (stack.total > 0 ? (b.tokens / stack.total) * share : 0);
      const st = blockState(b, stack, sel);
      return `<div class="cmap-seg ${b.kind}${st ? ` ${st}` : ''}" data-block="${i}" data-role="${esc(ROLE[b.kind])}" data-hint="${esc(blockHint(b, stack))}" style="height: ${Math.round(h * 100) / 100}px"></div>`;
    })
    .join('');
  return `<div class="cmap-line">${segs}<div class="cmap-view" hidden></div></div>`;
}

// The tabs above the stack: one per conversation. A session usually has one
// conversation, so then there's a plain heading instead.
export function renderConvTabs(convs, stacks, state) {
  const info = (conv) => {
    const stack = stacks.get(conv);
    return `${plural(stack.chain.length, 'request')} · ${formatTokens(stack.total)} tokens`;
  };
  if (convs.length === 0) return '';
  if (convs.length === 1) return `<div class="conv-one"><b>Conversation</b><small>${info(convs[0])}</small></div>`;
  return `<div class="conv-tabs">${convs
    .map(
      (conv) =>
        `<button class="conv-tab${conv.name === state.conv ? ' active' : ''}" data-conv="${esc(conv.name)}"><b>${esc(conv.name)}</b><small>${info(conv)}</small></button>`,
    )
    .join('')}</div>`;
}

function stateChip(ex) {
  if (ex.state === 'complete' && (!ex.status || ex.status < 400)) return '';
  const label = ex.state === 'complete' ? ex.status : ex.state;
  return ` <span class="state-chip ${esc(ex.state)}">${esc(label)}</span>`;
}

// Under the stack: chips for the exchanges that aren't part of any
// conversation, and notes about the session.
export function renderSideCalls(items, state) {
  const others = items.filter((it) => it.cls.kind !== 'main');
  const chips = others
    .map(
      (it) =>
        `<button class="side-link${it.ex.key === state.selected ? ' selected' : ''}" data-go="${esc(it.ex.key)}">#${it.ex.id} ${esc(it.cls.label)}${stateChip(it.ex)}</button>`,
    )
    .join('');
  const skipped =
    state.skipped > 0 ? `<div>${plural(state.skipped, 'file')} in this session couldn’t be read and ${state.skipped === 1 ? 'was' : 'were'} skipped.</div>` : '';
  return `${others.length ? `<div class="side-head">Not part of any conversation</div><div class="side-links">${chips}</div>` : ''}${skipped}`;
}

// What the stack column shows when the session has no conversation.
export function renderNoStack(items, state) {
  if (items.length) return '<div class="empty">This session has no conversation requests.</div>';
  return state.session
    ? '<div class="empty">No exchanges in this session.</div>'
    : '<div class="empty">Nothing recorded yet. Start Claude Code with <code>ANTHROPIC_BASE_URL</code> pointing at the proxy, then refresh.</div>';
}

// The session column: one button per recorded session, newest activity first.
export function renderSessions(sessions, state) {
  const when = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const rows = sessions
    .map((s) => {
      const prompt = s.id === '_no-session' ? '<span class="muted">No session</span>' : s.firstPrompt ? esc(s.firstPrompt) : '<span class="muted">No prompt yet</span>';
      return `<button class="session-row${s.id === state.session ? ' selected' : ''}" data-session="${esc(s.id)}" title="${esc(s.id)}">
        <div class="session-prompt">${prompt}</div>
        <div class="session-meta">${when(s.lastSeen)} · ${plural(s.exchangeCount, 'exchange')}</div>
      </button>`;
    })
    .join('');
  return `
    <div class="list-head"><span>Sessions</span></div>
    ${sessions.length ? rows : '<div class="empty">Nothing recorded yet.</div>'}`;
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

export function tabsFor(item) {
  if (item.cls.kind === 'other') return [['raw', 'Raw']];
  const tabs = item.cls.kind === 'main' ? [['summary', 'Summary']] : [];
  tabs.push(['request', 'Request'], ['response', 'Response'], ['raw', 'Raw']);
  return tabs;
}

// --- Context minimap ---------------------------------------------------------

const MINIMAP_COLOR = { tool: 'tool', system: 'system' };
const MSG_COLOR = { u: 'user', a: 'assistant', t: 'tool', s: 'system' };
const pct = (n) => `${Math.round(n * 1000) / 1000}%`;

// The minimap: the whole context drawn to scale, top to bottom in model
// order. Returns '' when the item has no breakdown to draw. Segment heights
// are percentages of the bar, so CSS does the layout. Each segment and each
// marker has data-target, the data-seg id of the element it scrolls to.
export function renderMinimap(item) {
  const t = item?.tokens;
  if (!t || !t.segments?.length || !(t.total > 0)) return '';
  const approx = t.exact === null || t.exact === undefined ? '≈' : '';

  let before = 0;
  const parts = [];
  const markers = [];
  for (const seg of t.segments) {
    const color = seg.kind === 'msg' ? MSG_COLOR[seg.msgKind] ?? 'system' : MINIMAP_COLOR[seg.kind];
    const faded = seg.kind === 'msg' && !seg.isNew;
    const title = `${seg.label} · ≈${formatTokens(seg.tokens)} tokens`;
    parts.push(
      `<div class="mm-seg ${color}${faded ? ' faded' : ''}" data-target="${esc(seg.id)}" style="height: ${pct((seg.tokens / t.total) * 100)}" title="${esc(title)}"></div>`,
    );
    if (seg.kind === 'msg' && seg.isNew) {
      markers.push(
        `<div class="mm-marker ${color}" data-target="${esc(seg.id)}" style="top: ${pct((before / t.total) * 100)}" title="${esc(`New: ${title}`)}"></div>`,
      );
    }
    before += seg.tokens;
  }

  let cache = '';
  if (t.cacheBoundary != null && t.cacheBoundary > 0) {
    const title = `Cached above: ${formatTokens(t.cacheBoundary)} tokens were read from the prompt cache`;
    cache = `<div class="mm-cache" style="top: ${pct((t.cacheBoundary / t.total) * 100)}" title="${esc(title)}"><span>cached above</span></div>`;
  }

  // A scale down the left of the bar, at round intervals.
  const step = tickStep(t.total);
  const ticks = [];
  for (let at = step; at < t.total; at += step) {
    ticks.push(`<div class="mm-tick" style="top: ${pct((at / t.total) * 100)}"><span>${formatTokens(at)}</span></div>`);
  }

  return `<aside class="minimap" aria-label="Context minimap" title="${esc(`${approx}${formatTokens(t.total)} tokens in this request`)}">
    <div class="mm-total">${approx}${formatTokens(t.total)}</div>
    <div class="mm-bar">${ticks.join('')}<div class="mm-segs">${parts.join('')}</div>${markers.join('')}${cache}</div>
  </aside>`;
}

export function renderDetail(item, state) {
  if (!item) return `<div class="detail-inner"><p class="muted">Select an exchange.</p></div>`;
  const tabs = tabsFor(item);
  const tab = tabs.some(([k]) => k === state.tab) ? state.tab : tabs[0][0];
  const { ex, request } = item;
  const title =
    item.cls.kind === 'main'
      ? `#${ex.id} · ${convLabel(item)}`
      : `#${ex.id} · ${item.cls.kind === 'side' ? 'Side call: ' : ''}${esc(item.cls.label)}`;

  const views = { summary: viewSummary, request: viewRequest, response: viewResponse, raw: viewRaw };
  let explain = '';
  if (item.cls.kind !== 'main' && tab !== 'raw' && item.cls.explain) {
    const fork = item.forkOf
      ? ` It resends ${convRef(item.forkOf.conv)} as of ${link(item.forkOf.ex.key, `#${item.forkOf.ex.id}`)}, plus what’s at the end.`
      : '';
    explain = `<div class="section callout"><b>Not part of the conversation.</b> ${esc(item.cls.explain)}${fork}</div>`;
  } else if (item.cls.kind === 'other') {
    explain = `<div class="section callout">${esc(item.cls.explain)}</div>`;
  }

  const usage = usageOf(item);
  const usageText = usage
    ? `${formatTokens(usage.input)} in · ${formatTokens(usage.output)} out${usage.cacheRead ? ` · ${formatTokens(usage.cacheRead)} from cache` : ''}`
    : '';
  const meta = [
    `<span><code>${esc(ex.method)} ${esc(ex.path)}</code></span>`,
    ex.status != null ? `<span>${esc(ex.status)}</span>` : '',
    ex.state !== 'complete' ? `<span class="state-chip ${esc(ex.state)}">${esc(ex.state)}</span>` : '',
    `<span>${clock(ex.timestamp, true)}</span>`,
    ex.durationMs != null ? `<span>${(ex.durationMs / 1000).toFixed(1)}s</span>` : '',
    request?.model ? `<span><code>${esc(request.model)}</code></span>` : '',
    usage ? `<span title="${usage.input.toLocaleString('en-US')} input tokens">${usageText}</span>` : '',
  ].join('');

  const showMinimap = (tab === 'summary' || tab === 'request') && (item.cls.kind === 'main' || item.forkOf);
  const minimap = showMinimap ? renderMinimap(item) : '';

  const inner = `<div class="detail-inner">
    <div class="detail-head"><h2>${title}</h2><div class="meta">${meta}</div></div>
    <div class="tabs" role="tablist">
      ${tabs.map(([k, label]) => `<button class="tab${tab === k ? ' active' : ''}" data-tab="${k}" role="tab" aria-selected="${tab === k}">${label}</button>`).join('')}
    </div>
    ${explain}
    ${views[tab](item, state)}
  </div>`;
  return minimap ? `<div class="detail-layout">${inner}${minimap}</div>` : inner;
}

// --- Summary -----------------------------------------------------------------

// A bar that splits the request's input tokens by what the prompt cache did
// with them, from the exact usage the response reported. The parts are in
// prompt order: the cache read covers the start of the context, the cache
// write comes next, and uncached tokens come last. Empty when the response
// has no usage.
const CACHE_PARTS = [
  ['cacheRead', 'read', 'Cache read', 'read from the prompt cache'],
  ['cacheWrite', 'write', 'Cache write', 'written to the prompt cache for later requests'],
  ['uncached', 'none', 'Not cached', 'processed without the prompt cache'],
];

export function cacheBar(usage) {
  if (!usage || usage.input === 0) return '';
  const parts = CACHE_PARTS.filter(([key]) => usage[key] > 0);
  const segs = parts.map(([key, cls, , hint]) => {
    const title = `${usage[key].toLocaleString('en-US')} tokens ${hint}`;
    return `<div class="cache-seg ${cls}" style="flex-grow: ${usage[key]}" title="${esc(title)}"></div>`;
  });
  const legend = parts.map(([key, cls, label]) => `<span><i class="${cls}"></i>${label} <b>${formatTokens(usage[key])}</b></span>`);
  return `<div class="cache-stats"><div class="cache-bar">${segs.join('')}</div><div class="legend">${legend.join('')}</div></div>`;
}

function viewSummary(item, state) {
  const msgs = item.request.messages;
  const n = msgs.length;
  const newCount = n - item.newFrom;
  const prev = item.prev;
  const toolCount = item.request.tools.length;
  const sysCount = systemBlocks(item.request).length;
  const segs = segmentMap(item);

  let lesson;
  if (!prev) {
    lesson = `<p>This is the first request in ${convRef(item.conv)}. Everything is new: the system prompt, ${plural(toolCount, 'tool definition')}, and ${plural(n, 'message')}.</p>`;
  } else {
    lesson = `<p>This request resends <b>the whole conversation</b>: ${plural(n, 'message')}. Only <b>${newCount}</b> ${newCount === 1 ? 'is' : 'are'} new since ${link(prev.ex.key, `#${prev.ex.id}`)}.</p>`;
    if (item.changedCount) {
      lesson += `<p class="changed-note">${plural(item.changedCount, 'message')} from ${link(prev.ex.key, `#${prev.ex.id}`)} ${item.changedCount === 1 ? 'was' : 'were'} changed or dropped, so ${item.changedCount === 1 ? 'it counts' : 'they count'} as new here.</p>`;
    }
  }
  const tk = item.tokens;
  const sumOf = (pred) => (tk?.segments ?? []).filter(pred).reduce((sum, s) => sum + s.tokens, 0);
  if (tk) {
    const total = `${tk.exact ? '' : '≈'}${formatTokens(tk.total)}`;
    lesson += prev
      ? `<p class="token-lesson">This request sends <b>${total} tokens</b>. Only <b>≈${formatTokens(sumOf((s) => s.isNew))}</b> are new since ${link(prev.ex.key, `#${prev.ex.id}`)}.</p>`
      : `<p class="token-lesson">This request sends <b>${total} tokens</b>.</p>`;
  }
  lesson += cacheBar(usageOf(item));
  lesson += strip(item) + LEGEND;
  const tokNote = (value) => (tk ? ` <span class="tok-est">≈${formatTokens(value)} tokens</span>` : '');

  let unchanged = '';
  if (prev) {
    const sysSame = item.systemKey === prev.systemKey;
    const toolsSame = item.toolsKey === prev.toolsKey;
    const li = (same, text, action) =>
      `<li><span class="${same ? 'check' : 'changed'}">${same ? '✓' : '△'}</span><span>${text}</span>${action || ''}</li>`;
    const keptText = item.newFrom === 0 ? '' : item.newFrom === 1 ? 'Message 1 is' : `Messages 1–${item.newFrom} are`;
    unchanged = `<div class="section"><h3>Resent unchanged</h3><ul class="unchanged">
      ${li(sysSame, `System prompt (${plural(sysCount, 'block')}) ${sysSame ? `is the same as in #${prev.ex.id}` : `changed since #${prev.ex.id}`}${tokNote(sumOf((s) => s.kind === 'system'))}`, `<a data-tab-go="request">View</a>`)}
      ${li(toolsSame, `${plural(toolCount, 'tool definition')} ${toolsSame ? `${toolCount === 1 ? 'is' : 'are'} the same as in #${prev.ex.id}` : `changed since #${prev.ex.id}`}${tokNote(sumOf((s) => s.kind === 'tool'))}`, `<a data-tab-go="request">View</a>`)}
      ${keptText ? li(true, `${keptText} the same as in #${prev.ex.id}${tokNote(sumOf((s) => s.kind === 'msg' && !s.isNew))}`, `<a id="toggle-old">${state.showOld ? 'Hide' : 'Show'}</a>`) : ''}
    </ul></div>`;
  }

  const from = prev && !state.showOld ? item.newFrom : 0;
  const messages = msgs
    .slice(from)
    .map((m, i) => renderMessage(m, from + i, item, { markNew: !!prev, segs }))
    .join('');

  const next = item.next;
  const backIn =
    next && next.prevReplyIndex >= 0
      ? `<div class="callout next-note">This reply comes back as message ${next.prevReplyIndex + 1} in ${link(next.ex.key, `#${next.ex.id}`)}.</div>`
      : '';
  const nav = `<div class="nav-turns">
    <span>${prev ? link(prev.ex.key, `← Request ${prev.turn} (#${prev.ex.id})`) : ''}</span>
    <span>${next ? link(next.ex.key, `Request ${next.turn} (#${next.ex.id}) →`) : ''}</span>
  </div>`;

  return `
    <div class="section lesson">${lesson}</div>
    ${unchanged}
    <div class="section"><h3>${prev ? (state.showOld ? 'All messages' : 'New in this request') : 'Messages'}</h3>${messages}</div>
    <div class="section"><h3>The model replied</h3>${renderResponseMessage(item)}${backIn}</div>
    ${nav}`;
}

// --- Request -----------------------------------------------------------------

const PARAM_HINTS = {
  metadata: 'user_id holds a JSON object with a session_id. session-xray uses it to keep sessions apart.',
  stream: 'The response arrives as server-sent events. See the Response tab.',
  thinking: 'Turns on thinking before the answer. display controls how much of the thinking text is sent back.',
  context_management: 'Tells the API how to trim the context, for example by clearing old thinking blocks.',
  safeguards: 'Context for the classifier that checks tool calls in auto mode.',
};

function viewRequest(item, state) {
  const r = item.request;
  const known = new Set(['model', 'messages', 'system', 'tools']);
  const params = Object.entries(r)
    .filter(([k]) => !known.has(k))
    .map(([k, v]) => {
      const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
      const short = val.length > 300 ? `<details><summary><code>${esc(val.slice(0, 120))}…</code></summary><pre>${esc(JSON.stringify(v, null, 2))}</pre></details>` : `<code>${esc(val)}</code>`;
      return `<dt>${esc(k)}</dt><dd>${short}${PARAM_HINTS[k] ? `<div class="hint">${esc(PARAM_HINTS[k])}</div>` : ''}</dd>`;
    })
    .join('');

  const segs = segmentMap(item);
  // Section headings show the sum of their segments' tokens.
  const sectionTokens = (kind) => {
    const parts = (item.tokens?.segments ?? []).filter((s) => s.kind === kind);
    return parts.length ? ` · ≈${formatTokens(parts.reduce((sum, s) => sum + s.tokens, 0))} tokens` : '';
  };
  const scale = item.tokens?.scale;
  const scaleNote =
    scale != null && (scale < 0.5 || scale > 2)
      ? '<p class="muted">The per-part token numbers are estimates that were scaled a lot to match the exact total, so they are rough.</p>'
      : '';
  // Long system prompts are collapsed to a preview by default. Seeing the
  // prompt is part of the lesson, so the preview stays visible.
  const sys = systemBlocks(r);
  const isLong = (b) => (b.text ?? '').split('\n').length > 5 || (b.text ?? '').length > 600;
  const anyLong = sys.some(isLong);
  const sysHtml = sys.length
    ? sys
        .map(
          (b, i) => `<div class="sysblock${!state.systemExpanded && isLong(b) ? ' collapsed' : ''}" data-seg="seg-system-${i}">
            <div class="label">system[${i}] ${tokenLabel(segs.get(`seg-system-${i}`), ' tokens')}</div><pre>${esc(b.text ?? JSON.stringify(b))}</pre></div>`,
        )
        .join('') +
      (anyLong
        ? `<button class="linkbtn" id="toggle-system">${state.systemExpanded ? 'Collapse system prompt' : 'Show full system prompt'}</button>`
        : '')
    : '<p class="muted">No system prompt.</p>';

  const tools = r.tools ?? [];
  const toolsHtml = tools.length
    ? `<div class="toolsdef">${tools
        .map((t, i) => {
          const props = t.input_schema?.properties ?? {};
          const required = new Set(t.input_schema?.required ?? []);
          const rows = Object.entries(props)
            .map(
              ([name, p]) =>
                `<tr><td>${esc(name)}${required.has(name) ? '<span class="req">required</span>' : ''}</td><td>${esc(p.type ?? '')}${p.enum ? ` (${esc(p.enum.join(' | '))})` : ''}</td><td>${esc(p.description ?? '')}</td></tr>`,
            )
            .join('');
          const desc = t.description ?? '';
          return `<details data-seg="seg-tool-${i}"><summary><span class="tname">${esc(t.name ?? t.type ?? '?')}</span>${tokenLabel(segs.get(`seg-tool-${i}`))}<span class="tdesc">${esc(desc.split('\n')[0])}</span></summary>
            <div class="tbody"><p class="full">${esc(desc)}</p>
            ${rows ? `<table class="schema"><tr><th>Parameter</th><th>Type</th><th>Description</th></tr>${rows}</table>` : ''}</div></details>`;
        })
        .join('')}</div>`
    : '<p class="muted">No tools. Requests without tools are usually side calls.</p>';

  const markNew = item.cls.kind === 'main' && !!item.prev;
  const messages = r.messages.map((m, i) => renderMessage(m, i, item, { markNew, segs })).join('');

  // The sections follow the order the model reads them.
  return `${scaleNote}
    <div class="section"><h3>Model and parameters</h3><dl class="params"><dt>model</dt><dd><code>${esc(r.model ?? '')}</code></dd>${params}</dl></div>
    <div class="section"><h3>Tools · ${tools.length}${sectionTokens('tool')}</h3>${toolsHtml}</div>
    <div class="section"><h3>System prompt · ${plural(sys.length, 'block')}${sectionTokens('system')}</h3>${sysHtml}</div>
    <div class="section"><h3>Messages · ${r.messages.length}${sectionTokens('msg')}</h3>${messages}</div>`;
}

// --- Response ----------------------------------------------------------------

function viewResponse(item) {
  const resp = item.response;
  let how;
  if (resp.streamed) {
    const counts = {};
    for (const e of resp.events) counts[e.event] = (counts[e.event] || 0) + 1;
    how = `<p class="muted">Rebuilt from ${plural(resp.events.length, 'server-sent event')}. The text and tool inputs arrive in small pieces, called deltas, and are joined back together.</p>
      <div class="events">${Object.entries(counts).map(([k, v]) => `<span>${esc(k)} <b>×${v}</b></span>`).join('')}</div>`;
  } else if (item.ex.responseBody) {
    how = `<p class="muted">This response wasn’t streamed, so it’s shown as returned.</p>`;
  } else {
    how = `<p class="muted">No response body yet.</p>`;
  }
  return `
    <div class="section"><h3>Final message</h3>${renderResponseMessage(item)}</div>
    <div class="section"><h3>How it was rebuilt</h3>${how}</div>`;
}

// --- Raw -----------------------------------------------------------------------

function viewRaw(item) {
  const { ex } = item;
  let req = ex.requestBody;
  if (item.request) req = JSON.stringify(item.request, null, 2);
  else if (req == null) req = ex.state === 'pending' ? '(Request body not received yet.)' : '(No request body.)';
  else if (req === '') req = '(Empty request body.)';

  let res = ex.responseBody;
  if (res == null) res = ex.state === 'pending' ? '(Response still in progress. Refresh to see it.)' : '(No response body.)';
  else if (res === '') res = '(Empty response body.)';
  else if (item.response.json !== undefined) res = JSON.stringify(item.response.json, null, 2);

  return `<div class="raw">
    ${ex.error ? `<div class="section callout warn"><b>Error:</b> ${esc(ex.error)}</div>` : ''}
    <div class="section"><h3>Request body</h3><pre>${esc(req)}</pre></div>
    <div class="section"><h3>Response body</h3><pre>${esc(res)}</pre></div>
  </div>`;
}
