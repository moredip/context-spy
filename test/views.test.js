import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, conversationBlocks } from '../src/ui/analysis.js';
import {
  blockHint,
  cacheBar,
  esc,
  renderContextMap,
  renderConvTabs,
  renderDetail,
  renderMinimap,
  renderNoStack,
  renderSessions,
  renderSideCalls,
  renderStack,
  tabsFor,
  toolBrief,
} from '../src/ui/views.js';
import { formatTokens } from '../src/ui/tokens.js';
import { loadSampleCapture as loadRawSampleCapture } from './helpers.js';

// Gives each exchange a key, as the server does.
const withKeys = (capture) => ({ ...capture, exchanges: capture.exchanges.map((ex) => ({ ...ex, key: `k${ex.id}` })) });
const loadSampleCapture = async () => withKeys(await loadRawSampleCapture());

const baseState = { selected: null, tab: 'summary', conv: null, systemExpanded: false, showOld: false, session: null, skipped: 0 };

// The sample's items, its one conversation, and that conversation's stack.
async function sampleStack() {
  const items = analyze(await loadSampleCapture());
  const conv = items.find((it) => it.cls.kind === 'main').conv;
  return { items, conv, stack: conversationBlocks(conv) };
}
const stacksOf = (convs) => new Map(convs.map((c) => [c, conversationBlocks(c)]));

test('esc escapes HTML', () => {
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('every tab of every sample exchange renders', async () => {
  const items = analyze(await loadSampleCapture());
  for (const item of items) {
    for (const [tab] of tabsFor(item)) {
      for (const showOld of [false, true]) {
        const html = renderDetail(item, { ...baseState, selected: item.ex.key, tab, showOld, systemExpanded: showOld });
        assert.match(html, new RegExp(`#${item.ex.id} · `), `#${item.ex.id} ${tab}`);
      }
    }
  }
});

test('the Summary tab explains what was resent', async () => {
  const items = analyze(await loadSampleCapture());
  const html = renderDetail(items[6], { ...baseState, tab: 'summary' });
  // The sample has one conversation, so it isn't named.
  assert.match(html, /<h2>#7 · Request 3<\/h2>/);
  assert.doesNotMatch(html, /Conversation A/);
  assert.match(html, /resends <b>the whole conversation<\/b>: 6 messages\. Only <b>2<\/b> are new since <a class="go" data-go="k5">#5<\/a>/);
  assert.match(html, /The response to <a class="go" data-go="k5">#5<\/a>, sent back as history/);
  assert.match(html, /Messages 1–4 are the same as in #5/);
  // Only the new messages are shown by default.
  assert.doesNotMatch(html, /message 1</);
  assert.match(html, /<div class="cache-bar"><div class="cache-seg read"/);
});

test('cacheBar splits input tokens by what the prompt cache did', () => {
  const usage = (cacheRead, cacheWrite, uncached) => ({ input: cacheRead + cacheWrite + uncached, cacheRead, cacheWrite, uncached });
  const all = cacheBar(usage(18_546, 37_869, 2));
  assert.match(all, /<div class="cache-seg read" style="flex-grow: 18546" title="18,546 tokens read from the prompt cache"><\/div>/);
  assert.match(all, /<div class="cache-seg write" style="flex-grow: 37869"/);
  assert.match(all, /<div class="cache-seg none" style="flex-grow: 2"/);
  assert.match(all, /Cache read <b>19k<\/b>.*Cache write <b>38k<\/b>.*Not cached <b>2<\/b>/);

  // Parts with no tokens are left out.
  const uncachedOnly = cacheBar(usage(0, 0, 7));
  assert.doesNotMatch(uncachedOnly, /read|write/);
  assert.match(uncachedOnly, /Not cached <b>7<\/b>/);

  assert.equal(cacheBar(null), '');
  assert.equal(cacheBar(usage(0, 0, 0)), '');
});

test('conversations are named only when a session has more than one', () => {
  const request = (messages) => JSON.stringify({ tools: [{ name: 'Read' }], messages });
  const m = (text) => ({ role: 'user', content: text });
  // The second request shares no messages with the first, as when a
  // subagent starts.
  const items = analyze(
    withKeys({
      exchanges: [
        { id: 1, method: 'POST', path: '/v1/messages', requestBody: request([m('main')]) },
        { id: 2, method: 'POST', path: '/v1/messages', requestBody: request([m('subagent')]) },
      ],
    }),
  );
  const convs = [items[0].conv, items[1].conv];
  const tabs = renderConvTabs(convs, stacksOf(convs), { ...baseState, conv: 'B' });
  assert.match(tabs, /<button class="conv-tab" data-conv="A"><b>A<\/b><small>1 request · /);
  assert.match(tabs, /<button class="conv-tab active" data-conv="B"><b>B<\/b>/);
  const one = renderConvTabs([items[0].conv], stacksOf([items[0].conv]), baseState);
  assert.doesNotMatch(one, /conv-tab|data-conv/);
  assert.match(one, /<b>Conversation<\/b><small>1 request · /);
  assert.match(renderDetail(items[1], { ...baseState, tab: 'summary' }), /first request in conversation B\./);
});

test('side calls explain why they are not part of the conversation', async () => {
  const items = analyze(await loadSampleCapture());
  const suggestion = renderDetail(items[5], { ...baseState, tab: 'request' });
  assert.match(suggestion, /Side call: Prompt suggestion/);
  assert.match(suggestion, /resends the conversation as of <a class="go" data-go="k5">#5<\/a>/);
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
        key: 'k1',
        method: 'POST',
        path: '/v1/messages',
        state: 'complete',
        timestamp: '2026-12-08T00:00:00Z',
        requestBody: JSON.stringify({ model: evil, system: evil, tools: [{ name: evil, description: evil }], messages: [{ role: 'user', content: evil }] }),
        responseBody: JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: evil }], stop_reason: evil }),
      },
    ],
  });
  const state = { ...baseState, selected: 'k1' };
  const stack = conversationBlocks(items[0].conv);
  const html = [renderStack(stack, state), renderSideCalls(items, state), ...['summary', 'request', 'response', 'raw'].map((tab) => renderDetail(items[0], { ...state, tab }))].join('');
  assert.doesNotMatch(html, /<img/);
});

