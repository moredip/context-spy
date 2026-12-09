// Turns raw captured exchanges into something readable: decoded requests,
// reassembled responses, a classification for each exchange, and the
// grouping of main-conversation requests into conversations.
//
// This module has no DOM code, so it runs both in the browser and in the
// Node tests.

import { contextBreakdown, estimateBlockTokens, usageOf } from './tokens.js';

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

// Parses raw SSE text into a list of { event, data } objects. `data` is the
// parsed JSON, or the raw text if it isn't JSON.
export function parseSSE(text) {
  const events = [];
  for (const chunk of text.replace(/\r\n/g, '\n').split(/\n\n+/)) {
    if (!chunk.trim()) continue;
    let event = 'message';
    const dataLines = [];
    for (const line of chunk.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    }
    const raw = dataLines.join('\n');
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }
    events.push({ event, data });
  }
  return events;
}

// Rebuilds the final message from a list of SSE events. Returns
// { message, error, complete }. `complete` is false when the stream ended
// before `message_stop`, for example because the request was aborted.
export function reassemble(events) {
  let message = null;
  let error = null;
  let complete = false;
  const partialJson = {};

  for (const { event, data } of events) {
    if (!data || typeof data !== 'object') continue;
    const type = data.type ?? event;
    const block = message?.content[data.index];
    switch (type) {
      case 'message_start':
        message = { ...data.message, content: [] };
        break;
      case 'content_block_start':
        if (!message) break;
        message.content[data.index] = { ...data.content_block };
        // Tool calls stream their input as JSON fragments.
        if ('input' in data.content_block) partialJson[data.index] = '';
        break;
      case 'content_block_delta': {
        if (!block) break;
        const d = data.delta ?? {};
        if (d.type === 'text_delta') block.text = (block.text ?? '') + d.text;
        else if (d.type === 'thinking_delta') block.thinking = (block.thinking ?? '') + d.thinking;
        else if (d.type === 'signature_delta') block.signature = d.signature;
        else if (d.type === 'input_json_delta') partialJson[data.index] = (partialJson[data.index] ?? '') + d.partial_json;
        else if (d.type === 'citations_delta') block.citations = [...(block.citations ?? []), d.citation];
        break;
      }
      case 'content_block_stop':
        if (block && partialJson[data.index]) {
          try {
            block.input = JSON.parse(partialJson[data.index]);
          } catch {
            block.input = partialJson[data.index];
          }
        }
        break;
      case 'message_delta':
        if (!message) break;
        Object.assign(message, data.delta);
        if (data.usage) message.usage = { ...message.usage, ...data.usage };
        break;
      case 'message_stop':
        complete = true;
        break;
      case 'error':
        error = data.error ?? data;
        break;
    }
  }
  if (message) message.content = message.content.filter(Boolean);
  return { message, error, complete };
}

// Decodes a captured response body. Returns
// { streamed, events, message, error, complete, json }. `message` is null
// when the body isn't a Messages API message (for example an error, or a
// response that hasn't arrived yet).
export function decodeResponse(body) {
  const result = { streamed: false, events: [], message: null, error: null, complete: true, json: undefined };
  if (body == null || body === '') return result;
  if (/^\s*(event|data):/.test(body)) {
    const events = parseSSE(body);
    return { ...result, streamed: true, events, ...reassemble(events) };
  }
  let json;
  try {
    json = JSON.parse(body);
  } catch {
    return result;
  }
  result.json = json;
  if (json?.type === 'error') result.error = json.error ?? json;
  else if (json?.type === 'message' && Array.isArray(json.content)) result.message = json;
  return result;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

// Message content and system prompts can be a string or a list of blocks.
export const blocksOf = (content) =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];

export const systemBlocks = (request) => blocksOf(request?.system);
export const systemText = (request) =>
  systemBlocks(request)
    .map((b) => b.text ?? '')
    .join('\n');

// What kind of message this is, in strip shorthand: u (your prompt),
// a (assistant), t (tool result), s (system message).
export function msgKind(msg) {
  if (msg.role === 'assistant') return 'a';
  if (msg.role === 'system') return 's';
  return blocksOf(msg.content).some((b) => b.type === 'tool_result') ? 't' : 'u';
}

// Removes the sections Claude Code adds to a user message, leaving what the
// user typed: <system-reminder> context, and the record of a local command
// such as /clear, which is a caveat, the command, and its output.
const ADDED_TAGS = 'system-reminder|local-command-caveat|command-name|command-message|command-args|local-command-stdout|local-command-stderr';
const ADDED_RE = new RegExp(`<(${ADDED_TAGS})>[\\s\\S]*?<\\/\\1>`, 'g');
export const stripReminders = (text) => text.replace(ADDED_RE, '').trim();

