import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listen, close, request, readBody } from './helpers.js';

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));

// Runs fn with a fresh temporary directory, which is removed afterwards.
async function withTmp(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'context-spy-server-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Environment that keeps a server's files inside `dir`.
const tmpEnv = (dir) => ({
  CONTEXT_SPY_SESSIONS_DIR: path.join(dir, 'sessions'),
});

// Runs server.js and resolves with its exit code and output once it exits,
// or kills it and resolves with `code: null` if it is still running after
// `timeoutMs`.
function runServer(env, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function withBusyPort(fn) {
  const blocker = http.createServer();
  const port = await listen(blocker);
  try {
    return await fn(port);
  } finally {
    await close(blocker);
  }
}

test('exits non-zero when the proxy port is in use', () =>
  withTmp((dir) => withBusyPort(async (port) => {
    const result = await runServer({ ...tmpEnv(dir), CONTEXT_SPY_PROXY_PORT: String(port), CONTEXT_SPY_UI_PORT: '0' });
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(`proxy server on port ${port}: the port is already in use`));
    assert.doesNotMatch(result.stdout, /Run Claude/);
  })));

test('exits non-zero, closing the proxy, when the UI port is in use', () =>
  withTmp((dir) => withBusyPort(async (port) => {
    const result = await runServer({ ...tmpEnv(dir), CONTEXT_SPY_PROXY_PORT: '0', CONTEXT_SPY_UI_PORT: String(port) });
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(`UI server on port ${port}: the port is already in use`));
  })));

// Spawns server.js with a fake upstream, waits for the startup banner, and
// resolves with the child, its output so far, and the proxy port. Rejects if
// the server exits first.
function startServer(env) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, ...env } });
  const state = { child, stdout: '', stderr: '' };
  child.stderr.on('data', (d) => (state.stderr += d));
  state.ready = new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => {
      state.stdout += d;
      if (state.stdout.includes('Run Claude')) {
        state.proxyPort = Number(/Proxy: +http:\/\/localhost:(\d+)/.exec(state.stdout)[1]);
        resolve(state);
      }
    });
    child.on('exit', (code) => reject(new Error(`server exited with ${code}: ${state.stderr}`)));
  });
  return state;
}

