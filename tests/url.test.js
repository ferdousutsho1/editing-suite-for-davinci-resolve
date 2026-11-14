'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeUrl, parseTimeInput } = require('../plugin/apps/clip-grabber/url');

test('strips playlist params and reads t', () => assert.deepEqual(
  normalizeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4&t=90'),
  { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', startSec: 90 }));

test('youtu.be with 1m30s', () => assert.deepEqual(
  normalizeUrl('https://youtu.be/dQw4w9WgXcQ?t=1m30s'),
  { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', startSec: 90 }));

test('shorts', () => assert.equal(normalizeUrl('https://www.youtube.com/shorts/abcdefghijk').url,
  'https://www.youtube.com/watch?v=abcdefghijk'));

test('mobile host, no scheme', () => assert.equal(normalizeUrl('m.youtube.com/watch?v=dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ'));

test('other sites pass through', () => assert.deepEqual(normalizeUrl('https://vimeo.com/123456'),
  { url: 'https://vimeo.com/123456', videoId: null, startSec: null }));

test('garbage is null', () => assert.equal(normalizeUrl('not a url'), null));

test('parseTimeInput forms', () => {
  for (const [i, o] of [['45', 45], ['0:45', 45], ['1:02:03', 3723], ['1m30s', 90], ['90s', 90], ['', null], ['abc', null], ['1:75', null]])
    assert.equal(parseTimeInput(i), o, i);
});

test('loads as a browser script and exposes globalThis.ClipGrabberUrl', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '../plugin/apps/clip-grabber/url.js'), 'utf8');
  const sandbox = { URL };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  assert.equal(typeof sandbox.ClipGrabberUrl.normalizeUrl, 'function');
  assert.equal(typeof sandbox.ClipGrabberUrl.parseTimeInput, 'function');
  assert.equal(sandbox.ClipGrabberUrl.parseTimeInput('1:02:03'), 3723);
  assert.equal(Object.keys(sandbox).sort().join(','), 'ClipGrabberUrl,URL,globalThis');
});
