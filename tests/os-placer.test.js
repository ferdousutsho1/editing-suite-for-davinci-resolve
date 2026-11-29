'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createShelfPlacer } = require('../plugin/apps/open-shelf/placer');
const { fromCc, named, noteFor } = require('../plugin/apps/open-shelf/licence');

const BASE = path.join('D:', 'proj', 'Proj');
const SHARED = path.join('D:', 'Shared');
const OTHER = path.join('D:', 'other', 'Other');
const inShelf = (base, folder, name) => path.join(base, 'Open Shelf', folder, name);

const MARKS = { in: 100, out: 249, durationFrames: 150 };

function makeCtx({ timeline, ...rest } = {}) {
  return {
    connected: true,
    projectName: 'Proj',
    projectMediaLocation: 'D:/proj',
    timeline: timeline === null ? null
      : { id: 'tl-1', name: 'Main', fps: 30, startFrame: 0, marks: MARKS, playheadFrame: 500, ...timeline },
    ...rest,
  };
}

const shelfEntry = (fields) => ({
  app: 'open-shelf', project: 'Proj', location: 'project', suiteTagHistory: [], hasAlpha: false,
  creator: 'Ann', rendition: 'hq', addedAt: '2026-11-01T00:00:00Z', lastUsedAt: null, ...fields,
});

const SFX = shelfEntry({
  id: 'sfx', kind: 'sfx', title: 'Whoosh', source: 'freesound', sourceId: '1', sourceUrl: 'https://freesound.org/s/1/',
  licence: { ...fromCc('by'), creditLine: '"Whoosh" by Ann (Freesound) \u2014 CC BY 4.0' },
  path: inShelf(BASE, 'SFX', 'Whoosh [freesound-1].wav'), tags: ['SFX'],
});
const GIF = shelfEntry({
  id: 'gif', kind: 'gif', title: 'Wave', source: 'giphy', sourceId: 'g1', sourceUrl: 'https://giphy.com/gifs/g1',
  licence: { ...named('giphy'), creditLine: '' }, hasAlpha: true,
  path: inShelf(BASE, 'GIFs', 'Wave [giphy-g1].mov'), tags: ['GIF'],
});
const TRACK = shelfEntry({
  id: 'music', kind: 'music', title: 'Song', source: 'jamendo', sourceId: 'j1', sourceUrl: 'https://jamendo.com/track/j1',
  licence: { ...fromCc('by-nc'), creditLine: '"Song" by Ann (Jamendo) \u2014 CC BY-NC 4.0' },
  path: inShelf(BASE, 'Music', 'Song [jamendo-j1].mp3'), tags: ['BGM'],
});
const VIDEO = shelfEntry({
  id: 'video', kind: 'video', title: 'Sea', source: 'pexels', sourceId: 'p1', sourceUrl: 'https://pexels.com/video/p1',
  licence: { ...named('pexels'), creditLine: '' }, path: inShelf(BASE, 'Videos', 'Sea [pexels-p1].mp4'), tags: ['Stock Video'],
});
const IMAGE = shelfEntry({
  id: 'image', kind: 'image', title: 'Hill', source: 'pixabay', sourceId: 'x1', sourceUrl: 'https://pixabay.com/x1',
  licence: { ...named('pixabay'), creditLine: '' }, path: inShelf(BASE, 'Images', 'Hill [pixabay-x1].jpg'), tags: ['Stock Image'],
});
const STICKER = shelfEntry({
  id: 'sticker', kind: 'sticker', title: 'Star', source: 'lottiefiles', sourceId: 'l1', sourceUrl: 'https://lottiefiles.com/l1',
  licence: { ...named('lottie-simple'), creditLine: '' }, path: inShelf(BASE, 'Stickers', 'Star [lottiefiles-l1].mov'), tags: ['Sticker'],
});
const GLOBAL = shelfEntry({
  ...VIDEO, id: 'global', project: null, location: 'global', path: inShelf(SHARED, 'Videos', 'Sea [pexels-p1].mp4'),
});
const FOREIGN = shelfEntry({
  ...VIDEO, id: 'foreign', sourceId: 'p2', project: 'Other', path: inShelf(OTHER, 'Videos', 'Sea [pexels-p2].mp4'),
});

