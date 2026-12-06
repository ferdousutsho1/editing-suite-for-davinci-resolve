'use strict';

// Fixtures in tests/fixtures/sources/ are written from each API's documented response
// shape (no live calls):
//   pexels-*.json     https://www.pexels.com/api/documentation/#videos-search and #photos-search
//   pixabay-*.json    https://pixabay.com/api/docs/ (images and videos)
//   openverse-*.json  https://api.openverse.org/v1/ (Swagger: image_search and audio_search)
//   wikimedia-*.json  https://www.mediawiki.org/wiki/API:Search and https://www.mediawiki.org/wiki/API:Imageinfo

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('../plugin/apps/open-shelf/sources');
const pexels = require('../plugin/apps/open-shelf/sources/pexels');
const pixabay = require('../plugin/apps/open-shelf/sources/pixabay');
const openverse = require('../plugin/apps/open-shelf/sources/openverse');
const wikimedia = require('../plugin/apps/open-shelf/sources/wikimedia');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sources', name), 'utf8'));

// A fake http that answers every getJson with `reply` (a value, a function of the url,
// or an Error to throw) and records what it was asked.
function fakeHttp(reply, extra = {}) {
  const http = {
    gets: [], posts: [],
    async getJson(url, opts = {}) {
      http.gets.push({ url, opts });
      const r = typeof reply === 'function' ? reply(url, opts) : reply;
      if (r instanceof Error) throw r;
      return r;
    },
    async postForm(url, fields) {
      http.posts.push({ url, fields });
      return extra.token || { access_token: 'tok-1', token_type: 'Bearer', expires_in: 36000, scope: 'read' };
    },
  };
  return http;
}
const fakeSecrets = (values = {}) => ({
  get: (source, field) => (values[source] || {})[field] || null,
  has: (source, field) => !!(values[source] || {})[field],
});
const params = (url) => Object.fromEntries(new URL(url).searchParams);
const httpError = (code, status) => Object.assign(new Error(`HTTP ${status}`), { code, status });

// ---------------------------------------------------------------- registry

test('the registry starts with these four adapters, each with the full adapter interface', () => {
  const four = registry.slice(0, 4);
  assert.deepEqual(four.map((a) => a.id), ['pexels', 'pixabay', 'openverse', 'wikimedia']);
  for (const a of four) {
    assert.equal(typeof a.name, 'string');
    assert.ok(Array.isArray(a.categories) && a.categories.length);
    assert.ok(Array.isArray(a.keyFields));
    assert.ok(Array.isArray(a.previewHosts) && a.previewHosts.length);
    assert.equal(typeof a.search, 'function');
  }
  assert.deepEqual(four.map((a) => a.keyFields), [['apiKey'], ['apiKey'], ['clientId', 'clientSecret'], []]);
  assert.deepEqual(pexels.requiredKeys, ['apiKey']);
  assert.deepEqual(pixabay.requiredKeys, ['apiKey']);
  assert.deepEqual(openverse.requiredKeys, []);
});

// ---------------------------------------------------------------- Pexels

const KEYED_PEXELS = fakeSecrets({ pexels: { apiKey: 'PEXELS-KEY' } });

