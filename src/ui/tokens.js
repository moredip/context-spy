// Token counts for the context: exact usage from a response, and estimates
// for the parts of a request, which the API doesn't break down.
//
// This module has no DOM code, so it runs both in the browser and in the
// Node tests.

import { blocksOf, msgKind } from './analysis.js';

const CHARS_PER_TOKEN_PROSE = 4;
const CHARS_PER_TOKEN_JSON = 3;
const TOKENS_PER_IMAGE = 1500;

// Estimates the tokens in a string (about 4 characters each) or a JSON value
// such as a tool schema or a tool input (about 3 characters each, because
// JSON tokenizes more densely). Returns a whole number, 0 or more.
export function estimateTokens(value) {
  if (value == null || value === '') return 0;
  if (typeof value === 'string') return Math.ceil(value.length / CHARS_PER_TOKEN_PROSE);
  const json = JSON.stringify(value);
  return json === undefined ? 0 : Math.ceil(json.length / CHARS_PER_TOKEN_JSON);
}

// Estimates the tokens in one content block of a message. Message content
// can also be a plain string, which counts as prose.
export function estimateBlockTokens(block) {
  if (block == null) return 0;
  if (typeof block === 'string') return estimateTokens(block);
  switch (block.type) {
    case 'text':
      return estimateTokens(block.text);
    case 'tool_use':
      return estimateTokens(block.input);
    case 'tool_result':
      return Array.isArray(block.content)
        ? block.content.reduce((sum, b) => sum + estimateBlockTokens(b), 0)
        : estimateTokens(block.content);
    case 'image':
      return TOKENS_PER_IMAGE;
    case 'thinking':
      // History keeps only an encrypted signature, so its length is a rough
      // guide at best.
      return estimateTokens(block.thinking) + Math.ceil((block.signature?.length ?? 0) / CHARS_PER_TOKEN_PROSE);
    default:
      return estimateTokens(block);
  }
}

// The exact token usage the response reported, or null when it has none
// (errors, pending requests).
export function usageOf(item) {
  const usage = item?.response?.message?.usage;
  if (!usage) return null;
  const uncached = usage.input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  return {
    input: uncached + cacheWrite + cacheRead,
    cacheRead,
    cacheWrite,
    uncached,
    output: usage.output_tokens ?? 0,
    thinking: usage.output_tokens_details?.thinking_tokens ?? null,
  };
}

// Formats a count for display: 840, 4.2k, 57k, 1.2M.
export function formatTokens(n) {
  const short = (value, suffix) => `${value.toFixed(1).replace(/\.0$/, '')}${suffix}`;
  if (n < 1000) return String(Math.round(n));
  if (n < 10_000) return short(Math.round(n / 100) / 10, 'k');
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return short(Math.round(n / 100_000) / 10, 'M');
}

const MSG_KIND_LABEL = { u: 'your prompt', a: 'assistant', t: 'tool result', s: 'system message' };