const SETTINGS = {
  scaling: 'fill',
  clipColor: { enabled: true, color: 'Orange' },
  creditMarker: { enabled: true, color: 'Blue' },
  categoryColors: { music: 'Teal', sfx: 'Blue', video: 'Purple', image: 'Lime', gif: 'Pink', sticker: 'Pink' },
  imageDurationSec: 5,
  audioFades: { music: { in: 0, out: 1 }, sfx: { in: 0, out: 0 } },
};

const ALL = [SFX, GIF, TRACK, VIDEO, IMAGE, STICKER, GLOBAL, FOREIGN];

function setup({
  entries = ALL, ctxs, settings = SETTINGS, projectName = 'Proj', keywordsResult = true,
  placeResult = { placed: true, timelineName: 'Main', trackIndex: 2, pieces: 1, placedTlFrames: 150, shortByFrames: 0, warnings: [] },
  clipInfo = { fps: 30, frames: 3000 }, creditsResult = { added: true },
} = {}) {
  const calls = {
    importFile: [], placeMedia: [], addToMediaPool: [], syncKeywords: [], noteSuiteTags: [], credits: [],
    add: [], touch: [], copyFile: [], link: [],
  };
  const files = new Set(entries.map((e) => e.path));
  const lib = entries.map((e) => ({ ...e }));
  let nextId = 1;
  const library = {
    get: (id) => { const e = lib.find((x) => x.id === id); return e ? { ...e } : null; },
    findByPath: (p) => { const e = lib.find((x) => x.path.toLowerCase() === p.toLowerCase()); return e ? { ...e } : null; },
    add: (fields) => {
      calls.add.push(fields);
      const e = { ...fields, id: 'new-' + nextId++ };
      lib.unshift(e);
      return { ...e };
    },
    touch: (id) => { calls.touch.push(id); },
    noteSuiteTags: (id, tags) => { calls.noteSuiteTags.push([id, tags]); },
  };
  const queue = (ctxs || [makeCtx()]).slice();
  let last = null;
  const getContext = async () => {
    if (queue.length) last = queue.shift();
    return JSON.parse(JSON.stringify(last));
  };
  const bridge = {
    getProjectName: async () => projectName,
    importFile: async (p, o) => { calls.importFile.push([p, o]); return { item: p }; },
    placeMedia: async (item, target, opts) => {
      calls.placeMedia.push([item, target, opts]);
      return typeof placeResult === 'function' ? placeResult(item, target, opts) : placeResult;
    },
    addToMediaPool: async (item, marks) => { calls.addToMediaPool.push([item, marks]); return { ok: true }; },
    clipInfo: async () => clipInfo,
    syncKeywords: async (item, o) => {
      calls.syncKeywords.push([item, o]);
      if (keywordsResult === 'throw') throw new Error('gone');
      return keywordsResult;
    },
  };
  const fs = {
    existsSync: (p) => files.has(p),
    mkdirSync: () => {},
    copyFile: async (from, to) => { calls.copyFile.push([from, to]); files.add(to); },
    link: async (from, to) => { calls.link.push([from, to]); files.add(to); },
    unlink: async (p) => { files.delete(p); },
  };
  const credits = {
    add: async (base, entry) => {
      calls.credits.push([base, entry]);
      if (creditsResult === 'throw') throw new Error('disk full');
      return creditsResult;
    },
  };
  const placer = createShelfPlacer({
    bridge, library, settings: { get: () => settings }, fs, destinationFor: () => BASE, getContext, credits,
  });
  return { placer, calls };
}

const req = (entryId, extra) => ({ entryId, mode: 'slot', startSec: 0, ...extra });
const quiet = async (fn) => {
  const orig = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = orig; }
};

