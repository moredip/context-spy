// The session-xray web UI: lists the recorded sessions, loads and analyzes
// the selected one, and wires the rendered views to the page.

import { analyze } from './analysis.js';
import { viewportBox } from './tokens.js';
import { esc, renderDetail, renderList, renderSessions, tabsFor } from './views.js';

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
  hideSide: !!savedPrefs.hideSide,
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

const $sessions = document.getElementById('sessions');
const $list = document.getElementById('list');
const $detail = document.getElementById('detail');
const $source = document.getElementById('source');

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ hideSide: state.hideSide, systemExpanded: state.systemExpanded }));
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
  state.skipped = data.skipped ?? 0;
  if (!byKey.has(state.selected)) state.selected = defaultSelection();
  setUrlSession(id);
  render();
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
  const visible = items.filter((it) => !(state.hideSide && it.cls.kind !== 'main'));
  return (visible.filter((it) => it.cls.kind === 'main').pop() ?? visible.pop() ?? items[items.length - 1])?.ex.key ?? null;
}

function showError(message) {
  $detail.innerHTML = `<div class="detail-inner"><div class="callout warn">${esc(message)}</div></div>`;
}


// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render({ scrollTop = true } = {}) {
  renderSource();
  $list.innerHTML = renderList(items, state);
  renderDetailPane({ scrollTop });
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

function select(key) {
  if (!byKey.has(key)) return;
  state.selected = key;
  state.showOld = false;
  $list.querySelectorAll('.row.selected').forEach((r) => r.classList.remove('selected'));
  $list.querySelector(`.row[data-id="${CSS.escape(key)}"]`)?.classList.add('selected');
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
  const row = t.closest('.row');
  if (row) return select(row.dataset.id);
  const go = t.closest('[data-go]');
  if (go) {
    select(go.dataset.go);
    return $list.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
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

document.addEventListener('change', (e) => {
  if (e.target.id === 'hide-side') {
    state.hideSide = e.target.checked;
    savePrefs();
    if (state.hideSide && byKey.get(state.selected)?.cls.kind !== 'main') state.selected = defaultSelection();
    render();
  }
});

// Up and down arrows move through the list.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  if (e.target.closest?.('input, textarea, select, dialog')) return;
  const keys = [...$list.querySelectorAll('.row')].map((r) => r.dataset.id);
  const i = keys.indexOf(state.selected);
  const j = e.key === 'ArrowDown' ? i + 1 : i - 1;
  if (j >= 0 && j < keys.length) {
    e.preventDefault();
    select(keys[j]);
    $list.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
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
