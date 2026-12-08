import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/ui/analysis.js';
import { esc, renderDetail, renderList, tabsFor } from '../src/ui/views.js';
import { loadSampleCapture } from './helpers.js';

const baseState = { selected: null, tab: 'new', hideSide: false, systemExpanded: false, showOld: false, source: { kind: 'live' } };

test('esc escapes HTML', () => {
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('every tab of every sample exchange renders', async () => {
  const items = analyze(await loadSampleCapture());
  for (const item of items) {
    for (const [tab] of tabsFor(item)) {
      for (const showOld of [false, true]) {
        const html = renderDetail(item, { ...baseState, selected: item.ex.id, tab, showOld, systemExpanded: showOld });
        assert.match(html, new RegExp(`#${item.ex.id} · `), `#${item.ex.id} ${tab}`);
      }
    }
  }
});

test('the What’s new tab explains what was resent', async () => {
  const items = analyze(await loadSampleCapture());
  const html = renderDetail(items[6], { ...baseState, tab: 'new' });
  assert.match(html, /Conversation A · request 3/);
  assert.match(html, /resends <b>the whole conversation<\/b>: 6 messages\. Only <b>2<\/b> are new since <a class="go" data-go="5">#5<\/a>/);
  assert.match(html, /The response to <a class="go" data-go="5">#5<\/a>, sent back as history/);
  assert.match(html, /Messages 1–4 are the same as in #5/);
  // Only the new messages are shown by default.
  assert.doesNotMatch(html, /message 1</);
});

test('side calls explain why they are not part of the conversation', async () => {
  const items = analyze(await loadSampleCapture());
  const suggestion = renderDetail(items[5], { ...baseState, tab: 'request' });
  assert.match(suggestion, /Side call: Prompt suggestion/);
  assert.match(suggestion, /resends conversation A as of <a class="go" data-go="5">#5<\/a>/);
  const quota = renderDetail(items[1], { ...baseState, tab: 'response' });
  assert.match(quota, /rate_limit_error/);
  const aborted = renderDetail(items[7], { ...baseState, tab: 'response' });
  assert.match(aborted, /The stream ended early, because Claude Code closed the connection/);
});

test('captured text is escaped', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const items = analyze({
    exchanges: [
      {
        id: 1,
        method: 'POST',
        path: '/v1/messages',
        state: 'complete',
        timestamp: '2026-12-08T00:00:00Z',
        requestBody: JSON.stringify({ model: evil, system: evil, tools: [{ name: evil, description: evil }], messages: [{ role: 'user', content: evil }] }),
        responseBody: JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: evil }], stop_reason: evil }),
      },
    ],
  });
  const state = { ...baseState, selected: 1 };
  const html = [renderList(items, state), ...['new', 'request', 'response', 'raw'].map((tab) => renderDetail(items[0], { ...state, tab }))].join('');
  assert.doesNotMatch(html, /<img/);
});

test('the list hides side calls and shows an empty state', async () => {
  const items = analyze(await loadSampleCapture());
  const all = renderList(items, baseState);
  const hidden = renderList(items, { ...baseState, hideSide: true });
  assert.equal((all.match(/class="row /g) ?? []).length, 8);
  assert.equal((hidden.match(/class="row /g) ?? []).length, 3);
  assert.match(all, /Conversations only/);
  assert.match(all, /title="Hide 5 side calls and other requests"/);
  assert.match(renderList([], baseState), /Nothing captured yet/);
});

test('exact token usage shows in the list, the header, and the response', async () => {
  const items = analyze(await loadSampleCapture());
  const list = renderList(items, baseState);
  assert.match(list, /<span class="tok" title="56,417 input tokens">56k<\/span>/);

  const detail = renderDetail(items.find((i) => i.ex.id === 4), { ...baseState, tab: 'response' });
  assert.match(detail, /56k in · 79 out · 19k from cache/);
  assert.match(detail, /79 output tokens/);
  assert.doesNotMatch(detail, /79 output tokens ·/);

  const thinking = renderDetail(items.find((i) => i.ex.id === 5), { ...baseState, tab: 'response' });
  assert.match(thinking, /171 output tokens · 52 thinking/);
});

test('requests without usage show no token totals', async () => {
  const items = analyze(await loadSampleCapture());
  const quota = items.find((i) => i.ex.id === 2);
  const row = renderList([quota], baseState);
  assert.doesNotMatch(row, /class="tok"/);
  const html = renderDetail(quota, { ...baseState, tab: 'response' });
  assert.doesNotMatch(html, / in · |output tokens/);
});
