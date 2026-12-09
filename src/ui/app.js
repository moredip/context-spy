// The session-xray web UI: lists the recorded sessions, loads and analyzes
// the selected one, and wires the rendered views to the page.

import { analyze, conversationBlocks } from './analysis.js';
import { viewportBox } from './tokens.js';
import { esc, renderContextMap, renderConvTabs, renderDetail, renderNoStack, renderSessions, renderSideCalls, renderStack, tabsFor } from './views.js';

const PREFS_KEY = 'session-xray-prefs';
const savedPrefs = (() => {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
  } catch {
    return {};
  }
})();

const state = {
  selected: null,
  tab: 'summary',
  // The name of the conversation the stack shows.
  conv: null,
  systemExpanded: !!savedPrefs.systemExpanded,
  showOld: false,
  // The selected session's id, a UUID or '_no-session'.
  session: null,
  sessions: [],
  skipped: 0,
  dir: null,
  proxyPort: null,
};

let items = [];
let byKey = new Map();
// The session's conversations, oldest first, and the stack for each.
let convs = [];
let stacks = new Map();

const $sessions = document.getElementById('sessions');
const $stackHead = document.getElementById('stack-head');
const $stackScroll = document.getElementById('stack-scroll');
const $stackFoot = document.getElementById('stack-foot');
const $cmap = document.getElementById('cmap');
const $zoom = document.getElementById('zoom');
const $tip = document.getElementById('cmap-tip');
const $detail = document.getElementById('detail');
const $source = document.getElementById('source');

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ systemExpanded: state.systemExpanded }));
  } catch {}
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  let body = null;
  try {
    body = await response.json();
  } catch {}
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body;
}

// Loads the list of recorded sessions and renders the session column.
async function loadSessions() {
  const result = await fetchJson('/api/sessions');
  state.sessions = result.sessions;
  state.proxyPort = result.proxyPort ?? null;
  state.dir = result.dir ?? null;
  renderSource();
  renderSessionColumn();
}

let loadCount = 0;

// Loads one session's exchanges. If you click another session before this
// one arrives, the response is dropped.
async function loadSession(id) {
  const mine = ++loadCount;
  let data;
  try {
    data = await fetchJson(`/api/sessions/${encodeURIComponent(id)}`);
  } catch (err) {
    if (mine === loadCount) showError(`Couldn’t load the session: ${err.message}`);
    return;
  }
  if (mine !== loadCount) return;
  items = analyze(data);
  byKey = new Map(items.map((it) => [it.ex.key, it]));
  convs = [...new Set(items.filter((it) => it.cls.kind === 'main').map((it) => it.conv))];
  stacks = new Map(convs.map((conv) => [conv, conversationBlocks(conv)]));
  state.skipped = data.skipped ?? 0;
  if (!byKey.has(state.selected)) state.selected = defaultSelection();
  const selected = byKey.get(state.selected);
  if (selected?.cls.kind === 'main') state.conv = selected.conv.name;
  else if (!convs.some((c) => c.name === state.conv)) state.conv = convs[convs.length - 1]?.name ?? null;
  setUrlSession(id);
  render();
  scrollToSelected({ smooth: false });
}

function setUrlSession(id) {
  const url = new URL(location.href);
  url.searchParams.set('session', id);
  history.replaceState(null, '', url);
}

// Reloads the session list and the selected session. If no session was
// selected, selects the newest.
async function refresh() {
  try {
    await loadSessions();
  } catch (err) {
    return toast(`Couldn’t load the sessions: ${esc(err.message)}`);
  }
  if (!state.session && state.sessions.length) {
    state.session = state.sessions[0].id;
    renderSessionColumn();
  }
  if (state.session) await loadSession(state.session);
}

function defaultSelection() {
  return (items.filter((it) => it.cls.kind === 'main').pop() ?? items[items.length - 1])?.ex.key ?? null;
}

const currentConv = () => convs.find((c) => c.name === state.conv) ?? null;

function showError(message) {
  $detail.innerHTML = `<div class="detail-inner"><div class="callout warn">${esc(message)}</div></div>`;
}


// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render({ scrollTop = true } = {}) {
  renderSource();
  renderStackColumn();
  renderDetailPane({ scrollTop });
}

// Renders the conversation tabs, the stack, and the side calls under it.
// The stack keeps its scroll position.
function renderStackColumn() {
  const conv = currentConv();
  $stackHead.innerHTML = conv
    ? `${renderConvTabs(convs, stacks, state)}<div class="stack-hint">Click a block to see the request that added it.</div>`
    : '';
  const top = $stackScroll.scrollTop;
  $stackScroll.innerHTML = conv ? renderStack(stacks.get(conv), state) : renderNoStack(items, state);
  $stackScroll.scrollTop = top;
  $stackFoot.innerHTML = renderSideCalls(items, state);
  renderMap();
}

