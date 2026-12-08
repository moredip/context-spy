import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listen, close } from './helpers.js';

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));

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
  withBusyPort(async (port) => {
    const result = await runServer({ XRAY_PROXY_PORT: String(port), XRAY_UI_PORT: '0' });
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(`proxy server on port ${port}: the port is already in use`));
    assert.doesNotMatch(result.stdout, /Run Claude/);
  }));

test('exits non-zero, closing the proxy, when the UI port is in use', () =>
  withBusyPort(async (port) => {
    const result = await runServer({ XRAY_PROXY_PORT: '0', XRAY_UI_PORT: String(port) });
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(`UI server on port ${port}: the port is already in use`));
  }));

test('prints both addresses on startup', async () => {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, XRAY_PROXY_PORT: '0', XRAY_UI_PORT: '0' },
  });
  try {
    const output = await new Promise((resolve, reject) => {
      let stdout = '';
      child.stdout.on('data', (d) => {
        stdout += d;
        if (stdout.includes('Run Claude')) resolve(stdout);
      });
      child.on('exit', (code) => reject(new Error(`server exited with ${code}`)));
    });
    assert.match(output, /Proxy: +http:\/\/localhost:\d+ -> https:\/\/api\.anthropic\.com/);
    assert.match(output, /UI: +http:\/\/localhost:\d+/);
    assert.match(output, /Run Claude: +ANTHROPIC_BASE_URL=http:\/\/localhost:\d+ claude/);
  } finally {
    child.kill();
  }
});
