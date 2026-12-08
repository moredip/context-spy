// The session-xray web UI: loads a capture, analyzes it, and wires the
// rendered views to the page.

import { analyze } from './analysis.js';
import { renderDetail, renderList, tabsFor } from './views.js';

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
  tab: 'new',
  hideSide: !!savedPrefs.hideSide,
  systemExpanded: !!savedPrefs.systemExpanded,
  showOld: false,
  // { kind: 'live' } or { kind: 'saved', name }.
  source: { kind: 'live' },
  proxyPort: null,
};

let items = [];
let byId = new Map();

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

async function loadLive() {
  try {
    const capture = await fetchJson('/api/capture');
    state.proxyPort = capture.live?.proxyPort ?? null;
    setCapture(capture, { kind: 'live' });
  } catch (err) {
    showError(`Couldn’t load the capture: ${err.message}`);
  }
}

function setCapture(capture, source) {
  state.source = source;
  items = analyze(capture);
  byId = new Map(items.map((it) => [it.ex.id, it]));
  if (!byId.has(state.selected)) state.selected = defaultSelection();
  render();
}

function defaultSelection() {
  const visible = items.filter((it) => !(state.hideSide && it.cls.kind !== 'main'));
  return (visible.filter((it) => it.cls.kind === 'main').pop() ?? visible.pop() ?? items[items.length - 1])?.ex.id ?? null;
}

function showError(message) {
  $detail.innerHTML = `<div class="detail-inner"><div class="callout warn">${escapeText(message)}</div></div>`;
}

const escapeText = (s) => {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render({ scrollTop = true } = {}) {
  renderSource();
  $list.innerHTML = renderList(items, state);
  renderDetailPane({ scrollTop });
}

function renderDetailPane({ scrollTop = true } = {}) {
  const item = byId.get(state.selected);
  if (item && !tabsFor(item).some(([k]) => k === state.tab)) state.tab = tabsFor(item)[0][0];
  const top = $detail.scrollTop;
  $detail.innerHTML = renderDetail(item, state);
  $detail.scrollTop = scrollTop ? 0 : top;
  syncHash();
}

function renderSource() {
  if (state.source.kind === 'live') {
    $source.className = 'source';
    $source.innerHTML = state.proxyPort
      ? `<span class="dot"></span>Capturing on <code>localhost:${state.proxyPort}</code>`
      : `<span class="dot"></span>Live capture`;
  }
}

// The hash holds the selected exchange and tab, for example #6/request.
function syncHash() {
  if (state.selected != null) history.replaceState(null, '', `${location.pathname}${location.search}#${state.selected}/${state.tab}`);
}

function select(id) {
  if (!byId.has(id)) return;
  state.selected = id;
  state.showOld = false;
  $list.querySelectorAll('.row.selected').forEach((r) => r.classList.remove('selected'));
  $list.querySelector(`.row[data-id="${id}"]`)?.classList.add('selected');
  renderDetailPane();
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

document.addEventListener('click', (e) => {
  const t = e.target;
  const row = t.closest('.row');
  if (row) return select(Number(row.dataset.id));
  const go = t.closest('[data-go]');
  if (go) {
    select(Number(go.dataset.go));
    return $list.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
  }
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
  if (t.closest('#refresh-btn')) return state.source.kind === 'live' ? loadLive() : undefined;
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'hide-side') {
    state.hideSide = e.target.checked;
    savePrefs();
    if (state.hideSide && byId.get(state.selected)?.cls.kind !== 'main') state.selected = defaultSelection();
    render();
  }
});

// Up and down arrows move through the list.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  if (e.target.closest?.('input, textarea, select, dialog')) return;
  if (document.querySelector('dialog[open]')) return;
  const ids = [...$list.querySelectorAll('.row')].map((r) => Number(r.dataset.id));
  const i = ids.indexOf(state.selected);
  const j = e.key === 'ArrowDown' ? i + 1 : i - 1;
  if (j >= 0 && j < ids.length) {
    e.preventDefault();
    select(ids[j]);
    $list.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
  }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

const [hashId, hashTab] = location.hash.slice(1).split('/');
if (hashId) state.selected = Number(hashId);
if (hashTab) state.tab = hashTab;
loadLive();
