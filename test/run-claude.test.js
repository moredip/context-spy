// Tests `context-spy claude` with a fake `claude` on PATH. The real one never
// runs, so these tests need no credentials or network.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listen, close, request, readBody, waitFor } from './helpers.js';

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));
const SESSION = '3ddca2be-2986-4d7a-81c6-8f4551fc69e5';

// Available to every fake `claude` script.
const PRELUDE = `
const http = require('node:http');
const base = process.env.ANTHROPIC_BASE_URL;
const send = (onResponse) => {
  const req = http.request(base + '/v1/messages', { method: 'POST' }, onResponse);
  req.on('error', () => {});
  req.end(JSON.stringify({
    model: 'claude-test',
    metadata: { user_id: JSON.stringify({ session_id: '${SESSION}' }) },
    messages: [{ role: 'user', content: 'hello' }],
  }));
};
const post = () => new Promise((resolve) => send((res) => {
  res.resume();
  res.on('end', () => resolve(res.statusCode));
}));
const forever = () => setInterval(() => {}, 1000);
`;

// Runs fn with a temporary directory and a function that starts the wrapper.
// `script` is the body of the fake claude, or null to leave it off PATH.
async function withWrapper(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'context-spy-wrapper-'));
  const children = [];
  await mkdir(path.join(dir, 'bin'));

  const wrap = async (script, { args = [], env = {} } = {}) => {
    if (script !== null) {
      const claude = path.join(dir, 'bin', 'claude');
      await writeFile(claude, `#!${process.execPath}\n${PRELUDE}(async () => {${script}})();`);
      await chmod(claude, 0o755);
    }
    const inherited = { ...process.env };
    for (const name of Object.keys(inherited)) {
      if (name === 'ANTHROPIC_BASE_URL' || name.startsWith('CONTEXT_SPY_')) delete inherited[name];
    }
    const child = spawn(process.execPath, [SERVER, 'claude', ...args], {
      cwd: dir,
      // Its own process group, so a test can signal the group like a terminal.
      detached: true,
      env: {
        ...inherited,
        PATH: path.join(dir, 'bin'),
        CONTEXT_SPY_SESSIONS_DIR: path.join(dir, 'sessions'),
        CONTEXT_SPY_UPSTREAM: 'http://127.0.0.1:9',
        CONTEXT_SPY_NO_BROWSER: '1',
        ...env,
      },
    });
    children.push(child);
    const run = { child, stdout: '', stderr: '' };
    child.stdout.on('data', (d) => (run.stdout += d));
    child.stderr.on('data', (d) => (run.stderr += d));
    run.closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
    run.uiPort = () => Number(/http:\/\/localhost:(\d+)/.exec(run.stderr)?.[1]);
    return run;
  };

  try {
    return await fn({ dir, wrap });
  } finally {
    for (const child of children) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group has already exited.
      }
    }
    await rm(dir, { recursive: true, force: true });
  }
}

async function withUpstream(handler, fn) {
  const upstream = http.createServer(handler);
  const port = await listen(upstream);
  try {
    return await fn({ CONTEXT_SPY_UPSTREAM: `http://127.0.0.1:${port}` });
  } finally {
    await close(upstream);
  }
}

const reply = async (req, res) => {
  await readBody(req);
  res.end('{"type":"message","id":"msg_test123","role":"assistant","content":[]}');
};

// Puts a fake browser opener on PATH, under its macOS and Linux names.
async function addOpener(dir, script) {
  for (const name of ['open', 'xdg-open']) {
    const file = path.join(dir, 'bin', name);
    await writeFile(file, `#!${process.execPath}\n${script}`);
    await chmod(file, 0o755);
  }
}

// Keeps the fake `claude` running until the opener has written its file and
// had time to exit.
const WAIT_FOR_OPENER = `
const fs = require('node:fs');
const deadline = Date.now() + 5000;
while (!fs.existsSync('opened') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
await new Promise((r) => setTimeout(r, 200));
`;

const recorded = (dir) => readdir(path.join(dir, 'sessions', SESSION));

const isListening = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => resolve(true) || socket.destroy());
    socket.on('error', () => resolve(false));
  });

