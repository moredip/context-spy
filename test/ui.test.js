import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createUiServer } from '../src/ui-server.js';
import { listen, close, request } from './helpers.js';

let store;
let server;
let port;

before(async () => {
  store = createStore();
  const first = store.add({ method: 'POST', path: '/v1/messages?beta=true' });
  store.update(first.id, { status: 200, state: 'complete', requestBody: '{}', responseBody: 'event: x\n\n' });
  store.add({ method: 'POST', path: '/v1/messages/count_tokens' });
  server = createUiServer({ store, proxyPort: 8787 });
  port = await listen(server);
});

after(() => close(server));

test('GET / serves the UI page', async () => {
  const res = await request(port, { path: '/' });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /^text\/html/);
  assert.match(res.body.toString(), /<title>session-xray<\/title>/);
  assert.match(res.body.toString(), /<script type="module" src="\/app.js">/);
});

test('the UI scripts and stylesheet are served with the right types', async () => {
  for (const [path, type] of [
    ['/app.js', /^text\/javascript/],
    ['/views.js', /^text\/javascript/],
    ['/analysis.js', /^text\/javascript/],
    ['/styles.css', /^text\/css/],
  ]) {
    const res = await request(port, { path });
    assert.equal(res.status, 200, path);
    assert.match(res.headers['content-type'], type, path);
  }
  assert.match((await request(port, { path: '/app.js' })).body.toString(), /fetchJson\('\/api\/capture'\)/);
});

test('files outside the static list are not served', async () => {
  for (const path of ['/index.html', '/../server.js', '/%2e%2e/server.js', '/ui/app.js', '/constructor']) {
    assert.equal((await request(port, { path })).status, 404, path);
  }
});

test('GET /api/capture returns the store snapshot', async () => {
  const res = await request(port, { path: '/api/capture' });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /^application\/json/);
  const body = JSON.parse(res.body);
  assert.equal(body.startedAt, store.startedAt);
  assert.deepEqual(body.live, { proxyPort: 8787 });
  assert.deepEqual(
    body.exchanges.map((ex) => [ex.id, ex.state]),
    [[1, 'complete'], [2, 'pending']],
  );
});

test('unknown paths and methods return 404', async () => {
  assert.equal((await request(port, { path: '/v1/messages' })).status, 404);
  assert.equal((await request(port, { path: '/nope' })).status, 404);
  assert.equal((await request(port, { method: 'POST', path: '/api/capture' })).status, 404);
});

test('requests for a non-local host are refused', async () => {
  const res = await request(port, { path: '/api/capture', headers: { host: 'evil.example:8788' } });
  assert.equal(res.status, 403);
});

test('localhost and 127.0.0.1 host headers are accepted', async () => {
  for (const host of ['localhost:8788', '127.0.0.1:8788', '[::1]:8788']) {
    assert.equal((await request(port, { path: '/', headers: { host } })).status, 200, host);
  }
});
