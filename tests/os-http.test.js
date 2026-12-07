'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHttp } = require('../plugin/apps/open-shelf/http');

function res(status, body, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (lower[k.toLowerCase()] === undefined ? null : lower[k.toLowerCase()]) },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

test('getJson answers from the cache within 24 h and refetches after', async () => {
  let t = 1000;
  const fetch = fakeFetch((url, init, n) => res(200, { n }));
  const http = createHttp({ fetch, now: () => t });
  assert.deepEqual(await http.getJson('https://x.test/a'), { n: 1 });
  t += 23 * 3600e3;
  assert.deepEqual(await http.getJson('https://x.test/a'), { n: 1 });
  assert.equal(fetch.calls.length, 1);
  t += 2 * 3600e3;
  assert.deepEqual(await http.getJson('https://x.test/a'), { n: 2 });
  assert.equal(fetch.calls.length, 2);
});

test('getJson with cache: false always fetches and does not store', async () => {
  const fetch = fakeFetch((url, init, n) => res(200, { n }));
  const http = createHttp({ fetch, now: () => 0 });
  await http.getJson('https://x.test/a', { cache: false });
  await http.getJson('https://x.test/a', { cache: false });
  assert.equal(fetch.calls.length, 2);
  await http.getJson('https://x.test/a');
  assert.equal(fetch.calls.length, 3);
});

test('the cache evicts the least recently used entry beyond 500', async () => {
  const fetch = fakeFetch((url) => res(200, { url }));
  const http = createHttp({ fetch, now: () => 0 });
  await http.getJson('https://x.test/0');
  for (let i = 1; i <= 500; i++) {
    await http.getJson(`https://x.test/${i}`);
    if (i === 499) await http.getJson('https://x.test/0'); // touch 0 so 1 is the oldest
  }
  const before = fetch.calls.length;
  await http.getJson('https://x.test/0');
  assert.equal(fetch.calls.length, before, '0 is still cached');
  await http.getJson('https://x.test/1');
  assert.equal(fetch.calls.length, before + 1, '1 was evicted');
});

test('a failed request is not cached', async () => {
  let ok = false;
  const fetch = fakeFetch(() => (ok ? res(200, { fine: true }) : res(500, 'boom')));
  const http = createHttp({ fetch, now: () => 0 });
  await assert.rejects(http.getJson('https://x.test/a'), { code: 'HTTP_500' });
  ok = true;
  assert.deepEqual(await http.getJson('https://x.test/a'), { fine: true });
});

test('429 with Retry-After: 30 is RATE_LIMITED with retryAfterSec 30', async () => {
  const http = createHttp({ fetch: fakeFetch(() => res(429, '', { 'Retry-After': '30' })) });
  await assert.rejects(http.getJson('https://x.test/a'), (e) => {
    assert.equal(e.code, 'RATE_LIMITED');
    assert.equal(e.retryAfterSec, 30);
    return true;
  });
});

test('429 without Retry-After defaults to 60 seconds', async () => {
  const http = createHttp({ fetch: fakeFetch(() => res(429, '')) });
  await assert.rejects(http.getJson('https://x.test/a'), { code: 'RATE_LIMITED', retryAfterSec: 60 });
});

test('429 with an HTTP-date Retry-After becomes seconds from now', async () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const http = createHttp({
    fetch: fakeFetch(() => res(429, '', { 'Retry-After': new Date(now + 45000).toUTCString() })),
    now: () => now,
  });
  await assert.rejects(http.getJson('https://x.test/a'), { code: 'RATE_LIMITED', retryAfterSec: 45 });
});

test('status codes map to error codes', async () => {
  const cases = { 401: 'KEY_REJECTED', 403: 'KEY_REJECTED', 404: 'NOT_FOUND', 500: 'HTTP_500', 418: 'HTTP_418' };
  for (const [status, code] of Object.entries(cases)) {
    const http = createHttp({ fetch: fakeFetch(() => res(Number(status), '')) });
    await assert.rejects(http.getJson('https://x.test/' + status), { code }, status);
  }
});

test('a body that is not JSON is BAD_JSON', async () => {
  const http = createHttp({ fetch: fakeFetch(() => res(200, '<html>nope</html>')) });
  await assert.rejects(http.getJson('https://x.test/a'), { code: 'BAD_JSON' });
});

test('no answer within timeoutMs is TIMEOUT, and the request is aborted', async () => {
  let signal;
  const fetch = (url, init) => new Promise(() => { signal = init.signal; });
  const http = createHttp({ fetch, timeoutMs: 20 });
  await assert.rejects(http.getJson('https://x.test/a'), { code: 'TIMEOUT' });
  assert.equal(signal.aborted, true);
});

test('a network failure is NETWORK', async () => {
  const http = createHttp({ fetch: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(http.getJson('https://x.test/a'), { code: 'NETWORK' });
});

test('error messages never carry the URL or headers', async () => {
  const url = 'https://x.test/a?api_key=SECRET123';
  const headers = { Authorization: 'SECRET456' };
  const fetches = [
    () => res(429, '', { 'Retry-After': '5' }), () => res(401, ''), () => res(404, ''), () => res(503, ''),
    () => res(200, 'not json'), () => { throw new Error(`failed ${url} SECRET456`); },
  ];
  for (const handler of fetches) {
    const http = createHttp({ fetch: fakeFetch(handler) });
    await assert.rejects(http.getJson(url, { headers }), (e) => {
      assert.doesNotMatch(e.message, /SECRET|x\.test|https?:/);
      return true;
    });
  }
  const slow = createHttp({ fetch: () => new Promise(() => {}), timeoutMs: 10 });
  await assert.rejects(slow.getJson(url, { headers }), (e) => !/SECRET|x\.test/.test(e.message));
});

test('requests send the user agent, and caller headers win over the defaults', async () => {
  const fetch = fakeFetch(() => res(200, {}));
  const http = createHttp({ fetch });
  await http.getJson('https://x.test/a', { headers: { Authorization: 'k' } });
  assert.equal(fetch.calls[0].init.headers['User-Agent'], 'EditingSuite/1.0 (DaVinci Resolve workflow plugin)');
  assert.equal(fetch.calls[0].init.headers.Authorization, 'k');
  assert.equal(fetch.calls[0].init.method, 'GET');
});

test('postForm sends a urlencoded POST and is never cached', async () => {
  const fetch = fakeFetch((url, init, n) => res(200, { n }));
  const http = createHttp({ fetch, now: () => 0 });
  const a = await http.postForm('https://x.test/token', { code: 'a b', grant_type: 'authorization_code' });
  const b = await http.postForm('https://x.test/token', { code: 'a b', grant_type: 'authorization_code' });
  assert.deepEqual([a.n, b.n], [1, 2]);
  const { init } = fetch.calls[0];
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(init.body, 'code=a+b&grant_type=authorization_code');
});

test('postForm maps errors like getJson', async () => {
  const http = createHttp({ fetch: fakeFetch(() => res(401, '')) });
  await assert.rejects(http.postForm('https://x.test/token', { a: 1 }), { code: 'KEY_REJECTED' });
});

test('getJson with noStore asks fetch for cache: no-store; by default it does not', async () => {
  const fetch = fakeFetch((url, init, n) => res(200, { n }));
  const http = createHttp({ fetch, now: () => 0 });
  await http.getJson('https://x.test/a', { cache: false, noStore: true });
  await http.getJson('https://x.test/b', { cache: false });
  assert.equal(fetch.calls[0].init.cache, 'no-store');
  assert.equal(fetch.calls[1].init.cache, undefined);
});
