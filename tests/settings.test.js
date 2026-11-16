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
    binName: 'YouTube B-Roll',
    watchClipboard: true,
    history: [],
    importAudio: false,
    scaling: 'fill',
    clipColor: { enabled: true, color: 'Orange' },
    creditMarker: { enabled: true, color: 'Blue' },
    sceneDetection: { enabled: true, sensitivity: 'medium' },
    defaultTags: [],
  });
});

test('a stored bringAudio migrates to importAudio and is removed', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ bringAudio: true, quality: 720 }));
  const got = createSettings(dir, defaults).get();
  assert.equal(got.importAudio, true);
  assert.equal('bringAudio' in got, false);
  assert.equal(got.quality, 720);
  // an explicit importAudio wins over a stale bringAudio
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ bringAudio: true, importAudio: false }));
  const got2 = createSettings(dir, defaults).get();
  assert.equal(got2.importAudio, false);
  assert.equal('bringAudio' in got2, false);
  // a stored false migrates too
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ bringAudio: false }));
  assert.equal(createSettings(dir, defaults).get().importAudio, false);
}));

test('new defaults are present when loading an old settings file', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ quality: 720 }));
  const got = createSettings(dir, defaults).get();
  assert.equal(got.scaling, 'fill');
  assert.deepEqual(got.clipColor, { enabled: true, color: 'Orange' });
  assert.deepEqual(got.defaultTags, []);
}));

test('addHistory is gone; history stays readable for the one-time migration', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  assert.equal(s.addHistory, undefined);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ history: [entry(1), entry(2)] }));
  assert.equal(createSettings(dir, defaults).get().history.length, 2);
}));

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
