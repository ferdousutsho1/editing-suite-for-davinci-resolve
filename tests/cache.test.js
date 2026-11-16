'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findCached } = require('../plugin/apps/clip-grabber/cache');

// LibraryEntry shape (newest first, as library.list() returns it); findCached
// reads only videoId, height and path.
const lib = (videoId, height, p) => ({
  id: 'id-' + p, videoId, url: 'https://youtu.be/' + videoId, title: 'T', channel: 'C', thumbnail: 't',
  duration: 60, height, fps: 24, codec: 'h264', path: p, project: 'P', tags: [],
  addedAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, missing: false,
});
const entries = [
  lib('abc', 1080, 'D:\\p1\\x.mp4'),
];

test('same folder and file exists: use', () => {
  const r = findCached(entries, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true);
  assert.deepEqual(r, { action: 'use', path: 'D:\\p1\\x.mp4' });
});

test('folder comparison is case-insensitive', () => {
  const r = findCached(entries, { videoId: 'abc', height: 1080, destDir: 'd:\\P1\\' }, () => true);
  assert.equal(r.action, 'use');
});

test('another folder and file exists: copy', () => {
  const r = findCached(entries, { videoId: 'abc', height: 1080, destDir: 'D:\\p2' }, () => true);
  assert.deepEqual(r, { action: 'copy', from: 'D:\\p1\\x.mp4', to: 'D:\\p2\\x.mp4' });
});

test('file missing: download', () => {
  const r = findCached(entries, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => false);
  assert.deepEqual(r, { action: 'download' });
});

test('different height: download', () => {
  const r = findCached(entries, { videoId: 'abc', height: 720, destDir: 'D:\\p1' }, () => true);
  assert.deepEqual(r, { action: 'download' });
});

test('different video or empty entries: download', () => {
  assert.deepEqual(findCached(entries, { videoId: 'zzz', height: 1080, destDir: 'D:\\p1' }, () => true), { action: 'download' });
  assert.deepEqual(findCached([], { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true), { action: 'download' });
  assert.deepEqual(findCached(undefined, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true), { action: 'download' });
});

test('newest entry first, skipping entries whose file is gone', () => {
  const h = [
    lib('abc', 1080, 'D:\\new\\x.mp4'),
    lib('abc', 1080, 'D:\\old\\x.mp4'),
  ];
  const onlyOld = (p) => p === 'D:\\old\\x.mp4';
  assert.deepEqual(
    findCached(h, { videoId: 'abc', height: 1080, destDir: 'D:\\old' }, onlyOld),
    { action: 'use', path: 'D:\\old\\x.mp4' }
  );
  assert.deepEqual(
    findCached(h, { videoId: 'abc', height: 1080, destDir: 'D:\\new' }, () => true),
    { action: 'use', path: 'D:\\new\\x.mp4' }
  );
});

test('prefers an entry already in destDir over a newer one elsewhere', () => {
  const h = [
    lib('abc', 1080, 'D:\\p2\\x.mp4'),
    lib('abc', 1080, 'D:\\p1\\x.mp4'),
  ];
  assert.deepEqual(
    findCached(h, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true),
    { action: 'use', path: 'D:\\p1\\x.mp4' }
  );
});
