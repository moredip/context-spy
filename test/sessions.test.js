import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  NO_SESSION,
  apiIdOf,
  createFailureReporter,
  createSessionsDir,
  isRecorded,
  fileNameFor,
  firstPromptOf,
  isSessionDirName,
  sessionDirName,
  timestampFromFileName,
} from '../src/sessions.js';
import { loadSampleCapture } from './helpers.js';

async function withDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'context-spy-sessions-'));
  try {
    return await fn(path.join(dir, 'sessions'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const SAMPLE_SESSION = 'e3a1f9c7-62b4-4d8e-9a15-7c0f2b6d8e43';
const OTHER_SESSION = '11111111-2222-4333-8444-555555555555';
const sample = await loadSampleCapture();
const byId = (id) => sample.exchanges.find((e) => e.id === id);

// A copy of a sample exchange that belongs to another session and starts later.
function moved(exchange, sessionId, timestamp) {
  const request = JSON.parse(exchange.requestBody);
  request.metadata.user_id = JSON.stringify({ session_id: sessionId });
  return { ...exchange, timestamp, requestBody: JSON.stringify(request) };
}

const withSession = (sessionId, extra = {}) => ({
  method: 'POST',
  path: '/v1/messages',
  timestamp: '2026-12-08T10:00:00.000Z',
  status: 200,
  durationMs: 5,
  state: 'complete',
  error: null,
  requestId: null,
  requestBody: JSON.stringify({ metadata: { user_id: JSON.stringify({ session_id: sessionId }) } }),
  responseBody: null,
  ...extra,
});

const modesApply = process.platform !== 'win32';

test('sessionDirName keeps a UUID and maps everything else to _no-session', () => {
  assert.equal(sessionDirName(SAMPLE_SESSION), SAMPLE_SESSION);
  for (const bad of [
    null,
    undefined,
    '../../etc',
    `../${SAMPLE_SESSION}`,
    SAMPLE_SESSION.toUpperCase(),
    NO_SESSION,
    `${SAMPLE_SESSION}x`,
    `${SAMPLE_SESSION}/..`,
  ]) {
    assert.equal(sessionDirName(bad), NO_SESSION, String(bad));
  }
});

test('isSessionDirName accepts a UUID and _no-session only', () => {
  assert.ok(isSessionDirName(SAMPLE_SESSION));
  assert.ok(isSessionDirName(NO_SESSION));
  assert.ok(!isSessionDirName('notes'));
  assert.ok(!isSessionDirName('../x'));
  assert.ok(!isSessionDirName(undefined));
});

test('apiIdOf reads the message id from a streamed response', () => {
  assert.equal(apiIdOf(byId(3)), 'msg_011ChoPis3yuaRPdQPentZ3s');
});

test('apiIdOf reads the message id from a response that is not streamed', () => {
  const body = JSON.stringify({ type: 'message', id: 'msg_abc', content: [] });
  assert.equal(apiIdOf({ responseBody: body, requestId: 'req_1' }), 'msg_abc');
});

test('apiIdOf reads the message id from an aborted stream', () => {
  const body = 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_cut","type":"message","role":"assistant","content":[]}}\n\n';
  assert.equal(apiIdOf({ responseBody: body, requestId: null }), 'msg_cut');
  assert.equal(apiIdOf(byId(8)), 'msg_011ChoPnQiKYbYDPKvWwgQD9');
});

test('apiIdOf falls back to the request id, then to null', () => {
  const error = byId(2);
  assert.equal(apiIdOf({ ...error, requestId: 'req_011Abc' }), 'req_011Abc');
  assert.equal(apiIdOf({ responseBody: null, requestId: null }), null);
  assert.equal(apiIdOf({ responseBody: null }), null);
});

test('apiIdOf rejects ids that are not safe file names', () => {
  const badMessage = JSON.stringify({ type: 'message', id: 'msg_../x', content: [] });
  assert.equal(apiIdOf({ responseBody: badMessage, requestId: 'req_ok1' }), 'req_ok1');
  assert.equal(apiIdOf({ responseBody: null, requestId: 'req_../x' }), null);
  assert.equal(apiIdOf({ responseBody: null, requestId: 'abc_123' }), null);
});

test('fileNameFor puts the time first and replaces colons', () => {
  const name = fileNameFor({ timestamp: '2026-12-08T18:56:21.104Z' }, 'msg_011ChoPis3yuaRPdQPentZ3s');
  assert.equal(name, '2026-12-08T18-56-21.104Z_msg_011ChoPis3yuaRPdQPentZ3s.json');
});

test('fileNameFor uses a local id when there is no api id', () => {
  const name = fileNameFor({ timestamp: '2026-12-08T18:56:21.104Z' }, null);
  assert.match(name, /^2026-12-08T18-56-21\.104Z_local-[0-9a-f]{8}\.json$/);
});

test('timestampFromFileName reverses the time part of a file name', () => {
  assert.equal(timestampFromFileName('2026-12-08T18-56-21.104Z_x.json'), '2026-12-08T18:56:21.104Z');
  const stamp = '2026-01-02T03:04:05.006Z';
  assert.equal(timestampFromFileName(fileNameFor({ timestamp: stamp }, 'req_1')), stamp);
  assert.equal(timestampFromFileName('notes.json'), null);
  assert.equal(timestampFromFileName('.2026-12-08T18-56-21.104Z_x.json'), null);
});

test('write puts a private file in the session directory and read returns it', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    const exchange = byId(3);
    const written = await sessions.write(exchange);
    assert.equal(written.session, SAMPLE_SESSION);
    assert.equal(written.name, '2026-12-08T01-29-38.311Z_msg_011ChoPis3yuaRPdQPentZ3s.json');
    assert.equal(written.path, path.join(dir, SAMPLE_SESSION, written.name));

    const file = JSON.parse(await readFile(written.path, 'utf8'));
    assert.equal(file.format, 'context-spy-exchange');
    assert.equal(file.version, 1);
    assert.equal(file.sessionId, SAMPLE_SESSION);
    assert.equal(file.apiId, 'msg_011ChoPis3yuaRPdQPentZ3s');
    assert.ok(!('id' in file.exchange));
    assert.equal(file.exchange.requestBody, exchange.requestBody);
    assert.equal(file.exchange.responseBody, exchange.responseBody);
    assert.equal(file.exchange.timestamp, exchange.timestamp);

    if (modesApply) {
      assert.equal((await stat(written.path)).mode & 0o777, 0o600);
      assert.equal((await stat(path.join(dir, SAMPLE_SESSION))).mode & 0o777, 0o700);
    }

    const read = await sessions.read(SAMPLE_SESSION);
    assert.equal(read.skipped, 0);
    assert.equal(read.startedAt, exchange.timestamp);
    assert.equal(read.exchanges.length, 1);
    assert.equal(read.exchanges[0].key, written.name.replace(/\.json$/, ''));
    assert.equal(read.exchanges[0].id, 1);
    assert.equal(read.exchanges[0].requestBody, exchange.requestBody);
  }));

test('creating the sessions object creates nothing on disk', () =>
  withDir(async (dir) => {
    createSessionsDir(dir);
    await assert.rejects(stat(dir), { code: 'ENOENT' });
  }));

test('write snapshots the exchange before it returns control', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    const exchange = { ...byId(3) };
    const pending = sessions.write(exchange);
    exchange.responseBody = 'changed';
    const written = await pending;
    assert.equal(JSON.parse(await readFile(written.path, 'utf8')).exchange.responseBody, byId(3).responseBody);
  }));

