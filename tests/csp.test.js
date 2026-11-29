'use strict';

// The UI pages' Content-Security-Policy: the suite's base policy plus, in img-src and
// media-src, every search adapter's previewHosts by exact host (never a bare https:).
// Browse-only registry entries (LottieFiles) have no search and add nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('../plugin/apps/open-shelf/sources');

const BASE = {
  'default-src': ["'self'"],
  'img-src': ["'self'", 'https://*.ytimg.com', 'https://*.ggpht.com', 'data:', 'es-media:'],
  'media-src': ['es-media:'],
  'style-src': ["'self'"],
  'script-src': ["'self'"],
};

const searchable = registry.filter((a) => !a.browseOnly);
const PREVIEW_ORIGINS = [...new Set(searchable.flatMap((a) => a.previewHosts))].sort().map((h) => `https://${h}`);

function cspOf(page) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'ui', page), 'utf8');
  const m = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html);
  assert.ok(m, `${page} has a CSP`);
  return Object.fromEntries(m[1].split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
}

test('index.html: img-src and media-src are the base policy plus the sorted union of previewHosts', () => {
  const csp = cspOf('index.html');
  assert.deepEqual(csp, {
    ...BASE,
    'img-src': [...BASE['img-src'], ...PREVIEW_ORIGINS],
    'media-src': [...BASE['media-src'], ...PREVIEW_ORIGINS],
  });
  assert.ok(PREVIEW_ORIGINS.length >= 10);
  for (const list of [csp['img-src'], csp['media-src']]) assert.equal(list.includes('https:'), false, 'never a bare https:');
});

test('preview.html (the dev page) carries the same policy, plus \'self\' media for dev/sample.mp4', () => {
  const csp = cspOf('preview.html');
  assert.deepEqual(csp, {
    ...BASE,
    'img-src': [...BASE['img-src'], ...PREVIEW_ORIGINS],
    'media-src': ["'self'", ...BASE['media-src'], ...PREVIEW_ORIGINS],
  });
});

test('every searchable adapter has the full adapter interface; browse-only entries have no search', () => {
  assert.ok(searchable.length >= 10);
  for (const a of searchable) {
    assert.match(a.id, /^[a-z0-9-]{1,40}$/, a.id);
    assert.equal(typeof a.name, 'string', a.id);
    assert.ok(Array.isArray(a.categories) && a.categories.length, a.id);
    assert.ok(Array.isArray(a.keyFields), a.id);
    assert.ok(Array.isArray(a.requiredKeys) && a.requiredKeys.every((k) => a.keyFields.includes(k)), a.id);
    assert.equal(typeof a.keyUrl, 'string', a.id);
    assert.ok(a.keyUrl === '' || a.keyUrl.startsWith('https://'), a.id);
    assert.ok(Array.isArray(a.previewHosts) && a.previewHosts.length, a.id);
    assert.ok(a.previewHosts.every((h) => /^[a-z0-9.-]+$/.test(h)), `${a.id}: exact hosts only`);
    assert.ok(a.attribution === null || typeof a.attribution === 'string', a.id);
    assert.equal(typeof a.search, 'function', a.id);
  }
  for (const a of registry.filter((x) => x.browseOnly)) {
    assert.equal(a.search, undefined, a.id);
    assert.deepEqual(a.previewHosts || [], [], a.id);
  }
  assert.equal(new Set(registry.map((a) => a.id)).size, registry.length, 'ids are unique');
});