test('a cc-by SFX: forced Yellow marker, a credits line, the SFX bin, its Keywords and audio options', async () => {
  const settings = { ...SETTINGS, creditMarker: { enabled: false, color: 'Blue' } };
  const { placer, calls } = setup({ settings });
  const r = await placer.place(req('sfx', { startSec: 1 }));
  assert.deepEqual(r, {
    ok: true, mode: 'slot', trackIndex: 2, pieces: 1, placedTlFrames: 150, shortByFrames: 0, warnings: [], entryId: 'sfx',
  });
  assert.deepEqual(calls.importFile, [[SFX.path, { binPath: ['Editing Suite', 'Open Shelf', 'SFX'], comment: noteFor(SFX) }]]);
  assert.deepEqual(calls.syncKeywords[0][1], { add: ['SFX'], owned: ['SFX'] });
  assert.deepEqual(calls.noteSuiteTags, [['sfx', ['SFX']]]);
  assert.equal(calls.credits.length, 1);
  assert.equal(calls.credits[0][0], BASE);
  assert.equal(calls.credits[0][1].id, 'sfx');
  const [item, target, opts] = calls.placeMedia[0];
  assert.deepEqual(item, { item: SFX.path });
  assert.deepEqual(target, { kind: 'slot', timelineId: 'tl-1', timelineName: 'Main', marks: MARKS, startSec: 1 });
  assert.deepEqual(opts, {
    media: 'audio', loop: false, trackRule: 'lowest', scaling: 'fill', clipColor: 'Blue',
    marker: { color: 'Yellow', name: 'Whoosh', note: noteFor(SFX), customData: 'editingsuite:freesound-1-hq' },
    fadeInSec: 0, fadeOutSec: 0,
  });
  assert.deepEqual(calls.touch, ['sfx']);
});

test('a GIPHY GIF: Red marker, no credits line, on top, cropped, looped to fill the slot', async () => {
  const { placer, calls } = setup();
  await placer.place(req('gif'));
  const opts = calls.placeMedia[0][2];
  assert.equal(opts.marker.color, 'Red');
  assert.equal(opts.media, 'video');
  assert.equal(opts.trackRule, 'top');
  assert.equal(opts.scaling, 'crop');
  assert.equal(opts.loop, true);
  assert.equal(opts.clipColor, 'Pink');
  assert.deepEqual(calls.credits, []);
  assert.deepEqual(calls.importFile[0][1].binPath, ['Editing Suite', 'Open Shelf', 'GIFs']);
});

test('a cc-by-nc track: Red marker and a credits line; the music fades default from Settings', async () => {
  const { placer, calls } = setup();
  await placer.place(req('music'));
  const opts = calls.placeMedia[0][2];
  assert.equal(opts.marker.color, 'Red');
  assert.equal(opts.media, 'audio');
  assert.equal(opts.fadeInSec, 0);
  assert.equal(opts.fadeOutSec, 1);
  assert.equal(calls.credits.length, 1);
});

test('the request\'s fades and loop win for audio; video always loops in a slot, never at the playhead', async () => {
  let s = setup();
  await s.placer.place(req('music', { fadeInSec: 2, fadeOutSec: 3, loop: true }));
  assert.deepEqual(
    [s.calls.placeMedia[0][2].fadeInSec, s.calls.placeMedia[0][2].fadeOutSec, s.calls.placeMedia[0][2].loop],
    [2, 3, true],
  );
  s = setup();
  await s.placer.place(req('video', { fadeInSec: 2 }));
  assert.equal(s.calls.placeMedia[0][2].loop, true);
  assert.equal(s.calls.placeMedia[0][2].fadeInSec, 0, 'fades are for audio');
  s = setup();
  await s.placer.place(req('video', { mode: 'playhead', startSec: 2, endSec: 6 }));
  assert.deepEqual(s.calls.placeMedia[0][1], {
    kind: 'playhead', timelineId: 'tl-1', timelineName: 'Main', recordFrame: 500, startSec: 2, endSec: 6,
  });
  assert.equal(s.calls.placeMedia[0][2].loop, false);
});

