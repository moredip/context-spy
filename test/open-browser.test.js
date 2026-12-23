// Tests when `context-spy claude` opens the browser. No real browser opens:
// the end-to-end tests put a fake opener and a fake `claude` on PATH.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findOpener } from '../src/open-browser.js';

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));

const find = (args, { env = {}, ...options } = {}) =>
  findOpener(args, { isTerminal: true, platform: 'darwin', env, ...options });

describe('findOpener', () => {
  for (const args of [
    [],
    ['--continue'],
    ['-c'],
    ['--resume', 'some-id'],
    ['--model', 'opus', 'fix the bug'],
    ['explain mcp'],
    ['--permission-mode', 'plan'],
    ['--', '-p'],
  ]) {
    test(`opens for: claude ${args.join(' ')}`, () => assert.equal(find(args), 'open'));
  }

  for (const args of [
    ['-p', 'hi'],
    ['--model', 'opus', '--print', 'hi'],
    ['-cp', 'hi'],
    ['--version'],
    ['-v'],
    ['--help'],
    ['-h'],
    ['--bg', 'hi'],
    ['--cloud=fix the bug'],
    ['mcp', 'list'],
    ['update'],
  ]) {
    test(`doesn't open for: claude ${args.join(' ')}`, () => assert.equal(find(args), null));
  }

  test("doesn't open without a terminal", () => {
    assert.equal(find([], { isTerminal: false }), null);
  });

  test('CONTEXT_SPY_NO_BROWSER turns it off, unless it is empty', () => {
    assert.equal(find([], { env: { CONTEXT_SPY_NO_BROWSER: '1' } }), null);
    assert.equal(find([], { env: { CONTEXT_SPY_NO_BROWSER: '' } }), 'open');
  });

  test("doesn't open over SSH, but a local SSH agent doesn't matter", () => {
    for (const name of ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) {
      assert.equal(find([], { env: { [name]: 'x' } }), null);
    }
    assert.equal(find([], { env: { SSH_AUTH_SOCK: '/tmp/agent' } }), 'open');
  });

  test('on Linux, needs a graphical display', () => {
    const platform = 'linux';
    assert.equal(find([], { platform }), null);
    assert.equal(find([], { platform, env: { DISPLAY: ':0' } }), 'xdg-open');
    assert.equal(find([], { platform, env: { WAYLAND_DISPLAY: 'wayland-0' } }), 'xdg-open');
  });

  test("doesn't open on other platforms", () => {
    assert.equal(find([], { platform: 'win32' }), null);
  });
});

// `script` runs a command in a pseudo-terminal. Its arguments differ between
// macOS and Linux.
const SCRIPT = '/usr/bin/script';
const canRun = existsSync(SCRIPT) && ['darwin', 'linux'].includes(process.platform);

// The browser opens shortly after Claude Code starts, so the fake `claude`
// waits for the opener to leave a file, or for long enough that it would have.
const WAIT_FOR_OPENER = `
const fs = require('node:fs');
const deadline = Date.now() + (process.env.EXPECT_OPEN ? 5000 : 500);
while (!fs.existsSync('opened') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
await new Promise((r) => setTimeout(r, 100));
`;

async function runInTerminal({ args = [], env = {}, opener = '', claude = WAIT_FOR_OPENER, expectOpen = true }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'context-spy-browser-'));
  const bin = path.join(dir, 'bin');
  const addCommand = async (name, body) => {
    await writeFile(path.join(bin, name), `#!${process.execPath}\n(async () => {${body}})();`);
    await chmod(path.join(bin, name), 0o755);
  };
  try {
    await mkdir(bin);
    if (claude !== null) await addCommand('claude', `${claude}\nconsole.log('claude is done'); process.exit(5);`);
    if (opener !== null) {
      for (const name of ['open', 'xdg-open']) {
        await addCommand(name, `
          const url = process.argv[2];
          const status = await fetch(url).then((res) => res.status, (err) => err.message);
          require('node:fs').writeFileSync('opened.tmp', JSON.stringify({ url, status }));
          require('node:fs').renameSync('opened.tmp', 'opened');
          ${opener}`);
      }
    }
    const command = [process.execPath, SERVER, 'claude', ...args];
    const inherited = { ...process.env };
    for (const name of Object.keys(inherited)) {
      if (name === 'ANTHROPIC_BASE_URL' || /^(CONTEXT_SPY|SSH)_/.test(name)) delete inherited[name];
    }
    const child = spawn(
      SCRIPT,
      process.platform === 'darwin'
        ? ['-q', '/dev/null', ...command]
        : ['-qec', command.map((part) => `'${part}'`).join(' '), '/dev/null'],
      {
        cwd: dir,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
        env: {
          ...inherited,
          SHELL: '/bin/sh',
          PATH: bin,
          DISPLAY: ':0',
          CLAUDE_CONFIG_DIR: path.join(dir, 'config'),
          CONTEXT_SPY_SESSIONS_DIR: path.join(dir, 'sessions'),
          CONTEXT_SPY_UPSTREAM: 'http://127.0.0.1:9',
          ...(expectOpen ? { EXPECT_OPEN: '1' } : {}),
          ...env,
        },
      },
    );
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const code = await new Promise((resolve) => child.on('close', resolve));
    const opened = await readFile(path.join(dir, 'opened'), 'utf8').then(JSON.parse, () => null);
    return { code, output, opened };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('context-spy claude in a terminal', { concurrency: 4, skip: !canRun && 'needs `script`' }, () => {
  test('opens the UI at the printed address, while it is running', async () => {
    const { code, output, opened } = await runInTerminal({});
    assert.equal(code, 5, output);
    assert.equal(opened.url, /http:\/\/localhost:\d+/.exec(output)[0]);
    assert.equal(opened.status, 200);
  });

  test("doesn't open for claude -p, even in a terminal", async () => {
    const { code, output, opened } = await runInTerminal({ args: ['-p', 'hi'], expectOpen: false });
    assert.equal(code, 5, output);
    assert.equal(opened, null);
  });

  test("doesn't open when it's turned off", async () => {
    const env = { CONTEXT_SPY_NO_BROWSER: '1' };
    const { code, output, opened } = await runInTerminal({ env, expectOpen: false });
    assert.equal(code, 5, output);
    assert.equal(opened, null);
  });

  test("doesn't open when claude is missing", async () => {
    const { code, output, opened } = await runInTerminal({ claude: null, expectOpen: false });
    assert.equal(code, 127, output);
    assert.equal(opened, null);
  });

  test("keeps the opener's output off the screen, and reports its failure after Claude Code exits", async () => {
    const { code, output } = await runInTerminal({
      opener: "console.log('noise'); console.error('noise'); process.exitCode = 3;",
    });
    assert.equal(code, 5);
    assert.doesNotMatch(output, /noise/);
    assert.match(output, /claude is done[^]*couldn't open the web UI in your browser: `(xdg-)?open` exited with code 3/);
  });

  test('a missing opener is reported after Claude Code exits', async () => {
    const { code, output } = await runInTerminal({ opener: null, expectOpen: false });
    assert.equal(code, 5);
    assert.match(output, /claude is done[^]*couldn't open the web UI in your browser: .*ENOENT.*CONTEXT_SPY_UI_PORT/);
  });
});
