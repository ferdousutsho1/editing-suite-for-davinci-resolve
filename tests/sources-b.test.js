'use strict';

// Fixtures in tests/fixtures/sources/ are written from each API's documented response
// shape (no live calls):
//   freesound-*.json  https://freesound.org/docs/api/resources_apiv2.html#text-search (and #oauth2-authentication)
//   nasa-*.json       https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf (search, plus the asset manifest)
//   archive-*.json    https://archive.org/advancedsearch.php (search) and https://archive.org/developers/md-read.html (metadata)
//   ccmixter-*.json   http://ccmixter.org/query-api (f=json)
//   jamendo-*.json    https://developer.jamendo.com/v3.0/tracks

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('../plugin/apps/open-shelf/sources');
const freesound = require('../plugin/apps/open-shelf/sources/freesound');
const nasa = require('../plugin/apps/open-shelf/sources/nasa');
const archive = require('../plugin/apps/open-shelf/sources/archive');
const ccmixter = require('../plugin/apps/open-shelf/sources/ccmixter');
const jamendo = require('../plugin/apps/open-shelf/sources/jamendo');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sources', name), 'utf8'));

// A fake http that answers every getJson with `reply` (a value, a function of the url,
// or an Error to throw) and records what it was asked.
function fakeHttp(reply) {
  const http = {
    gets: [],
    async getJson(url, opts = {}) {
      http.gets.push({ url, opts });
      const r = typeof reply === 'function' ? reply(url, opts) : reply;
      if (r instanceof Error) throw r;
      return r;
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

test('the registry lists the first nine adapters in order, each with the full adapter interface', () => {
  assert.deepEqual(registry.slice(0, 9).map((a) => a.id), [
    'pexels', 'pixabay', 'openverse', 'wikimedia', 'freesound', 'nasa', 'archive', 'ccmixter', 'jamendo',
  ]);
  for (const a of registry.slice(4, 9)) {
    assert.equal(typeof a.name, 'string');
    assert.ok(Array.isArray(a.categories) && a.categories.length);
    assert.ok(Array.isArray(a.keyFields));
    assert.ok(Array.isArray(a.previewHosts) && a.previewHosts.length);
    assert.equal(typeof a.search, 'function');
    for (const h of a.previewHosts) assert.ok(!h.includes('/') && !h.includes('*') && h.includes('.'), h);
  }
  assert.deepEqual(registry.slice(4, 9).map((a) => a.keyFields), [['clientId', 'clientSecret'], [], [], [], ['clientId']]);
  assert.deepEqual(freesound.requiredKeys, ['clientSecret']);
  assert.deepEqual(jamendo.requiredKeys, ['clientId']);
  for (const a of [nasa, archive, ccmixter]) assert.deepEqual(a.requiredKeys, []);
  assert.equal(freesound.keyUrl, 'https://freesound.org/apiv2/apply/');
  assert.equal(jamendo.keyUrl, 'https://devportal.jamendo.com/');
  assert.deepEqual(freesound.previewHosts, ['cdn.freesound.org']);
  assert.deepEqual(nasa.previewHosts, ['images-assets.nasa.gov']);
  assert.deepEqual(archive.previewHosts, ['archive.org']);
  assert.deepEqual(ccmixter.previewHosts, ['ccmixter.org']);
  assert.deepEqual(jamendo.previewHosts, ['prod-1.storage.jamendo.com', 'usercontent.jamendo.com']);
});

// ---------------------------------------------------------------- Freesound

const KEYED_FREESOUND = fakeSecrets({ freesound: { clientId: 'CID', clientSecret: 'FS-SECRET' } });

test('freesound: the first item maps to the exact Result, preview-hq first and the login-only original second', async () => {
  const http = fakeHttp(fixture('freesound-search.json'));
  const r = await freesound.search({
    query: 'rain', category: 'sfx', page: 1, filters: {}, secrets: KEYED_FREESOUND, http,
  });
  assert.equal(r.hasMore, true);
  assert.equal(r.items.length, 3);
  const s = r.items[0];
  assert.deepEqual(
    { ...s, licence: undefined, renditions: undefined },
    {
      source: 'freesound', sourceId: '361021', category: 'sfx', title: 'Rain on window',
      creator: 'klankbeeld', creatorUrl: 'https://freesound.org/people/klankbeeld/',
      sourceUrl: 'https://freesound.org/people/klankbeeld/sounds/361021/', thumbnail: '',
      preview: { kind: 'audio', url: 'https://cdn.freesound.org/previews/361/361021_5121236-hq.mp3' },
      waveform: { kind: 'image', url: 'https://cdn.freesound.org/displays/361/361021_5121236_wave_M.png' },
      duration: 62.4, width: null, height: null, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(s.licence.code, 'cc-by');
  assert.equal(
    s.licence.creditLine,
    '"Rain on window" by klankbeeld (Freesound) — CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
  );
  assert.deepEqual(s.renditions.map((x) => ({ ...x })), [
    {
      id: 'preview-hq', label: 'Preview quality (MP3)', url: 'https://cdn.freesound.org/previews/361/361021_5121236-hq.mp3',
      ext: 'mp3', width: null, height: null, fps: null, sizeBytes: null, auth: null,
    },
    {
      id: 'original', label: 'Original file', url: 'https://freesound.org/apiv2/sounds/361021/download/',
      ext: 'wav', width: null, height: null, fps: null, sizeBytes: null, auth: 'freesound',
    },
  ]);
  // CC0 needs no credit; no images means no waveform.
  assert.equal(r.items[1].licence.code, 'cc0');
  assert.equal(r.items[1].licence.creditLine, '');
  assert.equal(r.items[1].waveform, null);
  assert.equal(r.items[1].renditions[1].ext, 'mp3');
});

test('freesound: asks for 30 a page with the secret as the token and a filter per category', async () => {
  const http = fakeHttp(fixture('freesound-search.json'));
  await freesound.search({ query: 'rain', category: 'sfx', page: 2, filters: {}, secrets: KEYED_FREESOUND, http });
  await freesound.search({ query: 'rain', category: 'music', page: 1, filters: {}, secrets: KEYED_FREESOUND, http });
  const u = new URL(http.gets[0].url);
  assert.equal(u.origin + u.pathname, 'https://freesound.org/apiv2/search/text/');
  assert.deepEqual(params(http.gets[0].url), {
    query: 'rain', page: '2', page_size: '30', token: 'FS-SECRET',
    fields: 'id,name,username,license,duration,previews,images,url,type', filter: 'duration:[0 TO 30]',
  });
  assert.equal(params(http.gets[1].url).filter, 'tag:music OR tag:loop');
  assert.equal(params(http.gets[1].url).page, '1');
});

test('freesound: a result is usable without a login, and an unusable preview URL is dropped', async () => {
  const http = fakeHttp(fixture('freesound-search.json'));
  // KEYED_FREESOUND holds no accessToken: nothing here needs one.
  const r = await freesound.search({ query: 'x', category: 'sfx', page: 1, filters: {}, secrets: KEYED_FREESOUND, http });
  for (const item of r.items.slice(0, 2)) assert.equal(item.renditions[0].id, 'preview-hq');
  // The third item's preview is plain http: no preview and no preview-hq, but the original stays.
  const third = r.items[2];
  assert.equal(third.preview, null);
  assert.deepEqual(third.renditions.map((x) => x.id), ['original']);
  assert.equal(third.licence.code, 'cc-by-nc');
  assert.equal(third.renditions[0].ext, 'flac');
});

test('freesound: a file type the API did not report falls back to bin, and the last page ends the paging', async () => {
  const data = fixture('freesound-search-last.json');
  delete data.results[0].type;
  const http = fakeHttp(data);
  const r = await freesound.search({ query: 'x', category: 'music', page: 5, filters: {}, secrets: KEYED_FREESOUND, http });
  assert.equal(r.hasMore, false);
  assert.equal(r.items[0].renditions[1].ext, 'bin');
});

test('freesound: needs the client secret, and other categories are not searched', async () => {
  const http = fakeHttp(fixture('freesound-search.json'));
  await assert.rejects(
    () => freesound.search({
      query: 'x', category: 'sfx', page: 1, filters: {}, secrets: fakeSecrets({ freesound: { clientId: 'CID' } }), http,
    }),
    { code: 'NO_KEY' },
  );
  const r = await freesound.search({ query: 'x', category: 'video', page: 1, filters: {}, secrets: KEYED_FREESOUND, http });
  assert.deepEqual(r, { items: [], hasMore: false });
  assert.equal(http.gets.length, 0);
});

// ---------------------------------------------------------------- NASA

// Answers a search with `search`, and each manifest by its (https, percent-encoded) URL.
function nasaHttp(search, manifests) {
  return fakeHttp((url) => {
    if (url.startsWith('https://images-api.nasa.gov/search')) return search;
    const m = manifests[url];
    return m || httpError('NOT_FOUND', 404);
  });
}
const VIDEO_MANIFEST = 'https://images-assets.nasa.gov/video/NDTV000908_Apollo%20Digest/collection.json';

test('nasa video: the first item maps to the exact Result; the asset manifest gives 3 renditions, highest first', async () => {
  const http = nasaHttp(fixture('nasa-search-video.json'), { [VIDEO_MANIFEST]: fixture('nasa-manifest-video.json') });
  const r = await nasa.search({ query: 'apollo', category: 'video', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, true);
  // The second item's manifest is a 404: that item is dropped, the first is kept.
  assert.equal(r.items.length, 1);
  const v = r.items[0];
  const base = 'https://images-assets.nasa.gov/video/NDTV000908_Apollo%20Digest/NDTV000908_Apollo%20Digest';
  assert.deepEqual(
    { ...v, licence: undefined, renditions: undefined },
    {
      source: 'nasa', sourceId: 'NDTV000908_Apollo Digest', category: 'video',
      title: 'Apollo Digest Series: Spacecraft for Apollo', creator: 'AFRC', creatorUrl: '',
      sourceUrl: 'https://images.nasa.gov/details/NDTV000908_Apollo%20Digest',
      thumbnail: `${base}~thumb.jpg`, preview: { kind: 'video', url: `${base}~small.mp4` },
      waveform: null, duration: null, width: null, height: null, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(v.licence.code, 'nasa');
  assert.equal(v.licence.creditLine, '');
  assert.deepEqual(v.renditions.map((x) => ({ ...x })), [
    { id: 'orig-mp4', label: 'Original', url: `${base}~orig.mp4`, ext: 'mp4', width: null, height: null, fps: null, sizeBytes: null, auth: null },
    { id: 'large-mp4', label: 'Large', url: `${base}~large.mp4`, ext: 'mp4', width: null, height: null, fps: null, sizeBytes: null, auth: null },
    { id: 'medium-mp4', label: 'Medium', url: `${base}~medium.mp4`, ext: 'mp4', width: null, height: null, fps: null, sizeBytes: null, auth: null },
  ]);
});

test('nasa: asks for 30 a page of the right media type, and fetches each manifest over https', async () => {
  const http = nasaHttp(fixture('nasa-search-video.json'), { [VIDEO_MANIFEST]: fixture('nasa-manifest-video.json') });
  await nasa.search({ query: 'moon landing', category: 'video', page: 3, filters: {}, secrets: fakeSecrets(), http });
  const u = new URL(http.gets[0].url);
  assert.equal(u.origin + u.pathname, 'https://images-api.nasa.gov/search');
  assert.deepEqual(params(http.gets[0].url), { q: 'moon landing', page: '3', page_size: '30', media_type: 'video' });
  assert.deepEqual(http.gets.slice(1).map((g) => g.url).sort(), [
    'https://images-assets.nasa.gov/video/GSFC_Broken/collection.json', VIDEO_MANIFEST,
  ]);
  for (const [category, mediaType] of [['image', 'image'], ['sfx', 'audio']]) {
    const h = nasaHttp({ collection: { items: [] } }, {});
    await nasa.search({ query: 'x', category, page: 1, filters: {}, secrets: fakeSecrets(), http: h });
    assert.equal(params(h.gets[0].url).media_type, mediaType);
  }
});

test('nasa image: original, large and medium, with a preview and a thumbnail on the assets host', async () => {
  const manifest = 'https://images-assets.nasa.gov/image/PIA18033/collection.json';
  const http = nasaHttp(fixture('nasa-search-image.json'), { [manifest]: fixture('nasa-manifest-image.json') });
  const r = await nasa.search({ query: 'earth', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, false);
  const p = r.items[0];
  const base = 'https://images-assets.nasa.gov/image/PIA18033/PIA18033';
  assert.deepEqual(p.renditions.map((x) => [x.id, x.ext, x.url]), [
    ['orig-tif', 'tif', `${base}~orig.tif`], ['large-jpg', 'jpg', `${base}~large.jpg`], ['medium-jpg', 'jpg', `${base}~medium.jpg`],
  ]);
  assert.equal(p.category, 'image');
  assert.equal(p.creator, 'JPL');
  assert.equal(p.thumbnail, `${base}~thumb.jpg`);
  assert.deepEqual(p.preview, { kind: 'image', url: `${base}~medium.jpg` });
});

test('nasa audio: only .mp3 and .wav files, de-duplicated, original first, ids unique per format, previewing the first one', async () => {
  const manifest = 'https://images-assets.nasa.gov/audio/Ep433_Callsign%20White%20Flight/collection.json';
  const http = nasaHttp(fixture('nasa-search-audio.json'), { [manifest]: fixture('nasa-manifest-audio.json') });
  const r = await nasa.search({ query: 'apollo', category: 'sfx', page: 1, filters: {}, secrets: fakeSecrets(), http });
  const a = r.items[0];
  const base = 'https://images-assets.nasa.gov/audio/Ep433_Callsign%20White%20Flight/Ep433_Callsign%20White%20Flight';
  assert.equal(a.category, 'sfx');
  assert.deepEqual(a.renditions.map((x) => [x.id, x.label, x.ext, x.url]), [
    ['orig-mp3', 'Original (MP3)', 'mp3', `${base}~orig.mp3`], ['orig-wav', 'Original (WAV)', 'wav', `${base}~orig.wav`],
    ['128k-mp3', '128k', 'mp3', `${base}~128k.mp3`],
  ]);
  assert.deepEqual(a.preview, { kind: 'audio', url: `${base}~orig.mp3` });
  assert.equal(a.thumbnail, '');
});

test('nasa: a manifest URL off the assets host, or not a list, never makes a rendition', async () => {
  const manifest = 'https://images-assets.nasa.gov/image/PIA18033/collection.json';
  const evil = [
    'http://images-assets.nasa.gov/image/PIA18033/PIA18033~orig.jpg',
    'https://evil.example/PIA18033~large.jpg',
    'ftp://images-assets.nasa.gov/image/PIA18033/PIA18033~medium.jpg',
  ];
  const http = nasaHttp(fixture('nasa-search-image.json'), { [manifest]: evil });
  const r = await nasa.search({ query: 'earth', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.deepEqual(r.items[0].renditions.map((x) => x.url), ['https://images-assets.nasa.gov/image/PIA18033/PIA18033~orig.jpg']);

  const bad = nasaHttp(fixture('nasa-search-image.json'), { [manifest]: { not: 'a list' } });
  await assert.rejects(
    () => nasa.search({ query: 'earth', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(), http: bad }),
    { code: 'BAD_JSON' },
  );
});

test('nasa: when every manifest fails the search fails with that error; unsupported categories are empty', async () => {
  const http = nasaHttp(fixture('nasa-search-video.json'), {});
  http.getJson = async (url) => {
    if (url.startsWith('https://images-api.nasa.gov/search')) return fixture('nasa-search-video.json');
    throw httpError('RATE_LIMITED', 429);
  };
  await assert.rejects(
    () => nasa.search({ query: 'a', category: 'video', page: 1, filters: {}, secrets: fakeSecrets(), http }),
    { code: 'RATE_LIMITED' },
  );
  const h = fakeHttp({});
  assert.deepEqual(
    await nasa.search({ query: 'a', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http: h }),
    { items: [], hasMore: false },
  );
  assert.equal(h.gets.length, 0);
});

// ---------------------------------------------------------------- Internet Archive

const archiveHttp = (search, metadata) => fakeHttp((url) => {
  if (url.startsWith('https://archive.org/advancedsearch.php')) return search;
  return metadata[url] || httpError('NOT_FOUND', 404);
});
const VIDEO_META = {
  'https://archive.org/metadata/PrelingerHomeMovie1': fixture('archive-metadata-video.json'),
  'https://archive.org/metadata/PrelingerHomeMovie2': fixture('archive-metadata-video2.json'),
  'https://archive.org/metadata/NoFilesItem': fixture('archive-metadata-empty.json'),
};

test('archive video: the first item maps to the exact Result, renditions biggest first', async () => {
  const http = archiveHttp(fixture('archive-search-video.json'), VIDEO_META);
  const r = await archive.search({ query: 'cats', category: 'video', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, true);
  assert.equal(r.items.length, 2, 'the item with no playable file is dropped');
  const v = r.items[0];
  const dl = 'https://archive.org/download/PrelingerHomeMovie1';
  assert.deepEqual(
    { ...v, licence: undefined, renditions: undefined },
    {
      source: 'archive', sourceId: 'PrelingerHomeMovie1', category: 'video', title: 'Home Movie: 010315',
      creator: 'Prelinger Archives', creatorUrl: '', sourceUrl: 'https://archive.org/details/PrelingerHomeMovie1',
      thumbnail: 'https://archive.org/services/img/PrelingerHomeMovie1',
      preview: { kind: 'video', url: `${dl}/PrelingerHomeMovie1_512kb.mp4` },
      waveform: null, duration: 181.33, width: 640, height: 480, licence: undefined, renditions: undefined,
    },
  );
  assert.equal(v.licence.code, 'pdm');
  assert.deepEqual(v.renditions.map((x) => ({ ...x })), [
    {
      id: 'PrelingerHomeMovie1.mp4', label: 'h.264 · 640×480', url: `${dl}/PrelingerHomeMovie1.mp4`,
      ext: 'mp4', width: 640, height: 480, fps: null, sizeBytes: 25000000, auth: null,
    },
    {
      id: 'PrelingerHomeMovie1_512kb.mp4', label: '512Kb MPEG4 · 320×240', url: `${dl}/PrelingerHomeMovie1_512kb.mp4`,
      ext: 'mp4', width: 320, height: 240, fps: null, sizeBytes: 9000000, auth: null,
    },
  ]);
});

test('archive video: a missing licence is unknown, a title list uses its first entry, file names are encoded', async () => {
  const http = archiveHttp(fixture('archive-search-video.json'), VIDEO_META);
  const r = await archive.search({ query: 'cats', category: 'video', page: 1, filters: {}, secrets: fakeSecrets(), http });
  const m = r.items[1];
  assert.equal(m.title, 'Home Movie: 003429');
  assert.equal(m.licence.code, 'unknown');
  assert.equal(m.creator, '');
  assert.equal(m.duration, 65);
  assert.equal(m.renditions[0].url, 'https://archive.org/download/PrelingerHomeMovie2/Some%20Movie%20(1950).mp4');
  assert.equal(m.renditions[0].width, null);
  assert.equal(m.width, null);
});

test('archive: the request carries the scope, 30 rows, the page and the field list, and each item is looked up by id', async () => {
  const http = archiveHttp(fixture('archive-search-video.json'), VIDEO_META);
  await archive.search({ query: 'cats', category: 'video', page: 2, filters: {}, secrets: fakeSecrets(), http });
  const u = new URL(http.gets[0].url);
  assert.equal(u.origin + u.pathname, 'https://archive.org/advancedsearch.php');
  assert.deepEqual(params(http.gets[0].url), {
    q: '(cats) AND collection:(prelinger) AND mediatype:(movies)', 'fl[]': 'licenseurl', rows: '30', page: '2', output: 'json',
  });
  assert.deepEqual(u.searchParams.getAll('fl[]'), ['identifier', 'title', 'creator', 'licenseurl']);
  assert.deepEqual(http.gets.slice(1).map((g) => g.url).sort(), [
    'https://archive.org/metadata/NoFilesItem',
    'https://archive.org/metadata/PrelingerHomeMovie1',
    'https://archive.org/metadata/PrelingerHomeMovie2',
  ]);

  const h2 = archiveHttp(fixture('archive-search-music.json'), {
    'https://archive.org/metadata/musopen-bach': fixture('archive-metadata-music.json'),
  });
  await archive.search({ query: 'bach', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http: h2 });
  assert.equal(params(h2.gets[0].url).q, '(bach) AND collection:(musopen) AND mediatype:(audio)');
});

test('archive: the query cannot widen the search past its collection', async () => {
  const http = archiveHttp({ response: { numFound: 0, docs: [] } }, {});
  await archive.search({
    query: 'x) OR (collection:private "y" [z] *', category: 'video', page: 1, filters: {}, secrets: fakeSecrets(), http,
  });
  assert.equal(params(http.gets[0].url).q, '(x OR collection private y z) AND collection:(prelinger) AND mediatype:(movies)');
  const empty = fakeHttp({});
  const r = await archive.search({ query: ' ()"" ', category: 'video', page: 1, filters: {}, secrets: fakeSecrets(), http: empty });
  assert.deepEqual(r, { items: [], hasMore: false });
  assert.equal(empty.gets.length, 0);
});

test('archive music: mp3, flac and ogg only, biggest first, previewing the mp3', async () => {
  const http = archiveHttp(fixture('archive-search-music.json'), {
    'https://archive.org/metadata/musopen-bach': fixture('archive-metadata-music.json'),
  });
  const r = await archive.search({ query: 'bach', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, false);
  const m = r.items[0];
  const dl = 'https://archive.org/download/musopen-bach';
  assert.equal(m.creator, 'Johann Sebastian Bach');
  assert.equal(m.licence.code, 'cc0');
  assert.equal(m.duration, 240.5);
  assert.deepEqual(m.renditions.map((x) => [x.label, x.ext, x.url]), [
    ['Flac', 'flac', `${dl}/bach.flac`], ['VBR MP3', 'mp3', `${dl}/bach.mp3`], ['Ogg Vorbis', 'ogg', `${dl}/bach.ogg`],
  ]);
  assert.deepEqual(m.preview, { kind: 'audio', url: `${dl}/bach.mp3` });
  assert.equal(m.thumbnail, 'https://archive.org/services/img/musopen-bach');
});

test('archive: when every lookup fails the search fails; unsupported categories are empty', async () => {
  const http = fakeHttp((url) => (url.includes('advancedsearch') ? fixture('archive-search-video.json') : httpError('RATE_LIMITED', 429)));
  await assert.rejects(
    () => archive.search({ query: 'a', category: 'video', page: 1, filters: {}, secrets: fakeSecrets(), http }),
    { code: 'RATE_LIMITED' },
  );
  const h = fakeHttp({});
  assert.deepEqual(
    await archive.search({ query: 'a', category: 'image', page: 1, filters: {}, secrets: fakeSecrets(), http: h }),
    { items: [], hasMore: false },
  );
});

// ---------------------------------------------------------------- ccMixter

test('ccmixter: the first item maps to the exact Result', async () => {
  const http = fakeHttp(fixture('ccmixter-query.json'));
  const r = await ccmixter.search({ query: 'piano', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(r.hasMore, false, 'fewer than 30 rows is the last page');
  assert.equal(r.items.length, 2, 'an upload with no files is dropped');
  const c = r.items[0];
  const url = 'https://ccmixter.org/content/_ghost/_ghost_-_Reverie_(small_theme).mp3';
  assert.deepEqual(
    { ...c, licence: undefined, renditions: undefined },
    {
      source: 'ccmixter', sourceId: '25389', category: 'music', title: 'Reverie (small theme)',
      creator: 'Ghost Writer', creatorUrl: 'https://ccmixter.org/people/_ghost',
      sourceUrl: 'https://ccmixter.org/files/_ghost/25389', thumbnail: '',
      preview: { kind: 'audio', url }, waveform: null, duration: 41, width: null, height: null,
      licence: undefined, renditions: undefined,
    },
  );
  assert.equal(c.licence.code, 'cc-by');
  assert.equal(c.licence.name, 'CC BY 3.0');
  assert.equal(
    c.licence.creditLine,
    '"Reverie (small theme)" by Ghost Writer (ccMixter) — CC BY 3.0 https://creativecommons.org/licenses/by/3.0/',
  );
  assert.deepEqual(c.renditions.map((x) => ({ ...x })), [
    { id: '29798', label: 'MP3 (1.57MB)', url, ext: 'mp3', width: null, height: null, fps: null, sizeBytes: 1647847, auth: null },
  ]);
});

test('ccmixter: one rendition per file, the preview is the first mp3, the user name stands in for a missing real name', async () => {
  const http = fakeHttp(fixture('ccmixter-query.json'));
  const r = await ccmixter.search({ query: 'x', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http });
  const c = r.items[1];
  assert.equal(c.creator, 'duckett');
  assert.equal(c.licence.code, 'cc-by-nc');
  assert.deepEqual(c.renditions.map((x) => [x.id, x.label, x.ext]), [
    ['40001', 'ZIP (22.1MB)', 'zip'], ['40002', 'MP3 (1.57MB)', 'mp3'],
  ]);
  assert.deepEqual(c.preview, { kind: 'audio', url: 'https://ccmixter.org/content/_ghost/night_drive.mp3' });
});

test('ccmixter: a zero-based offset from the one-based page, 30 a page, and a full page means there may be more', async () => {
  const rows = fixture('ccmixter-query.json');
  const full = Array.from({ length: 30 }, (_, i) => ({ ...rows[0], upload_id: 1000 + i }));
  const http = fakeHttp(full);
  const r = await ccmixter.search({ query: 'piano keys', category: 'music', page: 3, filters: {}, secrets: fakeSecrets(), http });
  // f=js, not f=json: f=json repeats the whole result list in an X-JSON response
  // header, which can carry characters (’) Electron's net.fetch can't put in a header.
  assert.deepEqual(params(http.gets[0].url), { f: 'js', search: 'piano keys', limit: '30', offset: '60', sort: 'rank' });
  assert.equal(new URL(http.gets[0].url).origin + new URL(http.gets[0].url).pathname, 'https://ccmixter.org/api/query');
  assert.equal(r.hasMore, true);
  assert.equal(r.items.length, 30);
  await ccmixter.search({ query: 'a', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http });
  assert.equal(params(http.gets[1].url).offset, '0');
});

test('ccmixter: an answer that is not a list is no results, and other categories are not searched', async () => {
  const r = await ccmixter.search({
    query: 'a', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http: fakeHttp({ error: 'x' }),
  });
  assert.deepEqual(r, { items: [], hasMore: false });
  const h = fakeHttp([]);
  await ccmixter.search({ query: 'a', category: 'sfx', page: 1, filters: {}, secrets: fakeSecrets(), http: h });
  assert.equal(h.gets.length, 0);
});

// ---------------------------------------------------------------- Jamendo

const KEYED_JAMENDO = fakeSecrets({ jamendo: { clientId: 'JAM-ID' } });

test('jamendo: the first item maps to the exact Result, with peaks and the download as its only rendition', async () => {
  const http = fakeHttp(fixture('jamendo-tracks.json'));
  const r = await jamendo.search({ query: 'sun', category: 'music', page: 1, filters: {}, secrets: KEYED_JAMENDO, http });
  assert.equal(r.hasMore, false);
  const t = r.items[0];
  assert.deepEqual(
    { ...t, licence: undefined, renditions: undefined },
    {
      source: 'jamendo', sourceId: '168', category: 'music', title: 'Sunrise', creator: 'Lazy Bones',
      creatorUrl: 'https://www.jamendo.com/artist/31', sourceUrl: 'https://www.jamendo.com/track/168',
      thumbnail: 'https://usercontent.jamendo.com/?type=album&id=1&width=300',
      preview: { kind: 'audio', url: 'https://prod-1.storage.jamendo.com/?trackid=168&format=mp32&from=app-123' },
      waveform: { kind: 'peaks', peaks: [3, 9, 20, 14, 2] }, duration: 215, width: null, height: null,
      licence: undefined, renditions: undefined,
    },
  );
  assert.equal(t.licence.code, 'cc-by-nc-sa');
  assert.deepEqual(t.renditions.map((x) => ({ ...x })), [
    {
      id: 'mp3', label: 'MP3', url: 'https://prod-1.storage.jamendo.com/download/track/168/mp32/',
      ext: 'mp3', width: null, height: null, fps: null, sizeBytes: null, auth: null,
    },
  ]);
});

test('jamendo: a track with audiodownload_allowed false has no renditions and is dropped', async () => {
  const http = fakeHttp(fixture('jamendo-tracks.json'));
  const r = await jamendo.search({ query: 'x', category: 'music', page: 1, filters: {}, secrets: KEYED_JAMENDO, http });
  assert.deepEqual(r.items.map((i) => i.sourceId), ['168', '170']);
  assert.ok(!r.items.some((i) => i.sourceId === '169'));
});

test('jamendo: a waveform that is not JSON peaks is none, not a failure', async () => {
  const http = fakeHttp(fixture('jamendo-tracks.json'));
  const r = await jamendo.search({ query: 'x', category: 'music', page: 1, filters: {}, secrets: KEYED_JAMENDO, http });
  assert.equal(r.items[1].sourceId, '170');
  assert.equal(r.items[1].waveform, null);
  const odd = fixture('jamendo-tracks.json');
  odd.results[0].waveform = JSON.stringify({ peaks: 'nope' });
  const r2 = await jamendo.search({ query: 'x', category: 'music', page: 1, filters: {}, secrets: KEYED_JAMENDO, http: fakeHttp(odd) });
  assert.equal(r2.items[0].waveform, null);
});

test('jamendo: sends the client id, 30 a page with a zero-based offset, and a full page means there may be more', async () => {
  const data = fixture('jamendo-tracks.json');
  data.results = Array.from({ length: 30 }, (_, i) => ({ ...data.results[0], id: String(500 + i) }));
  const http = fakeHttp(data);
  const r = await jamendo.search({ query: 'sun rise', category: 'music', page: 2, filters: {}, secrets: KEYED_JAMENDO, http });
  assert.equal(r.hasMore, true);
  const u = new URL(http.gets[0].url);
  assert.equal(u.origin + u.pathname, 'https://api.jamendo.com/v3.0/tracks/');
  assert.deepEqual(params(http.gets[0].url), {
    client_id: 'JAM-ID', format: 'json', limit: '30', offset: '30', search: 'sun rise', include: 'licenses', audioformat: 'mp32',
  });
});

test('jamendo: needs the client id, reports a rejected one, and searches music only', async () => {
  const http = fakeHttp(fixture('jamendo-tracks.json'));
  await assert.rejects(
    () => jamendo.search({ query: 'x', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http }),
    { code: 'NO_KEY' },
  );
  await assert.rejects(
    () => jamendo.search({
      query: 'x', category: 'music', page: 1, filters: {}, secrets: KEYED_JAMENDO, http: fakeHttp(fixture('jamendo-error.json')),
    }),
    { code: 'KEY_REJECTED' },
  );
  const other = { headers: { status: 'failed', code: 9, error_message: 'broken' }, results: [] };
  await assert.rejects(
    () => jamendo.search({ query: 'x', category: 'music', page: 1, filters: {}, secrets: KEYED_JAMENDO, http: fakeHttp(other) }),
    { code: 'BAD_JSON' },
  );
  const h = fakeHttp({});
  assert.deepEqual(
    await jamendo.search({ query: 'x', category: 'sfx', page: 1, filters: {}, secrets: KEYED_JAMENDO, http: h }),
    { items: [], hasMore: false },
  );
  assert.equal(h.gets.length, 0);
});

// ---------------------------------------------------------------- everything

test('every adapter keeps previews, thumbnails and waveform images on its own hosts, and only https URLs', async () => {
  const nasaManifests = {
    [VIDEO_MANIFEST]: fixture('nasa-manifest-video.json'),
    'https://images-assets.nasa.gov/image/PIA18033/collection.json': fixture('nasa-manifest-image.json'),
    'https://images-assets.nasa.gov/audio/Ep433_Callsign%20White%20Flight/collection.json': fixture('nasa-manifest-audio.json'),
  };
  const archiveMeta = { ...VIDEO_META, 'https://archive.org/metadata/musopen-bach': fixture('archive-metadata-music.json') };
  const cases = [
    [freesound, 'sfx', () => fakeHttp(fixture('freesound-search.json'))],
    [freesound, 'music', () => fakeHttp(fixture('freesound-search.json'))],
    [nasa, 'video', () => nasaHttp(fixture('nasa-search-video.json'), nasaManifests)],
    [nasa, 'image', () => nasaHttp(fixture('nasa-search-image.json'), nasaManifests)],
    [nasa, 'sfx', () => nasaHttp(fixture('nasa-search-audio.json'), nasaManifests)],
    [archive, 'video', () => archiveHttp(fixture('archive-search-video.json'), archiveMeta)],
    [archive, 'music', () => archiveHttp(fixture('archive-search-music.json'), archiveMeta)],
    [ccmixter, 'music', () => fakeHttp(fixture('ccmixter-query.json'))],
    [jamendo, 'music', () => fakeHttp(fixture('jamendo-tracks.json'))],
  ];
  for (const [adapter, category, makeHttp] of cases) {
    const r = await adapter.search({
      query: 'q', category, page: 1, filters: {}, http: makeHttp(),
      secrets: fakeSecrets({ freesound: { clientSecret: 'k' }, jamendo: { clientId: 'k' } }),
    });
    assert.ok(r.items.length > 0, `${adapter.id} ${category}`);
    for (const item of r.items) {
      const onHost = [item.thumbnail, item.preview && item.preview.url, item.waveform && item.waveform.url].filter(Boolean);
      for (const url of onHost) assert.ok(adapter.previewHosts.includes(new URL(url).hostname), `${adapter.id}: ${url}`);
      assert.ok(item.renditions.length > 0);
      assert.equal(item.source, adapter.id);
      assert.equal(item.category, category);
      for (const rend of item.renditions) assert.ok(rend.url.startsWith('https://'), `${adapter.id}: ${rend.url}`);
      for (const url of [item.thumbnail, item.preview && item.preview.url].filter(Boolean)) {
        assert.ok(url.startsWith('https://'));
      }
    }
  }
});

test('titles and creators are capped at 200 characters', async () => {
  const data = fixture('ccmixter-query.json');
  data[0].upload_name = 'T'.repeat(300);
  data[0].user_real_name = 'A'.repeat(300);
  const r = await ccmixter.search({
    query: 'q', category: 'music', page: 1, filters: {}, secrets: fakeSecrets(), http: fakeHttp(data),
  });
  assert.equal(r.items[0].title.length, 200);
  assert.equal(r.items[0].creator.length, 200);
});

test('a creator or source link that is not https comes out null, in every adapter', async () => {
  const bad = ['http://example.com/page', 'javascript:alert(1)', '//example.com/x', '/relative'];
  const secrets = fakeSecrets({ freesound: { clientSecret: 'k' }, jamendo: { clientId: 'k' }, pexels: { apiKey: 'k' } });
  const run = (adapter, category, data) => adapter.search({
    query: 'q', category, page: 1, filters: {}, secrets, http: fakeHttp(data),
  });
  for (const url of bad) {
    const fs1 = fixture('freesound-search.json');
    fs1.results[0].url = url;
    assert.equal((await run(freesound, 'sfx', fs1)).items[0].sourceUrl, null, url);

    const cc = fixture('ccmixter-query.json');
    cc[0].artist_page_url = url;
    cc[0].file_page_url = url;
    const c = (await run(ccmixter, 'music', cc)).items[0];
    assert.equal(c.creatorUrl, null, url);
    assert.equal(c.sourceUrl, null, url);

    const jam = fixture('jamendo-tracks.json');
    jam.results[0].shareurl = url;
    assert.equal((await run(jamendo, 'music', jam)).items[0].sourceUrl, null, url);
  }
  // The Task 8 adapters share the same builder.
  const pexels = require('../plugin/apps/open-shelf/sources/pexels');
  const px = fixture('pexels-videos.json');
  px.videos[0].url = 'http://www.pexels.com/video/x-1/';
  px.videos[0].user.url = 'javascript:alert(1)';
  const v = (await run(pexels, 'video', px)).items[0];
  assert.equal(v.sourceUrl, null);
  assert.equal(v.creatorUrl, null);
});