test('a free licence marker follows the credit-marker setting; colours follow clipColor.enabled', async () => {
  let s = setup();
  await s.placer.place(req('video'));
  assert.equal(s.calls.placeMedia[0][2].marker.color, 'Blue');
  assert.equal(s.calls.placeMedia[0][2].clipColor, 'Purple');
  assert.equal(s.calls.placeMedia[0][2].scaling, 'fill');
  assert.equal(s.calls.placeMedia[0][2].trackRule, 'lowest');
  s = setup({ settings: { ...SETTINGS, creditMarker: { enabled: false, color: 'Blue' }, clipColor: { enabled: false, color: 'Orange' } } });
  await s.placer.place(req('video'));
  assert.equal(s.calls.placeMedia[0][2].marker, null);
  assert.equal(s.calls.placeMedia[0][2].clipColor, null);
});

test('a sticker is cropped and on top; an image is a still that follows the scaling setting', async () => {
  let s = setup();
  await s.placer.place(req('sticker'));
  assert.deepEqual([s.calls.placeMedia[0][2].scaling, s.calls.placeMedia[0][2].trackRule], ['crop', 'top']);
  s = setup({ settings: { ...SETTINGS, scaling: 'fit' } });
  await s.placer.place(req('image'));
  assert.deepEqual([s.calls.placeMedia[0][2].media, s.calls.placeMedia[0][2].scaling], ['still', 'fit']);
});

test('an image at the playhead lasts durationSec, or the image duration setting', async () => {
  let s = setup();
  await s.placer.place(req('image', { mode: 'playhead', durationSec: 3 }));
  assert.equal(s.calls.placeMedia[0][1].durationSec, 3);
  s = setup({ settings: { ...SETTINGS, imageDurationSec: 7 } });
  await s.placer.place(req('image', { mode: 'playhead' }));
  assert.equal(s.calls.placeMedia[0][1].durationSec, 7);
});

test('a global entry is used where it is, not copied', async () => {
  const { placer, calls } = setup();
  const r = await placer.place(req('global'));
  assert.equal(r.ok, true);
  assert.deepEqual(calls.copyFile, []);
  assert.deepEqual(calls.link, []);
  assert.equal(calls.importFile[0][0], GLOBAL.path);
  assert.equal(r.copied, undefined);
});

test("another project's entry is copied into this project's category folder as a new entry", async () => {
  const { placer, calls } = setup();
  const r = await placer.place(req('foreign'));
  const target = inShelf(BASE, 'Videos', 'Sea [pexels-p2].mp4');
  assert.equal(r.ok, true);
  assert.equal(r.copied, true);
  assert.equal(r.entryId, 'new-1');
  assert.equal(calls.importFile[0][0], target);
  const added = calls.add[0];
  assert.equal(added.path, target);
  assert.equal(added.project, 'Proj');
  assert.equal(added.location, 'project');
  assert.deepEqual(
    [added.app, added.kind, added.source, added.sourceId, added.rendition, added.creator, added.sourceUrl],
    ['open-shelf', 'video', 'pexels', 'p2', 'hq', 'Ann', 'https://pexels.com/video/p1'],
  );
  assert.deepEqual(added.licence, FOREIGN.licence);
});

test('unlooped audio shorter than the slot: "Sound ends 1.0s before Out"', async () => {
  const { placer } = setup({ placeResult: { placed: true, trackIndex: 2, pieces: 1, placedTlFrames: 120, shortByFrames: 30, warnings: [] } });
  const r = await placer.place(req('sfx'));
  assert.deepEqual(r.warnings, ['Sound ends 1.0s before Out']);
  assert.equal(r.shortByFrames, 30);
});

