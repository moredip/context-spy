import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));

for (const arg of ['cluade', '--help', '']) {
  test(`rejects the unknown command "${arg}" with a usage message`, () => {
    const result = spawnSync(process.execPath, [SERVER, arg], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(`unknown command "${arg}"`));
    assert.match(result.stderr, /context-spy claude \[args\.\.\.\]/);
  });
}