// Polls until check() returns something truthy.
async function waitForAsync(check, { timeoutMs = 5000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const SESSION = '3ddca2be-2986-4d7a-81c6-8f4551fc69e5';
const REPLY = '{"type":"message","id":"msg_test123","role":"assistant","content":[{"type":"text","text":"hi"}]}';
const SENT = {
  model: 'claude-test',
  metadata: { user_id: JSON.stringify({ session_id: SESSION }) },
  messages: [{ role: 'user', content: 'hello' }],
};

function fakeUpstream() {
  return http.createServer(async (req, res) => {
    await readBody(req);
    res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_test123' });
    res.end(REPLY);
  });
}

test('prints both addresses on startup', () =>
  withTmp(async (dir) => {
    const env = { ...tmpEnv(dir), CONTEXT_SPY_PROXY_PORT: '0', CONTEXT_SPY_UI_PORT: '0' };
    const server = startServer(env);
    try {
      const { stdout: output } = await server.ready;
      assert.match(output, /Proxy: +http:\/\/localhost:\d+ -> https:\/\/api\.anthropic\.com/);
      assert.match(output, /UI: +http:\/\/localhost:\d+/);
      assert.ok(output.includes(`Sessions:    ${env.CONTEXT_SPY_SESSIONS_DIR}`));
      assert.doesNotMatch(output, /Captures:/);
      assert.match(output, /Run Claude: +ANTHROPIC_BASE_URL=http:\/\/localhost:\d+ claude/);
    } finally {
      server.child.kill();
    }
  }));

test('records each exchange to the sessions directory', () =>
  withTmp(async (dir) => {
    const upstream = fakeUpstream();
    const upstreamPort = await listen(upstream);
    const server = startServer({
      ...tmpEnv(dir),
      CONTEXT_SPY_UPSTREAM: `http://127.0.0.1:${upstreamPort}`,
      CONTEXT_SPY_PROXY_PORT: '0',
      CONTEXT_SPY_UI_PORT: '0',
    });
    try {
      await server.ready;
      // A connectivity check is proxied but not recorded.
      const hello = await request(server.proxyPort, { method: 'HEAD', path: '/api/hello' });
      assert.equal(hello.status, 200);
      const body = JSON.stringify(SENT);
      await request(server.proxyPort, {
        method: 'POST',
        path: '/v1/messages',
        headers: { 'content-type': 'application/json' },
        body,
      });
      const sessionDir = path.join(dir, 'sessions', SESSION);
      const files = await waitForAsync(async () => {
        try {
          const found = (await readdir(sessionDir)).filter((n) => !n.startsWith('.'));
          return found.length === 1 ? found : null;
        } catch (err) {
          if (err.code === 'ENOENT') return null;
          throw err;
        }
      });
      assert.match(files[0], /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z_msg_test123\.json$/);
      const saved = JSON.parse(await readFile(path.join(sessionDir, files[0]), 'utf8'));
      assert.equal(saved.sessionId, SESSION);
      assert.equal(saved.apiId, 'msg_test123');
      assert.equal(saved.exchange.state, 'complete');
      assert.equal(saved.exchange.status, 200);
      assert.equal(saved.exchange.requestId, 'req_test123');
      assert.equal(saved.exchange.requestBody, body);
      assert.deepEqual(await readdir(path.join(dir, 'sessions')), [SESSION]);
    } finally {
      server.child.kill();
      await close(upstream);
    }
  }));

test('a recorded exchange is still there after a restart', () =>
  withTmp(async (dir) => {
    const upstream = fakeUpstream();
    const upstreamPort = await listen(upstream);
    const env = { ...tmpEnv(dir), CONTEXT_SPY_UPSTREAM: `http://127.0.0.1:${upstreamPort}`, CONTEXT_SPY_PROXY_PORT: '0', CONTEXT_SPY_UI_PORT: '0' };
    const children = [];
    try {
      const first = startServer(env);
      children.push(first.child);
      await first.ready;
      const body = JSON.stringify(SENT);
      await request(first.proxyPort, {
        method: 'POST',
        path: '/v1/messages',
        headers: { 'content-type': 'application/json' },
        body,
      });
      const sessionDir = path.join(dir, 'sessions', SESSION);
      await waitForAsync(async () => {
        try {
          return (await readdir(sessionDir)).some((n) => n.endsWith('.json'));
        } catch (err) {
          if (err.code === 'ENOENT') return false;
          throw err;
        }
      });
      const exited = new Promise((resolve) => first.child.once('exit', resolve));
      first.child.kill();
      await exited;

      const second = startServer(env);
      children.push(second.child);
      await second.ready;
      const uiPort = Number(/UI: +http:\/\/localhost:(\d+)/.exec(second.stdout)[1]);

      const list = JSON.parse((await request(uiPort, { path: '/api/sessions' })).body);
      assert.equal(list.dir, env.CONTEXT_SPY_SESSIONS_DIR);
      assert.equal(list.sessions.length, 1);
      assert.equal(list.sessions[0].id, SESSION);
      assert.equal(list.sessions[0].exchangeCount, 1);

      const session = JSON.parse((await request(uiPort, { path: `/api/sessions/${SESSION}` })).body);
      assert.equal(session.exchanges.length, 1);
      assert.equal(session.exchanges[0].id, 1);
      assert.equal(session.exchanges[0].requestBody, body);
    } finally {
      for (const child of children) child.kill();
      await close(upstream);
    }
  }));

test('a failure to record is logged, and proxying still works', () =>
  withTmp(async (dir) => {
    const upstream = fakeUpstream();
    const upstreamPort = await listen(upstream);
    // A directory can't be created under a regular file.
    await writeFile(path.join(dir, 'blocker'), '');
    const server = startServer({
      ...tmpEnv(dir),
      CONTEXT_SPY_SESSIONS_DIR: path.join(dir, 'blocker', 'sessions'),
      CONTEXT_SPY_UPSTREAM: `http://127.0.0.1:${upstreamPort}`,
      CONTEXT_SPY_PROXY_PORT: '0',
      CONTEXT_SPY_UI_PORT: '0',
    });
    try {
      await server.ready;
      const res = await request(server.proxyPort, {
        method: 'POST',
        path: '/v1/messages',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(SENT),
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.toString(), REPLY);
      await waitForAsync(() => server.stderr.includes("couldn't record an exchange"));
    } finally {
      server.child.kill();
      await close(upstream);
    }
  }));