test('a session id that is not a UUID goes to _no-session and nothing escapes the directory', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    const written = await sessions.write(withSession('../escape'));
    assert.equal(written.session, NO_SESSION);
    assert.equal(written.path, path.join(dir, NO_SESSION, written.name));
    assert.equal(JSON.parse(await readFile(written.path, 'utf8')).sessionId, '../escape');
    assert.deepEqual(await readdir(dir), [NO_SESSION]);
    assert.deepEqual(await readdir(path.dirname(dir)), ['sessions']);
  }));

test('an exchange with no request body goes to _no-session', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    const written = await sessions.write(byId(1));
    assert.equal(written.session, NO_SESSION);
    assert.match(written.name, /_local-[0-9a-f]{8}\.json$/);
    const file = JSON.parse(await readFile(written.path, 'utf8'));
    assert.equal(file.sessionId, null);
    assert.equal(file.apiId, null);
    assert.equal((await sessions.read(NO_SESSION)).exchanges.length, 1);
  }));

test('writing the same exchange twice keeps both files', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    const a = await sessions.write(byId(3));
    const b = await sessions.write(byId(3));
    const c = await sessions.write(byId(3));
    assert.match(a.name, /Z_msg_011ChoPis3yuaRPdQPentZ3s\.json$/);
    assert.match(b.name, /Z_msg_011ChoPis3yuaRPdQPentZ3s-2\.json$/);
    assert.match(c.name, /-3\.json$/);
    const read = await sessions.read(SAMPLE_SESSION);
    assert.equal(read.exchanges.length, 3);
    assert.equal(read.skipped, 0);
  }));