test('pexels video: first item maps to the exact Result', async () => {
  const http = fakeHttp(fixture('pexels-videos.json'));
  const r = await pexels.search({ query: 'cats', category: 'video', page: 1, filters: {}, secrets: KEYED_PEXELS, http });
  assert.equal(r.hasMore, true);
  assert.equal(r.items.length, 2);
  const v = r.items[0];
  assert.deepEqual(
    { ...v, licence: undefined, renditions: undefined },
    {
      source: 'pexels', sourceId: '3045163', category: 'video', title: 'two cats playing on a couch',
      creator: 'Ivan Samkov', creatorUrl: 'https://www.pexels.com/@ivan-samkov',
      sourceUrl: 'https://www.pexels.com/video/two-cats-playing-on-a-couch-3045163/',
      thumbnail: 'https://images.pexels.com/videos/3045163/free-video-3045163.jpg?auto=compress&cs=tinysrgb&fit=crop&h=630&w=1200',
      preview: { kind: 'video', url: 'https://videos.pexels.com/video-files/3045163/3045163-sd_640_360_25fps.mp4' },
      waveform: null, duration: 15, width: 3840, height: 2160, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(v.licence.code, 'pexels');
  assert.equal(v.licence.creditLine, '');
  // One rendition per MP4 file with a known size on an https link, highest first, ids from
  // the file ids. The HLS playlist, the size-less file and the http link are dropped.
  assert.deepEqual(v.renditions.map((x) => [x.id, x.label, x.ext]), [
    ['9100002', '3840×2160 · 25 fps', 'mp4'],
    ['9100003', '1920×1080 · 29.97 fps', 'mp4'],
    ['9100001', '640×360 · 25 fps', 'mp4'],
  ]);
  assert.deepEqual(
    { ...v.renditions[0] },
    {
      id: '9100002', label: '3840×2160 · 25 fps',
      url: 'https://videos.pexels.com/video-files/3045163/3045163-uhd_3840_2160_25fps.mp4',
      ext: 'mp4', width: 3840, height: 2160, fps: 25, sizeBytes: null, auth: null,
    },
  );
});

test('pexels video: sends the Authorization key, per_page 30, the orientation, and skips the cache', async () => {
  const http = fakeHttp(fixture('pexels-videos.json'));
  await pexels.search({
    query: 'cat videos', category: 'video', page: 3, filters: { orientation: 'portrait' }, secrets: KEYED_PEXELS, http,
  });
  const { url, opts } = http.gets[0];
  assert.equal(new URL(url).origin + new URL(url).pathname, 'https://api.pexels.com/videos/search');
  assert.deepEqual(params(url), { query: 'cat videos', page: '3', per_page: '30', orientation: 'portrait' });
  assert.equal(opts.headers.Authorization, 'PEXELS-KEY');
  assert.equal(opts.cache, false);
  assert.ok(!url.includes('PEXELS-KEY'), 'the key is a header, never in the URL');
});

test('pexels photo: first item maps to the exact Result, and an unset orientation is left out', async () => {
  const http = fakeHttp(fixture('pexels-photos.json'));
  const r = await pexels.search({ query: 'rocks', category: 'image', page: 1, filters: {}, secrets: KEYED_PEXELS, http });
  assert.equal(new URL(http.gets[0].url).pathname, '/v1/search');
  assert.ok(!('orientation' in params(http.gets[0].url)));
  const p = r.items[0];
  const base = 'https://images.pexels.com/photos/2014422/pexels-photo-2014422.jpeg';
  assert.deepEqual(
    { ...p, licence: undefined, renditions: undefined },
    {
      source: 'pexels', sourceId: '2014422', category: 'image', title: 'Brown Rocks During Golden Hour',
      creator: 'Joey Farina', creatorUrl: 'https://www.pexels.com/@joey',
      sourceUrl: 'https://www.pexels.com/photo/brown-rocks-during-golden-hour-2014422/',
      thumbnail: `${base}?auto=compress&cs=tinysrgb&h=350`,
      preview: { kind: 'image', url: `${base}?auto=compress&cs=tinysrgb&h=650&w=940` },
      waveform: null, duration: null, width: 3024, height: 3024, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(p.licence.code, 'pexels');
  assert.deepEqual(p.renditions.map((x) => [x.id, x.ext, x.url]), [
    ['original', 'jpg', base],
    ['large2x', 'jpg', `${base}?auto=compress&cs=tinysrgb&dpr=2&h=650&w=940`],
    ['large', 'jpg', `${base}?auto=compress&cs=tinysrgb&h=650&w=940`],
  ]);
});

test('pexels: hasMore is false on the last page', async () => {
  const http = fakeHttp(fixture('pexels-videos-last.json'));
  const r = await pexels.search({ query: 'cats', category: 'video', page: 2, filters: {}, secrets: KEYED_PEXELS, http });
  assert.equal(r.hasMore, false);
  assert.equal(r.items.length, 1);
});

test('pexels: a 429 or rejected key from the http layer passes through with its code', async () => {
  for (const code of ['RATE_LIMITED', 'KEY_REJECTED']) {
    const http = fakeHttp(httpError(code, 429));
    await assert.rejects(
      pexels.search({ query: 'q', category: 'video', page: 1, filters: {}, secrets: KEYED_PEXELS, http }),
      (e) => e.code === code,
    );
  }
});

// ---------------------------------------------------------------- Pixabay

const KEYED_PIXABAY = fakeSecrets({ pixabay: { apiKey: 'PIX-KEY' } });

test('pixabay image: first item maps to the exact Result, with the documented query', async () => {
  const http = fakeHttp(fixture('pixabay-images.json'));
  const r = await pixabay.search({
    query: 'flower', category: 'image', page: 2, filters: { orientation: 'landscape' }, secrets: KEYED_PIXABAY, http,
  });
  const u = new URL(http.gets[0].url);
  assert.equal(u.origin + u.pathname, 'https://pixabay.com/api/');
  assert.deepEqual(params(http.gets[0].url), {
    key: 'PIX-KEY', q: 'flower', page: '2', per_page: '30', safesearch: 'true', orientation: 'horizontal',
  });
  const p = r.items[0];
  assert.deepEqual(
    { ...p, licence: undefined, renditions: undefined },
    {
      source: 'pixabay', sourceId: '195893', category: 'image', title: 'blossom, bloom, flower',
      creator: 'Josch13', creatorUrl: 'https://pixabay.com/users/Josch13-48777/',
      sourceUrl: 'https://pixabay.com/photos/blossom-bloom-flower-195893/',
      thumbnail: 'https://pixabay.com/get/35bbf209e13e39d2_640.jpg',
      preview: { kind: 'image', url: 'https://pixabay.com/get/35bbf209e13e39d2_640.jpg' },
      waveform: null, duration: null, width: 4000, height: 2250, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(p.licence.code, 'pixabay');
  assert.deepEqual(p.renditions.map((x) => [x.id, x.label, x.url, x.ext, x.width, x.height]), [
    ['large', 'Large', 'https://pixabay.com/get/ed6a99fd0a76647_1280.jpg', 'jpg', 4000, 2250],
    ['webformat', 'Web', 'https://pixabay.com/get/35bbf209e13e39d2_640.jpg', 'jpg', 640, 360],
  ]);
});

test('pixabay: hasMore follows totalHits (500 hits: page 16 is the last of 30)', async () => {
  const http = fakeHttp(fixture('pixabay-images.json'));
  const ask = (page) => pixabay.search({ query: 'q', category: 'image', page, filters: {}, secrets: KEYED_PIXABAY, http });
  assert.equal((await ask(16)).hasMore, true);
  assert.equal((await ask(17)).hasMore, false);
});

test('pixabay video: renditions large to tiny where the url is not empty, no orientation param', async () => {
  const http = fakeHttp(fixture('pixabay-videos.json'));
  const r = await pixabay.search({
    query: 'rose', category: 'video', page: 1, filters: { orientation: 'landscape' }, secrets: KEYED_PIXABAY, http,
  });
  const u = new URL(http.gets[0].url);
  assert.equal(u.origin + u.pathname, 'https://pixabay.com/api/videos/');
  assert.ok(!('orientation' in params(http.gets[0].url)));
  assert.equal(r.hasMore, false);
  const v = r.items[0];
  assert.deepEqual(
    { ...v, licence: undefined, renditions: undefined },
    {
      source: 'pixabay', sourceId: '125', category: 'video', title: 'rose, flower, red flower',
      creator: 'Coverr-Free-Footage', creatorUrl: 'https://pixabay.com/users/Coverr-Free-Footage-1664300/',
      sourceUrl: 'https://pixabay.com/videos/rose-flower-red-flower-125/',
      thumbnail: 'https://cdn.pixabay.com/video/2015/08/08/125-136138476_large.jpg',
      preview: { kind: 'video', url: 'https://cdn.pixabay.com/video/2015/08/08/125-136138476_small.mp4' },
      waveform: null, duration: 12, width: 1920, height: 1080, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(v.licence.code, 'pixabay');
  assert.deepEqual(v.renditions.map((x) => [x.id, x.label, x.ext, x.sizeBytes]), [
    ['large', '1920×1080', 'mp4', 6615235],
    ['medium', '1280×720', 'mp4', 3000000],
    ['small', '640×360', 'mp4', 1000000],
  ]);
});

test('pixabay rejects with KEY_REJECTED on a 400 invalid-key reply', async () => {
  // The body is plain text ("[ERROR 400] Invalid or missing API key"); the http layer
  // reports any 400 as HTTP_400.
  const http = fakeHttp(httpError('HTTP_400', 400));
  await assert.rejects(
    pixabay.search({ query: 'q', category: 'image', page: 1, filters: {}, secrets: KEYED_PIXABAY, http }),
    (e) => e.code === 'KEY_REJECTED',
  );
});

test('pixabay: other failures keep their own code', async () => {
  const http = fakeHttp(httpError('RATE_LIMITED', 429));
  await assert.rejects(
    pixabay.search({ query: 'q', category: 'image', page: 1, filters: {}, secrets: KEYED_PIXABAY, http }),
    (e) => e.code === 'RATE_LIMITED',
  );
});

// ---------------------------------------------------------------- Openverse

test('openverse image, anonymous: exact Result, 20 a page, no auth, cached', async () => {
  const http = fakeHttp(fixture('openverse-images.json'));
  const r = await openverse.search({ query: 'cat', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(), http });
  const { url, opts } = http.gets[0];
  assert.equal(new URL(url).origin + new URL(url).pathname, 'https://api.openverse.org/v1/images/');
  assert.deepEqual(params(url), { q: 'cat', page: '1', page_size: '20' });
  assert.equal(opts.headers, undefined);
  assert.notEqual(opts.cache, false);
  assert.equal(http.posts.length, 0);
  assert.equal(r.hasMore, true);

  const p = r.items[0];
  const thumb = 'https://api.openverse.org/v1/images/de42d499-d660-47b4-b203-28d5589c31d2/thumb/';
  assert.deepEqual(
    { ...p, licence: undefined, renditions: undefined },
    {
      source: 'openverse', sourceId: 'de42d499-d660-47b4-b203-28d5589c31d2', category: 'image', title: 'Cat bliss',
      creator: '@Doug88888', creatorUrl: 'https://www.flickr.com/photos/29468339@N02',
      sourceUrl: 'https://www.flickr.com/photos/29468339@N02/5840168826',
      thumbnail: thumb, preview: { kind: 'image', url: thumb },
      waveform: null, duration: null, width: 1024, height: 683, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(p.licence.code, 'cc-by');
  assert.equal(p.licence.name, 'CC BY 2.0');
  assert.match(p.licence.creditLine, /^"Cat bliss" by @Doug88888 is licensed under CC BY 2\.0\./);
  assert.deepEqual(
    { ...p.renditions[0] },
    {
      id: 'original', label: 'Original', url: 'https://live.staticflickr.com/2706/5840168826_486f364c6c_b.jpg',
      ext: 'jpg', width: 1024, height: 683, fps: null, sizeBytes: null, auth: null,
    },
  );

  // A CC0 result needs no credit line, and its filetype is used for the extension.
  const free = r.items[1];
  assert.equal(free.licence.code, 'cc0');
  assert.equal(free.licence.creditLine, '');
  assert.equal(free.renditions[0].ext, 'png');
  assert.equal(free.renditions[0].sizeBytes, 12345);
});

test('openverse: the gif category adds extension=gif; badge free asks for commercial licences', async () => {
  const http = fakeHttp(fixture('openverse-images.json'));
  await openverse.search({ query: 'cat', category: 'gif', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(params(http.gets[0].url).extension, 'gif');
  assert.ok(!('license_type' in params(http.gets[0].url)));

  await openverse.search({ query: 'cat', category: 'image', page: 1, filters: { badge: 'free' }, secrets: fakeSecrets(), http });
  assert.equal(params(http.gets[1].url).license_type, 'commercial');
  assert.ok(!('extension' in params(http.gets[1].url)));

  await openverse.search({ query: 'cat', category: 'image', page: 1, filters: { badge: ['free', 'credit'] }, secrets: fakeSecrets(), http });
  assert.ok(!('license_type' in params(http.gets[2].url)));
});

test('openverse: hasMore is false on the last page', async () => {
  const http = fakeHttp(fixture('openverse-images-last.json'));
  const r = await openverse.search({ query: 'cat', category: 'image', page: 2, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, false);
});

test('openverse waveform: the lazy waveform reads /audio/{id}/waveform/ and keeps only numeric points', async () => {
  const http = fakeHttp({ len: 4, points: [0.1, 'x', 0.5, null, 1] });
  assert.deepEqual(await openverse.waveform({ sourceId: 'a b/1', http }), [0.1, 0.5, 1]);
  assert.equal(http.gets[0].url, 'https://api.openverse.org/v1/audio/a%20b%2F1/waveform/');
  assert.deepEqual(await openverse.waveform({ sourceId: 'x', http: fakeHttp({}) }), []);
});

test('openverse audio: music and sfx use the audio endpoint, a lazy waveform and seconds', async () => {
  const http = fakeHttp(fixture('openverse-audio.json'));
  const sfx = await openverse.search({ query: 'rain', category: 'sfx', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(new URL(http.gets[0].url).pathname, '/v1/audio/');
  assert.equal(params(http.gets[0].url).category, 'sound_effect');
  await openverse.search({ query: 'rain', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(params(http.gets[1].url).category, 'music');

  const a = sfx.items[0];
  assert.deepEqual(
    { ...a, licence: undefined, renditions: undefined },
    {
      source: 'openverse', sourceId: '6b072076-066b-45b6-9695-367a6260c96d', category: 'sfx', title: 'Rain, Moderate, C.wav',
      creator: 'InspectorJ', creatorUrl: 'https://freesound.org/people/InspectorJ',
      sourceUrl: 'https://freesound.org/people/InspectorJ/sounds/401275',
      thumbnail: 'https://api.openverse.org/v1/audio/6b072076-066b-45b6-9695-367a6260c96d/thumb/',
      // cdn.freesound.org is on the Freesound adapter's preview hosts, which Openverse audio may use.
      preview: { kind: 'audio', url: 'https://cdn.freesound.org/previews/401/401275_5121236-hq.mp3' }, waveform: { kind: 'lazy' }, duration: 57, width: null, height: null,
      licence: undefined, renditions: undefined,
    },
  );
  assert.equal(a.licence.code, 'cc-by');
  assert.equal(a.licence.creditLine, '"Rain, Moderate, C.wav" by InspectorJ is licensed under CC BY 4.0.');
  assert.deepEqual(a.renditions.map((x) => [x.id, x.url, x.ext, x.sizeBytes]), [
    ['original', 'https://cdn.freesound.org/previews/401/401275_5121236-hq.mp3', 'mp3', 1379890],
  ]);
});

test('openverse with keys: exchanges them for a bearer token, 30 a page, and keeps it until expiry', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const secrets = fakeSecrets({ openverse: { clientId: 'cid-1', clientSecret: 'secret-1' } });
  const http = fakeHttp(fixture('openverse-images.json'));
  const ask = () => openverse.search({ query: 'cat', category: 'image', page: 1, filters: {}, secrets, http });

  await ask();
  assert.equal(http.posts.length, 1);
  assert.equal(http.posts[0].url, 'https://api.openverse.org/v1/auth_tokens/token/');
  assert.deepEqual(http.posts[0].fields, {
    grant_type: 'client_credentials', client_id: 'cid-1', client_secret: 'secret-1',
  });
  assert.equal(http.gets[0].opts.headers.Authorization, 'Bearer tok-1');
  assert.equal(http.gets[0].opts.cache, false);
  assert.equal(params(http.gets[0].url).page_size, '30');
  assert.ok(!http.gets[0].url.includes('tok-1') && !http.gets[0].url.includes('secret-1'));

  // expires_in is 36000 s: still valid 60 s before it runs out, gone after.
  now += 36000e3 - 61e3;
  await ask();
  assert.equal(http.posts.length, 1);
  now += 2e3;
  await ask();
  assert.equal(http.posts.length, 2);
});

test('openverse: only one of the two key fields counts as no key', async () => {
  const http = fakeHttp(fixture('openverse-images.json'));
  const secrets = fakeSecrets({ openverse: { clientId: 'only-id' } });
  await openverse.search({ query: 'cat', category: 'image', page: 1, filters: {}, secrets, http });
  assert.equal(http.posts.length, 0);
  assert.equal(http.gets[0].opts.headers, undefined);
});

test('openverse: a rejected token request or bearer 401 is KEY_REJECTED and the token is dropped', async () => {
  const secrets = fakeSecrets({ openverse: { clientId: 'cid-2', clientSecret: 'secret-2' } });
  const bad = fakeHttp(fixture('openverse-images.json'));
  bad.postForm = async () => { throw httpError('KEY_REJECTED', 401); };
  await assert.rejects(
    openverse.search({ query: 'q', category: 'image', page: 1, filters: {}, secrets, http: bad }),
    (e) => e.code === 'KEY_REJECTED',
  );

  const revoked = fakeHttp(() => httpError('KEY_REJECTED', 401));
  await assert.rejects(
    openverse.search({ query: 'q', category: 'image', page: 1, filters: {}, secrets, http: revoked }),
    (e) => e.code === 'KEY_REJECTED',
  );
  // The dead token is not reused: the next search asks for a new one.
  const again = fakeHttp(fixture('openverse-images.json'));
  await openverse.search({ query: 'q', category: 'image', page: 1, filters: {}, secrets, http: again });
  assert.equal(again.posts.length, 1);
});

// ---------------------------------------------------------------- Wikimedia Commons

test('wikimedia image: first item by rank maps to the exact Result', async () => {
  const http = fakeHttp(fixture('wikimedia-search.json'));
  const r = await wikimedia.search({ query: 'cat', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, true);
  assert.deepEqual(r.items.map((i) => i.sourceId), ['6010336', '111']);

  const p = r.items[0];
  const up = 'https://upload.wikimedia.org/wikipedia/commons';
  assert.deepEqual(
    { ...p, licence: undefined, renditions: undefined },
    {
      source: 'wikimedia', sourceId: '6010336', category: 'image', title: 'A cat on the sofa',
      creator: 'Jane Q. Doe & friends', creatorUrl: 'https://commons.wikimedia.org/wiki/User:Jane',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:A_cat_on_the_sofa.jpg',
      thumbnail: `${up}/thumb/d/da/A_cat_on_the_sofa.jpg/480px-A_cat_on_the_sofa.jpg`,
      preview: { kind: 'image', url: `${up}/thumb/d/da/A_cat_on_the_sofa.jpg/480px-A_cat_on_the_sofa.jpg` },
      waveform: null, duration: null, width: 4000, height: 3000, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(p.licence.code, 'cc-by-sa');
  assert.equal(p.licence.url, 'https://creativecommons.org/licenses/by-sa/4.0/');
  assert.equal(
    p.licence.creditLine,
    '"A cat on the sofa" by Jane Q. Doe & friends (Wikimedia Commons) — CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/',
  );
  assert.deepEqual(
    { ...p.renditions[0] },
    {
      id: 'original', label: 'Original', url: `${up}/d/da/A_cat_on_the_sofa.jpg`, ext: 'jpg',
      width: 4000, height: 3000, fps: null, sizeBytes: 2252524, auth: null,
    },
  );
  // A licence that is neither a Creative Commons URL nor public domain is unknown.
  assert.equal(r.items[1].licence.code, 'unknown');
});

test('wikimedia: the request and the per-category filter', async () => {
  const http = fakeHttp(fixture('wikimedia-search.json'));
  const ask = (category, page = 1) => wikimedia.search({ query: 'cat', category, page, filters: {}, secrets: fakeSecrets(), http });

  await ask('image', 3);
  const p = params(http.gets[0].url);
  assert.equal(new URL(http.gets[0].url).origin + new URL(http.gets[0].url).pathname, 'https://commons.wikimedia.org/w/api.php');
  assert.deepEqual(
    { ...p },
    {
      action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '30', gsroffset: '60',
      gsrsearch: 'cat filetype:bitmap -filemime:image/gif', prop: 'imageinfo',
      iiprop: 'url|size|mime|extmetadata|mediatype', iiurlwidth: '480',
    },
  );

  await ask('gif');
  assert.equal(params(http.gets[1].url).gsrsearch, 'cat filemime:image/gif');
  assert.equal(params(http.gets[1].url).gsroffset, '0');
  await ask('video');
  assert.equal(params(http.gets[2].url).gsrsearch, 'cat filetype:video');
  await ask('music');
  assert.equal(params(http.gets[3].url).gsrsearch, 'cat filetype:audio');
  await ask('sfx');
  assert.equal(params(http.gets[4].url).gsrsearch, 'cat filetype:audio');
});

test('wikimedia audio: duration, ogg, a public domain licence and no usable thumbnail', async () => {
  const http = fakeHttp(fixture('wikimedia-audio.json'));
  const r = await wikimedia.search({ query: 'cats', category: 'sfx', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, false);
  const a = r.items[0];
  assert.equal(a.title, 'Domestic cats eating');
  assert.equal(a.creator, 'Marcus Kuerten');
  assert.equal(a.licence.code, 'pdm');
  assert.equal(a.licence.creditLine, '');
  assert.equal(a.duration, 99.13469387755102);
  assert.equal(a.width, null);
  // The file-type icon lives on commons.wikimedia.org, which the CSP does not allow.
  assert.equal(a.thumbnail, '');
  assert.deepEqual(a.preview, {
    kind: 'audio',
    url: 'https://upload.wikimedia.org/wikipedia/commons/d/da/Domestic_cats_eating.ogg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original',
  });
  assert.equal(a.renditions[0].ext, 'ogg');
});

test('wikimedia: no matches (no query key) is an empty page, and an API error is BAD_JSON', async () => {
  const empty = await wikimedia.search({
    query: 'zzzz', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(),
    http: fakeHttp({ batchcomplete: '' }),
  });
  assert.deepEqual(empty, { items: [], hasMore: false });
  await assert.rejects(
    wikimedia.search({
      query: 'q', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(),
      http: fakeHttp({ error: { code: 'badvalue', info: 'x' } }),
    }),
    (e) => e.code === 'BAD_JSON',
  );
});

test('wikimedia: HTML in Artist is stripped, entities decoded, and free text capped at 200', async () => {
  const page = fixture('wikimedia-search.json').query.pages['6010336'];
  page.title = `File:${'T'.repeat(300)}.jpg`;
  page.imageinfo[0].extmetadata.Artist.value = `<span class="x">${'A'.repeat(300)}</span><script>alert(1)</script>`;
  const http = fakeHttp({ query: { pages: { 1: page } } });
  const r = await wikimedia.search({ query: 'q', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.items[0].title.length, 200);
  assert.equal(r.items[0].creator.length, 200);
  assert.ok(!/[<>]/.test(r.items[0].creator));
});

test('every adapter keeps previews and thumbnails on its own preview hosts', async () => {
  const cases = [
    [pexels, 'video', 'pexels-videos.json'], [pexels, 'image', 'pexels-photos.json'],
    [pixabay, 'image', 'pixabay-images.json'], [pixabay, 'video', 'pixabay-videos.json'],
    [openverse, 'image', 'openverse-images.json'], [openverse, 'sfx', 'openverse-audio.json'],
    [wikimedia, 'image', 'wikimedia-search.json'], [wikimedia, 'music', 'wikimedia-audio.json'],
  ];
  for (const [adapter, category, file] of cases) {
    const r = await adapter.search({
      query: 'q', category, page: 1, filters: {}, http: fakeHttp(fixture(file)),
      secrets: fakeSecrets({ pexels: { apiKey: 'k' }, pixabay: { apiKey: 'k' } }),
    });
    assert.ok(r.items.length > 0, `${adapter.id} ${category}`);
    for (const item of r.items) {
      for (const url of [item.thumbnail, item.preview && item.preview.url].filter(Boolean)) {
        // Openverse audio plays from any adapter's preview host (the CSP is their union).
        const hosts = adapter === openverse ? registry.flatMap((a) => a.previewHosts) : adapter.previewHosts;
        assert.ok(hosts.includes(new URL(url).hostname), `${adapter.id}: ${url}`);
      }
      assert.ok(item.renditions.length > 0);
      assert.equal(item.source, adapter.id);
    }
  }
});
