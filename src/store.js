// In-memory store for captured exchanges.
//
// Exchanges are kept oldest first, in the same shape as
// test/fixtures/sample-data.js. The store only holds them in memory. When an
// exchange finishes, the store hands it to `onFinish`, which server.js uses to
// record it to disk.

// Caps memory use in a long session. Older exchanges are dropped first.
export const MAX_EXCHANGES = 1000;

export function createStore({ maxExchanges = MAX_EXCHANGES, onFinish } = {}) {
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
    // already been dropped by the size limit. When the exchange stops being
    // pending, calls `onFinish` with it, once. A failing callback is ignored,
    // so it can't break the proxy.
    update(id, fields) {
      const exchange = exchanges.find((ex) => ex.id === id);
      if (!exchange) return exchange;
      const wasPending = exchange.state === 'pending';
      Object.assign(exchange, fields);
      if (wasPending && exchange.state !== 'pending' && onFinish) {
        try {
          onFinish(exchange);
        } catch {
          // Ignored on purpose.
        }
      }
      return exchange;
    },

    // Copies of the exchanges that haven't finished, oldest first.
    pending() {
      return exchanges.filter((ex) => ex.state === 'pending').map((ex) => ({ ...ex }));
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