test('a write leaves no temporary files behind', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    await sessions.write(byId(3));
    await sessions.write(byId(3));
    const names = await readdir(path.join(dir, SAMPLE_SESSION));
    assert.equal(names.length, 2);
    assert.ok(names.every((n) => !n.startsWith('.')));
  }));

test('read sorts by file name, numbers from 1, and skips bad files', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    for (const id of [7, 3, 5, 4]) await sessions.write(byId(id));
    const sessionDir = path.join(dir, SAMPLE_SESSION);
    const valid = JSON.parse(await readFile(path.join(sessionDir, (await readdir(sessionDir))[0]), 'utf8'));
    await writeFile(path.join(sessionDir, '2026-12-08T01-29-00.000Z_bad-json.json'), '{nope');
    await writeFile(path.join(sessionDir, '2026-12-08T01-29-01.000Z_other.json'), JSON.stringify({ ...valid, format: 'other' }));
    await writeFile(path.join(sessionDir, '2026-12-08T01-29-02.000Z_future.json'), JSON.stringify({ ...valid, version: 2 }));
    await writeFile(path.join(sessionDir, '2026-12-08T01-29-03.000Z_noexchange.json'), JSON.stringify({ ...valid, exchange: null }));
    await writeFile(path.join(sessionDir, '.2026-12-08T01-29-04.000Z_hidden.json'), JSON.stringify(valid));
    await writeFile(path.join(sessionDir, 'notes.txt'), 'hi');
    await writeFile(path.join(sessionDir, 'notes.json'), '{}');

    const read = await sessions.read(SAMPLE_SESSION);
    assert.deepEqual((await sessions.list())[0].lastSeen, byId(7).timestamp);
    assert.equal(read.skipped, 4);
    assert.deepEqual(
      read.exchanges.map((e) => e.timestamp),
      [3, 4, 5, 7].map((id) => byId(id).timestamp),
    );
    assert.deepEqual(read.exchanges.map((e) => e.id), [1, 2, 3, 4]);
    assert.equal(read.startedAt, byId(3).timestamp);
  }));

test('read rejects a bad session id and a missing session', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    await assert.rejects(sessions.read('../x'), { code: 'EBADSESSION' });
    await assert.rejects(sessions.read(undefined), { code: 'EBADSESSION' });
    await assert.rejects(sessions.read(OTHER_SESSION), { code: 'ENOENT' });
  }));

test('list is empty when the directory does not exist', () =>
  withDir(async (dir) => {
    assert.deepEqual(await createSessionsDir(dir).list(), []);
  }));

