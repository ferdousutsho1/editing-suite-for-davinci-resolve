'use strict';

// Fixtures in tests/fixtures/sources/ are written from each API's documented response
// shape (no live calls):
//   giphy-*.json  https://developers.giphy.com/docs/api/endpoint#search (gifs and stickers)
// LottieFiles has no keyless search (see the note at the top of sources/lottiefiles.js), so
// it is a browse-only source and only its aggregator behaviour is tested.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('../plugin/apps/open-shelf/sources');
const giphy = require('../plugin/apps/open-shelf/sources/giphy');
const lottiefiles = require('../plugin/apps/open-shelf/sources/lottiefiles');
const { createAggregator } = require('../plugin/apps/open-shelf/aggregator');
const { classify } = require('../plugin/apps/open-shelf/licence');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sources', name), 'utf8'));
function fakeHttp(reply) {
  const http = {
    gets: [],
    async getJson(url, opts = {}) {
      http.gets.push({ url, opts });
      return typeof reply === 'function' ? reply(url, opts) : reply;
    },
  };
  return http;
}
const fakeSecrets = (values = {}) => ({
  get: (source, field) => (values[source] || {})[field] || null,
  has: (source, field) => !!(values[source] || {})[field],
});
const params = (url) => Object.fromEntries(new URL(url).searchParams);
const KEYED = fakeSecrets({ giphy: { apiKey: 'GIPHY-KEY' } });
const run = (http, args) => giphy.search({
  query: 'dance', category: 'gif', page: 1, filters: {}, secrets: KEYED, http, ...args,
});

// ---------------------------------------------------------------- registry

test('the registry ends with giphy and the browse-only lottiefiles', () => {
  assert.deepEqual(registry.slice(9).map((a) => a.id), ['giphy', 'lottiefiles']);
  assert.equal(registry[10], lottiefiles);
  assert.deepEqual(giphy.keyFields, ['apiKey']);
  assert.deepEqual(giphy.requiredKeys, ['apiKey']);
  assert.equal(giphy.keyUrl, 'https://developers.giphy.com/dashboard/');
  assert.equal(giphy.attribution, 'Powered by GIPHY');
  assert.deepEqual(giphy.categories, ['gif', 'sticker']);
  assert.deepEqual(giphy.previewHosts, [
    'media.giphy.com', 'media0.giphy.com', 'media1.giphy.com', 'media2.giphy.com',
    'media3.giphy.com', 'media4.giphy.com', 'i.giphy.com',
  ]);
  assert.deepEqual(lottiefiles, {
    id: 'lottiefiles', browseOnly: true, name: 'LottieFiles', categories: ['sticker'], previewHosts: [],
  });
});

// ---------------------------------------------------------------- GIPHY

test('giphy: the first gif maps to the exact Result, with gif, webp and mp4 renditions', async () => {
  const http = fakeHttp(fixture('giphy-gifs.json'));
  const r = await run(http);
  assert.equal(r.hasMore, true);
  assert.equal(r.items.length, 2, 'a row without any file is dropped');
  const g = r.items[0];
  assert.deepEqual({ ...g, licence: undefined }, {
    source: 'giphy', sourceId: 'xT9IgG50Fb7Mi0prBC', category: 'gif', title: 'happy dance GIF by Some Studio',
    creator: 'Some Studio', creatorUrl: 'https://giphy.com/somestudio/',
    sourceUrl: 'https://giphy.com/gifs/happy-dance-xT9IgG50Fb7Mi0prBC',
    thumbnail: 'https://media2.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w_s.gif?cid=abc',
    preview: { kind: 'image', url: 'https://media2.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w.gif?cid=abc' },
    waveform: null, duration: null, width: 480, height: 270, licence: undefined,
    renditions: [
      {
        id: 'gif', label: 'GIF', url: 'https://media2.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.gif?cid=abc&ep=v1',
        ext: 'gif', width: 480, height: 270, fps: null, sizeBytes: 1234567, auth: null,
      },
      {
        id: 'webp', label: 'WebP', url: 'https://media2.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.webp?cid=abc',
        ext: 'webp', width: 480, height: 270, fps: null, sizeBytes: 456789, auth: null,
      },
      {
        id: 'mp4', label: 'MP4', url: 'https://media2.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.mp4?cid=abc',
        ext: 'mp4', width: 480, height: 270, fps: null, sizeBytes: 98765, auth: null,
      },
    ],
  });
  assert.equal(g.licence.code, 'giphy');
  assert.equal(g.licence.creditRequired, false);
});

test('giphy: a gif with no title or user falls back to the id', async () => {
  const r = await run(fakeHttp(fixture('giphy-gifs.json')));
  assert.equal(r.items[1].title, 'GIPHY l0MYt5jPR6QX5pnqM');
  assert.equal(r.items[1].creator, '');
  assert.equal(r.items[1].creatorUrl, '');
});