// Claude Code puts a JSON object with a session_id in metadata.user_id.
// Older versions used a plain string that ended in `_session_<id>`.
export function sessionIdOf(request) {
  const userId = request?.metadata?.user_id;
  if (typeof userId !== 'string') return null;
  try {
    const parsed = JSON.parse(userId);
    if (parsed && typeof parsed.session_id === 'string') return parsed.session_id;
  } catch {}
  return userId.match(/_session_([\w-]+)$/)?.[1] ?? null;
}

// A comparison key for a message or a value that ignores differences that
// don't change meaning. Claude Code moves the cache_control breakpoint on
// every request, and it sends a message's content as a list of blocks in one
// request and as a plain string in the next. A byte-for-byte comparison
// would never find a shared prefix.
export function normalize(value) {
  return JSON.stringify(value ?? null, (key, v) => (key === 'cache_control' ? undefined : v));
}
export const messageKey = (msg) => normalize({ ...msg, content: blocksOf(msg.content) });

// Identifies a reply by its text and tool calls. Used to find where a
// response comes back as history. Thinking blocks are left out, because
// Claude Code can drop or clear them in later requests.
function replyFingerprint(content) {
  return blocksOf(content)
    .filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking')
    .map((b) => `${b.type}:${b.text ?? b.id ?? ''}`)
    .join('|');
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const pathOf = (path) => String(path ?? '').split('?')[0];

// Returns { kind, label, explain }. `kind` is one of:
// - main: a turn of a conversation (it has tool definitions).
// - side: a Messages API call that isn't part of a conversation.
// - other: a call to some other endpoint.
export function classify(exchange, request) {
  const path = pathOf(exchange.path);
  if (path === '/v1/messages' && exchange.method === 'POST' && Array.isArray(request?.messages)) {
    const last = request.messages[request.messages.length - 1];
    const lastText = last?.role === 'user' ? blocksOf(last.content).map((b) => b.text ?? '').join('') : '';
    if (/^\s*\[SUGGESTION MODE/.test(lastText)) {
      return {
        kind: 'side',
        label: 'Prompt suggestion',
        explain:
          'Claude Code asks the model to guess what you might type next, and shows the guess as a suggestion in the prompt box. It resends the whole conversation plus one instruction, which lets it reuse the prompt cache. The answer is never added to the conversation.',
      };
    }
    if (Array.isArray(request.tools) && request.tools.length) return { kind: 'main', label: 'Conversation' };
    return { kind: 'side', ...sideCallLabel(request) };
  }
  if (path === '/v1/messages') {
    return {
      kind: 'other',
      label: exchange.requestBody ? 'Unreadable request' : 'Request',
      explain: exchange.requestBody
        ? 'The request body isn’t a Messages API request that session-xray can read. The Raw tab shows it as captured.'
        : 'The request body hasn’t arrived yet. Refresh to see it.',
    };
  }
  if (path === '/v1/messages/count_tokens') {
    return {
      kind: 'other',
      label: 'Token count',
      explain: 'Claude Code asks the API how many tokens some content takes up. Nothing is generated.',
    };
  }
  if (path === '/api/hello') {
    return {
      kind: 'other',
      label: 'Connectivity check',
      explain: 'Claude Code checks that it can reach the API before it starts. The request has no body.',
    };
  }
  return {
    kind: 'other',
    label: 'API call',
    explain: 'This isn’t a call to the Messages API, so it isn’t part of a conversation.',
  };
}

// Guesses what a side call is for. These are heuristics, not certainties.
function sideCallLabel(request) {
  if (request.max_tokens <= 1) {
    return {
      label: 'Quota check',
      explain:
        'A one-token request. Claude Code sends it to check that the account works and to read rate-limit information. It isn’t part of any conversation.',
    };
  }
  if (/\btitle\b|new (conversation )?topic/i.test(systemText(request))) {
    return {
      label: 'Title generation',
      explain:
        'Claude Code asks a small, fast model for a short title for the session. Only your latest prompt is sent, not the conversation history.',
    };
  }
  return {
    label: 'Side call',
    explain:
      'This request has no tool definitions, so it isn’t a turn of the main agent loop. Claude Code makes small calls like this for housekeeping tasks.',
  };
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

// Two independent 32-bit hashes, combined into one string. Used to look up
// message prefixes quickly. A match is always checked in full, so a hash
// collision can't link the wrong requests.
function extendHash([a, b], id) {
  return [(Math.imul(a ^ id, 0x01000193) + 0x9e3779b9) >>> 0, (Math.imul(b + id, 0x85ebca6b) ^ (b >>> 13)) >>> 0];
}

// Converts a capture into a list of analyzed items, oldest first. Each item
// has the original exchange, the decoded request and response, and its
// classification. Main-conversation items also have:
// - conv: the conversation, { name, items, count }. `count` is how many
//   conversations the capture has. It's usually 1, but a subagent or a
//   compaction starts a new one.
// - turn: the item's position in the conversation, counting from 1.
// - prev: the earlier request this one continues, or null.
// - next: the first later request that continues this one, or null.
// - newFrom: the index of the first message that wasn't in `prev`.
// - changedCount: how many of `prev`'s messages were changed or dropped.
// - prevReplyIndex: where `prev`'s response appears in this request's
//   messages, or -1.
// Side calls that resend a conversation, such as prompt suggestions, have
// `forkOf`: the conversation request whose messages they start with.
// Main and side items also have `tokens`, from contextBreakdown().
export function analyze(capture) {
  const intern = new Map();
  const keyId = (key) => {
    let id = intern.get(key);
    if (id === undefined) intern.set(key, (id = intern.size + 1));
    return id;
  };

  const items = (capture?.exchanges ?? []).map((ex) => {
    let request = null;
    try {
      request = ex.requestBody ? JSON.parse(ex.requestBody) : null;
    } catch {}
    if (request === null || typeof request !== 'object' || Array.isArray(request)) request = null;
    const response = decodeResponse(ex.responseBody);
    const cls = classify(ex, request);
    return {
      ex,
      request,
      response,
      cls,
      conv: null,
      turn: 0,
      prev: null,
      next: null,
      forkOf: null,
      newFrom: 0,
      changedCount: 0,
      prevReplyIndex: -1,
    };
  });

  // Group main-conversation requests. A request continues the earlier
  // request it shares the longest message prefix with, from the same
  // Claude Code session. Usually the earlier request's messages are a whole
  // prefix, and the rest are new. If they're only partly shared, some
  // earlier messages were changed or dropped.
  const conversations = [];
  const fullByPrefix = new Map(); // Prefix hash -> latest item with exactly those messages.
  const anyByPrefix = new Map(); // Prefix hash -> latest item whose messages start with that prefix.

  for (const item of items) {
    if (item.cls.kind === 'other' || !item.request) continue;
    const messages = item.request.messages;
    item.msgIds = messages.map((m) => keyId(messageKey(m)));
    item.systemKey = normalize(item.request.system);
    item.toolsKey = normalize(item.request.tools);
    item.sessionId = sessionIdOf(item.request);

    const hashes = [];
    let h = [0x811c9dc5, 0x9747b28c];
    for (const id of item.msgIds) hashes.push((h = extendHash(h, id)).join(':'));

    const sharesPrefix = (other, k) =>
      other &&
      other.sessionId === item.sessionId &&
      other.msgIds.length >= k &&
      item.msgIds.slice(0, k).every((id, i) => id === other.msgIds[i]);

    let full = null;
    let fullK = 0;
    for (let k = item.msgIds.length; k >= 1 && !full; k--) {
      const other = fullByPrefix.get(hashes[k - 1]);
      if (sharesPrefix(other, k) && other.msgIds.length === k) [full, fullK] = [other, k];
    }

    // A side call isn't part of the conversation, but it can resend one.
    if (item.cls.kind === 'side') {
      item.forkOf = full;
      continue;
    }

    let partial = null;
    let partialK = 0;
    for (let k = item.msgIds.length; k > fullK && !partial; k--) {
      const other = anyByPrefix.get(hashes[k - 1]);
      if (sharesPrefix(other, k)) [partial, partialK] = [other, k];
    }

    const prev = partial ?? full;
    if (prev) {
      const common = partial ? partialK : fullK;
      Object.assign(item, {
        conv: prev.conv,
        turn: prev.turn + 1,
        prev,
        newFrom: common,
        changedCount: prev.msgIds.length - common,
      });
      if (!prev.next) prev.next = item;
      const reply = prev.response.message && replyFingerprint(prev.response.message.content);
      if (reply) {
        item.prevReplyIndex = messages.findIndex(
          (m, i) => i >= common && m.role === 'assistant' && replyFingerprint(m.content) === reply,
        );
      }
    } else {
      item.conv = { name: conversationName(conversations.length), items: [] };
      conversations.push(item.conv);
      item.turn = 1;
    }
    item.conv.items.push(item);

    for (const hash of hashes) anyByPrefix.set(hash, item);
    if (hashes.length) fullByPrefix.set(hashes[hashes.length - 1], item);
  }
  for (const conv of conversations) conv.count = conversations.length;
  for (const item of items) {
    if (item.cls.kind !== 'other') item.tokens = contextBreakdown(item);
  }
  return items;
}

// A, B, …, Z, then 27, 28, …
function conversationName(index) {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

// ---------------------------------------------------------------------------
// Conversation stack
// ---------------------------------------------------------------------------

// The whole conversation as it stands at its latest request, as a list of
// blocks in model order, each attributed to the exchange it came from.
//
// The stack follows one chain of requests: from the conversation's last
// item back through `prev` to its first. Items that aren't on the chain,
// such as retries that share a `prev` with another item, aren't shown.
//
// Returns { blocks, chain, ranges, total }:
// - blocks: [{ kind, item, tokens, content, … }], top to bottom. `kind` is
//   'tools', 'system', or a message kind from msgKind(): u, a, t or s.
//   `item` is the exchange the block belongs to: the one that first sent it,
//   or for an assistant reply, the one whose response generated it. Message
//   blocks also have `msgIndex` and `role`. An assistant message whose
//   generating response wasn't found has `inferred: true`, and belongs to
//   the exchange that sent it. The last item's own response, if it finished,
//   is the last block, with `reply: true`.
// - chain: the items on the chain, oldest first.
// - ranges: Map from each chain item to { index, first, replyIndex }.
//   `index` is its place in the chain, `first` is the index of its first
//   block, and `replyIndex` is the index of the reply it generated. Either
//   is -1 when there is no such block.
// - total: the sum of the blocks' tokens.
export function conversationBlocks(conv) {
  const last = conv?.items?.[conv.items.length - 1];
  if (!last?.request) return { blocks: [], chain: [], ranges: new Map(), total: 0 };

  const chain = [];
  for (let it = last; it; it = it.prev) chain.unshift(it);
  const first = chain[0];
  const segments = last.tokens?.segments ?? [];
  const sumOf = (kind) => segments.filter((s) => s.kind === kind).reduce((sum, s) => sum + s.tokens, 0);
  const msgTokens = segments.filter((s) => s.kind === 'msg').map((s) => s.tokens);

  const blocks = [];
  const tools = Array.isArray(last.request.tools) ? last.request.tools : [];
  if (tools.length) blocks.push({ kind: 'tools', item: first, tokens: sumOf('tool'), content: tools });
  const system = systemBlocks(last.request);
  if (system.length) blocks.push({ kind: 'system', item: first, tokens: sumOf('system'), content: system });

  // Each item introduced the positions from its newFrom onwards. Going
  // oldest first, a later item that rewrote a position takes it over.
  const messages = last.request.messages;
  const owner = messages.map(() => first);
  for (const it of chain) {
    for (let p = it.newFrom; p < Math.min(it.msgIds.length, messages.length); p++) owner[p] = it;
  }
  messages.forEach((msg, p) => {
    const kind = msgKind(msg);
    const block = { kind, msgIndex: p, role: msg.role, item: owner[p], tokens: msgTokens[p] ?? 0, content: blocksOf(msg.content) };
    if (kind === 'a') {
      if (owner[p].prev && p === owner[p].prevReplyIndex) block.item = owner[p].prev;
      else block.inferred = true;
    }
    blocks.push(block);
  });

  const reply = last.response;
  if (reply.message && reply.complete && !reply.error) {
    const content = blocksOf(reply.message.content);
    blocks.push({
      kind: 'a',
      msgIndex: messages.length,
      role: 'assistant',
      item: last,
      tokens: usageOf(last)?.output ?? content.reduce((sum, b) => sum + estimateBlockTokens(b), 0),
      content,
      reply: true,
    });
  }

  const ranges = new Map(chain.map((it, index) => [it, { index, first: -1, replyIndex: -1 }]));
  blocks.forEach((b, i) => {
    const range = ranges.get(b.item);
    if (range.first < 0) range.first = i;
    if (b.kind === 'a' && !b.inferred) range.replyIndex = i;
  });
  const total = blocks.reduce((sum, b) => sum + b.tokens, 0);
  return { blocks, chain, ranges, total };
}
