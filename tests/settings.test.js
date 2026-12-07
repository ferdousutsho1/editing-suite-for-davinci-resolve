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
    watchClipboard: true,
    history: [],
    importAudio: false,
    scaling: 'fill',
    clipColor: { enabled: true, color: 'Orange' },
    creditMarker: { enabled: true, color: 'Blue' },
    sceneDetection: { enabled: true, sensitivity: 'medium' },
    saveTo: 'project',
    sharedRoot: path.join('C:\\Docs', 'Editing Suite', 'Shared'),
    imageDurationSec: 5,
    audioFades: { music: { in: 0, out: 1 }, sfx: { in: 0, out: 0 } },
    hideNonCommercial: false,
    previewVolume: 1,
    tags: ['B-roll', 'BGM', 'SFX', 'Stock Video', 'Stock Image', 'GIF', 'Sticker'],
    categoryTags: {
      broll: ['B-roll'], music: ['BGM'], sfx: ['SFX'], video: ['Stock Video'],
      image: ['Stock Image'], gif: ['GIF'], sticker: ['Sticker'],
    },
    categoryColors: { music: 'Teal', sfx: 'Blue', video: 'Purple', image: 'Lime', gif: 'Pink', sticker: 'Pink' },
    sources: {},
    legacyBin: { name: 'YouTube B-Roll', declined: [], done: [] },
    tagsMigrated: false,
    updateCheckOnStartup: true,
    updateSkippedVersion: '',
    updateLastCheckedAt: 0,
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
  assert.deepEqual(got.categoryTags.broll, ['B-roll']);
  assert.equal(got.saveTo, 'project');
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
  assert.equal(s2.get().legacyBin.name, 'YouTube B-Roll');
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

test('binName and defaultTags migrate once into legacyBin.name and categoryTags.broll', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ binName: 'My Bin', defaultTags: ['x'] }));
  const s = createSettings(dir, defaults);
  const got = s.get();
  assert.deepEqual(got.legacyBin, { name: 'My Bin', declined: [], done: [] });
  assert.deepEqual(got.categoryTags.broll, ['B-roll', 'x']);
  assert.equal('binName' in got, false);
  assert.equal('defaultTags' in got, false);
  // the other categories keep their defaults
  assert.deepEqual(got.categoryTags.music, ['BGM']);
  // persist, reload: the migration does not run a second time
  s.update({ quality: 720 });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal('binName' in saved, false);
  assert.equal('defaultTags' in saved, false);
  const again = createSettings(dir, defaults).get();
  assert.deepEqual(again.legacyBin, { name: 'My Bin', declined: [], done: [] });
  assert.deepEqual(again.categoryTags.broll, ['B-roll', 'x']);
}));

test('migration: old defaultTags are de-duplicated against B-roll, order kept', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ defaultTags: ['b-roll', 'City', 'city', 'x'] }));
  const got = createSettings(dir, defaults).get();
  assert.deepEqual(got.categoryTags.broll, ['B-roll', 'City', 'x']);
  assert.equal(got.legacyBin.name, 'YouTube B-Roll');
}));

test('a stale binName next to an existing legacyBin is dropped without re-migrating', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    binName: 'Stale', defaultTags: ['stale'], legacyBin: { name: 'Kept', declined: ['p'], done: ['q'] },
    categoryTags: { broll: ['B-roll'] },
  }));
  const got = createSettings(dir, defaults).get();
  assert.deepEqual(got.legacyBin, { name: 'Kept', declined: ['p'], done: ['q'] });
  assert.deepEqual(got.categoryTags.broll, ['B-roll']);
  assert.equal('binName' in got, false);
  assert.equal('defaultTags' in got, false);
}));

test('a partial categoryTags/categoryColors/audioFades from disk is filled from the defaults', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    legacyBin: { name: 'X', declined: [], done: [] },
    categoryTags: { sfx: ['Hit'] }, categoryColors: { music: 'Red' }, audioFades: { music: { in: 2, out: 3 } },
  }));
  const got = createSettings(dir, defaults).get();
  assert.deepEqual(got.categoryTags.sfx, ['Hit']);
  assert.deepEqual(got.categoryTags.broll, ['B-roll']);
  assert.equal(got.categoryColors.music, 'Red');
  assert.equal(got.categoryColors.sfx, 'Blue');
  assert.deepEqual(got.audioFades, { music: { in: 2, out: 3 }, sfx: { in: 0, out: 0 } });
}));

test('a settings.json that cannot be read (EBUSY) is never overwritten: in-memory defaults, save is a no-op, status says why', (t) => withDir((dir) => {
  t.mock.method(console, 'error', () => {});
  const file = path.join(dir, 'settings.json');
  const original = JSON.stringify({ quality: 720, tagsMigrated: false, legacyBin: { name: 'Mine', declined: [], done: [] } });
  fs.writeFileSync(file, original);
  const busy = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };
  const s = createSettings(dir, defaults, { readFileSync: busy });
  assert.equal(s.status.ok, false);
  assert.match(s.status.error, /EBUSY/);
  assert.equal(s.get().quality, 1080, 'in-memory defaults for this session');
  const after = s.update({ tagsMigrated: true });
  assert.equal(after.tagsMigrated, true, 'the change holds in memory');
  s.setProjectFolder('P', 'D:/proj');
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'the real file is byte-for-byte unchanged');
  assert.equal(fs.existsSync(file + '.bak'), false);
  assert.equal(fs.existsSync(file + '.tmp'), false);
}));

test('a missing settings.json means defaults and status ok; saves create it', () => withDir((dir) => {
  const s = createSettings(dir, defaults);
  assert.deepEqual(s.status, { ok: true, error: null });
  s.update({ quality: 720 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).quality, 720);
}));

test('a corrupt settings.json still counts as available (defaults + .bak), status ok', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), '{not json');
  const s = createSettings(dir, defaults);
  assert.deepEqual(s.status, { ok: true, error: null });
}));
