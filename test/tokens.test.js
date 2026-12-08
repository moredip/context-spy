import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/ui/analysis.js';
import { contextBreakdown, estimateBlockTokens, estimateTokens, formatTokens, tickStep, usageOf, viewportBox } from '../src/ui/tokens.js';
import { loadSampleCapture } from './helpers.js';

test('estimateTokens counts about 4 characters per token for strings', () => {
  assert.equal(estimateTokens('abcdefgh'), 2);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens('a'), 1);
});

test('estimateTokens counts about 3 characters per token for JSON values', () => {
  // {"a":"bcd"} is 11 characters.
  assert.equal(estimateTokens({ a: 'bcd' }), 4);
  assert.equal(estimateTokens([1, 2, 3]), 3);
});

test('estimateTokens returns 0 for empty values', () => {
  for (const value of ['', null, undefined, {}.missing]) assert.equal(estimateTokens(value), 0);
});

test('estimateBlockTokens handles each kind of content block', () => {
  assert.equal(estimateBlockTokens('abcdefgh'), 2);
  assert.equal(estimateBlockTokens({ type: 'text', text: 'abcdefgh' }), 2);
  assert.equal(estimateBlockTokens({ type: 'tool_use', name: 'Read', input: { a: 'bcd' } }), 4);
  assert.equal(estimateBlockTokens({ type: 'image', source: { data: 'x'.repeat(100000) } }), 1500);
  assert.equal(estimateBlockTokens({ type: 'thinking', thinking: 'abcd', signature: 'abcdefgh' }), 3);
  assert.equal(estimateBlockTokens({ type: 'mystery', a: 'bcd' }), estimateTokens({ type: 'mystery', a: 'bcd' }));
  assert.equal(estimateBlockTokens(null), 0);
});

test('estimateBlockTokens recurses into tool results', () => {
  assert.equal(estimateBlockTokens({ type: 'tool_result', content: 'abcdefgh' }), 2);
  assert.equal(
    estimateBlockTokens({
      type: 'tool_result',
      content: [{ type: 'text', text: 'abcdefgh' }, { type: 'image' }],
    }),
    1502,
  );
  assert.equal(estimateBlockTokens({ type: 'tool_result' }), 0);
});

test('usageOf splits input into uncached, cache write, and cache read', () => {
  const item = {
    response: {
      message: {
        usage: {
          input_tokens: 2,
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 400,
          output_tokens: 5,
          output_tokens_details: { thinking_tokens: 3 },
        },
      },
    },
  };
  assert.deepEqual(usageOf(item), { input: 432, cacheRead: 400, cacheWrite: 30, uncached: 2, output: 5, thinking: 3 });
});

test('usageOf treats missing fields as 0 and missing thinking as null', () => {
  const item = { response: { message: { usage: { input_tokens: 7 } } } };
  assert.deepEqual(usageOf(item), { input: 7, cacheRead: 0, cacheWrite: 0, uncached: 7, output: 0, thinking: null });
});

test('usageOf returns null without usage', () => {
  assert.equal(usageOf({ response: { message: null, error: { type: 'x' } } }), null);
  assert.equal(usageOf({ response: { message: { content: [] } } }), null);
  assert.equal(usageOf({}), null);
});

test('usageOf reads the sample capture', async () => {
  const items = analyze(await loadSampleCapture());
  const byId = Object.fromEntries(items.map((it) => [it.ex.id, it]));
  assert.deepEqual(usageOf(byId[4]), {
    input: 56417,
    cacheRead: 18546,
    cacheWrite: 37869,
    uncached: 2,
    output: 79,
    thinking: 0,
  });
  assert.equal(usageOf(byId[2]), null); // The quota check returned an error.
});

test('formatTokens abbreviates counts', () => {
  const cases = [
    [0, '0'],
    [840, '840'],
    [999, '999'],
    [1000, '1k'],
    [4200, '4.2k'],
    [9949, '9.9k'],
    [9950, '10k'],
    [10000, '10k'],
    [56417, '56k'],
    [999400, '999k'],
    [999600, '1M'],
    [1200000, '1.2M'],
    [12400000, '12.4M'],
  ];
  for (const [n, text] of cases) assert.equal(formatTokens(n), text, String(n));
});

// A request with known sizes: a tool of 30 JSON characters (10 tokens), a
// 40-character system string (10 tokens), and messages of 20 and 8 tokens.
const tool = { name: 'Read', d: 'x'.repeat(8) }; // 30 characters of JSON.
const synthetic = (extra = {}) => ({
  request: {
    tools: [tool],
    system: 'y'.repeat(40),
    messages: [
      { role: 'user', content: 'z'.repeat(80) },
      { role: 'assistant', content: [{ type: 'text', text: 'w'.repeat(32) }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'v'.repeat(16) }] },
    ],
  },
  newFrom: 1,
  ...extra,
});
const withUsage = (item, usage) => ({ ...item, response: { message: { usage } } });

