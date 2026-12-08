// The proxy server: forwards every request to the upstream unchanged and
// records a copy of each exchange in the store.
//
// Bodies stream straight through. Each chunk is forwarded as soon as it
// arrives, and a copy is kept for the capture, so streamed (SSE) responses
// reach Claude Code exactly as fast as they would without the proxy.

import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';

// Headers that describe a single connection, not the message. They must not
// be forwarded by a proxy (RFC 9110, section 7.6.1).
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export function createProxyServer({ store, upstream }) {
  const target = new URL(upstream);
  const transport = target.protocol === 'https:' ? https : http;
  const basePath = target.pathname.replace(/\/$/, '');

  return http.createServer((req, res) => {
    const startedAt = Date.now();
    const { id } = store.add({ method: req.method, path: req.url });
    const requestChunks = [];
    const responseChunks = [];
    let responseEncoding;
    let requestCaptured = false;
    let finished = false;

    const captureRequest = () => {
      if (requestCaptured) return;
      requestCaptured = true;
      store.update(id, {
        requestBody: decode(requestChunks, req.headers['content-encoding']),
      });
    };

    const finish = (state, error = null) => {
      if (finished) return;
      finished = true;
      captureRequest();
      store.update(id, {
        state,
        error,
        durationMs: Date.now() - startedAt,
        responseBody: decode(responseChunks, responseEncoding),
      });
    };

    const headers = forwardableHeaders(req.headers);
    headers.host = target.host;

    const upstreamReq = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: basePath + req.url,
      headers,
    });

    req.on('data', (chunk) => requestChunks.push(chunk));
    // Capture the request as soon as it's complete, so a pending exchange
    // already shows what was sent.
    req.on('end', captureRequest);
    // A client socket error also closes `res`, which records the abort.
    req.on('error', () => {});
    req.pipe(upstreamReq);

    upstreamReq.on('response', (upstreamRes) => {
      responseEncoding = upstreamRes.headers['content-encoding'];
      store.update(id, {
        status: upstreamRes.statusCode,
        requestId: upstreamRes.headers['request-id'] ?? null,
      });

      res.writeHead(
        upstreamRes.statusCode,
        upstreamRes.statusMessage,
        forwardableHeaders(upstreamRes.headers),
      );
      // Send the headers now, so a streamed response starts immediately.
      res.flushHeaders();

      upstreamRes.on('data', (chunk) => responseChunks.push(chunk));
      upstreamRes.on('end', () => finish('complete'));
      upstreamRes.on('error', (err) => {
        // The upstream connection dropped mid-body, or the client aborted
        // and the upstream request was destroyed. In the second case the
        // exchange is already finished as aborted.
        finish('error', `Upstream response failed: ${err.message}`);
        res.destroy();
      });
      upstreamRes.pipe(res);
    });

    upstreamReq.on('error', (err) => {
      if (finished) return;
      const message = `Could not reach ${target.origin}: ${err.message}`;
      if (res.headersSent) {
        res.destroy();
      } else {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'session_xray_proxy_error', message },
          }),
        );
      }
      finish('error', message);
    });

    res.on('close', () => {
      // `close` without a finished write means the client went away, for
      // example because you pressed Esc in Claude Code.
      if (finished || res.writableFinished) return;
      finish('aborted');
      upstreamReq.destroy();
    });
  });
}

function forwardableHeaders(incoming) {
  // Also drop any header that the Connection header names.
  const named = String(incoming.connection ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const headers = {};
  for (const [name, value] of Object.entries(incoming)) {
    const key = name.toLowerCase();
    if (HOP_BY_HOP.has(key) || key.startsWith('proxy-') || named.includes(key)) {
      continue;
    }
    headers[name] = value;
  }
  return headers;
}

// Decodes a captured body to text. Only the captured copy is decoded: the
// bytes forwarded to the client are never touched. Decoding uses flush modes
// that tolerate a truncated stream, so an aborted response still shows the
// part that arrived.
export function decode(chunks, contentEncoding) {
  const buffer = Buffer.concat(chunks);
  const encodings = String(contentEncoding ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e !== 'identity');

  let data = buffer;
  // Encodings are listed in the order they were applied, so undo them in
  // reverse.
  for (const encoding of encodings.reverse()) {
    const decoder = DECODERS[encoding];
    if (!decoder) {
      return `[session-xray: can't decode content-encoding "${encoding}" (${buffer.length} bytes)]`;
    }
    try {
      data = decoder(data);
    } catch (err) {
      return `[session-xray: couldn't decode ${encoding} body (${buffer.length} bytes): ${err.message}]`;
    }
  }
  return data.toString('utf8');
}

const DECODERS = {
  gzip: (b) => zlib.gunzipSync(b, { finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  'x-gzip': (b) => zlib.gunzipSync(b, { finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  deflate: (b) => {
    // "deflate" is meant to be zlib-wrapped, but some servers send raw
    // deflate data.
    try {
      return zlib.inflateSync(b, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    } catch {
      return zlib.inflateRawSync(b, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    }
  },
  br: (b) =>
    zlib.brotliDecompressSync(b, {
      finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH,
    }),
  // zstd support arrived in Node 22.15 and 23.8.
  ...(zlib.zstdDecompressSync && {
    zstd: (b) => zlib.zstdDecompressSync(b),
  }),
};
