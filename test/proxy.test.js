import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { createStore } from '../src/store.js';
import { createProxyServer } from '../src/proxy.js';
import { listen, close, request, readBody, waitFor } from './helpers.js';

let store;
let upstream;
let upstreamHandler;
let proxy;
let proxyPort;

beforeEach(async () => {
  upstream = http.createServer((req, res) => upstreamHandler(req, res));
  const upstreamPort = await listen(upstream);
  store = createStore();
  proxy = createProxyServer({ store, upstream: `http://127.0.0.1:${upstreamPort}` });
  proxyPort = await listen(proxy);
});

afterEach(async () => {
  await close(proxy);
  await close(upstream);
});

const finished = () => waitFor(() => store.list().find((ex) => ex.state !== 'pending'));

test('passes JSON through unchanged and captures it', async () => {
  let seen;
  upstreamHandler = async (req, res) => {
    seen = { method: req.method, url: req.url, body: (await readBody(req)).toString() };
    res.writeHead(201, { 'content-type': 'application/json', 'x-custom': 'yes' });
    res.end('{"ok":true}');
  };

  const requestBody = '{"model":"claude-opus-5-5","messages":[]}';
  const res = await request(proxyPort, {
    method: 'POST',
    path: '/v1/messages?beta=true',
    headers: { 'content-type': 'application/json' },
    body: requestBody,
  });

  assert.deepEqual(seen, { method: 'POST', url: '/v1/messages?beta=true', body: requestBody });
  assert.equal(res.status, 201);
  assert.equal(res.headers['x-custom'], 'yes');
  assert.equal(res.body.toString(), '{"ok":true}');

  const ex = await finished();
  assert.equal(ex.method, 'POST');
  assert.equal(ex.path, '/v1/messages?beta=true');
  assert.equal(ex.status, 201);
  assert.equal(ex.state, 'complete');
  assert.equal(ex.requestBody, requestBody);
  assert.equal(ex.responseBody, '{"ok":true}');
  assert.equal(typeof ex.durationMs, 'number');
});

test('records the upstream request-id header and still forwards it', async () => {
  upstreamHandler = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_011Abc' });
    res.end('{}');
  };

  const res = await request(proxyPort, { method: 'POST', path: '/v1/messages', body: '{}' });
  assert.equal(res.headers['request-id'], 'req_011Abc');
  assert.equal((await finished()).requestId, 'req_011Abc');
});

test('leaves requestId null when upstream sends no request-id header', async () => {
  upstreamHandler = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  };

  await request(proxyPort, { method: 'POST', path: '/v1/messages', body: '{}' });
  assert.equal((await finished()).requestId, null);
});

test('streams SSE without buffering', async () => {
  const events = [
    'event: message_start\ndata: {"n":1}\n\n',
    'event: content_block_delta\ndata: {"n":2}\n\n',
    'event: message_stop\ndata: {"n":3}\n\n',
  ];
  let firstEventReceived;
  const clientGotFirstEvent = new Promise((resolve) => (firstEventReceived = resolve));

  upstreamHandler = async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(events[0]);
    // The upstream sends the rest only after the client has seen the first
    // event. If the proxy buffered the response, this test would time out.
    await clientGotFirstEvent;
    res.write(events[1]);
    res.end(events[2]);
  };

  const received = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'POST', path: '/v1/messages', agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        if (text.includes('message_start')) firstEventReceived();
      });
      res.on('end', () => resolve(text));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end('{}');
  });

  assert.equal(received, events.join(''));
  const ex = await finished();
  assert.equal(ex.state, 'complete');
  assert.equal(ex.responseBody, events.join(''));
});

test('forwards auth headers but never stores them', async () => {
  let seenHeaders;
  upstreamHandler = (req, res) => {
    seenHeaders = req.headers;
    req.resume();
    res.end('{}');
  };

  await request(proxyPort, {
    method: 'POST',
    path: '/v1/messages',
    headers: { 'x-api-key': 'sk-ant-secret-key', authorization: 'Bearer secret-token' },
    body: '{}',
  });

  assert.equal(seenHeaders['x-api-key'], 'sk-ant-secret-key');
  assert.equal(seenHeaders.authorization, 'Bearer secret-token');
  const stored = JSON.stringify(await finished());
  for (const secret of ['x-api-key', 'authorization', 'sk-ant-secret-key', 'secret-token']) {
    assert.ok(!stored.toLowerCase().includes(secret), `stored exchange contains ${secret}`);
  }
});

