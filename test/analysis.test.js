import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyze,
  classify,
  conversationBlocks,
  decodeResponse,
  messageKey,
  msgKind,
  parseSSE,
  reassemble,
  sessionIdOf,
  stripReminders,
} from '../src/ui/analysis.js';
import { loadSampleCapture } from './helpers.js';

// Builds raw SSE text from a list of data objects.
const sse = (...events) => events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join('');

const START = { type: 'message_start', message: { id: 'msg_1', role: 'assistant', model: 'm', content: [], stop_reason: null } };

test('parseSSE reads events and parses JSON data', () => {
  const events = parseSSE('event: ping\r\ndata: {"type": "ping"}   \r\n\r\nevent: x\ndata: not json\n\n');
  assert.deepEqual(events, [
    { event: 'ping', data: { type: 'ping' } },
    { event: 'x', data: 'not json' },
  ]);
});

test('reassemble joins text, thinking, and tool input deltas', () => {
  const { message, complete } = reassemble(
    parseSSE(
      sse(
        START,
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hmm' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hel' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'Read', input: {} } },
        { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"file_' } },
        { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'path":"a.js"}' } },
        { type: 'content_block_stop', index: 2 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
        { type: 'message_stop' },
      ),
    ),
  );
  assert.equal(complete, true);
  assert.equal(message.stop_reason, 'tool_use');
  assert.deepEqual(message.content, [
    { type: 'thinking', thinking: 'Hmm', signature: 'sig' },
    { type: 'text', text: 'Hello' },
    { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.js' } },
  ]);
});

test('reassemble keeps a truncated stream and marks it incomplete', () => {
  const { message, complete } = reassemble(
    parseSSE(
      sse(
        START,
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Partial' } },
      ),
    ),
  );
  assert.equal(complete, false);
  assert.deepEqual(message.content, [{ type: 'text', text: 'Partial' }]);
});

test('reassemble records a mid-stream error event', () => {
  const { error } = reassemble(parseSSE(sse(START, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })));
  assert.deepEqual(error, { type: 'overloaded_error', message: 'Overloaded' });
});

