// Shared helpers for the tests. Not a test file itself: `npm test` only
// runs files that match test/*.test.js.

import http from 'node:http';

// Starts a server on a random free port and returns that port.
export function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

export function close(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}

// Sends a request and collects the raw response bytes. Uses `http.request`
// rather than `fetch` so compressed bodies aren't decoded for us.
export function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

// Collects a request's body.
export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Polls until `check` returns a truthy value, then returns it.
export async function waitFor(check, { timeoutMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

// Loads the sample capture from test/fixtures/sample-data.js. The file is a
// browser script that sets window.SAMPLE_CAPTURE, so run it in a sandbox.
export async function loadSampleCapture() {
  const { readFile } = await import('node:fs/promises');
  const vm = await import('node:vm');
  const source = await readFile(new URL('./fixtures/sample-data.js', import.meta.url), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox);
  // Round-trip through JSON so the objects belong to this realm, which
  // deepEqual requires.
  return JSON.parse(JSON.stringify(sandbox.window.SAMPLE_CAPTURE));
}
