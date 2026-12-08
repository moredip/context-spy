import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCaptureDir, isCaptureName } from '../src/captures.js';

async function withDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'xray-captures-'));
  try {
    return await fn(path.join(dir, 'captures'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const snapshot = { startedAt: '2026-12-08T00:00:00.000Z', exchanges: [{ id: 1, method: 'GET', path: '/' }] };

test('list is empty when the directory does not exist yet', () =>
  withDir(async (dir) => {
    assert.deepEqual(await createCaptureDir(dir).list(), []);
  }));

test('save writes a private file that load reads back', () =>
  withDir(async (dir) => {
    const captures = createCaptureDir(dir);
    const saved = await captures.save(snapshot);
    assert.match(saved.name, /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.json$/);
    assert.equal(saved.path, path.join(dir, saved.name));
    assert.equal(saved.exchangeCount, 1);

    const loaded = await captures.load(saved.name);
    assert.equal(loaded.format, 'session-xray-capture');
    assert.equal(loaded.version, 1);
    assert.equal(loaded.startedAt, snapshot.startedAt);
    assert.deepEqual(loaded.exchanges, snapshot.exchanges);

    if (process.platform !== 'win32') {
      assert.equal((await stat(saved.path)).mode & 0o777, 0o600);
      assert.equal((await stat(dir)).mode & 0o777, 0o700);
    }
  }));

test('saving twice in the same second never overwrites', () =>
  withDir(async (dir) => {
    const captures = createCaptureDir(dir);
    const [a, b] = [await captures.save(snapshot), await captures.save({ ...snapshot, exchanges: [] })];
    assert.notEqual(a.name, b.name);
    assert.equal((await captures.load(a.name)).exchanges.length, 1);
    assert.equal((await captures.list()).length, 2);
  }));

test('list shows only capture files, newest first', () =>
  withDir(async (dir) => {
    const captures = createCaptureDir(dir);
    const first = await captures.save(snapshot);
    await writeFile(path.join(dir, '.hidden.json'), '{}');
    await writeFile(path.join(dir, 'notes.txt'), 'hi');
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(path.join(dir, 'zzz-later.json'), JSON.stringify(snapshot));
    const list = await captures.list();
    assert.deepEqual(list.map((c) => c.name), ['zzz-later.json', first.name]);
    assert.equal(typeof list[0].size, 'number');
  }));

test('load refuses bad names, missing files, and non-captures', () =>
  withDir(async (dir) => {
    const captures = createCaptureDir(dir);
    await captures.save(snapshot);
    await writeFile(path.join(dir, 'other.json'), '{"hello": 1}');
    await assert.rejects(captures.load('../secret.json'), { code: 'EBADNAME' });
    await assert.rejects(captures.load('missing.json'), { code: 'ENOENT' });
    await assert.rejects(captures.load('other.json'), { code: 'EBADCAPTURE' });
  }));

test('isCaptureName accepts plain JSON file names only', () => {
  for (const name of ['2026-12-08T10-00-00.json', 'my_capture.v2.json']) assert.ok(isCaptureName(name), name);
  for (const name of ['../x.json', 'a/b.json', '.x.json', 'x.txt', '', 'x.json\0', 'a\\b.json']) assert.ok(!isCaptureName(name), name);
});

test('a saved file is plain JSON', () =>
  withDir(async (dir) => {
    const saved = await createCaptureDir(dir).save(snapshot);
    assert.equal(JSON.parse(await readFile(saved.path, 'utf8')).exchanges[0].path, '/');
  }));
