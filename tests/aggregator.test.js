'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAggregator } = require('../plugin/apps/open-shelf/aggregator');
const { named, fromCc } = require('../plugin/apps/open-shelf/licence');

const FREE = named('pexels');
const NC = fromCc('by-nc');
const CREDIT = fromCc('by');

function item(source, n, extra = {}) {
  return {
    source, sourceId: String(n), category: 'video', title: `${source}${n}`, creator: '', creatorUrl: '',
    sourceUrl: '', thumbnail: '', preview: null, waveform: null, duration: 10, width: 1920, height: 1080,
    licence: FREE, renditions: [], ...extra,
  };
}

// An adapter whose pages are given up front: pages[p - 1] is what page p returns.
function adapter(id, pages, extra = {}) {
  const a = {
    id, name: id.toUpperCase(), categories: ['video', 'image'], keyFields: [], keyUrl: '', previewHosts: [],
    attribution: null, calls: [],
    async search(args) {
      a.calls.push(args);
      if (typeof pages === 'function') return pages(args);
      const items = pages[args.page - 1] || [];
      return { items, hasMore: args.page < pages.length };
    },
    ...extra,
  };
  return a;
}

const noSecrets = { has: () => false, get: () => null };
const settingsOf = (s = {}) => ({ get: () => ({ hideNonCommercial: false, sources: {}, ...s }) });
const make = (sources, extra = {}) => createAggregator({
  sources, http: {}, secrets: noSecrets, settings: settingsOf(), ...extra,
});
const ids = (r) => r.items.map((i) => i.title);

test('interleaves round-robin in source order: A1 B1 A2 B2', async () => {
  const A = adapter('a', [[item('a', 1), item('a', 2)]]);
  const B = adapter('b', [[item('b', 1), item('b', 2)]]);
  const r = await make([A, B]).search({ query: 'q' });
  assert.deepEqual(ids(r), ['a1', 'b1', 'a2', 'b2']);
});

test('uneven sources keep going after the short one runs out', async () => {
  const A = adapter('a', [[item('a', 1)]]);
  const B = adapter('b', [[item('b', 1), item('b', 2), item('b', 3)]]);
  assert.deepEqual(ids(await make([A, B]).search({ query: 'q' })), ['a1', 'b1', 'b2', 'b3']);
});

test('aggregator keeps other sources when one fails', async () => {
  const A = adapter('a', () => { throw Object.assign(new Error('HTTP 429'), { code: 'RATE_LIMITED', retryAfterSec: 30 }); });
  const B = adapter('b', [[item('b', 1), item('b', 2), item('b', 3)]]);
  const r = await make([A, B]).search({ query: 'q' });
  assert.equal(r.items.length, 3);
  assert.equal(r.status.a.error, 'RATE_LIMITED');
  assert.equal(r.status.a.retryAfterSec, 30);
  assert.equal(r.status.a.message, 'Rate limited — try again in a minute');
  assert.equal(r.status.b, 'ok');
});

test('error messages per code', async () => {
  const fail = (code) => adapter('a', () => { throw Object.assign(new Error('x'), { code }); });
  const status = async (code) => (await make([fail(code)]).search({ query: 'q' })).status.a;
  assert.equal((await status('KEY_REJECTED')).message, 'Key rejected');
  assert.equal((await status('TIMEOUT')).message, 'Took too long');
  assert.equal((await status('HTTP_500')).message, "Couldn't reach A");
  assert.equal((await status('NETWORK')).message, "Couldn't reach A");
  const plain = await make([adapter('a', () => { throw new Error('secret url'); })]).search({ query: 'q' });
  assert.equal(plain.status.a.error, 'ERROR');
  assert.doesNotMatch(plain.status.a.message, /secret/);
  assert.equal('retryAfterSec' in (await status('HTTP_500')), false);
});

test('a failing source keeps its page: the next call asks it for the same one', async () => {
  let down = true;
  const A = adapter('a', (args) => {
    if (down) throw Object.assign(new Error('x'), { code: 'TIMEOUT' });
    return { items: [item('a', args.page)], hasMore: false };
  });
  const B = adapter('b', [[item('b', 1)], [item('b', 2)]]);
  const agg = make([A, B]);
  const first = await agg.search({ query: 'q' });
  assert.equal(first.status.a.error, 'TIMEOUT');
  down = false;
  const second = await agg.search({ query: 'q', cursor: first.cursor });
  assert.deepEqual(A.calls.map((c) => c.page), [1, 1]);
  assert.deepEqual(B.calls.map((c) => c.page), [1, 2]);
  assert.deepEqual(ids(second), ['a1', 'b2']);
});

