import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createUiServer } from '../src/ui-server.js';
import { createCaptureDir } from '../src/captures.js';
import { createSessionsDir } from '../src/sessions.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listen, close, request, loadSampleCapture } from './helpers.js';

let store;
let server;
let port;
let captureRoot;
let captureDir;

before(async () => {
  captureRoot = await mkdtemp(path.join(tmpdir(), 'xray-ui-'));
  captureDir = path.join(captureRoot, 'captures');
  store = createStore();
  const first = store.add({ method: 'POST', path: '/v1/messages?beta=true' });
  store.update(first.id, { status: 200, state: 'complete', requestBody: '{}', responseBody: 'event: x\n\n' });
  store.add({ method: 'POST', path: '/v1/messages/count_tokens' });
  server = createUiServer({ store, proxyPort: 8787, captures: createCaptureDir(captureDir),
    sessions: createSessionsDir(path.join(captureRoot, 'sessions')),
  });
  port = await listen(server);
});

after(async () => {
  await close(server);
  await rm(captureRoot, { recursive: true, force: true });
});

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

test('every module the UI imports is served', async () => {
  const seen = new Set();
  const queue = ['/app.js'];
  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const res = await request(port, { path });
    assert.equal(res.status, 200, path);
    for (const [, name] of res.body.toString().matchAll(/from '\.\/([\w.-]+\.js)'/g)) queue.push(`/${name}`);
  }
  assert.ok(seen.has('/tokens.js'));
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

test('POST /api/captures saves the live capture, which can be listed and loaded', async () => {
  const saved = await request(port, { method: 'POST', path: '/api/captures', headers: { origin: `http://localhost:${port}` } });
  assert.equal(saved.status, 201);
  const { name, path: file, exchangeCount } = JSON.parse(saved.body);
  assert.equal(file, path.join(captureDir, name));
  assert.equal(exchangeCount, 2);

  const list = JSON.parse((await request(port, { path: '/api/captures' })).body);
  assert.equal(list.dir, captureDir);
  assert.ok(list.captures.some((c) => c.name === name));

  const loaded = await request(port, { path: `/api/captures/${encodeURIComponent(name)}` });
  assert.equal(loaded.status, 200);
  assert.deepEqual(
    JSON.parse(loaded.body).exchanges.map((ex) => ex.id),
    [1, 2],
  );
});

test('saving from another site is refused', async () => {
  for (const origin of ['https://evil.example', 'null', 'http://localhost.evil.example']) {
    const res = await request(port, { method: 'POST', path: '/api/captures', headers: { origin } });
    assert.equal(res.status, 403, origin);
  }
});

test('loading a capture checks the name and the contents', async () => {
  await writeFile(path.join(captureDir, 'not-a-capture.json'), '[1, 2]');
  assert.equal((await request(port, { path: '/api/captures/..%2Fsecret.json' })).status, 400);
  assert.equal((await request(port, { path: '/api/captures/%E0%A4%A' })).status, 400);
  assert.equal((await request(port, { path: '/api/captures/missing.json' })).status, 404);
  assert.equal((await request(port, { path: '/api/captures/not-a-capture.json' })).status, 422);
});

const sample = await loadSampleCapture();

describe('session routes', () => {
  const SAMPLE_SESSION = 'e3a1f9c7-62b4-4d8e-9a15-7c0f2b6d8e43';
  const OTHER_SESSION = '11111111-2222-4333-8444-555555555555';
  const bodyFor = (sessionId) => JSON.stringify({ metadata: { user_id: JSON.stringify({ session_id: sessionId }) } });

  let root;
  let sessions;
  let sStore;
  let sServer;
  let sPort;
  let onDisk;

  const getJson = async (p, headers) => {
    const res = await request(sPort, { path: p, headers });
    return { status: res.status, body: JSON.parse(res.body) };
  };

  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'xray-ui-sessions-'));
    sessions = createSessionsDir(path.join(root, 'sessions'));
    sStore = createStore();
    sServer = createUiServer({ store: sStore, proxyPort: 1234, sessions });
    sPort = await listen(sServer);
    onDisk = [];
    for (const id of [1, 2, 3]) onDisk.push(await sessions.write(sample.exchanges.find((e) => e.id === id)));
  });

  after(async () => {
    await close(sServer);
    await rm(root, { recursive: true, force: true });
  });

  // Starts an in-progress exchange for a session and returns it.
  function addPending(sessionId) {
    const ex = sStore.add({ method: 'POST', path: '/v1/messages' });
    sStore.update(ex.id, { requestBody: bodyFor(sessionId) });
    return ex;
  }

  test('GET /api/sessions with no sessions directory returns an empty list', async () => {
    const empty = createSessionsDir(path.join(root, 'missing'));
    const server = createUiServer({ store: createStore(), proxyPort: 4321, sessions: empty });
    const port = await listen(server);
    try {
      const res = await request(port, { path: '/api/sessions' });
      assert.equal(res.status, 200);
      assert.deepEqual(JSON.parse(res.body), { dir: empty.dir, proxyPort: 4321, sessions: [] });
    } finally {
      await close(server);
    }
  });

  test('sessions on disk are listed, merged with in-progress exchanges', async () => {
    const before = await getJson('/api/sessions');
    assert.equal(before.status, 200);
    assert.equal(before.body.dir, sessions.dir);
    assert.equal(before.body.proxyPort, 1234);
    const diskEntry = before.body.sessions.find((s) => s.id === SAMPLE_SESSION);
    assert.ok(diskEntry);
    assert.ok(before.body.sessions.some((s) => s.id === '_no-session'));

    const pending = addPending(SAMPLE_SESSION);
    const after = await getJson('/api/sessions');
    const entry = after.body.sessions.find((s) => s.id === SAMPLE_SESSION);
    assert.equal(entry.exchangeCount, diskEntry.exchangeCount + 1);
    assert.equal(entry.lastSeen, pending.timestamp);
    assert.equal(entry.firstSeen, diskEntry.firstSeen);
    assert.equal(entry.firstPrompt, diskEntry.firstPrompt);
  });

  test('a session with only in-progress exchanges is listed, newest first', async () => {
    const pending = addPending(OTHER_SESSION);
    const { body } = await getJson('/api/sessions');
    assert.equal(body.sessions[0].id, OTHER_SESSION);
    assert.deepEqual(body.sessions[0], {
      id: OTHER_SESSION,
      exchangeCount: 1,
      firstSeen: pending.timestamp,
      lastSeen: pending.timestamp,
      firstPrompt: null,
    });
  });

  test('GET /api/sessions/:id returns disk and in-progress exchanges in order', async () => {
    const pendingBefore = sStore.pending().filter((ex) => ex.requestBody === bodyFor(SAMPLE_SESSION));
    assert.equal(pendingBefore.length, 1);
    const { status, body } = await getJson(`/api/sessions/${SAMPLE_SESSION}`);
    assert.equal(status, 200);
    assert.equal(body.id, SAMPLE_SESSION);
    assert.equal(body.proxyPort, 1234);
    assert.equal(body.skipped, 0);
    const diskNames = onDisk.filter((w) => w.session === SAMPLE_SESSION).map((w) => w.name.replace(/\.json$/, ''));
    assert.deepEqual(body.exchanges.map((ex) => ex.id), body.exchanges.map((_, i) => i + 1));
    assert.deepEqual(
      body.exchanges.map((ex) => ex.key),
      [...diskNames, `pending-${pendingBefore[0].id}`],
    );
    assert.equal(body.exchanges.at(-1).state, 'pending');
    assert.equal(body.startedAt, body.exchanges[0].timestamp);
    const timestamps = body.exchanges.map((ex) => ex.timestamp);
    assert.deepEqual(timestamps, [...timestamps].sort());
  });

  test('GET /api/sessions/:id works for a session with only in-progress exchanges', async () => {
    const { status, body } = await getJson(`/api/sessions/${OTHER_SESSION}`);
    assert.equal(status, 200);
    assert.equal(body.exchanges.length, 1);
    assert.equal(body.exchanges[0].id, 1);
    assert.match(body.exchanges[0].key, /^pending-\d+$/);
    assert.equal(body.startedAt, body.exchanges[0].timestamp);
    assert.equal(body.skipped, 0);
  });

  test('GET /api/sessions/_no-session works', async () => {
    const { status, body } = await getJson('/api/sessions/_no-session');
    assert.equal(status, 200);
    assert.deepEqual(body.exchanges.map((ex) => ex.id), [1]);
  });

  test('bad session ids are refused, and unknown ones are not found', async () => {
    for (const p of ['/api/sessions/..%2F..%2Fetc', '/api/sessions/not-a-uuid', '/api/sessions/%E0%A4%A']) {
      assert.equal((await request(sPort, { path: p })).status, 400, p);
    }
    const res = await getJson('/api/sessions/99999999-2222-4333-8444-555555555555');
    assert.equal(res.status, 404);
    assert.match(res.body.error, /No session with id 99999999/);
  });

  test('session routes refuse a non-local host', async () => {
    for (const p of ['/api/sessions', `/api/sessions/${SAMPLE_SESSION}`]) {
      assert.equal((await request(sPort, { path: p, headers: { host: 'evil.example:8788' } })).status, 403, p);
    }
  });
});