test('sets host to the upstream and drops hop-by-hop headers', async () => {
  let seenHeaders;
  upstreamHandler = (req, res) => {
    seenHeaders = req.headers;
    res.end();
  };

  await request(proxyPort, {
    headers: { 'proxy-authorization': 'Basic abc', 'x-keep': '1', 'x-drop': '1', connection: 'x-drop' },
  });

  assert.equal(seenHeaders.host, `127.0.0.1:${upstream.address().port}`);
  assert.equal(seenHeaders['x-keep'], '1');
  assert.equal(seenHeaders['x-drop'], undefined);
  assert.equal(seenHeaders['proxy-authorization'], undefined);
});

test('forwards every path, including the UI paths', async () => {
  const seen = [];
  upstreamHandler = (req, res) => {
    seen.push(req.url);
    res.end();
  };

  for (const path of ['/', '/api/capture', '/v1/messages']) {
    const res = await request(proxyPort, { path });
    assert.equal(res.status, 200);
  }
  assert.deepEqual(seen, ['/', '/api/capture', '/v1/messages']);
});

test('forwards gzip bytes unchanged and captures the decoded text', async () => {
  const text = '{"type":"message","content":[{"type":"text","text":"hello"}]}';
  const gzipped = zlib.gzipSync(text);
  upstreamHandler = (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    res.end(gzipped);
  };

  const res = await request(proxyPort, {
    method: 'POST',
    headers: { 'accept-encoding': 'gzip', 'content-encoding': 'gzip' },
    body: zlib.gzipSync('{"request":true}'),
  });

  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.deepEqual(res.body, gzipped);
  const ex = await finished();
  assert.equal(ex.responseBody, text);
  assert.equal(ex.requestBody, '{"request":true}');
});

test('captures brotli responses as decoded text', async () => {
  upstreamHandler = (req, res) => {
    res.writeHead(200, { 'content-encoding': 'br' });
    res.end(zlib.brotliCompressSync('brotli body'));
  };
  await request(proxyPort);
  assert.equal((await finished()).responseBody, 'brotli body');
});

test('stores a note when the body cannot be decoded', async () => {
  upstreamHandler = (req, res) => {
    res.writeHead(200, { 'content-encoding': 'gzip' });
    res.end('not actually gzip');
  };
  const res = await request(proxyPort);
  assert.equal(res.body.toString(), 'not actually gzip');
  assert.match((await finished()).responseBody, /^\[session-xray: couldn't decode gzip body/);
});

test('replies 502 and records an error when the upstream is down', async () => {
  // Find a port with nothing listening on it.
  const placeholder = http.createServer();
  const deadPort = await listen(placeholder);
  await close(placeholder);

  const deadStore = createStore();
  const deadProxy = createProxyServer({ store: deadStore, upstream: `http://127.0.0.1:${deadPort}` });
  const port = await listen(deadProxy);
  try {
    const res = await request(port, { method: 'POST', path: '/v1/messages', body: '{}' });
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.body).type, 'error');

    const ex = await waitFor(() => deadStore.list().find((e) => e.state !== 'pending'));
    assert.equal(ex.state, 'error');
    assert.match(ex.error, /Could not reach/);
    assert.equal(ex.requestBody, '{}');
  } finally {
    await close(deadProxy);
  }
});

test('records an abort and closes the upstream request when the client disconnects', async () => {
  let upstreamClosed;
  const upstreamClosedPromise = new Promise((resolve) => (upstreamClosed = resolve));
  upstreamHandler = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: message_start\ndata: {}\n\n');
    // Never ends: the client disconnects first.
    res.on('close', upstreamClosed);
  };

  await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'POST', path: '/v1/messages', agent: false }, (res) => {
      res.once('data', () => {
        req.destroy();
        resolve();
      });
    });
    req.on('error', () => {});
    req.end('{}');
  });

  await upstreamClosedPromise;
  const ex = await finished();
  assert.equal(ex.state, 'aborted');
  assert.equal(ex.status, 200);
  assert.equal(ex.responseBody, 'event: message_start\ndata: {}\n\n');
});