test('aggregator stops paging an exhausted source only', async () => {
  const A = adapter('a', [[item('a', 1)]]);
  const B = adapter('b', [[item('b', 1)], [item('b', 2)], [item('b', 3)]]);
  const agg = make([A, B]);
  const first = await agg.search({ query: 'q' });
  assert.equal(first.status.a, 'ok');
  assert.deepEqual([A.calls.length, B.calls.length], [1, 1]);
  const second = await agg.search({ query: 'q', cursor: first.cursor });
  assert.deepEqual([A.calls.length, B.calls.length], [1, 2]);
  assert.equal(B.calls[1].page, 2);
  assert.equal(second.status.a, 'exhausted');
  assert.equal(second.status.b, 'ok');
  assert.deepEqual(ids(second), ['b2']);
});

test('the cursor is null once every source is exhausted', async () => {
  const A = adapter('a', [[item('a', 1)]]);
  const agg = make([A]);
  const first = await agg.search({ query: 'q' });
  assert.equal(first.cursor, null);
  assert.deepEqual(ids(first), ['a1']);
});

test('returns 30 per call and carries the rest over without losing or repeating any', async () => {
  const A = adapter('a', [Array.from({ length: 30 }, (_, i) => item('a', i + 1))]);
  const B = adapter('b', [Array.from({ length: 30 }, (_, i) => item('b', i + 1))]);
  const agg = make([A, B]);
  const first = await agg.search({ query: 'q' });
  assert.equal(first.items.length, 30);
  assert.equal(first.cursor !== null, true);
  const second = await agg.search({ query: 'q', cursor: first.cursor });
  assert.equal(second.items.length, 30);
  assert.equal(second.cursor, null);
  const all = [...first.items, ...second.items].map((i) => `${i.source}:${i.sourceId}`);
  assert.equal(new Set(all).size, 60);
  assert.equal(A.calls.length + B.calls.length, 4);
});

test('duplicate resultIds are dropped', async () => {
  const A = adapter('a', [[item('a', 1), item('a', 1), item('a', 2)]]);
  assert.deepEqual(ids(await make([A]).search({ query: 'q' })), ['a1', 'a2']);
});

test('hideNonCommercial drops every nc result, and only when on', async () => {
  const pages = [[
    item('a', 1, { licence: NC }), item('a', 2, { licence: CREDIT }), item('a', 3, { licence: named('unknown') }),
    item('a', 4, { licence: fromCc('by-nd') }), item('a', 5),
  ]];
  const off = await make([adapter('a', pages)]).search({ query: 'q' });
  assert.equal(off.items.length, 5);
  const on = await make([adapter('a', pages)], { settings: settingsOf({ hideNonCommercial: true }) }).search({ query: 'q' });
  assert.deepEqual(ids(on), ['a2', 'a5']);
});

test('filters.badge keeps only that badge', async () => {
  const pages = [[item('a', 1, { licence: NC }), item('a', 2, { licence: CREDIT }), item('a', 3)]];
  const r = await make([adapter('a', pages)]).search({ query: 'q', filters: { badge: 'credit' } });
  assert.deepEqual(ids(r), ['a2']);
  const both = await make([adapter('a', pages)]).search({ query: 'q', filters: { badge: ['credit', 'free'] } });
  assert.deepEqual(ids(both), ['a2', 'a3']);
});

test('minSec / maxSec filter by duration', async () => {
  const pages = [[item('a', 1, { duration: 3 }), item('a', 2, { duration: 10 }), item('a', 3, { duration: 60 })]];
  const r = await make([adapter('a', pages)]).search({ query: 'q', filters: { minSec: 5, maxSec: 30 } });
  assert.deepEqual(ids(r), ['a2']);
  const edge = await make([adapter('a', pages)]).search({ query: 'q', filters: { minSec: 10, maxSec: 10 } });
  assert.deepEqual(ids(edge), ['a2']);
});

test('orientation filters by width and height', async () => {
  const pages = [[
    item('a', 1, { width: 1920, height: 1080 }), item('a', 2, { width: 1080, height: 1920 }),
    item('a', 3, { width: 500, height: 500 }),
  ]];
  const by = async (orientation) => ids(await make([adapter('a', pages)]).search({ query: 'q', filters: { orientation } }));
  assert.deepEqual(await by('landscape'), ['a1']);
  assert.deepEqual(await by('portrait'), ['a2']);
  assert.deepEqual(await by('square'), ['a3']);
});

test('a filter does not apply to a result that lacks what it measures', async () => {
  const pages = [[item('a', 1, { duration: null, width: null, height: null, category: 'image' })]];
  const r = await make([adapter('a', pages)]).search({ query: 'q', filters: { minSec: 5, orientation: 'portrait' } });
  assert.equal(r.items.length, 1);
});

