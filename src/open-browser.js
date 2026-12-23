// Opens the web UI in the default browser when `context-spy claude` starts an
// interactive session.

import { spawn } from 'node:child_process';

// Flags that make Claude Code print something and exit, or that run the
// session somewhere other than this terminal.
const NON_SESSION_FLAGS = new Set([
  '--print', '--help', '--version', '--bg', '--background', '--cloud', '--desktop',
]);

// The same for short flags, which can be combined, as in `-cp`. Only `-c`,
// `-h`, `-p`, and `-v` take no value, so only they can come before another one.
const NON_SESSION_SHORT_FLAGS = /^-c*[hpv]/;

// Claude Code's subcommands. If a later version adds one that isn't here, the
// only effect is that the browser opens for it.
const SUBCOMMANDS = new Set([
  'accept-program', 'agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install',
  'kill', 'logs', 'mcp', 'plugin', 'plugins', 'purge', 'respawn', 'rm', 'setup-token', 'stop',
  'ultrareview', 'update', 'upgrade',
]);

// Returns the command that opens a URL, or null if the browser must stay
// closed. `args` are Claude Code's arguments, and `isTerminal` says whether
// both stdin and stdout are terminals.
export function findOpener(args, { isTerminal, env = process.env, platform = process.platform }) {
  if (!isTerminal || env.CONTEXT_SPY_NO_BROWSER || !startsSession(args)) return null;
  // Over SSH, the browser would open on the remote machine.
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return null;
  if (platform === 'darwin') return 'open';
  // Without a display, xdg-open can fall back to a browser that runs in the
  // terminal.
  if (platform === 'linux' && (env.DISPLAY || env.WAYLAND_DISPLAY)) return 'xdg-open';
  return null;
}

function startsSession(args) {
  if (SUBCOMMANDS.has(args[0])) return false;
  // Everything after `--` is the prompt.
  const end = args.indexOf('--');
  const flags = end === -1 ? args : args.slice(0, end);
  return !flags.some((arg) => NON_SESSION_FLAGS.has(arg.split('=')[0]) || NON_SESSION_SHORT_FLAGS.test(arg));
}

// Opens `url` without waiting. Calls onFailure with a reason if that fails.
export function openBrowser(opener, url, onFailure) {
  const child = spawn(opener, [url], {
    // Claude Code owns the terminal: the opener must not write to it, and
    // Ctrl+C must not reach the opener. `detached` gives it its own session.
    stdio: 'ignore',
    detached: true,
  });
  child.on('error', (err) => onFailure(err.message));
  child.on('exit', (code) => {
    if (code) onFailure(`\`${opener}\` exited with code ${code}`);
  });
  child.unref();
}
