import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/ui/analysis.js';
import { estimateBlockTokens, estimateTokens, formatTokens, usageOf } from '../src/ui/tokens.js';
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