test('filters are passed on to adapters', async () => {
  const A = adapter('a', [[]]);
  await make([A]).search({ query: 'cat', category: 'video', filters: { minSec: 5 } });
  assert.deepEqual(A.calls[0].filters, { minSec: 5 });
  assert.equal(A.calls[0].query, 'cat');
  assert.equal(A.calls[0].category, 'video');
  assert.equal(A.calls[0].page, 1);
});

test('a missing key gives NO_KEY without calling the adapter', async () => {
  const A = adapter('a', [[item('a', 1)]], { keyFields: ['apiKey'] });
  const r = await make([A]).search({ query: 'q' });
  assert.equal(A.calls.length, 0);
  assert.deepEqual(r.status.a, { error: 'NO_KEY', message: 'Add a key in Settings' });
  assert.equal(r.cursor, null);
});

test('with the key stored the adapter is called, and gets secrets and http', async () => {
  const A = adapter('a', [[item('a', 1)]], { keyFields: ['clientId', 'clientSecret'] });
  const secrets = { has: (id, f) => id === 'a' && ['clientId', 'clientSecret'].includes(f), get: () => 'v' };
  const http = { marker: true };
  const r = await createAggregator({ sources: [A], http, secrets, settings: settingsOf() }).search({ query: 'q' });
  assert.equal(r.status.a, 'ok');
  assert.equal(A.calls[0].secrets, secrets);
  assert.equal(A.calls[0].http, http);
});

test('requiredKeys decides NO_KEY: an optional key does not block the source', async () => {
  const A = adapter('a', [[item('a', 1)]], { keyFields: ['clientId', 'clientSecret'], requiredKeys: [] });
  const r = await make([A]).search({ query: 'q' });
  assert.equal(r.status.a, 'ok');
  const B = adapter('b', [[item('b', 1)]], { keyFields: ['clientId', 'clientSecret'], requiredKeys: ['clientSecret'] });
  const rb = await make([B]).search({ query: 'q' });
  assert.equal(rb.status.b.error, 'NO_KEY');
});

test('a source switched off in settings is skipped silently with status off', async () => {
  const A = adapter('a', [[item('a', 1)]]);
  const B = adapter('b', [[item('b', 1)]]);
  const settings = settingsOf({ sources: { a: { enabled: false }, b: { enabled: true } } });
  const r = await make([A, B], { settings }).search({ query: 'q' });
  assert.equal(A.calls.length, 0);
  assert.equal(r.status.a, 'off');
  assert.deepEqual(ids(r), ['b1']);
});

test('category and sourceIds choose which sources are asked', async () => {
  const A = adapter('a', [[item('a', 1)]], { categories: ['video'] });
  const B = adapter('b', [[item('b', 1)]], { categories: ['image'] });
  const C = adapter('c', [[item('c', 1)]], { categories: ['video', 'image'] });
  const r = await make([A, B, C]).search({ query: 'q', category: 'image' });
  assert.deepEqual(ids(r), ['b1', 'c1']);
  assert.deepEqual(Object.keys(r.status), ['b', 'c']);
  const only = await make([A, B, C]).search({ query: 'q', sourceIds: ['c'] });
  assert.deepEqual(ids(only), ['c1']);
});

test("result('a:1') returns the cached item, null when unknown", async () => {
  const one = item('a', 1);
  const agg = make([adapter('a', [[one]])]);
  assert.equal(agg.result('a:1'), null);
  await agg.search({ query: 'q' });
  assert.equal(agg.result('a:1'), one);
  assert.equal(agg.result('a:2'), null);
});

test('the result cache keeps the 3000 most recently used', async () => {
  const total = 3100;
  const pages = Array.from({ length: Math.ceil(total / 30) }, (_, p) => (
    Array.from({ length: 30 }, (_, i) => item('a', p * 30 + i))
  ));
  const agg = make([adapter('a', pages)]);
  let cursor;
  do {
    ({ cursor } = await agg.search({ query: 'q', cursor }));
  } while (cursor);
  assert.equal(agg.result('a:0'), null, 'the oldest was evicted');
  assert.notEqual(agg.result('a:3099'), null);
  assert.notEqual(agg.result('a:200'), null);
});

test('a malformed adapter reply is an error for that source only', async () => {
  const A = adapter('a', () => ({ nope: true }));
  const B = adapter('b', [[item('b', 1)]]);
  const r = await make([A, B]).search({ query: 'q' });
  assert.equal(r.status.a.error, 'ERROR');
  assert.deepEqual(ids(r), ['b1']);
});

test('the registry is an array until adapters are added', () => {
  assert.ok(Array.isArray(require('../plugin/apps/open-shelf/sources')));
});