test('a slot filled by repeats says so; looped audio never reports a shortfall', async () => {
  const { placer } = setup({ placeResult: { placed: true, trackIndex: 2, pieces: 3, placedTlFrames: 150, shortByFrames: 30, warnings: ['Could not set the fades'] } });
  const r = await placer.place(req('sfx', { loop: true }));
  assert.deepEqual(r.warnings, ['Repeated 3\u00d7 to fill the slot', 'Could not set the fades']);
});

test('audio at the playhead with no end is never short', async () => {
  const { placer } = setup({ placeResult: { placed: true, trackIndex: 2, pieces: 1, placedTlFrames: 90, shortByFrames: 9999, warnings: [] } });
  const r = await placer.place(req('sfx', { mode: 'playhead' }));
  assert.deepEqual(r.warnings, []);
});

test('pool: Media Pool marks from the clip info; images get none', async () => {
  let s = setup({ ctxs: [makeCtx({ timeline: null })] });
  let r = await s.placer.place(req('video', { mode: 'pool', startSec: 2, endSec: 7 }));
  assert.deepEqual(r, { ok: true, mode: 'pool', warnings: [], entryId: 'video' });
  assert.deepEqual(s.calls.addToMediaPool[0][1], { inFrame: 60, outFrame: 209 });
  assert.equal(s.calls.placeMedia.length, 0);
  s = setup();
  r = await s.placer.place(req('image', { mode: 'pool' }));
  assert.equal(r.ok, true);
  assert.deepEqual(s.calls.addToMediaPool, []);
  assert.equal(s.calls.importFile.length, 1);
});

test('pool: a credit-required item still gets its credits line', async () => {
  const { placer, calls } = setup();
  await placer.place(req('sfx', { mode: 'pool', startSec: 0, endSec: 1 }));
  assert.equal(calls.credits.length, 1);
});

test('Keywords that cannot be written are a warning, and are not noted as the suite\'s', async () => {
  for (const keywordsResult of [false, 'throw']) {
    const { placer, calls } = setup({ keywordsResult });
    const r = await quiet(() => placer.place(req('sfx')));
    assert.equal(r.ok, true);
    assert.deepEqual(r.warnings, ['Could not write the Keywords']);
    assert.deepEqual(calls.noteSuiteTags, []);
  }
});

test('a credits.txt that cannot be written is a warning', async () => {
  const { placer } = setup({ creditsResult: 'throw' });
  const r = await quiet(() => placer.place(req('sfx')));
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, ['Could not write credits.txt']);
});

test('a failed placement adds no credits line and passes the reason on', async () => {
  const { placer, calls } = setup({ placeResult: { placed: false, reason: 'TOO_MANY_PIECES' } });
  const r = await placer.place(req('sfx'));
  assert.deepEqual(r, { ok: false, reason: 'TOO_MANY_PIECES', mode: 'slot', warnings: [], entryId: 'sfx' });
  assert.deepEqual(calls.credits, []);
});

test('the guards: what the player showed must still hold, and the file must exist', async () => {
  let s = setup();
  let r = await s.placer.place(req('sfx', { expect: { timelineId: 'other', mode: 'slot', marks: { in: 100, out: 249 } } }));
  assert.equal(r.reason, 'TIMELINE_CHANGED');
  assert.equal(s.calls.importFile.length, 0);
  s = setup({ ctxs: [makeCtx({ timeline: { marks: null } })] });
  assert.equal((await s.placer.place(req('sfx'))).reason, 'NO_MARKS');
  s = setup({ ctxs: [{ ...makeCtx(), stale: true }, { ...makeCtx(), stale: true }] });
  assert.equal((await s.placer.place(req('sfx'))).reason, 'RESOLVE_BUSY');
  s = setup({ entries: [] });
  assert.equal((await s.placer.place(req('sfx'))).reason, 'FILE_MISSING');
  s = setup({ projectName: 'Else' });
  assert.equal((await s.placer.place(req('sfx'))).reason, 'PROJECT_CHANGED');
  await assert.rejects(() => s.placer.place(req('sfx', { mode: 'x' })), /Invalid place request/);
});
