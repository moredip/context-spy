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
