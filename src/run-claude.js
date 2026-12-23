// Runs Claude Code as a child process that shares this terminal.

import { spawn } from 'node:child_process';
import { constants } from 'node:os';

// Starts `claude` with the proxy as its API address. Resolves with the exit
// code to use once it exits, or rejects if it can't be started. Calls onStart
// once it has started.
export function runClaude(args, { proxyPort, onStart = () => {}, env = process.env }) {
  return new Promise((resolve, reject) => {
    let child;
    const forward = (signal) => child.kill(signal);
    // Ctrl+C sends SIGINT to this process as well as to Claude Code, which
    // decides what it means. Exiting here would take the proxy away from it.
    const handlers = { SIGINT: () => {}, SIGTERM: forward, SIGHUP: forward };
    for (const [signal, handler] of Object.entries(handlers)) process.on(signal, handler);
    const removeHandlers = () => {
      for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler);
    };

    child = spawn('claude', args, {
      stdio: 'inherit',
      // The proxy listens on this address only. `localhost` can also mean
      // ::1, where another program might have the same port.
      env: { ...env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxyPort}` },
    });
    child.on('spawn', onStart);
    child.on('error', (err) => {
      // An error after the start, such as a signal that can't be sent,
      // doesn't mean that Claude Code has stopped.
      if (child.pid !== undefined) return;
      removeHandlers();
      reject(err);
    });
    child.on('exit', (code, signal) => {
      removeHandlers();
      // The shell convention for a process that a signal killed.
      resolve(code ?? 128 + constants.signals[signal]);
    });
  });
}
