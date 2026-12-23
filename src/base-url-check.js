// Finds places where ANTHROPIC_BASE_URL is already set. The wrapper command
// sets that variable itself, so an existing value would be lost, or would win
// and send Claude Code's traffic past the proxy.

import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const NAME = 'ANTHROPIC_BASE_URL';

// Returns a description of each place that sets the variable. Doesn't cover
// managed settings or Claude Code's --settings argument.
export function findBaseUrlSettings({ env = process.env, cwd = process.cwd() } = {}) {
  const found = env[NAME] ? ['the environment'] : [];
  for (const file of settingsFiles(env, cwd)) {
    if (setsBaseUrl(file)) found.push(file);
  }
  return found;
}

// Claude Code reads project settings from the current directory only. It reads
// local settings from there and from the root of the main git repository, even
// when it runs in a subdirectory or a linked worktree.
function settingsFiles(env, cwd) {
  const files = [
    path.join(env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), 'settings.json'),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(cwd, '.claude', 'settings.local.json'),
  ];
  const root = mainRepositoryRoot(cwd);
  if (root) files.push(path.join(root, '.claude', 'settings.local.json'));
  return new Set(files.map((file) => path.resolve(file)));
}

// An empty value counts: it overrides the wrapper's value, so Claude Code
// goes straight to the Anthropic API. Claude Code ignores a file that it can't
// read or parse, so this does too.
function setsBaseUrl(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'))?.env?.[NAME];
    return value !== undefined && value !== null;
  } catch {
    return false;
  }
}

function mainRepositoryRoot(cwd) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    const stats = statSync(dotGit, { throwIfNoEntry: false });
    if (stats) return stats.isFile() ? (worktreeMainRoot(dotGit) ?? dir) : dir;
    if (dir === path.dirname(dir)) return null;
  }
}

// In a linked worktree, .git is a file that names the worktree's git
// directory, and `commondir` in there leads to the main repository's .git.
// Returns null for other .git files, such as a submodule's.
function worktreeMainRoot(dotGitFile) {
  try {
    const gitDir = path.resolve(
      path.dirname(dotGitFile),
      readFileSync(dotGitFile, 'utf8').replace(/^gitdir:/, '').trim(),
    );
    const commonDir = path.resolve(gitDir, readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
    return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : null;
  } catch {
    return null;
  }
}