// ---------------------------------------------------------------------------
// Minimap
// ---------------------------------------------------------------------------

// Draws the minimap to fit the column's height, then the zoom lines.
function renderMap() {
  hideTip();
  const stack = stacks.get(currentConv());
  $cmap.hidden = !stack;
  const style = getComputedStyle($cmap);
  const height = $cmap.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  $cmap.innerHTML = stack ? renderContextMap(stack, state, height) : '';
  updateZoom();
}

// Moves the viewport box to cover the part of the context that's on screen,
// and draws the dashed zoom lines from the selected segments to the
// selected cards.
function updateZoom() {
  const line = $cmap.querySelector('.cmap-line');
  if (!line) return ($zoom.innerHTML = '');
  const segEls = [...line.querySelectorAll('.cmap-seg')];
  const cards = [...$stackScroll.querySelectorAll('.blk-row .blk')];
  const view = $stackScroll.getBoundingClientRect();
  const lineTop = line.getBoundingClientRect().top;

  const parts = [];
  cards.forEach((card, i) => {
    const seg = segEls[i]?.getBoundingClientRect();
    const r = card.getBoundingClientRect();
    if (seg) parts.push({ top: r.top, bottom: r.bottom, barTop: seg.top - lineTop, barHeight: seg.height });
  });
  const box = line.querySelector('.cmap-view');
  const v = viewportBox(parts, view.top, view.bottom, 6);
  box.hidden = !v;
  if (v) {
    box.style.top = `${v.top - 2}px`;
    box.style.height = `${v.height + 4}px`;
  }

  const curSegs = segEls.filter((s) => s.classList.contains('cur'));
  const curCards = [...$stackScroll.querySelectorAll('.blk-row.cur .blk')];
  if (!curSegs.length || !curCards.length) return ($zoom.innerHTML = '');
  const base = $zoom.getBoundingClientRect();
  const s1 = curSegs[0].getBoundingClientRect();
  const s2 = curSegs[curSegs.length - 1].getBoundingClientRect();
  const c1 = curCards[0].getBoundingClientRect();
  const c2 = curCards[curCards.length - 1].getBoundingClientRect();
  const clamp = (y) => Math.min(Math.max(y, view.top), view.bottom);
  const mx = s1.right - base.left + 3;
  const cx = c1.left - base.left - 1;
  const mTop = s1.top - base.top;
  const mBot = s2.bottom - base.top;
  const cTop = clamp(c1.top) - base.top;
  const cBot = clamp(c2.bottom) - base.top;
  $zoom.innerHTML = `<polygon class="fan" points="${mx},${mTop} ${cx},${cTop} ${cx},${cBot} ${mx},${mBot}"/>
    <line x1="${mx}" y1="${mTop}" x2="${cx}" y2="${cTop}"/><line x1="${mx}" y1="${mBot}" x2="${cx}" y2="${cBot}"/>`;
}

// Scrolling and resizing fire often, so redraw at most once a frame.
let zoomFrame = 0;
function scheduleZoom() {
  if (zoomFrame) return;
  zoomFrame = requestAnimationFrame(() => {
    zoomFrame = 0;
    updateZoom();
  });
}
$stackScroll.addEventListener('scroll', scheduleZoom, { passive: true });
let resizeFrame = 0;
window.addEventListener('resize', () => {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    renderMap();
  });
});

// Many segments are 1px tall, so the hover card and clicks go to the
// segment nearest the pointer, within 12px.
function nearestSegment(y) {
  let best = null;
  let bestDist = Infinity;
  for (const seg of $cmap.querySelectorAll('.cmap-seg')) {
    const r = seg.getBoundingClientRect();
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < bestDist) [best, bestDist] = [seg, d];
  }
  return bestDist <= 12 ? best : null;
}

function setHover(seg) {
  $cmap.querySelectorAll('.cmap-seg.hover').forEach((s) => s !== seg && s.classList.remove('hover'));
  seg?.classList.add('hover');
}

let tipBlock = null;
// Shows the hover card for a segment at the pointer's height `y`.
function showTip(seg, y) {
  setHover(seg);
  if (tipBlock !== seg.dataset.block) {
    tipBlock = seg.dataset.block;
    const kind = seg.classList[1];
    $tip.className = `cmap-tip ${kind}`;
    const hint = seg.dataset.hint;
    $tip.innerHTML = `<span class="role">${esc(seg.dataset.role)}</span>${hint ? `<span class="sub">${esc(hint)}</span>` : ''}`;
    $tip.hidden = false;
  }
  const body = $tip.parentElement.getBoundingClientRect();
  const top = y - body.top - $tip.offsetHeight / 2;
  $tip.style.top = `${Math.min(Math.max(top, 4), body.height - $tip.offsetHeight - 4)}px`;
}