test('decodeResponse handles JSON messages, errors, and missing bodies', () => {
  const message = { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hi' }] };
  assert.deepEqual(decodeResponse(JSON.stringify(message)).message, message);
  assert.deepEqual(decodeResponse('{"type":"error","error":{"type":"rate_limit_error"}}').error, { type: 'rate_limit_error' });
  assert.equal(decodeResponse(null).message, null);
  assert.equal(decodeResponse('').message, null);
  assert.equal(decodeResponse('<html>').message, null);
});

test('messageKey ignores cache_control and string-or-list content', () => {
  const asList = { role: 'user', content: [{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }] };
  const asString = { role: 'user', content: 'hi' };
  assert.equal(messageKey(asList), messageKey(asString));
  assert.notEqual(messageKey(asString), messageKey({ role: 'user', content: 'bye' }));
});

test('msgKind tells prompts, replies, tool results, and system messages apart', () => {
  assert.equal(msgKind({ role: 'user', content: 'hi' }), 'u');
  assert.equal(msgKind({ role: 'assistant', content: [] }), 'a');
  assert.equal(msgKind({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' }] }), 't');
  assert.equal(msgKind({ role: 'system', content: 'env' }), 's');
});

test('stripReminders removes system-reminder and local-command-caveat sections', () => {
  assert.equal(stripReminders('<system-reminder>\nctx\n</system-reminder>\nHello'), 'Hello');
  assert.equal(stripReminders('<local-command-caveat>Caveat: ignore this.</local-command-caveat>\nHello'), 'Hello');
  assert.equal(
    stripReminders(
      '<command-name>/clear</command-name>\n  <command-message>clear</command-message>\n  <command-args></command-args>\n<local-command-stdout></local-command-stdout>\nHello',
    ),
    'Hello',
  );
});

test('sessionIdOf reads the JSON user_id and the older string form', () => {
  assert.equal(sessionIdOf({ metadata: { user_id: '{"device_id":"d","session_id":"s-1"}' } }), 's-1');
  assert.equal(sessionIdOf({ metadata: { user_id: 'user_abc_account__session_8b1e-4c2a' } }), '8b1e-4c2a');
  assert.equal(sessionIdOf({}), null);
});

test('classify labels exchanges that are not conversation turns', () => {
  const post = { method: 'POST', path: '/v1/messages?beta=true' };
  assert.equal(classify(post, { messages: [], tools: [{ name: 'Read' }] }).kind, 'main');
  assert.equal(classify(post, { messages: [{ role: 'user', content: 'quota' }], max_tokens: 1 }).label, 'Quota check');
  assert.equal(classify(post, { messages: [], tools: [], system: 'Write a title' }).label, 'Title generation');
  assert.equal(classify(post, { messages: [], max_tokens: 100 }).label, 'Side call');
  assert.equal(
    classify(post, { tools: [{ name: 'Read' }], messages: [{ role: 'user', content: '[SUGGESTION MODE: guess]' }] }).label,
    'Prompt suggestion',
  );
  assert.equal(classify({ method: 'HEAD', path: '/api/hello' }, null).label, 'Connectivity check');
  assert.equal(classify({ method: 'POST', path: '/v1/messages/count_tokens' }, {}).label, 'Token count');
  assert.equal(classify({ method: 'GET', path: '/v1/models' }, null).kind, 'other');
  assert.equal(classify({ ...post, requestBody: '{oops' }, null).label, 'Unreadable request');
});

test('analyze classifies and groups the sample capture', async () => {
  const items = analyze(await loadSampleCapture());
  const byId = Object.fromEntries(items.map((it) => [it.ex.id, it]));

  assert.deepEqual(
    items.map((it) => it.cls.label),
    [
      'Connectivity check',
      'Quota check',
      'Title generation',
      'Conversation',
      'Conversation',
      'Prompt suggestion',
      'Conversation',
      'Prompt suggestion',
    ],
  );

  // The three main requests form one conversation.
  const [r1, r2, r3] = [byId[4], byId[5], byId[7]];
  assert.equal(r1.conv, r2.conv);
  assert.equal(r1.conv, r3.conv);
  assert.deepEqual(r1.conv.items, [r1, r2, r3]);
  assert.deepEqual([r1.turn, r2.turn, r3.turn], [1, 2, 3]);
  assert.equal(r1.conv.count, 1);

  // Request 2 resends request 1's two messages and adds the tool call and
  // its result. Request 3 continues from request 2, not from the prompt
  // suggestion in between.
  assert.equal(r2.prev, r1);
  assert.equal(r2.newFrom, 2);
  assert.equal(r2.changedCount, 0);
  assert.equal(r2.prevReplyIndex, 2);
  assert.equal(r3.prev, r2);
  assert.equal(r3.newFrom, 4);
  assert.equal(r3.prevReplyIndex, 4);
  assert.equal(r1.next, r2);
  assert.equal(r2.next, r3);

  // Prompt suggestions resend a conversation but aren't part of it.
  assert.equal(byId[6].forkOf, r2);
  assert.equal(byId[8].forkOf, r3);
  assert.equal(byId[8].response.complete, false);

  assert.equal(byId[2].response.error.type, 'rate_limit_error');
  assert.equal(byId[1].request, null);
});

test('analyze keeps sessions apart even when their messages match', () => {
  const request = (session, messages) =>
    JSON.stringify({ tools: [{ name: 'Read' }], metadata: { user_id: JSON.stringify({ session_id: session }) }, messages });
  const hello = { role: 'user', content: 'hello' };
  const items = analyze({
    exchanges: [
      { id: 1, method: 'POST', path: '/v1/messages', requestBody: request('a', [hello]) },
      { id: 2, method: 'POST', path: '/v1/messages', requestBody: request('b', [hello, { role: 'assistant', content: 'hi' }, hello]) },
    ],
  });
  assert.notEqual(items[0].conv, items[1].conv);
  assert.deepEqual(items.map((it) => it.conv.count), [2, 2]);
});

test('analyze counts messages that changed since the previous request', () => {
  const request = (messages) => JSON.stringify({ tools: [{ name: 'Read' }], messages });
  const m = (text) => ({ role: 'user', content: text });
  const items = analyze({
    exchanges: [
      { id: 1, method: 'POST', path: '/v1/messages', requestBody: request([m('a'), m('b'), m('c')]) },
      { id: 2, method: 'POST', path: '/v1/messages', requestBody: request([m('a'), m('B'), m('c'), m('d')]) },
    ],
  });
  assert.equal(items[1].prev, items[0]);
  assert.equal(items[1].newFrom, 1);
  assert.equal(items[1].changedCount, 2);
});

test('analyze copes with unreadable and pending exchanges', () => {
  const items = analyze({
    exchanges: [
      { id: 1, method: 'POST', path: '/v1/messages', requestBody: '{not json', responseBody: null },
      { id: 2, method: 'POST', path: '/v1/messages', requestBody: null, responseBody: null, state: 'pending' },
      { id: 3, method: 'POST', path: '/v1/messages', requestBody: '"a string"', responseBody: null },
    ],
  });
  assert.deepEqual(
    items.map((it) => it.cls.kind),
    ['other', 'other', 'other'],
  );
});

// Builds a capture of conversation requests. Each entry is
// [messages, response], where `response` is reply content, a raw response
// body string, or null for no response.
function conversationCapture(entries) {
  return {
    exchanges: entries.map(([messages, response], i) => ({
      id: i + 1,
      key: `k${i + 1}`,
      method: 'POST',
      path: '/v1/messages',
      state: 'complete',
      requestBody: JSON.stringify({ tools: [{ name: 'Read' }], system: 'sys', messages }),
      responseBody:
        response == null || typeof response === 'string'
          ? response
          : JSON.stringify({ type: 'message', role: 'assistant', content: response, usage: { input_tokens: 100, output_tokens: 7 } }),
    })),
  };
}
const user = (text) => ({ role: 'user', content: text });
const asst = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] });
const shape = (stack) => stack.blocks.map((b) => `${b.kind}#${b.item.ex.id}${b.inferred ? '?' : ''}${b.reply ? '!' : ''}`);

test('conversationBlocks attributes the sample conversation', async () => {
  const items = analyze(await loadSampleCapture());
  const byId = Object.fromEntries(items.map((it) => [it.ex.id, it]));
  const stack = conversationBlocks(byId[7].conv);
  assert.deepEqual(stack.chain, [byId[4], byId[5], byId[7]]);
  // Request #4 sent the tools, system prompt, prompt and environment, and
  // generated the tool call. #5 sent the tool result and generated the
  // answer. #7 sent the next prompt, and its response is the last block.
  assert.deepEqual(shape(stack), ['tools#4', 'system#4', 'u#4', 's#4', 'a#4', 't#5', 'a#5', 'u#7', 'a#7!']);
  assert.deepEqual(
    stack.chain.map((it) => stack.ranges.get(it)),
    [
      { index: 0, first: 0, replyIndex: 4 },
      { index: 1, first: 5, replyIndex: 6 },
      { index: 2, first: 7, replyIndex: 8 },
    ],
  );
  // Tokens come from the last request's breakdown, plus the reply's output.
  const segs = byId[7].tokens.segments;
  assert.equal(stack.blocks[0].tokens, segs.filter((s) => s.kind === 'tool').reduce((a, s) => a + s.tokens, 0));
  assert.equal(stack.blocks[8].tokens, 32);
  assert.equal(stack.total, byId[7].tokens.total + 32);
});

test('conversationBlocks follows one chain and leaves out a retry branch', () => {
  const capture = conversationCapture([
    [[user('a')], [{ type: 'text', text: 'A2' }]],
    [[user('a'), asst('A1'), user('t1')], [{ type: 'text', text: 'x' }]],
    [[user('a'), asst('A2'), user('t2')], [{ type: 'text', text: 'y' }]],
  ]);
  const items = analyze(capture);
  assert.equal(items[1].prev, items[0]);
  assert.equal(items[2].prev, items[0]);
  const stack = conversationBlocks(items[0].conv);
  assert.deepEqual(stack.chain, [items[0], items[2]]);
  assert.equal(stack.ranges.has(items[1]), false);
  assert.deepEqual(shape(stack), ['tools#1', 'system#1', 'u#1', 'a#1', 'u#3', 'a#3!']);
});

test('conversationBlocks gives changed messages to the request that changed them', () => {
  const items = analyze(
    conversationCapture([
      [[user('a'), asst('old'), user('b'), user('c')], null],
      [[user('a'), asst('old'), user('B'), user('c'), user('d')], null],
    ]),
  );
  assert.equal(items[1].changedCount, 2);
  const stack = conversationBlocks(items[0].conv);
  // The assistant message was history from the start, so the request that
  // generated it isn't known.
  assert.deepEqual(shape(stack), ['tools#1', 'system#1', 'u#1', 'a#1?', 'u#2', 'u#2', 'u#2']);
  assert.deepEqual(stack.ranges.get(items[1]), { index: 1, first: 4, replyIndex: -1 });
});

test('conversationBlocks keeps a compacted conversation separate', () => {
  const items = analyze(
    conversationCapture([
      [[user('a')], [{ type: 'text', text: 'A' }]],
      [[user('a'), asst('A'), user('b')], [{ type: 'text', text: 'B' }]],
      [[user('Summary of the conversation so far')], [{ type: 'text', text: 'C' }]],
    ]),
  );
  assert.notEqual(items[2].conv, items[0].conv);
  assert.deepEqual(shape(conversationBlocks(items[0].conv)), ['tools#1', 'system#1', 'u#1', 'a#1', 'u#2', 'a#2!']);
  assert.deepEqual(shape(conversationBlocks(items[2].conv)), ['tools#3', 'system#3', 'u#3', 'a#3!']);
});

test('conversationBlocks has no final reply when the last response failed or was cut off', () => {
  const cutOff = 'event: message_start\ndata: {"type":"message_start","message":{"role":"assistant","content":[]}}\n\n';
  for (const response of ['{"type":"error","error":{"type":"overloaded_error"}}', cutOff, null]) {
    const items = analyze(
      conversationCapture([
        [[user('a')], [{ type: 'text', text: 'A' }]],
        [[user('a'), asst('A'), user('b')], response],
      ]),
    );
    const stack = conversationBlocks(items[0].conv);
    assert.deepEqual(shape(stack), ['tools#1', 'system#1', 'u#1', 'a#1', 'u#2']);
    assert.deepEqual(stack.ranges.get(items[1]), { index: 1, first: 4, replyIndex: -1 });
  }
  assert.deepEqual(conversationBlocks(null).blocks, []);
});
