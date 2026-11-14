'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findCached } = require('../plugin/apps/clip-grabber/cache');

const history = [
  { videoId: 'abc', height: 1080, path: 'D:\\p1\\x.mp4' },
];

test('same folder and file exists: use', () => {
  const r = findCached(history, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true);
  assert.deepEqual(r, { action: 'use', path: 'D:\\p1\\x.mp4' });
});

test('folder comparison is case-insensitive', () => {
  const r = findCached(history, { videoId: 'abc', height: 1080, destDir: 'd:\\P1\\' }, () => true);
  assert.equal(r.action, 'use');
});

test('another folder and file exists: copy', () => {
  const r = findCached(history, { videoId: 'abc', height: 1080, destDir: 'D:\\p2' }, () => true);
  assert.deepEqual(r, { action: 'copy', from: 'D:\\p1\\x.mp4', to: 'D:\\p2\\x.mp4' });
});

test('file missing: download', () => {
  const r = findCached(history, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => false);
  assert.deepEqual(r, { action: 'download' });
});

test('different height: download', () => {
  const r = findCached(history, { videoId: 'abc', height: 720, destDir: 'D:\\p1' }, () => true);
  assert.deepEqual(r, { action: 'download' });
});

test('different video or empty history: download', () => {
  assert.deepEqual(findCached(history, { videoId: 'zzz', height: 1080, destDir: 'D:\\p1' }, () => true), { action: 'download' });
  assert.deepEqual(findCached([], { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true), { action: 'download' });
  assert.deepEqual(findCached(undefined, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true), { action: 'download' });
});

test('newest entry first, skipping entries whose file is gone', () => {
  const h = [
    { videoId: 'abc', height: 1080, path: 'D:\\new\\x.mp4' },
    { videoId: 'abc', height: 1080, path: 'D:\\old\\x.mp4' },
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
    { videoId: 'abc', height: 1080, path: 'D:\\p2\\x.mp4' },
    { videoId: 'abc', height: 1080, path: 'D:\\p1\\x.mp4' },
  ];
  assert.deepEqual(
    findCached(h, { videoId: 'abc', height: 1080, destDir: 'D:\\p1' }, () => true),
    { action: 'use', path: 'D:\\p1\\x.mp4' }
  );
});
