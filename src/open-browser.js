// Opens the web UI in the default browser.

import { spawn } from 'node:child_process';

// Opens `url` without waiting. Calls onFailure with a reason if that fails.
export function openBrowser(url, onFailure) {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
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
