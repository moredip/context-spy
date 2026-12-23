import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBaseUrlSettings } from '../src/base-url-check.js';

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));

// Runs fn with a temporary directory that holds an empty config directory and
// a project, and a function that writes a file relative to it.
function withProject(fn) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'context-spy-base-url-')));
  const write = (name, content) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };
  const cwd = path.join(root, 'project');
  mkdirSync(path.join(cwd, 'sub', 'deeper'), { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: path.join(root, 'config') };
  try {
    return fn({ root, cwd, env, write });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const SETS_IT = { env: { ANTHROPIC_BASE_URL: 'http://gateway.example' } };

test('finds nothing when the variable is not set anywhere', () =>
  withProject(({ cwd, env, write }) => {
    write('config/settings.json', { env: { OTHER: '1' } });
    write('project/.claude/settings.json', { model: 'opus' });
    assert.deepEqual(findBaseUrlSettings({ env, cwd }), []);
  }));

test('finds the variable in the environment, unless it is empty', () =>
  withProject(({ cwd, env }) => {
    assert.deepEqual(findBaseUrlSettings({ env: { ...env, ANTHROPIC_BASE_URL: 'http://x' }, cwd }), ['the environment']);
    assert.deepEqual(findBaseUrlSettings({ env: { ...env, ANTHROPIC_BASE_URL: '' }, cwd }), []);
  }));

test('finds the variable in user, project, and local settings', () =>
  withProject(({ cwd, env, write }) => {
    const files = [
      write('config/settings.json', SETS_IT),
      write('project/.claude/settings.json', SETS_IT),
      write('project/.claude/settings.local.json', SETS_IT),
    ];
    assert.deepEqual(findBaseUrlSettings({ env, cwd }), files);
  }));

test('an empty value in a settings file counts', () =>
  withProject(({ cwd, env, write }) => {
    const file = write('config/settings.json', { env: { ANTHROPIC_BASE_URL: '' } });
    assert.deepEqual(findBaseUrlSettings({ env, cwd }), [file]);
  }));

test('ignores settings files that Claude Code cannot parse', () =>
  withProject(({ cwd, env, write }) => {
    write('config/settings.json', '{ not json');
    write('project/.claude/settings.json', 'null');
    assert.deepEqual(findBaseUrlSettings({ env, cwd }), []);
  }));

test('from a subdirectory, finds local settings at the repository root but not project settings', () =>
  withProject(({ root, env, write }) => {
    const local = write('project/.claude/settings.local.json', SETS_IT);
    write('project/.claude/settings.json', SETS_IT);
    const cwd = path.join(root, 'project', 'sub', 'deeper');
    assert.deepEqual(findBaseUrlSettings({ env, cwd }), []);
    mkdirSync(path.join(root, 'project', '.git'));
    assert.deepEqual(findBaseUrlSettings({ env, cwd }), [local]);
  }));

test('from a linked worktree, finds local settings in the main repository', () =>
  withProject(({ root, env, write }) => {
    const local = write('project/.claude/settings.local.json', SETS_IT);
    write('project/.git/worktrees/wt/commondir', '../..\n');
    write('wt/.git', `gitdir: ${path.join(root, 'project/.git/worktrees/wt')}\n`);
    assert.deepEqual(findBaseUrlSettings({ env, cwd: path.join(root, 'wt') }), [local]);
  }));

test('"context-spy claude" names the places, says it is unsupported, and exits non-zero', () =>
  withProject(({ root, cwd, env, write }) => {
    const file = write('config/settings.json', SETS_IT);
    const marker = path.join(root, 'started');
    const claude = write('bin/claude', `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(marker)}, '')`);
    chmodSync(claude, 0o755);
    const result = spawnSync(process.execPath, [SERVER, 'claude'], {
      cwd,
      encoding: 'utf8',
      timeout: 5000,
      env: { ...env, PATH: path.join(root, 'bin'), ANTHROPIC_BASE_URL: 'http://gateway.example' },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /the environment/);
    assert.ok(result.stderr.includes(file));
    assert.match(result.stderr, /doesn't support an existing value yet/);
    assert.equal(existsSync(marker), false);
  }));
