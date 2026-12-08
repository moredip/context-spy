// Entry point: starts the proxy and the UI server, which share one store.

import { createStore } from './store.js';
import { createProxyServer } from './proxy.js';
import { createUiServer } from './ui-server.js';
import { createCaptureDir, DEFAULT_CAPTURE_DIR } from './captures.js';
import { createSessionsDir, DEFAULT_SESSIONS_DIR, createFailureReporter } from './sessions.js';

// Both servers listen on the loopback interface only. The proxy carries your
// credentials in plain HTTP, and the UI shows your prompts and code.
const HOST = '127.0.0.1';

const config = {
  proxyPort: readPort('XRAY_PROXY_PORT', 8787),
  uiPort: readPort('XRAY_UI_PORT', 8788),
  upstream: readUpstream('XRAY_UPSTREAM', 'https://api.anthropic.com'),
  captureDir: process.env.XRAY_CAPTURE_DIR || DEFAULT_CAPTURE_DIR,
  sessionsDir: process.env.XRAY_SESSIONS_DIR || DEFAULT_SESSIONS_DIR,
};

const sessions = createSessionsDir(config.sessionsDir);
const reportFailure = createFailureReporter();
const store = createStore({ onFinish: (exchange) => sessions.write(exchange).catch(reportFailure) });
const ports = {};
const started = [];

// Start the proxy first, so the UI can show the port it got.
await start('proxy', config.proxyPort, () => createProxyServer({ store, upstream: config.upstream }));
await start('UI', config.uiPort, () => createUiServer({ store, proxyPort: ports.proxy, captures: createCaptureDir(config.captureDir), sessions }));

console.log(`session-xray
Proxy:       http://localhost:${ports.proxy} -> ${config.upstream}
UI:          http://localhost:${ports.UI}
Sessions:    ${config.sessionsDir}
Captures:    ${config.captureDir}
Run Claude:  ANTHROPIC_BASE_URL=http://localhost:${ports.proxy} claude`);

async function start(name, port, create) {
  const server = create();
  started.push(server);
  try {
    ports[name] = await listen(server, port);
  } catch (err) {
    const reason = err.code === 'EADDRINUSE' ? 'the port is already in use' : err.message;
    console.error(`session-xray: couldn't start the ${name} server on port ${port}: ${reason}.`);
    for (const s of started) s.close();
    process.exit(1);
  }
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

function readPort(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`session-xray: ${name} must be a port number from 0 to 65535, not "${value}".`);
    process.exit(1);
  }
  return port;
}

function readUpstream(name, fallback) {
  const value = process.env[name] || fallback;
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    console.error(`session-xray: ${name} must be an http or https URL, not "${value}".`);
    process.exit(1);
  }
  return url.origin + url.pathname.replace(/\/$/, '');
}