// Rounds `values` to whole numbers that add up to exactly `target`, by giving
// the leftover units to the values with the largest fractional parts.
function roundToTotal(values, target) {
  const floors = values.map(Math.floor);
  let left = target - floors.reduce((a, b) => a + b, 0);
  const order = values.map((v, i) => [v - floors[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i]++;
    left--;
  }
  return floors;
}

// Breaks a request's context into segments in model order: tool definitions,
// then system blocks, then messages. Returns null when the item has no
// readable Messages API request.
//
// Returns { segments, total, exact, scale, cacheBoundary }:
// - segments: [{ id, kind, label, tokens, isNew }]. `kind` is 'tool',
//   'system' or 'msg'. Message segments also have `role` and `msgKind`
//   (u, a, t or s: the same codes the message strip uses). Tool and system
//   segments are never `isNew`: analyze() doesn't track whether they changed.
// - exact: the exact input total from the response's usage, or null.
// - scale: exact / estimated total when exact is known, else null. When it
//   is known, the segment tokens are the estimates multiplied by it, as whole
//   numbers that add up to exactly `exact`. The UI decides whether a scale
//   far from 1 (outside 0.5 to 2) deserves a note.
// - total: `exact` when known, else the sum of the raw estimates.
// - cacheBoundary: how many tokens from the top the cache read covered, or
//   null when nothing was read from the cache. It's on the same scale as the
//   segments. analyze() adds `cacheEnd`, the segment the read ends after.
export function contextBreakdown(item) {
  const request = item?.request;
  if (!request || !Array.isArray(request.messages)) return null;
  const newFrom = item.newFrom ?? 0;

  const segments = [];
  (Array.isArray(request.tools) ? request.tools : []).forEach((tool, i) => {
    segments.push({
      id: `seg-tool-${i}`,
      kind: 'tool',
      label: tool?.name ?? `tool ${i + 1}`,
      tokens: estimateTokens(tool),
      isNew: false,
    });
  });
  blocksOf(request.system).forEach((block, i) => {
    segments.push({
      id: `seg-system-${i}`,
      kind: 'system',
      label: `system[${i}]`,
      tokens: estimateBlockTokens(block),
      isNew: false,
    });
  });
  request.messages.forEach((msg, i) => {
    const k = msgKind(msg);
    segments.push({
      id: `seg-msg-${i}`,
      kind: 'msg',
      label: `[${i}] ${MSG_KIND_LABEL[k]}`,
      role: msg.role,
      msgKind: k,
      tokens: blocksOf(msg.content).reduce((sum, b) => sum + estimateBlockTokens(b), 0),
      isNew: i >= newFrom,
    });
  });

  const estimate = segments.reduce((sum, s) => sum + s.tokens, 0);
  const usage = usageOf(item);
  const exact = usage ? usage.input : null;
  let scale = null;
  let total = estimate;
  if (exact !== null) {
    total = exact;
    if (estimate > 0) {
      scale = exact / estimate;
      const scaled = roundToTotal(segments.map((s) => s.tokens * scale), exact);
      segments.forEach((s, i) => (s.tokens = scaled[i]));
    }
  }
  const cacheBoundary = usage && usage.cacheRead > 0 ? usage.cacheRead : null;
  return { segments, total, exact, scale, cacheBoundary };
}

// The ids of the segments that carry a cache_control breakpoint, in the
// order the model reads them: tools, then system blocks, then messages.
export function breakpointIds(request) {
  if (!request) return [];
  const marked = (block) => block != null && typeof block === 'object' && block.cache_control != null;
  const ids = [];
  (Array.isArray(request.tools) ? request.tools : []).forEach((tool, i) => marked(tool) && ids.push(`seg-tool-${i}`));
  blocksOf(request.system).forEach((block, i) => marked(block) && ids.push(`seg-system-${i}`));
  (Array.isArray(request.messages) ? request.messages : []).forEach(
    (msg, i) => blocksOf(msg?.content).some(marked) && ids.push(`seg-msg-${i}`),
  );
  return ids;
}

// How many tokens come before the end of each segment, by segment id.
export function segmentEnds(segments) {
  let at = 0;
  return new Map(segments.map((s) => [s.id, (at += s.tokens)]));
}

// The minimap's viewport box: the part of the bar that matches what's visible
// in the detail pane. Each entry in `segs` describes one segment that's on the
// page: `{ barTop, barHeight }` is its place in the bar, and `{ top, bottom }`
// is its content's place on screen. For each segment, the visible fraction of
// its content maps to the same fraction of its place in the bar. The box runs
// from the top of the first visible fraction to the bottom of the last, and is
// at least `minHeight` tall. Returns `{ top, height }`, or null if no content
// is visible.
export function viewportBox(segs, visibleTop, visibleBottom, minHeight = 4) {
  let start = Infinity;
  let end = -Infinity;
  for (const s of segs) {
    const h = s.bottom - s.top;
    const from = Math.max(s.top, visibleTop);
    const to = Math.min(s.bottom, visibleBottom);
    if (h <= 0 || to <= from) continue;
    start = Math.min(start, s.barTop + ((from - s.top) / h) * s.barHeight);
    end = Math.max(end, s.barTop + ((to - s.top) / h) * s.barHeight);
  }
  if (start === Infinity) return null;
  if (end - start >= minHeight) return { top: start, height: end - start };
  const mid = (start + end) / 2;
  return { top: mid - minHeight / 2, height: minHeight };
}

// The interval between scale ticks on the minimap: the smallest round step
// (1, 2 or 5 times a power of ten, from 1k up) that gives at most `maxTicks`
// ticks between the top and `total`. 57k gives 10k, and 180k gives 50k.
export function tickStep(total, maxTicks = 5) {
  for (let magnitude = 1000; ; magnitude *= 10) {
    for (const m of [1, 2, 5]) {
      const step = m * magnitude;
      if (Math.floor(total / step) <= maxTicks) return step;
    }
  }
}