function hideTip() {
  tipBlock = null;
  $tip.hidden = true;
  setHover(null);
}

$cmap.addEventListener('mousemove', (e) => {
  const seg = nearestSegment(e.clientY);
  if (seg) showTip(seg, e.clientY);
  else hideTip();
});
$cmap.addEventListener('mouseleave', hideTip);
// Clicking the minimap selects the nearest block's exchange and scrolls the
// stack to that block.
$cmap.addEventListener('click', (e) => {
  const seg = nearestSegment(e.clientY);
  const block = seg && $stackScroll.querySelector(`.blk-row[data-block="${seg.dataset.block}"]`);
  if (!block) return;
  select(block.dataset.key, { scroll: false });
  $stackScroll.querySelector(`.blk-row[data-block="${seg.dataset.block}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
});
// Hovering a card widens its segment.
$stackScroll.addEventListener('mouseover', (e) => {
  const row = e.target.closest('.blk-row');
  setHover(row ? $cmap.querySelector(`.cmap-seg[data-block="${row.dataset.block}"]`) : null);
});
$stackScroll.addEventListener('mouseleave', () => setHover(null));

// Scrolls the stack so the selected exchange's group of blocks is in view.
function scrollToSelected({ smooth = true } = {}) {
  const item = byKey.get(state.selected);
  const range = stacks.get(currentConv())?.ranges.get(item);
  const index = range ? (range.first >= 0 ? range.first : range.replyIndex) : -1;
  if (index < 0) return;
  $stackScroll.querySelector(`[data-block="${index}"]`)?.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
}

function renderDetailPane({ scrollTop = true } = {}) {
  const item = byKey.get(state.selected);
  if (item && !tabsFor(item).some(([k]) => k === state.tab)) state.tab = tabsFor(item)[0][0];
  const top = $detail.scrollTop;
  $detail.innerHTML = renderDetail(item, state);
  $detail.scrollTop = scrollTop ? 0 : top;
  syncHash();
  updateViewport();
}

// Moves the minimap's viewport box to cover the segments that are visible in
// the detail pane. The segment elements on the page are matched to the
// minimap's segments by id; any segment that isn't on the page (the Summary
// tab leaves some out) just doesn't count.
function updateViewport() {
  const bar = $detail.querySelector('.mm-bar');
  if (!bar) return;
  let box = bar.querySelector('.mm-viewport');
  if (!box) {
    box = document.createElement('div');
    box.className = 'mm-viewport';
    bar.appendChild(box);
  }
  const barTop = bar.getBoundingClientRect().top;
  const pane = $detail.getBoundingClientRect();
  const segs = [];
  for (const mm of bar.querySelectorAll('.mm-seg')) {
    const el = $detail.querySelector(`[data-seg="${CSS.escape(mm.dataset.target)}"]`);
    if (!el) continue;
    const m = mm.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    segs.push({ top: r.top, bottom: r.bottom, barTop: m.top - barTop, barHeight: m.height });
  }
  const v = viewportBox(segs, pane.top, pane.bottom);
  box.hidden = !v;
  if (v) {
    box.style.top = `${v.top}px`;
    box.style.height = `${v.height}px`;
  }
}

// Scrolling and resizing fire often, so update at most once a frame.
let viewportFrame = 0;
function scheduleViewport() {
  if (viewportFrame) return;
  viewportFrame = requestAnimationFrame(() => {
    viewportFrame = 0;
    updateViewport();
  });
}
$detail.addEventListener('scroll', scheduleViewport, { passive: true });
window.addEventListener('resize', scheduleViewport);
// Opening or closing a tool (a <details>) changes the page's height. Toggle
// events don't bubble, so listen in the capture phase.
$detail.addEventListener('toggle', scheduleViewport, true);

function renderSource() {
  $source.innerHTML = state.proxyPort
    ? `<span class="dot"></span>Recording on <code>localhost:${esc(state.proxyPort)}</code>`
    : `<span class="dot"></span>Recording`;
  if (state.dir) $source.title = `Sessions are saved in ${state.dir}`;
}

function renderSessionColumn() {
  $sessions.innerHTML = renderSessions(state.sessions, state);
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

function toast(html) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = html;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 5000);
}

// The hash holds the selected exchange's key and the tab, for example
// #2026-12-08T18-56-21.104Z_msg_011Cho/request.
function syncHash() {
  if (state.selected != null) history.replaceState(null, '', `${location.pathname}${location.search}#${state.selected}/${state.tab}`);
}

// Selects an exchange and switches the stack to its conversation. Unless
// `scroll` is false, for example when the click came from the stack itself,
// the stack scrolls to the exchange's blocks.
function select(key, { scroll = true } = {}) {
  const item = byKey.get(key);
  if (!item) return;
  state.selected = key;
  state.showOld = false;
  const switched = item.cls.kind === 'main' && item.conv.name !== state.conv;
  if (item.cls.kind === 'main') state.conv = item.conv.name;
  if (switched) $stackScroll.scrollTop = 0;
  renderStackColumn();
  if (scroll) scrollToSelected({ smooth: !switched });
  renderDetailPane();
}

// Scrolls the detail pane to the tool, system block or message with this
// data-seg id, with a brief highlight. If it isn't on the page, the Summary
// tab left it out. For an earlier message, that tab turns on "Show" for earlier
// messages. For a tool or system block, it switches to the Request tab, which
// shows everything. Either re-render keeps the scroll position, and the scroll
// that follows brings the segment into view.
function scrollToSegment(id) {
  const find = () => $detail.querySelector(`[data-seg="${CSS.escape(id)}"]`);
  let el = find();
  if (!el && state.tab === 'summary' && id.startsWith('seg-msg-') && !state.showOld) {
    state.showOld = true;
    renderDetailPane({ scrollTop: false });
    el = find();
  }
  if (!el && state.tab !== 'request') {
    state.tab = 'request';
    renderDetailPane({ scrollTop: false });
    el = find();
  }
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.remove('seg-flash');
  void el.offsetWidth; // Restart the animation.
  el.classList.add('seg-flash');
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

document.addEventListener('click', (e) => {
  const t = e.target;
  const block = t.closest('.blk-row[data-key]');
  if (block) return select(block.dataset.key, { scroll: false });
  const go = t.closest('[data-go]');
  if (go) return select(go.dataset.go);
  const convTab = t.closest('[data-conv]');
  if (convTab) {
    // Keep the selection if it's in that conversation, else select the
    // conversation's latest request.
    const conv = convs.find((c) => c.name === convTab.dataset.conv);
    const item = byKey.get(state.selected);
    if (conv) return select(item?.conv === conv ? item.ex.key : stacks.get(conv).chain.at(-1).ex.key);
  }
  const target = t.closest('[data-target]');
  if (target) return scrollToSegment(target.dataset.target);
  const tab = t.closest('[data-tab]') ?? t.closest('[data-tab-go]');
  if (tab) {
    state.tab = tab.dataset.tab ?? tab.dataset.tabGo;
    return renderDetailPane();
  }
  if (t.id === 'toggle-old') {
    state.showOld = !state.showOld;
    return renderDetailPane({ scrollTop: false });
  }
  if (t.id === 'toggle-system') {
    state.systemExpanded = !state.systemExpanded;
    savePrefs();
    return renderDetailPane({ scrollTop: false });
  }
  if (t.closest('#refresh-btn')) return refresh();
  const sessionRow = t.closest('[data-session]');
  if (sessionRow && sessionRow.dataset.session !== state.session) {
    state.session = sessionRow.dataset.session;
    state.selected = null;
    state.showOld = false;
    renderSessionColumn();
    return loadSession(state.session);
  }
});

// Up and down arrows move along the conversation's chain of requests.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  if (e.target.closest?.('input, textarea, select, dialog')) return;
  const stack = stacks.get(currentConv());
  const range = stack?.ranges.get(byKey.get(state.selected));
  if (!range) return;
  const next = stack.chain[range.index + (e.key === 'ArrowDown' ? 1 : -1)];
  if (next) {
    e.preventDefault();
    select(next.ex.key);
  }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

// The hash is #<key>/<tab>. A key never contains a slash.
const hash = location.hash.slice(1);
const slash = hash.indexOf('/');
const hashKey = slash < 0 ? hash : hash.slice(0, slash);
const hashTab = slash < 0 ? '' : hash.slice(slash + 1);
if (hashKey) state.selected = hashKey;
if (hashTab) state.tab = hashTab;
const startSession = new URLSearchParams(location.search).get('session');

try {
  await loadSessions();
  if (startSession && !state.sessions.some((s) => s.id === startSession)) {
    toast(`Session ${esc(startSession)} wasn’t found. Showing the newest session.`);
  }
  state.session = state.sessions.some((s) => s.id === startSession) ? startSession : (state.sessions[0]?.id ?? null);
  renderSessionColumn();
  if (state.session) await loadSession(state.session);
  else render();
} catch (err) {
  showError(`Couldn’t load the sessions: ${err.message}`);
}
