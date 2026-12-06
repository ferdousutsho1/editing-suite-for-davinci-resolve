'use strict';

// Every adapter, run over its fixtures: within one result, rendition ids are unique
// (the download service picks a rendition by id, so a repeated id picks the wrong file).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('../plugin/apps/open-shelf/sources');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sources', name), 'utf8'));

// Per adapter and category: the search fixture, and the follow-up documents by URL.
const NASA_MANIFESTS = {
  'https://images-assets.nasa.gov/video/NDTV000908_Apollo%20Digest/collection.json': 'nasa-manifest-video.json',
  'https://images-assets.nasa.gov/image/PIA18033/collection.json': 'nasa-manifest-image.json',
  'https://images-assets.nasa.gov/audio/Ep433_Callsign%20White%20Flight/collection.json': 'nasa-manifest-audio.json',
};
const ARCHIVE_META = {
  'https://archive.org/metadata/PrelingerHomeMovie1': 'archive-metadata-video.json',
  'https://archive.org/metadata/PrelingerHomeMovie2': 'archive-metadata-video2.json',
  'https://archive.org/metadata/NoFilesItem': 'archive-metadata-empty.json',
  'https://archive.org/metadata/musopen-bach': 'archive-metadata-music.json',
};
const SEARCH = {
  pexels: { video: 'pexels-videos.json', image: 'pexels-photos.json' },
  pixabay: { image: 'pixabay-images.json', video: 'pixabay-videos.json' },
  openverse: { image: 'openverse-images.json', gif: 'openverse-images.json', music: 'openverse-audio.json', sfx: 'openverse-audio.json' },
  wikimedia: {
    video: 'wikimedia-search.json', image: 'wikimedia-search.json', gif: 'wikimedia-search.json',
    music: 'wikimedia-audio.json', sfx: 'wikimedia-audio.json',
  },
  freesound: { sfx: 'freesound-search.json', music: 'freesound-search.json' },
  nasa: { video: 'nasa-search-video.json', image: 'nasa-search-image.json', sfx: 'nasa-search-audio.json' },
  archive: { video: 'archive-search-video.json', music: 'archive-search-music.json' },
  ccmixter: { music: 'ccmixter-query.json' },
  jamendo: { music: 'jamendo-tracks.json' },
  giphy: { gif: 'giphy-gifs.json', sticker: 'giphy-stickers.json' },
};
const FOLLOW_UPS = { ...NASA_MANIFESTS, ...ARCHIVE_META };

function httpFor(searchFixture) {
  const notFound = () => Object.assign(new Error('HTTP 404'), { code: 'NOT_FOUND', status: 404 });
  return {
    async getJson(url) {
      if (FOLLOW_UPS[url]) return fixture(FOLLOW_UPS[url]);
      if (/collection\.json$|archive\.org\/metadata\//.test(url)) throw notFound();
      return fixture(searchFixture);
    },
    async postForm() { return { access_token: 'tok', expires_in: 3600 }; },
  };
}
const secrets = {
  get: () => 'key',
  has: () => true,
};

test('no adapter gives two renditions of one result the same id', async () => {
  let checked = 0;
  for (const adapter of registry) {
    if (adapter.browseOnly) continue;
    assert.ok(SEARCH[adapter.id], `fixtures listed for ${adapter.id}`);
    for (const category of adapter.categories) {
      const name = SEARCH[adapter.id][category];
      assert.ok(name, `a fixture for ${adapter.id} ${category}`);
      const r = await adapter.search({ query: 'x', category, page: 1, filters: {}, secrets, http: httpFor(name) });
      for (const item of r.items) {
        const ids = (item.renditions || []).map((x) => x.id);
        assert.equal(new Set(ids).size, ids.length, `${adapter.id} ${category} ${item.sourceId}: ${ids.join(', ')}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 20, `results checked: ${checked}`);
});
