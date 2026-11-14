'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSettings, DEFAULTS } = require('../plugin/core/settings');

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const defaults = DEFAULTS('C:\\Docs');

function entry(i) {
  return {
    videoId: 'v' + i,
    url: 'https://youtu.be/v' + i,
    title: 'T' + i,
    channel: 'C',
    thumbnail: 't',
    height: 1080,
    path: 'D:\\x\\' + i + '.mp4',
    project: 'P',
    at: new Date(2026, 0, 1, 0, 0, i).toISOString(),
  };
}

test('DEFAULTS: shape', () => {
  assert.deepEqual(defaults, {
    quality: 1080,
    globalRoot: path.join('C:\\Docs', 'Editing Suite', 'Downloads'),
    projectFolders: {},
    bringAudio: false,
    binName: 'YouTube B-Roll',
    watchClipboard: true,
    history: [],
  });
});

test('fresh dir returns defaults', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  assert.deepEqual(s.get(), defaults);
}));

test('update persists across instances', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  const out = s.update({ quality: 720 });
  assert.equal(out.quality, 720);
  const s2 = createSettings(dir, defaults);
  assert.equal(s2.get().quality, 720);
  assert.equal(s2.get().binName, 'YouTube B-Roll');
  assert.equal(fs.existsSync(path.join(dir, 'settings.json.tmp')), false);
}));

test('get returns a copy', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  const a = s.get();
  a.quality = 1;
  a.history.push(entry(1));
  a.projectFolders.x = 'y';
  assert.equal(s.get().quality, 1080);
  assert.equal(s.get().history.length, 0);
  assert.deepEqual(s.get().projectFolders, {});
}));

test('corrupt JSON returns defaults and keeps a .bak', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), '{not json');
  const s = createSettings(dir, defaults);
  assert.deepEqual(s.get(), defaults);
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json.bak'), 'utf8'), '{not json');
}));

test('setProjectFolder sets and clears', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  s.setProjectFolder('P1', 'D:\\p1');
  assert.deepEqual(createSettings(dir, defaults).get().projectFolders, { P1: 'D:\\p1' });
  s.setProjectFolder('P1', null);
  assert.deepEqual(createSettings(dir, defaults).get().projectFolders, {});
}));

test('history keeps newest 200, newest first', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  for (let i = 0; i < 205; i++) s.addHistory(entry(i));
  const h = createSettings(dir, defaults).get().history;
  assert.equal(h.length, 200);
  assert.equal(h[0].videoId, 'v204');
  assert.equal(h[199].videoId, 'v5');
}));

test('addHistory moves a re-imported item to the top instead of duplicating it', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  const a = Object.assign(entry(1), { height: 1080, path: 'D:\Media\a.mp4' });
  const b = Object.assign(entry(2), { height: 1080, path: 'D:\Media\b.mp4' });
  s.addHistory(a);
  s.addHistory(b);
  // Same videoId, height and path (case-insensitive): replaces the old entry.
  s.addHistory(Object.assign({}, a, { path: 'd:\media\A.MP4', at: 'later' }));
  const h = createSettings(dir, defaults).get().history;
  assert.equal(h.length, 2);
  assert.equal(h[0].videoId, 'v1');
  assert.equal(h[0].at, 'later');
  assert.equal(h[1].videoId, 'v2');
  // A different height or path is a different item.
  s.addHistory(Object.assign({}, a, { height: 720 }));
  s.addHistory(Object.assign({}, a, { path: 'D:\Other\a.mp4' }));
  assert.equal(s.get().history.length, 4);
}));
