// Token counts for the context: exact usage from a response, and estimates
// for the parts of a request, which the API doesn't break down.
//
// This module has no DOM code, so it runs both in the browser and in the
// Node tests.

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
