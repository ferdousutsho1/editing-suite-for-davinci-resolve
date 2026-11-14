'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createResolveConnection } = require('../plugin/core/resolve-connection');

function fakeWI({ init = () => ({}), getResolve = () => Promise.resolve({ resolve: true }) } = {}) {
  const calls = { init: 0, getResolve: 0, cleanUp: 0 };
  return {
    calls,
    InitializePromise: () => { calls.init++; return init(); },
    GetResolvePromise: () => { calls.getResolve++; return getResolve(calls.getResolve); },
    CleanUp: () => { calls.cleanUp++; },
  };
}

const quiet = async (fn) => {
  const orig = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = orig; }
};

test('a connected Resolve is cached', async () => {
  const wi = fakeWI();
  const conn = createResolveConnection(wi, 'id');
  assert.deepEqual(await conn.getResolve(), { resolve: true });
  assert.deepEqual(await conn.getResolve(), { resolve: true });
  assert.equal(wi.calls.init, 1);
  assert.equal(wi.calls.getResolve, 1);
});

test('a rejected GetResolvePromise is not cached: the next call retries', async () => {
  const wi = fakeWI({ getResolve: (n) => (n === 1 ? Promise.reject(new Error('not ready')) : Promise.resolve({ ok: n })) });
  const conn = createResolveConnection(wi, 'id');
  await assert.rejects(conn.getResolve(), /not ready/);
  assert.deepEqual(await conn.getResolve(), { ok: 2 });
  assert.equal(wi.calls.getResolve, 2);
});

test('a null GetResolvePromise result is not cached: the next call retries', async () => {
  const wi = fakeWI({ getResolve: (n) => Promise.resolve(n === 1 ? null : { ok: n }) });
  const conn = createResolveConnection(wi, 'id');
  assert.equal(await conn.getResolve(), null);
  assert.deepEqual(await conn.getResolve(), { ok: 2 });
});

test('a failed InitializePromise is retried on the next call', async () => {
  let n = 0;
  const wi = fakeWI({ init: () => (++n === 1 ? null : {}) });
  const conn = createResolveConnection(wi, 'id');
  assert.equal(await quiet(() => conn.getResolve()), null);
  assert.deepEqual(await conn.getResolve(), { resolve: true });
  assert.equal(wi.calls.init, 2);
});

test('after cleanup nothing (re)initializes, and CleanUp runs once', async () => {
  const wi = fakeWI();
  const conn = createResolveConnection(wi, 'id');
  await conn.getResolve();
  conn.cleanup();
  conn.cleanup();
  assert.equal(wi.calls.cleanUp, 1);
  assert.equal(await conn.getResolve(), null);
  assert.equal(wi.calls.init, 1);
});

test('cleanup before any connection does not call CleanUp, and blocks later connections', async () => {
  const wi = fakeWI();
  const conn = createResolveConnection(wi, 'id');
  conn.cleanup();
  assert.equal(wi.calls.cleanUp, 0);
  assert.equal(await conn.getResolve(), null);
  assert.equal(wi.calls.init, 0);
});
