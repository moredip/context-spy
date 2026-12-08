// The session-xray web UI: loads a capture, analyzes it, and wires the
// rendered views to the page.

import { analyze } from './analysis.js';
import { viewportBox } from './tokens.js';
import { esc, renderDetail, renderList, tabsFor } from './views.js';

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
    setUrlCapture(null);
    setCapture(capture, { kind: 'live' });
  } catch (err) {
    showError(`Couldn’t load the capture: ${err.message}`);
  }
}

// Loads a capture saved in the capture directory. Its name goes in the
// URL, so refreshing the page shows it again.
// At startup, the selection comes from the URL, and a capture that can't be
// loaded falls back to the live capture.
async function loadSaved(name, { atStartup = false } = {}) {
  try {
    const capture = await fetchJson(`/api/captures/${encodeURIComponent(name)}`);
    if (!atStartup) state.selected = null;
    setUrlCapture(name);
    setCapture(capture, { kind: 'saved', name });
  } catch (err) {
    toast(`Couldn’t load ${esc(name)}: ${esc(err.message)}`);
    if (atStartup) loadLive();
  }
}

// Loads a capture file that you pick, which can be anywhere on disk.
async function loadFile(file) {
  let capture;
  try {
    capture = JSON.parse(await file.text());
  } catch {
    capture = null;
  }
  if (!Array.isArray(capture?.exchanges)) {
    return toast(`${esc(file.name)} isn’t a session-xray capture.`);
  }
  state.selected = null;
  setUrlCapture(null);
  setCapture(capture, { kind: 'saved', name: file.name });
}

async function save() {
  try {
    const saved = await fetchJson('/api/captures', { method: 'POST' });
    toast(`Saved ${saved.exchangeCount} exchange${saved.exchangeCount === 1 ? '' : 's'} to <code>${esc(saved.path)}</code>`);
  } catch (err) {
    toast(`Couldn’t save: ${esc(err.message)}`);
  }
}

function setUrlCapture(name) {
  const url = new URL(location.href);
  if (name) url.searchParams.set('capture', name);
  else url.searchParams.delete('capture');
  history.replaceState(null, '', url);
}

function setCapture(capture, source) {
  state.source = source;
  // Exchanges need unique ids for selection and links.
  const ids = new Set();
  const exchanges = capture.exchanges.map((ex, i) => {
    const id = Number.isInteger(ex?.id) && !ids.has(ex.id) ? ex.id : -(i + 1);
    ids.add(id);
    return { ...ex, id };
  });
  items = analyze({ ...capture, exchanges });
  byId = new Map(items.map((it) => [it.ex.id, it]));
  if (!byId.has(state.selected)) state.selected = defaultSelection();
  render();
}

function defaultSelection() {
  const visible = items.filter((it) => !(state.hideSide && it.cls.kind !== 'main'));
  return (visible.filter((it) => it.cls.kind === 'main').pop() ?? visible.pop() ?? items[items.length - 1])?.ex.id ?? null;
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
  const item = byId.get(state.selected);
  if (item && !tabsFor(item).some(([k]) => k === state.tab)) state.tab = tabsFor(item)[0][0];
  const top = $detail.scrollTop;
  $detail.innerHTML = renderDetail(item, state);
  $detail.scrollTop = scrollTop ? 0 : top;
  syncHash();
  updateViewport();
}

// Moves the minimap's viewport box to cover the segments that are visible in
// the detail pane. The segment elements on the page are matched to the
// minimap's segments by id; any segment that isn't on the page (the What's new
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
  const live = state.source.kind === 'live';
  if (live) {
    $source.className = 'source';
    $source.innerHTML = state.proxyPort
      ? `<span class="dot"></span>Capturing on <code>localhost:${state.proxyPort}</code>`
      : `<span class="dot"></span>Live capture`;
  } else {
    $source.className = 'source saved';
    $source.innerHTML = `<span class="dot"></span>Viewing <code>${esc(state.source.name)}</code> · <a id="back-live">Back to live</a>`;
  }
  document.getElementById('refresh-btn').hidden = !live;
  document.getElementById('save-btn').hidden = !live;
}

// ---------------------------------------------------------------------------
// Load dialog and toasts
// ---------------------------------------------------------------------------

const $modal = document.getElementById('modal-root');

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function openLoad() {
  $modal.innerHTML = `<div class="modal-backdrop" id="backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="load-title">
      <h3 id="load-title">Load a capture</h3>
      <p class="sub" id="load-sub">Loading saved captures…</p>
      <div id="load-list"></div>
      <div class="modal-actions">
        <button class="btn" id="choose-file">Choose file…</button>
        <button class="btn" id="cancel-load">Cancel</button>
      </div>
    </div></div>`;
  let result;
  try {
    result = await fetchJson('/api/captures');
  } catch (err) {
    document.getElementById('load-sub').textContent = `Couldn’t list saved captures: ${err.message}`;
    return;
  }
  if (!document.getElementById('load-list')) return; // Closed meanwhile.
  document.getElementById('load-sub').innerHTML = `Saved captures in <code>${esc(result.dir)}</code>`;
  document.getElementById('load-list').innerHTML = result.captures.length
    ? `<ul class="captures">${result.captures
        .map(
          (c) => `<li><button data-capture="${esc(c.name)}"><span class="fname">${esc(c.name)}</span><span class="info">${formatSize(c.size)} · ${esc(new Date(c.modified).toLocaleString())}</span></button></li>`,
        )
        .join('')}</ul>`
    : `<p class="sub">No saved captures yet. Use <b>Save capture</b> to save the live capture.</p>`;
}

const closeModal = () => ($modal.innerHTML = '');

function toast(html) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = html;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 5000);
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

// Scrolls the detail pane to the tool, system block or message with this
// data-seg id, with a brief highlight. If it isn't on the page, the What's new
// tab left it out. For an earlier message, that tab turns on "Show" for earlier
// messages. For a tool or system block, it switches to the Request tab, which
// shows everything. Either re-render keeps the scroll position, and the scroll
// that follows brings the segment into view.
function scrollToSegment(id) {
  const find = () => $detail.querySelector(`[data-seg="${CSS.escape(id)}"]`);
  let el = find();
  if (!el && state.tab === 'new' && id.startsWith('seg-msg-') && !state.showOld) {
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
  if (row) return select(Number(row.dataset.id));
  const go = t.closest('[data-go]');
  if (go) {
    select(Number(go.dataset.go));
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
  if (t.closest('#refresh-btn')) return state.source.kind === 'live' ? loadLive() : undefined;
  if (t.closest('#save-btn')) return save();
  if (t.closest('#load-btn')) return openLoad();
  if (t.id === 'cancel-load' || t.id === 'backdrop') return closeModal();
  if (t.closest('#choose-file')) return document.getElementById('file-input').click();
  const saved = t.closest('[data-capture]');
  if (saved) {
    closeModal();
    return loadSaved(saved.dataset.capture);
  }
  if (t.id === 'back-live') {
    state.selected = null;
    return loadLive();
  }
});

document.getElementById('file-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) {
    closeModal();
    loadFile(file);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $modal.innerHTML) closeModal();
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
  if ($modal.innerHTML) return;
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
const startCapture = new URLSearchParams(location.search).get('capture');
if (startCapture) loadSaved(startCapture, { atStartup: true });
else loadLive();