test('list summarizes each session, newest activity first', () =>
  withDir(async (dir) => {
    const sessions = createSessionsDir(dir);
    for (const e of sample.exchanges) await sessions.write(e);
    const later = moved(byId(4), OTHER_SESSION, '2026-12-09T09:00:00.000Z');
    await sessions.write(later);

    // Not sessions: a stray directory, a session directory with no exchanges, and a file.
    await mkdir(path.join(dir, 'notes'));
    await writeFile(path.join(dir, 'notes', 'x.json'), '{}');
    await mkdir(path.join(dir, '22222222-2222-4333-8444-555555555555'));
    await writeFile(path.join(dir, 'file.json'), '{}');

    const list = await sessions.list();
    assert.deepEqual(list, [
      {
        id: OTHER_SESSION,
        exchangeCount: 1,
        firstSeen: '2026-12-09T09:00:00.000Z',
        lastSeen: '2026-12-09T09:00:00.000Z',
        firstPrompt: 'Read retry.js and summarize it in one sentence.',
      },
      {
        id: SAMPLE_SESSION,
        exchangeCount: 7,
        firstSeen: byId(2).timestamp,
        lastSeen: byId(8).timestamp,
        firstPrompt: 'Read retry.js and summarize it in one sentence.',
      },
      {
        id: NO_SESSION,
        exchangeCount: 1,
        firstSeen: byId(1).timestamp,
        lastSeen: byId(1).timestamp,
        firstPrompt: null,
      },
    ]);
  }));

test('firstPromptOf strips reminders, collapses whitespace, and truncates', () => {
  const request = (content) =>
    JSON.stringify({ tools: [{ name: 'Read' }], messages: [{ role: 'user', content }] });
  const exchange = (content) => ({ method: 'POST', path: '/v1/messages', requestBody: request(content) });

  assert.equal(firstPromptOf(byId(4)), 'Read retry.js and summarize it in one sentence.');
  assert.equal(
    firstPromptOf(exchange([
      { type: 'text', text: '<system-reminder>\nsecret context\n</system-reminder>' },
      { type: 'text', text: '  Fix\n\n the   bug ' },
    ])),
    'Fix the bug',
  );
  assert.equal(firstPromptOf(exchange('<system-reminder>only this</system-reminder>')), null);
  assert.equal(
    firstPromptOf(exchange('<local-command-caveat>Caveat: ignore this.</local-command-caveat>\nFix the bug')),
    'Fix the bug',
  );
  // A message that's only a local command is skipped.
  const command = (name) => ({ role: 'user', content: `<command-name>${name}</command-name>\n<local-command-stdout>ok</local-command-stdout>` });
  assert.equal(
    firstPromptOf({
      method: 'POST',
      path: '/v1/messages',
      requestBody: JSON.stringify({
        tools: [{ name: 'Read' }],
        messages: [command('/model'), { role: 'assistant', content: 'ok' }, { role: 'user', content: 'Fix the bug' }],
      }),
    }),
    'Fix the bug',
  );

  const long = firstPromptOf(exchange('a'.repeat(300)));
  assert.equal(long, `${'a'.repeat(120)}…`);
  assert.equal(firstPromptOf(exchange('b'.repeat(120))), 'b'.repeat(120));
});

test('firstPromptOf is null for requests that are not the main conversation', () => {
  assert.equal(firstPromptOf(byId(1)), null);
  assert.equal(firstPromptOf(byId(2)), null);
  assert.equal(firstPromptOf({ method: 'POST', path: '/v1/messages', requestBody: 'not json' }), null);
});

test('the failure reporter logs the first failure, then only at powers of ten', () => {
  const logged = [];
  const report = createFailureReporter((message) => logged.push(message));
  for (let i = 0; i < 1000; i++) report(new Error('disk full'));
  assert.deepEqual(logged, [
    "context-spy: couldn't record an exchange: disk full\ncontext-spy: recording continues; further failures are counted, not shown.",
    "context-spy: 10 exchanges couldn't be recorded so far.",
    "context-spy: 100 exchanges couldn't be recorded so far.",
    "context-spy: 1000 exchanges couldn't be recorded so far.",
  ]);
});

test('connectivity checks are not recorded', () => {
  for (const path of ['/api/hello', '/api/hello?x=1']) assert.equal(isRecorded({ method: 'HEAD', path }), false, path);
  for (const path of ['/v1/messages', '/v1/messages?beta=true', '/api/hello/more', '/v1/api/hello']) assert.equal(isRecorded({ method: 'POST', path }), true, path);
});
