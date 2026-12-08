import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';

test('add creates a pending exchange with increasing ids', () => {
  const store = createStore();
  const first = store.add({ method: 'POST', path: '/v1/messages' });
  const second = store.add({ method: 'GET', path: '/' });
  assert.equal(first.id, 1);
  assert.equal(second.id, 2);
  assert.equal(first.state, 'pending');
  assert.equal(first.status, null);
  assert.equal(first.requestId, null);
  assert.match(first.timestamp, /^\d{4}-\d\d-\d\dT.*Z$/);
});

test('update merges fields into an exchange', () => {
  const store = createStore();
  const { id } = store.add({ method: 'POST', path: '/v1/messages' });
  store.update(id, { status: 200, state: 'complete' });
  assert.deepEqual(
    { status: store.list()[0].status, state: store.list()[0].state },
    { status: 200, state: 'complete' },
  );
});

test('the oldest exchanges are dropped past the limit', () => {
  const store = createStore({ maxExchanges: 3 });
  for (let i = 0; i < 5; i++) store.add({ method: 'GET', path: `/${i}` });
  assert.deepEqual(store.list().map((ex) => ex.id), [3, 4, 5]);
  // Updating a dropped exchange does nothing.
  assert.equal(store.update(1, { state: 'complete' }), undefined);
});

test('snapshot matches the sample capture shape', () => {
  const store = createStore();
  store.add({ method: 'GET', path: '/' });
  const snapshot = store.snapshot();
  assert.equal(typeof snapshot.startedAt, 'string');
  assert.equal(snapshot.exchanges.length, 1);
});

test('onFinish fires once, when an exchange stops being pending', () => {
  const finished = [];
  const store = createStore({ onFinish: (ex) => finished.push(ex) });
  const { id } = store.add({ method: 'POST', path: '/v1/messages' });
  store.update(id, { status: 200 });
  assert.equal(finished.length, 0);
  store.update(id, { state: 'complete', responseBody: 'done' });
  assert.equal(finished.length, 1);
  assert.equal(finished[0].id, id);
  assert.equal(finished[0].state, 'complete');
  assert.equal(finished[0].status, 200);
  assert.equal(finished[0].responseBody, 'done');
  store.update(id, { durationMs: 5 });
  store.update(id, { state: 'error' });
  assert.equal(finished.length, 1);
});

test('a throwing onFinish does not break update', () => {
  const store = createStore({ onFinish: () => { throw new Error('boom'); } });
  const { id } = store.add({ method: 'GET', path: '/' });
  assert.doesNotThrow(() => store.update(id, { state: 'complete' }));
  assert.equal(store.list()[0].state, 'complete');
});

test('pending returns copies of the pending exchanges, oldest first', () => {
  const store = createStore();
  const a = store.add({ method: 'GET', path: '/a' });
  const b = store.add({ method: 'GET', path: '/b' });
  const c = store.add({ method: 'GET', path: '/c' });
  store.update(b.id, { state: 'complete' });
  const pending = store.pending();
  assert.deepEqual(pending.map((ex) => ex.id), [a.id, c.id]);
  pending[0].path = 'changed';
  assert.equal(store.list()[0].path, '/a');
});