test('contextBreakdown lists segments in model order with raw estimates', () => {
  assert.equal(JSON.stringify(tool).length, 30);
  const b = contextBreakdown(synthetic());
  assert.deepEqual(
    b.segments.map((s) => [s.id, s.kind, s.label, s.tokens, s.isNew]),
    [
      ['seg-tool-0', 'tool', 'Read', 10, false],
      ['seg-system-0', 'system', 'system[0]', 10, false],
      ['seg-msg-0', 'msg', '[0] your prompt', 20, false],
      ['seg-msg-1', 'msg', '[1] assistant', 8, true],
      ['seg-msg-2', 'msg', '[2] tool result', 4, true],
    ],
  );
  assert.deepEqual(b.segments.slice(2).map((s) => [s.role, s.msgKind]), [['user', 'u'], ['assistant', 'a'], ['user', 't']]);
  assert.equal(b.total, 52);
  assert.equal(b.exact, null);
  assert.equal(b.scale, null);
  assert.equal(b.cacheBoundary, null);
});

test('contextBreakdown handles system as an array of blocks', () => {
  const item = synthetic();
  item.request.system = [{ type: 'text', text: 'a'.repeat(40) }, { type: 'text', text: 'b'.repeat(8) }];
  const b = contextBreakdown(item);
  const system = b.segments.filter((s) => s.kind === 'system');
  assert.deepEqual(system.map((s) => [s.id, s.tokens]), [['seg-system-0', 10], ['seg-system-1', 2]]);

  delete item.request.system;
  delete item.request.tools;
  assert.deepEqual(contextBreakdown(item).segments.map((s) => s.kind), ['msg', 'msg', 'msg']);
});

test('contextBreakdown scales estimates to the exact input total', () => {
  // Estimates add up to 52; the exact total is 104, so the scale is 2.
  const b = contextBreakdown(
    withUsage(synthetic(), { input_tokens: 4, cache_creation_input_tokens: 40, cache_read_input_tokens: 60 }),
  );
  assert.equal(b.exact, 104);
  assert.equal(b.total, 104);
  assert.equal(b.scale, 2);
  assert.deepEqual(b.segments.map((s) => s.tokens), [20, 20, 40, 16, 8]);
  assert.equal(b.cacheBoundary, 60);
});

test('contextBreakdown rounds scaled segments so they add up to the exact total', () => {
  const b = contextBreakdown(withUsage(synthetic(), { input_tokens: 100 }));
  assert.equal(b.total, 100);
  assert.equal(b.segments.reduce((sum, s) => sum + s.tokens, 0), 100);
  assert.ok(b.segments.every((s) => Number.isInteger(s.tokens)));
  assert.equal(b.cacheBoundary, null);
});

test('contextBreakdown returns null without a readable request', () => {
  assert.equal(contextBreakdown({ request: null }), null);
  assert.equal(contextBreakdown({ request: { model: 'x' } }), null);
});

test('analyze attaches a breakdown that adds up to the exact usage', async () => {
  const items = analyze(await loadSampleCapture());
  const byId = Object.fromEntries(items.map((it) => [it.ex.id, it]));
  for (const it of items) {
    if (it.cls.kind === 'other') assert.equal(it.tokens, undefined);
    else assert.ok(it.tokens, `item ${it.ex.id}`);
  }
  const b = byId[4].tokens;
  assert.equal(b.exact, 56417);
  assert.equal(b.total, 56417);
  assert.equal(b.segments.reduce((sum, s) => sum + s.tokens, 0), 56417);
  assert.equal(b.cacheBoundary, 18546);
  assert.equal(b.segments.filter((s) => s.kind === 'msg').length, byId[4].request.messages.length);
  assert.equal(byId[2].tokens.exact, null); // The quota check errored.
});

test('viewportBox maps the visible part of each segment onto the bar', () => {
  // Two segments of 100px on screen, drawn as 10px and 40px in the bar.
  const segs = [
    { top: 0, bottom: 100, barTop: 0, barHeight: 10 },
    { top: 100, bottom: 200, barTop: 10, barHeight: 40 },
  ];
  // Whole page visible.
  assert.deepEqual(viewportBox(segs, 0, 200), { top: 0, height: 50 });
  // Bottom half of the first and top half of the second.
  assert.deepEqual(viewportBox(segs, 50, 150), { top: 5, height: 25 });
  // Only inside the second segment.
  assert.deepEqual(viewportBox(segs, 100, 150), { top: 10, height: 20 });
});

test('viewportBox enforces a minimum height and hides when nothing is visible', () => {
  const segs = [{ top: 0, bottom: 100, barTop: 20, barHeight: 1 }];
  assert.deepEqual(viewportBox(segs, 0, 100, 6), { top: 17.5, height: 6 });
  assert.equal(viewportBox(segs, 100, 300), null);
  assert.equal(viewportBox([], 0, 100), null);
  assert.equal(viewportBox([{ top: 5, bottom: 5, barTop: 0, barHeight: 1 }], 0, 100), null);
});

test('tickStep picks a round interval that gives a handful of ticks', () => {
  assert.equal(tickStep(57_000), 10_000);
  assert.equal(tickStep(180_000), 50_000);
  assert.equal(tickStep(1_200), 1_000);
  assert.equal(tickStep(5_000), 1_000);
  assert.equal(tickStep(6_000), 2_000);
  assert.equal(tickStep(900_000), 200_000);
});
