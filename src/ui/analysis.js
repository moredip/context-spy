// Turns raw captured exchanges into something readable: decoded requests,
// reassembled responses, a classification for each exchange, and the
// grouping of main-conversation requests into conversations.
//
// This module has no DOM code, so it runs both in the browser and in the
// Node tests.

import { breakpointIds, contextBreakdown, segmentEnds, usageOf } from './tokens.js';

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

// Removes <system-reminder> sections, leaving what the user typed.
export const stripReminders = (text) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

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
// - conv: the conversation, { name, items }.
// - turn: the item's position in the conversation, counting from 1.
// - prev: the earlier request this one continues, or null.
// - next: the first later request that continues this one, or null.
// - newFrom: the index of the first message that wasn't in `prev`.
// - changedCount: how many of `prev`'s messages were changed or dropped.
// - prevReplyIndex: where `prev`'s response appears in this request's
//   messages, or -1.
// Side calls that resend a conversation, such as prompt suggestions, have
// `forkOf`: the conversation request whose messages they start with.
// Main and side items also have `tokens`, from contextBreakdown(), with
// `tokens.cacheEnd` from cacheEndOf().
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
  for (const item of items) {
    if (item.cls.kind !== 'other') item.tokens = contextBreakdown(item);
  }

  // Find where each request's cache read ends. Earlier requests are indexed
  // by where their cache write ended: read + write tokens, which is the end
  // of their last breakpoint.
  const byWriteEnd = new Map();
  for (const item of items) {
    if (!item.tokens) continue;
    item.tokens.cacheEnd = cacheEndOf(item, byWriteEnd);
    const usage = usageOf(item);
    const last = breakpointIds(item.request).at(-1);
    const writeEnd = usage ? usage.cacheRead + usage.cacheWrite : 0;
    if (last && writeEnd > 0) byWriteEnd.set(writeEnd, { item, last });
  }
  return items;
}

// Where an item's cache read ends: `{ after, at, exact }`, or null when it
// read nothing from the cache. `after` is the id of the last segment the read
// covers, and `at` is how many (estimated) tokens come before that segment's
// end, for drawing.
//
// A read can only end at a breakpoint that an earlier request wrote, and it
// then covers exactly what that request read and wrote. So if an earlier
// request's read + write equals this read, and this request matches it up to
// that request's last breakpoint, the read ends there: `exact` is true. This
// is how a request that reads a side call's cache write is placed correctly.
// Otherwise, for example when the cache was written by a request that wasn't
// captured, the read most likely ended at one of this request's own
// breakpoints (the ones in the system prompt are the same in every request),
// so it picks the one nearest to the read's size.
function cacheEndOf(item, byWriteEnd) {
  const t = item.tokens;
  if (t.cacheBoundary == null || !t.segments.length) return null;
  const ends = segmentEnds(t.segments);

  const earlier = byWriteEnd.get(t.cacheBoundary);
  if (earlier && ends.has(earlier.last) && matchesUpTo(item, earlier.item, earlier.last)) {
    return { after: earlier.last, at: ends.get(earlier.last), exact: true };
  }

  const own = breakpointIds(item.request).filter((id) => ends.has(id));
  const candidates = own.length ? own : [...ends.keys()];
  const distance = (id) => Math.abs(ends.get(id) - t.cacheBoundary);
  const after = candidates.reduce((best, id) => (distance(id) < distance(best) ? id : best));
  return { after, at: ends.get(after), exact: false };
}

// Whether two items send the same context up to and including segment `id`.
function matchesUpTo(a, b, id) {
  if (!a.msgIds || !b.msgIds || a.toolsKey !== b.toolsKey) return false;
  if (id.startsWith('seg-tool-')) return true;
  if (a.systemKey !== b.systemKey) return false;
  const m = /^seg-msg-(\d+)$/.exec(id);
  if (!m) return true;
  const upTo = Number(m[1]);
  if (a.msgIds.length <= upTo || b.msgIds.length <= upTo) return false;
  for (let i = 0; i <= upTo; i++) if (a.msgIds[i] !== b.msgIds[i]) return false;
  return true;
}

// A, B, …, Z, then 27, 28, …
function conversationName(index) {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}