test('the stack shows every block, grouped by the exchange it belongs to', async () => {
  const { stack } = await sampleStack();
  const html = renderStack(stack, baseState);
  assert.equal((html.match(/class="blk-row/g) ?? []).length, stack.blocks.length);
  const groups = [...html.matchAll(/<div class="gutter">#(\d+)<span class="req"> · request (\d+)<\/span><\/div>/g)].map((m) => `${m[1]}/${m[2]}`);
  assert.deepEqual(groups, ['4/1', '5/2', '7/3']);
  assert.match(html, /<div class="blk-row gstart" data-key="k4" data-block="0" title="First sent in #4 · request 1">/);
  assert.match(html, /data-block="4" title="Generated by #4 · request 1"/);
  assert.match(html, /<span class="role">Tools<\/span><span class="sub">13 definitions<\/span>/);
  assert.match(html, /<span class="role">Tool result<\/span><span class="sub">Read<\/span>/);
  assert.match(html, /<span class="role">Assistant<\/span><span class="sub">calls Read<\/span>/);
  // Only the final reply's count is exact.
  assert.match(html, /<span class="tok" title="32 tokens">32<\/span>/);
  assert.match(html, /<span class="tok" title="[\d,]+ tokens \(estimated\)">≈/);
  // With nothing selected, nothing is highlighted.
  assert.doesNotMatch(html, /blk-row (cur|hist|future)|class="tag/);
});

test('the stack highlights what the selected exchange sent and generated', async () => {
  const { stack } = await sampleStack();
  const html = renderStack(stack, { ...baseState, selected: 'k5' });
  const states = [...html.matchAll(/<div class="blk-row ?(\w*)/g)].map((m) => m[1]);
  assert.deepEqual(states, ['hist', 'hist', 'hist', 'hist', 'hist', 'cur', 'cur', 'future', 'future']);
  assert.equal((html.match(/<span class="tag new">new<\/span>/g) ?? []).length, 1);
  assert.equal((html.match(/<span class="tag resp">response<\/span>/g) ?? []).length, 1);
  assert.ok(html.indexOf('tag new') < html.indexOf('tag resp'));

  // A side call isn't on the chain, so nothing is highlighted.
  assert.doesNotMatch(renderStack(stack, { ...baseState, selected: 'k6' }), /blk-row (cur|hist|future)/);
});

test('the stack shows no highlight for a request off the chain', () => {
  const req = (messages) => JSON.stringify({ tools: [{ name: 'Read' }], messages });
  const res = (text) => JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text }] });
  const items = analyze(
    withKeys({
      exchanges: [
        { id: 1, method: 'POST', path: '/v1/messages', requestBody: req([{ role: 'user', content: 'a' }]), responseBody: res('A2') },
        { id: 2, method: 'POST', path: '/v1/messages', requestBody: req([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'b' }]) },
        { id: 3, method: 'POST', path: '/v1/messages', requestBody: req([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'A2' }, { role: 'user', content: 'c' }]) },
      ],
    }),
  );
  const stack = conversationBlocks(items[0].conv);
  assert.doesNotMatch(renderStack(stack, { ...baseState, selected: 'k2' }), /blk-row (cur|hist|future)/);
  assert.match(renderStack(stack, { ...baseState, selected: 'k3' }), /blk-row cur/);
});

test('renderContextMap draws one segment per block, to scale, filling the height', async () => {
  const { stack } = await sampleStack();
  const html = renderContextMap(stack, { ...baseState, selected: 'k5' }, 400);
  const segs = [...html.matchAll(/<div class="cmap-seg (\w+) ?(\w*)" data-block="(\d+)" data-role="([^"]+)" data-hint="([^"]*)" style="height: ([\d.]+)px">/g)];
  assert.equal(segs.length, stack.blocks.length);
  const heights = segs.map((m) => Number(m[6]));
  const sum = heights.reduce((a, h) => a + h, 0) + (segs.length - 1);
  assert.ok(Math.abs(sum - 400) < 0.1, `heights and gaps sum to ${sum}`);
  assert.ok(heights.every((h) => h >= 1));
  // The tool definitions are the biggest block, so the tallest segment.
  assert.equal(heights.indexOf(Math.max(...heights)), 0);
  assert.deepEqual(segs.map((m) => m[2]), ['hist', 'hist', 'hist', 'hist', 'hist', 'cur', 'cur', 'future', 'future']);
  assert.deepEqual(segs.slice(0, 2).map((m) => [m[1], m[4], m[5]]), [['tools', 'Tools', '13 definitions'], ['system', 'System prompt', '']]);
  assert.match(html, /<div class="cmap-view" hidden><\/div>/);
  assert.equal(renderContextMap(stack, baseState, 0), '');
  assert.equal(renderContextMap({ blocks: [], total: 0 }, baseState, 400), '');
});

test('blockHint says what each block is in a few words', async () => {
  const { stack } = await sampleStack();
  const hints = stack.blocks.map((b) => blockHint(b, stack));
  assert.equal(hints[0], '13 definitions');
  assert.equal(hints[1], '');
  assert.match(hints[2], /^“.{1,40}”$/);
  assert.equal(hints[4], 'calls Read acme-retry/retry.js');
  // A tool result names the call it answers.
  assert.equal(hints[5], hints[4].replace(/^calls /, ''));
  assert.equal(hints[8], 'answer');
});

test('toolBrief names a tool call and what it works on', () => {
  assert.equal(toolBrief({ name: 'Read', input: { file_path: '/Users/me/repo/src/cli.js' } }), 'Read src/cli.js');
  assert.equal(toolBrief({ name: 'Bash', input: { command: 'npm test\necho done' } }), 'Bash npm test');
  assert.equal(toolBrief({ name: 'TodoWrite', input: {} }), 'TodoWrite');
  assert.match(toolBrief({ name: 'Bash', input: { command: 'x'.repeat(200) } }), /^.{59}…$/);
});

test('side calls are chips under the stack', async () => {
  const { items } = await sampleStack();
  const html = renderSideCalls(items, { ...baseState, selected: 'k2' });
  const chips = [...html.matchAll(/<button class="side-link( selected)?" data-go="(k\d+)">#\d+ ([^<]+)/g)];
  assert.deepEqual(chips.map((m) => m[2]), ['k1', 'k2', 'k3', 'k6', 'k8']);
  assert.equal(chips.find((m) => m[2] === 'k2')[1], ' selected');
  assert.match(html, /#6 Prompt suggestion/);
  assert.match(html, /<span class="state-chip complete">429<\/span>|<span class="state-chip/);
  assert.equal(renderSideCalls([], baseState), '');
});

test('the stack column has empty states', () => {
  assert.match(renderNoStack([], baseState), /Nothing recorded yet/);
  assert.match(renderNoStack([], { ...baseState, session: 'abc' }), /No exchanges in this session/);
  assert.match(renderStack({ blocks: [], chain: [], ranges: new Map(), total: 0 }, baseState), /no blocks/);
});

test('exact token usage shows in the header and the response', async () => {
  const items = analyze(await loadSampleCapture());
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
  const html = renderDetail(quota, { ...baseState, tab: 'response' });
  assert.doesNotMatch(html, / in · |output tokens/);
});

test('the Request tab lists tools, system, then messages, with token labels', async () => {
  const items = analyze(await loadSampleCapture());
  const item = items.find((i) => i.tokens && i.request.tools?.length);
  const html = renderDetail(item, { ...baseState, tab: 'request' });
  const at = (re) => html.search(re);
  assert.ok(at(/<h3>Tools · /) > 0);
  assert.ok(at(/<h3>Tools · /) < at(/<h3>System prompt · /));
  assert.ok(at(/<h3>System prompt · /) < at(/<h3>Messages · /));
  for (const name of ['Tools', 'System prompt', 'Messages']) {
    assert.match(html, new RegExp(`<h3>${name} · [^<]*· ≈[\\d.]+[kM]? tokens</h3>`));
  }
  assert.match(html, /<span class="idx">message 1<\/span>\s*<span class="tok-est">≈[\d.]+[kM]? tokens<\/span>/);
  assert.match(html, /<span class="tname">[^<]*<\/span><span class="tok-est">≈/);
});

test('every segment has a matching data-seg anchor on the Request tab', async () => {
  const items = analyze(await loadSampleCapture());
  for (const item of items.filter((i) => i.tokens)) {
    const html = renderDetail(item, { ...baseState, tab: 'request' });
    const anchors = [...html.matchAll(/data-seg="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(anchors.sort(), item.tokens.segments.map((s) => s.id).sort(), `#${item.ex.id}`);
  }
  const main = items.find((i) => i.tokens && i.cls.kind === 'main');
  const summary = renderDetail(main, { ...baseState, tab: 'summary' });
  assert.match(summary, /data-seg="seg-msg-\d+"/);
});

test('a heavily scaled estimate adds a note', async () => {
  const items = analyze(await loadSampleCapture());
  const item = items.find((i) => i.tokens);
  const state = { ...baseState, tab: 'request' };
  const original = item.tokens;
  try {
    item.tokens = { ...original, scale: 1.1 };
    assert.doesNotMatch(renderDetail(item, state), /scaled a lot/);
    item.tokens = { ...original, scale: 3 };
    assert.match(renderDetail(item, state), /scaled a lot/);
  } finally {
    item.tokens = original;
  }
});

test('the Request tab has no token labels without a breakdown', async () => {
  const items = analyze(await loadSampleCapture());
  const item = items.find((i) => i.tokens);
  const original = item.tokens;
  item.tokens = null;
  const html = renderDetail(item, { ...baseState, tab: 'request' });
  item.tokens = original;
  assert.doesNotMatch(html, /tok-est/);
});

test('the Summary tab gives the token lesson and per-line token counts', async () => {
  const items = analyze(await loadSampleCapture());
  const fmt = (n) => formatTokens(n);
  const follow = items.find((i) => i.tokens && i.prev && i.cls.kind === 'main');
  const tk = follow.tokens;
  const html = renderDetail(follow, { ...baseState, tab: 'summary' });
  const newTokens = tk.segments.filter((s) => s.isNew).reduce((a, s) => a + s.tokens, 0);
  const sum = (pred) => tk.segments.filter(pred).reduce((a, s) => a + s.tokens, 0);
  assert.ok(html.includes(`This request sends <b>${tk.exact ? '' : '≈'}${fmt(tk.total)} tokens</b>. Only <b>≈${fmt(newTokens)}</b> are new since <a class="go" data-go="${follow.prev.ex.key}">#${follow.prev.ex.id}</a>.`));
  const tok = (n) => `<span class="tok-est">≈${fmt(n)} tokens</span>`;
  assert.ok(html.includes(tok(sum((s) => s.kind === 'system'))));
  assert.ok(html.includes(tok(sum((s) => s.kind === 'tool'))));
  assert.ok(html.includes(tok(sum((s) => s.kind === 'msg' && !s.isNew))));

  const first = items.find((i) => i.tokens && !i.prev && i.cls.kind === 'main');
  const firstHtml = renderDetail(first, { ...baseState, tab: 'summary' });
  assert.ok(firstHtml.includes(`This request sends <b>${first.tokens.exact ? '' : '≈'}${fmt(first.tokens.total)} tokens</b>.</p>`));
  assert.doesNotMatch(firstHtml, /are new since/);

  const original = follow.tokens;
  follow.tokens = null;
  try {
    const bare = renderDetail(follow, { ...baseState, tab: 'summary' });
    assert.doesNotMatch(bare, /This request sends/);
    assert.match(bare, /Resent unchanged/);
  } finally {
    follow.tokens = original;
  }
});

test('renderMinimap draws one segment per breakdown segment, to scale', async () => {
  const items = analyze(await loadSampleCapture());
  const item = items[6];
  const html = renderMinimap(item);
  const { segments, total } = item.tokens;
  const segs = [...html.matchAll(/class="mm-seg [^"]*" data-target="([^"]+)" style="height: ([\d.]+)%"/g)];
  assert.deepEqual(segs.map((m) => m[1]), segments.map((s) => s.id));
  const sum = segs.reduce((a, m) => a + Number(m[2]), 0);
  assert.ok(Math.abs(sum - 100) < 0.1, `heights sum to ${sum}`);
  assert.match(html, new RegExp(`<div class="mm-total">${item.tokens.exact === null ? '≈' : ''}${formatTokens(total)}</div>`));
  assert.match(html, /title="\[\d+\] tool result · ≈[\d.]+k? tokens"/);
});

test('renderMinimap marks each new message and the cache boundary', async () => {
  const items = analyze(await loadSampleCapture());
  const item = items[6];
  const html = renderMinimap(item);
  const newMsgs = item.tokens.segments.filter((s) => s.kind === 'msg' && s.isNew);
  assert.ok(newMsgs.length > 0);
  const markers = [...html.matchAll(/class="mm-marker [^"]*" data-target="([^"]+)" style="top: ([\d.]+)%"/g)];
  assert.deepEqual(markers.map((m) => m[1]), newMsgs.map((s) => s.id));
  // The first new message's marker sits after everything before it.
  const before = item.tokens.segments.slice(0, item.tokens.segments.indexOf(newMsgs[0])).reduce((a, s) => a + s.tokens, 0);
  assert.ok(Math.abs(Number(markers[0][2]) - (before / item.tokens.total) * 100) < 0.01);
  assert.ok(item.tokens.cacheBoundary > 0);
  assert.match(html, /class="mm-cache" style="top: [\d.]+%"[^>]*title="Cached above/);
  assert.match(html, /cached above/);
});

test('renderMinimap omits the cache line without a boundary, and returns nothing without segments', async () => {
  const items = analyze(await loadSampleCapture());
  const item = { ...items[6], tokens: { ...items[6].tokens, cacheBoundary: null } };
  assert.doesNotMatch(renderMinimap(item), /mm-cache/);
  assert.equal(renderMinimap({ tokens: null }), '');
  assert.equal(renderMinimap({ tokens: { segments: [], total: 0 } }), '');
});

test('the minimap is on the Summary and Request tabs of conversation requests only', async () => {
  const items = analyze(await loadSampleCapture());
  const main = items[6];
  for (const tab of ['summary', 'request']) assert.match(renderDetail(main, { ...baseState, tab }), /class="minimap"/, tab);
  for (const tab of ['response', 'raw']) assert.doesNotMatch(renderDetail(main, { ...baseState, tab }), /class="minimap"/, tab);
  // A side call that resends a conversation has one; others don't.
  const forks = items.filter((it) => it.cls.kind === 'side' && it.forkOf);
  assert.ok(forks.length > 0);
  for (const it of forks) assert.match(renderDetail(it, { ...baseState, tab: 'request' }), /class="minimap"/);
  for (const it of items.filter((it) => it.cls.kind !== 'main' && !it.forkOf)) {
    for (const [tab] of tabsFor(it)) assert.doesNotMatch(renderDetail(it, { ...baseState, tab }), /class="minimap"/, `#${it.ex.id} ${tab}`);
  }
});

test('renderMinimap draws a scale at round intervals', () => {
  const item = { tokens: { segments: [{ id: 'seg-msg-0', kind: 'msg', msgKind: 'u', label: '[0] your prompt', tokens: 57_000, isNew: true }], total: 57_000, exact: 57_000, cacheBoundary: null } };
  const ticks = [...renderMinimap(item).matchAll(/class="mm-tick" style="top: ([\d.]+)%"><span>([^<]+)<\/span>/g)];
  assert.deepEqual(
    ticks.map((m) => m[2]),
    ['10k', '20k', '30k', '40k', '50k'],
  );
  assert.equal(Number(ticks[0][1]).toFixed(2), ((10 / 57) * 100).toFixed(2));
});

test('the stack foot mentions skipped files', async () => {
  const items = analyze(await loadSampleCapture());
  assert.doesNotMatch(renderSideCalls(items, baseState), /skipped/);
  assert.match(renderSideCalls(items, { ...baseState, skipped: 2 }), /2 files in this session couldn’t be read and were skipped\./);
  assert.match(renderSideCalls(items, { ...baseState, skipped: 1 }), /1 file in this session couldn’t be read and was skipped\./);
});

test('renderSessions lists sessions in order and marks the selected one', () => {
  const sessions = [
    { id: 'aaaa1111-2222-4333-8444-555555555555', exchangeCount: 3, firstSeen: '2026-12-08T10:00:00Z', lastSeen: '2026-12-08T11:00:00Z', firstPrompt: 'Fix the bug' },
    { id: 'bbbb1111-2222-4333-8444-555555555555', exchangeCount: 1, firstSeen: '2026-12-07T10:00:00Z', lastSeen: '2026-12-07T10:00:00Z', firstPrompt: 'Older' },
  ];
  const html = renderSessions(sessions, { session: sessions[1].id });
  const ids = [...html.matchAll(/data-session="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, sessions.map((s) => s.id));
  assert.equal((html.match(/session-row selected/g) ?? []).length, 1);
  assert.match(html, new RegExp(`session-row selected" data-session="${sessions[1].id}"`));
  assert.match(html, /title="aaaa1111-2222-4333-8444-555555555555"/);
  assert.match(html, /· 3 exchanges</);
  assert.match(html, /· 1 exchange</);
  assert.match(html, /<div class="session-prompt">Fix the bug<\/div>/);
});

test('renderSessions labels the no-session group and sessions without a prompt', () => {
  const base = { exchangeCount: 1, firstSeen: '2026-12-08T10:00:00Z', lastSeen: '2026-12-08T10:00:00Z' };
  const html = renderSessions(
    [
      { ...base, id: '_no-session', firstPrompt: null },
      { ...base, id: 'aaaa1111-2222-4333-8444-555555555555', firstPrompt: null },
    ],
    { session: null },
  );
  assert.match(html, /<span class="muted">No session<\/span>/);
  assert.match(html, /<span class="muted">No prompt yet<\/span>/);
});

test('renderSessions escapes prompts and ids', () => {
  const html = renderSessions([{ id: '"><b>', exchangeCount: 1, firstSeen: '2026-12-08T10:00:00Z', lastSeen: '2026-12-08T10:00:00Z', firstPrompt: '<img src=x>' }], { session: null });
  assert.doesNotMatch(html, /<img|<b>/);
});

test('renderSessions shows an empty state', () => {
  assert.match(renderSessions([], { session: null }), /Nothing recorded yet\./);
});

test('a local command renders as collapsed sections, like a system reminder', () => {
  const content = [
    { type: 'text', text: '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>\n' },
    {
      type: 'text',
      text: '<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>\n',
    },
    { type: 'text', text: '<local-command-stdout></local-command-stdout>\n' },
    { type: 'text', text: 'Fix the bug' },
  ];
  const items = analyze(
    withKeys({
      exchanges: [
        {
          id: 1,
          method: 'POST',
          path: '/v1/messages',
          requestBody: JSON.stringify({ tools: [{ name: 'Read' }], messages: [{ role: 'user', content }] }),
        },
      ],
    }),
  );
  const html = renderDetail(items[0], { ...baseState, tab: 'request' });
  assert.match(html, /<summary><b>&lt;local-command-caveat&gt;<\/b> · a note that the next part is a command you ran/);
  assert.match(html, /<summary><b>&lt;command-name&gt;<\/b> · you ran <code>\/clear<\/code> in Claude Code<\/summary><pre>&lt;command-name&gt;\/clear/);
  assert.match(html, /<summary><b>&lt;local-command-stdout&gt;<\/b> · the command had no output<\/summary><pre class="muted">\(empty\)<\/pre>/);
  assert.match(html, /<div class="text block">Fix the bug<\/div>/);
  assert.match(html, /A command you ran in Claude Code, plus your prompt/);
  assert.doesNotMatch(html, /<div class="text block">[^<]*&lt;command/);
});