test('giphy: the licence badge is nc', async () => {
  const r = await run(fakeHttp(fixture('giphy-gifs.json')));
  for (const item of r.items) assert.equal(classify(item.licence).badge, 'nc');
});

test('giphy: the request has the key, query, limit 30, offset and rating=pg-13, and may be cached', async () => {
  const http = fakeHttp(fixture('giphy-gifs.json'));
  await run(http, { query: 'happy dance' });
  const { url, opts } = http.gets[0];
  assert.ok(url.startsWith('https://api.giphy.com/v1/gifs/search?'), url);
  assert.deepEqual(params(url), {
    api_key: 'GIPHY-KEY', q: 'happy dance', limit: '30', offset: '0', rating: 'pg-13',
  });
  assert.notEqual(opts.cache, false);
});

test('giphy: paging is 1-based and hasMore comes from total_count', async () => {
  const http = fakeHttp(fixture('giphy-gifs-last.json'));
  const r = await run(http, { page: 3 });
  assert.equal(params(http.gets[0].url).offset, '60');
  assert.equal(r.hasMore, false, '61 total, offset 60 + 1 row');
  const more = await run(fakeHttp(fixture('giphy-gifs.json')), { page: 1 });
  assert.equal(more.hasMore, true, '95 total > 0 + 3');
  const http2 = fakeHttp(fixture('giphy-gifs.json'));
  await run(http2, { page: 2 });
  assert.equal(params(http2.gets[0].url).offset, '30');
});

test('giphy: stickers use the stickers endpoint and have no mp4 rendition', async () => {
  const http = fakeHttp(fixture('giphy-stickers.json'));
  const r = await run(http, { category: 'sticker' });
  assert.ok(http.gets[0].url.startsWith('https://api.giphy.com/v1/stickers/search?'));
  assert.equal(params(http.gets[0].url).rating, 'pg-13');
  assert.equal(r.items[0].category, 'sticker');
  assert.deepEqual(r.items[0].renditions.map((x) => x.id), ['gif', 'webp']);
  assert.equal(r.hasMore, false);
});

test('giphy: a sticker request never gets an mp4 rendition even if the API sends one', async () => {
  const r = await run(fakeHttp(fixture('giphy-gifs.json')), { category: 'sticker' });
  assert.deepEqual(r.items[0].renditions.map((x) => x.id), ['gif', 'webp']);
});

test('giphy: previews and thumbnails off the allow-listed hosts are dropped; http links become null', async () => {
  const data = fixture('giphy-gifs.json');
  data.data[0].images.fixed_width.url = 'https://evil.example.com/a.gif';
  data.data[0].images.fixed_width_still.url = 'http://media2.giphy.com/a.gif';
  data.data[0].url = 'http://giphy.com/gifs/x';
  data.data[0].user.profile_url = 'javascript:alert(1)';
  data.data[0].images.original.mp4 = 'http://media2.giphy.com/a.mp4';
  const [g] = (await run(fakeHttp(data))).items;
  assert.equal(g.preview, null);
  assert.equal(g.thumbnail, '');
  assert.equal(g.sourceUrl, null);
  assert.equal(g.creatorUrl, null);
  assert.deepEqual(g.renditions.map((x) => x.id), ['gif', 'webp']);
});

test('giphy: no key throws NO_KEY and makes no request', async () => {
  const http = fakeHttp({});
  await assert.rejects(
    giphy.search({ query: 'x', category: 'gif', page: 1, filters: {}, secrets: fakeSecrets(), http }),
    { code: 'NO_KEY' },
  );
  assert.equal(http.gets.length, 0);
});

test('giphy: an empty or malformed reply is no items and no more', async () => {
  for (const reply of [{}, { data: null }, { data: [], pagination: { total_count: 0 } }]) {
    const r = await run(fakeHttp(reply));
    assert.deepEqual(r, { items: [], hasMore: false });
  }
});

// ---------------------------------------------------------------- LottieFiles

test('aggregator: a browseOnly source is never searched and has no status entry', async () => {
  let searched = 0;
  const browse = { ...lottiefiles, search: async () => { searched += 1; return { items: [], hasMore: false }; } };
  const http = fakeHttp(fixture('giphy-stickers.json'));
  const agg = createAggregator({
    sources: [browse, giphy], http, secrets: KEYED, settings: { get: () => ({ sources: {} }) },
  });
  const r = await agg.search({ query: 'wave', category: 'sticker' });
  assert.equal(searched, 0);
  assert.deepEqual(Object.keys(r.status), ['giphy']);
  assert.equal(r.items.length, 1);
});

test('aggregator: with only a browseOnly source, a search is empty and ends', async () => {
  const agg = createAggregator({
    sources: [lottiefiles], http: {}, secrets: fakeSecrets(), settings: { get: () => ({ sources: {} }) },
  });
  assert.deepEqual(await agg.search({ query: 'x', category: 'sticker' }), { items: [], cursor: null, status: {} });
});
