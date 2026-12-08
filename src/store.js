// In-memory store for captured exchanges.
//
// Exchanges are kept oldest first, in the same shape as
// test/fixtures/sample-data.js. Nothing is persisted: a restart starts empty.

// Caps memory use in a long session. Older exchanges are dropped first.
export const MAX_EXCHANGES = 1000;

export function createStore({ maxExchanges = MAX_EXCHANGES } = {}) {
  const startedAt = new Date().toISOString();
  const exchanges = [];
  let nextId = 1;

  return {
    startedAt,

    // Records a new request and returns its exchange record.
    add({ method, path }) {
      const exchange = {
        id: nextId++,
        method,
        path,
        timestamp: new Date().toISOString(),
        status: null,
        durationMs: null,
        requestBody: null,
        responseBody: null,
        state: 'pending',
        error: null,
        requestId: null,
      };
      exchanges.push(exchange);
      if (exchanges.length > maxExchanges) {
        exchanges.splice(0, exchanges.length - maxExchanges);
      }
      return exchange;
    },

    // Merges fields into an exchange. Does nothing if the exchange has
    // already been dropped by the size limit.
    update(id, fields) {
      const exchange = exchanges.find((ex) => ex.id === id);
      if (exchange) Object.assign(exchange, fields);
      return exchange;
    },

    list() {
      return exchanges.slice();
    },

    // The shape served by GET /api/capture, matching window.SAMPLE_CAPTURE.
    snapshot() {
      return { startedAt, exchanges: exchanges.slice() };
    },
  };
}