// Each test starts two Node processes, so run a few tests at a time. They
// share nothing: each has its own directory and ports.
describe('context-spy claude', { concurrency: 4 }, () => {
  test('passes arguments through unchanged, and keeps stdout for Claude Code', () =>
    withWrapper(async ({ wrap }) => {
      const args = ['-p', 'two words', '', '--flag=a b', '--', '*', '"quoted"', 'claude'];
      const run = await wrap('console.log(JSON.stringify(process.argv.slice(2)))', { args });
      assert.deepEqual(await run.closed, { code: 0, signal: null });
      assert.equal(run.stdout, `${JSON.stringify(args)}\n`);
    }));

  test('passes stdin through', () =>
    withWrapper(async ({ wrap }) => {
      const run = await wrap('process.stdin.pipe(process.stdout)');
      run.child.stdin.end('from stdin');
      await run.closed;
      assert.equal(run.stdout, 'from stdin');
    }));

  test("prints the UI's address to stderr before Claude Code starts", () =>
    withWrapper(async ({ wrap }) => {
      const run = await wrap("process.stderr.write('claude started')");
      await run.closed;
      assert.match(run.stderr, /http:\/\/localhost:\d+[^]*claude started/);
      // Nothing was recorded, so there's nothing to reopen.
      assert.doesNotMatch(run.stderr, /recorded/);
    }));

  test('two wrapped sessions run at the same time, on different ports', () =>
    withUpstream(reply, (env) =>
      withWrapper(async ({ wrap }) => {
        const script = 'console.log(base, await post()); forever();';
        const runs = [await wrap(script, { env }), await wrap(script, { env })];
        await waitFor(() => runs.every((run) => run.stdout.includes('200')), { timeoutMs: 5000 });
        const ports = runs.flatMap((run) => [Number(/:(\d+) 200/.exec(run.stdout)[1]), run.uiPort()]);
        assert.equal(new Set(ports).size, 4);
        for (const port of ports) assert.notEqual(port, 8787);
      }),
    ));

  test("exits with Claude Code's exit code", () =>
    withWrapper(async ({ wrap }) => {
      assert.equal((await (await wrap('process.exit(42)')).closed).code, 42);
    }));

  test('exits with 128 plus the signal number when a signal kills Claude Code', () =>
    withWrapper(async ({ wrap }) => {
      const run = await wrap("process.kill(process.pid, 'SIGKILL'); forever();");
      assert.deepEqual(await run.closed, { code: 137, signal: null });
    }));

  test('Ctrl+C reaches Claude Code, and the proxy keeps running', () =>
    withUpstream(reply, (env) =>
      withWrapper(async ({ wrap }) => {
        const run = await wrap(
          `process.on('SIGINT', async () => {
             await new Promise((r) => setTimeout(r, 100));
             console.log('interrupted', await post());
             process.exit(7);
           });
           console.log('ready');
           forever();`,
          { env },
        );
        await waitFor(() => run.stdout.includes('ready'), { timeoutMs: 5000 });
        process.kill(-run.child.pid, 'SIGINT');
        assert.equal((await run.closed).code, 7);
        assert.match(run.stdout, /interrupted 200/);
      }),
    ));

  for (const signal of ['SIGTERM', 'SIGHUP']) {
    test(`forwards ${signal} to Claude Code`, () =>
      withWrapper(async ({ wrap }) => {
        const run = await wrap(
          `process.on('${signal}', () => { console.log('got ${signal}'); process.exit(3); });
           console.log('ready');
           forever();`,
        );
        await waitFor(() => run.stdout.includes('ready'), { timeoutMs: 5000 });
        run.child.kill(signal);
        assert.equal((await run.closed).code, 3);
        assert.match(run.stdout, new RegExp(`got ${signal}`));
      }));
  }

  test('reports a missing claude, and leaves no server running', () =>
    withWrapper(async ({ wrap }) => {
      const run = await wrap(null);
      assert.equal((await run.closed).code, 127);
      assert.match(run.stderr, /couldn't find `claude` on your PATH/);
      assert.equal(await isListening(run.uiPort()), false);
    }));

  test('stops when Claude Code exits, even if a browser is still connected', () =>
    withWrapper(async ({ wrap }) => {
      const run = await wrap("process.stdin.on('data', () => process.exit(0));");
      await waitFor(run.uiPort, { timeoutMs: 5000 });
      // One idle keep-alive connection, and one request that never finishes.
      const agent = new http.Agent({ keepAlive: true });
      await new Promise((resolve, reject) => {
        http.get({ port: run.uiPort(), host: '127.0.0.1', agent }, (res) => res.resume().on('end', resolve)).on('error', reject);
      });
      const partial = net.connect(run.uiPort(), '127.0.0.1');
      partial.on('error', () => {});
      partial.write('GET / HTTP/1.1\r\n');
      const startedAt = Date.now();
      run.child.stdin.write('exit');
      assert.equal((await run.closed).code, 0);
      assert.ok(Date.now() - startedAt < 2000);
      assert.equal(await isListening(run.uiPort()), false);
      agent.destroy();
      partial.destroy();
    }));

  test('an exchange that finishes just before Claude Code exits is on disk', () =>
    withUpstream(reply, (env) =>
      withWrapper(async ({ dir, wrap }) => {
        const run = await wrap('await Promise.all(Array.from({ length: 20 }, post)); process.exit(0);', { env });
        await run.closed;
        const files = await recorded(dir);
        assert.equal(files.length, 20);
        for (const file of files) {
          const saved = JSON.parse(await readFile(path.join(dir, 'sessions', SESSION, file), 'utf8'));
          assert.equal(saved.exchange.state, 'complete');
        }
        assert.match(run.stderr, /the session is recorded.*npx context-spy/);
      }),
    ));

  test('refuses to start when ANTHROPIC_BASE_URL is already set', () =>
    withWrapper(async ({ wrap }) => {
      const run = await wrap("console.log('started')", { env: { ANTHROPIC_BASE_URL: 'http://gateway.example' } });
      assert.equal((await run.closed).code, 1);
      assert.equal(run.stdout, '');
      assert.match(run.stderr, /ANTHROPIC_BASE_URL is already set/);
    }));

  test('opens the UI in the browser', () =>
    withWrapper(async ({ dir, wrap }) => {
      await addOpener(dir, "require('node:fs').writeFileSync('opened', process.argv[2]);");
      const run = await wrap(WAIT_FOR_OPENER, { env: { CONTEXT_SPY_NO_BROWSER: '' } });
      assert.equal((await run.closed).code, 0);
      assert.equal(await readFile(path.join(dir, 'opened'), 'utf8'), `http://localhost:${run.uiPort()}`);
    }));

  test("doesn't open the browser when CONTEXT_SPY_NO_BROWSER is set", () =>
    withWrapper(async ({ dir, wrap }) => {
      await addOpener(dir, "require('node:fs').writeFileSync('opened', '');");
      const run = await wrap('await new Promise((r) => setTimeout(r, 500));');
      assert.equal((await run.closed).code, 0);
      await assert.rejects(readFile(path.join(dir, 'opened')), { code: 'ENOENT' });
    }));

  test('reports a browser failure after Claude Code exits', () =>
    withWrapper(async ({ dir, wrap }) => {
      await addOpener(dir, "console.error('noise'); require('node:fs').writeFileSync('opened', 'x'); process.exitCode = 3;");
      const run = await wrap(`${WAIT_FOR_OPENER} process.stderr.write('claude is done');`, {
        env: { CONTEXT_SPY_NO_BROWSER: '' },
      });
      assert.equal((await run.closed).code, 0);
      assert.doesNotMatch(run.stderr, /noise/);
      assert.match(run.stderr, /claude is done[^]*couldn't open the web UI in your browser: .*exited with code 3/);
    }));

  test('holds log messages until Claude Code exits', () =>
    withUpstream(reply, (env) =>
      withWrapper(async ({ dir, wrap }) => {
        await writeFile(path.join(dir, 'blocker'), '');
        const run = await wrap(
          `await post();
           await new Promise((r) => setTimeout(r, 200));
           process.stderr.write('claude is done');`,
          { env: { ...env, CONTEXT_SPY_SESSIONS_DIR: path.join(dir, 'blocker', 'sessions') } },
        );
        assert.equal((await run.closed).code, 0);
        assert.match(run.stderr, /claude is done[^]*couldn't record an exchange/);
        assert.doesNotMatch(run.stderr, /the session is recorded/);
      }),
    ));
});

// Outside the group, so that no other wrapper takes the port first.
test('uses explicitly set ports', () =>
  withWrapper(async ({ wrap }) => {
    const blocker = http.createServer();
    const port = await listen(blocker);
    await close(blocker);
    const run = await wrap('console.log(base)', { env: { CONTEXT_SPY_PROXY_PORT: String(port) } });
    await run.closed;
    assert.equal(run.stdout, `http://127.0.0.1:${port}\n`);
  }));
