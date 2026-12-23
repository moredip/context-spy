#!/usr/bin/env node
// Entry point: starts the proxy and the UI server, which share one store.
// `context-spy claude` also runs Claude Code through them.

import { createStore } from './store.js';
import { createProxyServer } from './proxy.js';
import { createUiServer } from './ui-server.js';
import { findBaseUrlSettings } from './base-url-check.js';
import { runClaude } from './run-claude.js';
import { findOpener, openBrowser } from './open-browser.js';
import { createSessionsDir, DEFAULT_SESSIONS_DIR, createFailureReporter, isRecorded } from './sessions.js';

// Both servers listen on the loopback interface only. The proxy carries your
// credentials in plain HTTP, and the UI shows your prompts and code.
const HOST = '127.0.0.1';

const USAGE = `Usage:
  context-spy                   Start the proxy and the web UI.
  context-spy claude [args...]  Run Claude Code through context-spy. Arguments
                                after "claude" go to Claude Code unchanged.`;

const [command, ...commandArgs] = process.argv.slice(2);
if (command !== undefined && command !== 'claude') {
  console.error(`context-spy: unknown command "${command}".\n\n${USAGE}`);
  process.exit(1);
}
const wrapping = command === 'claude';
if (wrapping) refuseExistingBaseUrl();

// The wrapper picks free ports, so that several can run at the same time.
const config = {
  proxyPort: readPort('CONTEXT_SPY_PROXY_PORT', wrapping ? 0 : 8787),
  uiPort: readPort('CONTEXT_SPY_UI_PORT', wrapping ? 0 : 8788),
  upstream: readUpstream('CONTEXT_SPY_UPSTREAM', 'https://api.anthropic.com'),
  sessionsDir: process.env.CONTEXT_SPY_SESSIONS_DIR || DEFAULT_SESSIONS_DIR,
};

const sessions = createSessionsDir(config.sessionsDir);
// While Claude Code draws its screen, a log message would garble it, so the
// wrapper holds messages until Claude Code exits.
const heldMessages = [];
const reportFailure = createFailureReporter(wrapping ? (message) => heldMessages.push(message) : console.error);
const writes = new Set();
let recordedCount = 0;
const store = createStore({
  onFinish: (exchange) => {
    if (isRecorded(exchange)) record(exchange);
  },
});
const ports = {};
const started = [];

// Start the proxy first, so the UI can show the port it got.
await start('proxy', config.proxyPort, () => createProxyServer({ store, upstream: config.upstream }));
await start('UI', config.uiPort, () => createUiServer({ store, proxyPort: ports.proxy, sessions }));

if (wrapping) {
  process.exit(await wrapClaude());
} else {
  console.log(`context-spy
Proxy:       http://localhost:${ports.proxy} -> ${config.upstream}
UI:          http://localhost:${ports.UI}
Sessions:    ${config.sessionsDir}
Run Claude:  ANTHROPIC_BASE_URL=http://localhost:${ports.proxy} claude`);
}

// Runs Claude Code, then stops both servers. Returns the exit code to use.
// Prints only to stderr, because stdout belongs to Claude Code.
async function wrapClaude() {
  const uiUrl = `http://localhost:${ports.UI}`;
  console.error(`context-spy: to watch this session, open ${uiUrl}`);
  const opener = findOpener(commandArgs, { isTerminal: process.stdin.isTTY && process.stdout.isTTY });
  // Wait until Claude Code has started. If it can't start, the UI stops.
  const onStart = () => {
    if (opener) openBrowser(opener, uiUrl, reportBrowserFailure);
  };
  let exitCode;
  try {
    exitCode = await runClaude(commandArgs, { proxyPort: ports.proxy, onStart });
  } catch (err) {
    const notFound = err.code === 'ENOENT';
    console.error(
      notFound
        ? "context-spy: couldn't find `claude` on your PATH. Install Claude Code, then try again."
        : `context-spy: couldn't start \`claude\`: ${err.message}`,
    );
    exitCode = notFound ? 127 : 126;
  }
  await stopServers();
  for (const message of heldMessages) console.error(message);
  if (recordedCount > 0) {
    console.error('context-spy: the session is recorded. To see it again, run `npx context-spy`.');
  }
  return exitCode;
}

function reportBrowserFailure(reason) {
  heldMessages.push(
    `context-spy: couldn't open the web UI in your browser: ${reason}. To open it yourself next time, set CONTEXT_SPY_UI_PORT to a port of your choice.`,
  );
}

// Stops both servers, even if a browser is still connected, and waits until
// every exchange is on disk.
async function stopServers() {
  await Promise.all(
    started.map((server) => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    })),
  );
  // Closing a connection aborts its exchange, but the abort can arrive after
  // the server reports that it's closed. The time limit is a safety net.
  const deadline = Date.now() + 1000;
  while (store.pending().length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await Promise.all(writes);
}

function record(exchange) {
  const write = sessions
    .write(exchange)
    .then(() => recordedCount++, reportFailure)
    .finally(() => writes.delete(write));
  writes.add(write);
}

function refuseExistingBaseUrl() {
  const places = findBaseUrlSettings();
  if (places.length === 0) return;
  console.error(`context-spy: ANTHROPIC_BASE_URL is already set in:
${places.map((place) => `  - ${place}`).join('\n')}
"context-spy claude" sets it to the proxy's address, and doesn't support an existing value yet.
To continue, remove the existing setting.`);
  process.exit(1);
}

async function start(name, port, create) {
  const server = create();
  started.push(server);
  try {
    ports[name] = await listen(server, port);
  } catch (err) {
    const reason = err.code === 'EADDRINUSE' ? 'the port is already in use' : err.message;
    console.error(`context-spy: couldn't start the ${name} server on port ${port}: ${reason}.`);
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
    console.error(`context-spy: ${name} must be a port number from 0 to 65535, not "${value}".`);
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
    console.error(`context-spy: ${name} must be an http or https URL, not "${value}".`);
    process.exit(1);
  }
  return url.origin + url.pathname.replace(/\/$/, '');
}
