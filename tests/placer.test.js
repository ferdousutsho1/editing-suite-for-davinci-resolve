'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createPlacer } = require('../plugin/apps/clip-grabber/placer');

const DEST = path.join('D:', 'proj', 'media');
const OTHER = path.join('D:', 'other', 'media');
const FILE = path.join(DEST, 'Clip [abc] 1080p.mp4');
const OTHER_FILE = path.join(OTHER, 'Clip [abc] 1080p.mp4');
const COPY = path.join(DEST, 'Clip [abc] 1080p.mp4');

const MARKS = { in: 100, out: 219, durationFrames: 120 };

function makeCtx({ timeline, ...rest } = {}) {
  return {
    connected: true,
    projectName: 'Proj',
    projectMediaLocation: 'D:/proj',
    timeline: timeline === null ? null
      : { id: 'tl-1', name: 'Main', fps: 24, startFrame: 86400, marks: MARKS, playheadFrame: 86500, ...timeline },
    ...rest,
  };
}

const ENTRY = {
  id: 'e1', videoId: 'abc', url: 'https://youtu.be/abc', title: 'Clip', channel: 'Chan', thumbnail: 'th.jpg',
  duration: 100, height: 1080, fps: 30, codec: 'avc1', path: FILE, project: 'Proj', tags: ['city'],
  addedAt: '2026-11-01T00:00:00Z', lastUsedAt: null,
};

const SETTINGS = {
  scaling: 'fill',
  clipColor: { enabled: true, color: 'Orange' },
  creditMarker: { enabled: true, color: 'Blue' },
};

function setup({
  entries = [ENTRY], existing = [FILE], ctxs, settings = SETTINGS, projectName = 'Proj',
  placeResult = { placed: true, timelineName: 'Main', trackIndex: 2, shortBySec: 0, warnings: [] },
  clipInfo = { fps: 30, frames: 3000 }, keywordsResult = true, onImport, poolResult = { ok: true }, onCopy, linkError,
} = {}) {
  const calls = {
    getContext: 0, importFile: [], placeRange: [], addToMediaPool: [], touch: [], add: [], copyFile: [], link: [], unlink: [],
    mkdirSync: [], clipInfo: 0, syncKeywords: [], noteSuiteTags: [],
  };
  const files = new Set(existing);
  const lib = entries.map((e) => ({ ...e }));
  let nextId = 1;
  const library = {
    get: (id) => { const e = lib.find((x) => x.id === id); return e ? { ...e } : null; },
    findByPath: (p) => { const e = lib.find((x) => x.path.toLowerCase() === p.toLowerCase()); return e ? { ...e } : null; },
    add: (fields) => {
      calls.add.push(fields);
      // Same path: merged into that entry, as core/library.js does.
      const same = lib.find((x) => x.path.toLowerCase() === fields.path.toLowerCase());
      if (same) { Object.assign(same, fields); return { ...same }; }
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
    calls.getContext++;
    if (queue.length) last = queue.shift();
    return JSON.parse(JSON.stringify(last));
  };
  const bridge = {
    getProjectName: async () => (typeof projectName === 'function' ? projectName() : projectName),
    importFile: async (p, o) => { calls.importFile.push([p, o]); if (onImport) onImport(); return { item: p }; },
    placeRange: async (item, target, opts) => { calls.placeRange.push([item, target, opts]); return placeResult; },
    addToMediaPool: async (item, marks) => { calls.addToMediaPool.push([item, marks]); return poolResult; },
    clipInfo: async () => { calls.clipInfo++; return clipInfo; },
    syncKeywords: async (item, o) => { calls.syncKeywords.push([item, o]); return keywordsResult; },
  };
  const fs = {
    existsSync: (p) => files.has(p),
    mkdirSync: (p, o) => { calls.mkdirSync.push([p, o]); },
    copyFile: async (from, to, mode) => {
      calls.copyFile.push([from, to, mode]);
      if (mode && files.has(to)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      if (onCopy) onCopy(files);
      files.add(to);
    },
    // link never replaces an existing name: that is what makes the copy no-overwrite.
    link: async (from, to) => {
      calls.link.push([from, to]);
      if (linkError) throw Object.assign(new Error(linkError), { code: linkError });
      if (files.has(to)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      files.add(to);
    },
    unlink: async (p) => { calls.unlink.push(p); files.delete(p); },
  };
  const placer = createPlacer({
    bridge, library, settings: { get: () => settings }, fs, destinationFor: () => DEST, getContext,
  });
  return { placer, calls, files, lib };
}

const req = (extra) => ({ entryId: 'e1', mode: 'slot', startSec: 2, withAudio: false, ...extra });

test('slot: offsetSec is startSec and the marks come from the context read at the call', async () => {
  const live = makeCtx();
  const { placer, calls } = setup({
    ctxs: [live, makeCtx({ timeline: { marks: { in: 500, out: 599, durationFrames: 100 } } })],
  });
  const r = await placer.place(req({ startSec: 2.5 }));
  assert.equal(calls.getContext, 1, 'the context is read once, at the click');
  assert.deepEqual(calls.placeRange[0][1], {
    kind: 'slot', timelineId: 'tl-1', timelineName: 'Main', marks: MARKS, offsetSec: 2.5,
  });
  assert.deepEqual(r, { ok: true, mode: 'slot', trackIndex: 2, shortBySec: 0, shortByFrames: 0, warnings: [], entryId: 'e1' });
});

test('playhead: recordFrame is the playheadFrame captured at the click, not after the import', async () => {
  const ctx = makeCtx();
  const { placer, calls } = setup({ ctxs: [ctx, makeCtx({ timeline: { playheadFrame: 99999 } })] });
  const r = await placer.place(req({ mode: 'playhead', startSec: 3, endSec: 8 }));
  assert.equal(calls.getContext, 1);
  assert.deepEqual(calls.placeRange[0][1], {
    kind: 'playhead', timelineId: 'tl-1', timelineName: 'Main', recordFrame: 86500, startSec: 3, endSec: 8,
  });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'playhead');
});

test('playhead without an endSec places to the end of the clip', async () => {
  const { placer, calls } = setup();
  await placer.place(req({ mode: 'playhead', startSec: 3 }));
  const t = calls.placeRange[0][1];
  assert.equal(t.startSec, 3);
  assert.ok(Number.isFinite(t.endSec) && t.endSec >= ENTRY.duration);
});

test('a stale context is read again once', async () => {
  const stale = { ...makeCtx({ timeline: { playheadFrame: 1 } }), stale: true };
  const { placer, calls } = setup({ ctxs: [stale, makeCtx()] });
  await placer.place(req({ mode: 'playhead', startSec: 0, endSec: 1 }));
  assert.equal(calls.getContext, 2);
  assert.equal(calls.placeRange[0][1].recordFrame, 86500);
});

test('a context that is still stale after one re-read is not used', async () => {
  const stale = { ...makeCtx(), stale: true };
  const { placer, calls } = setup({ ctxs: [stale, stale] });
  const r = await placer.place(req());
  assert.equal(calls.getContext, 2);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'RESOLVE_BUSY');
  assert.equal(calls.importFile.length, 0);
});

test('pool: addToMediaPool with source frames at the clip FPS, Out inclusive', async () => {
  const { placer, calls } = setup({ clipInfo: { fps: 30, frames: 3000 } });
  const r = await placer.place(req({ mode: 'pool', startSec: 2, endSec: 7 }));
  assert.equal(calls.placeRange.length, 0);
  assert.equal(calls.addToMediaPool.length, 1);
  assert.deepEqual(calls.addToMediaPool[0][1], { inFrame: 60, outFrame: 209 });
  assert.deepEqual(r, { ok: true, mode: 'pool', warnings: [], entryId: 'e1' });
});

test('pool works without a timeline', async () => {
  const { placer, calls } = setup({ ctxs: [makeCtx({ timeline: null })] });
  const r = await placer.place(req({ mode: 'pool', startSec: 0, endSec: 1 }));
  assert.equal(r.ok, true);
  assert.equal(calls.importFile.length, 1);
});

test('pool: unreadable clip info or refused marks still leave the clip in the pool, with a warning', async () => {
  let s = setup({ clipInfo: { fps: null, frames: null } });
  let r = await s.placer.place(req({ mode: 'pool', startSec: 0, endSec: 1 }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, ['Could not set the In/Out marks']);
  s = setup({ poolResult: { ok: false } });
  r = await s.placer.place(req({ mode: 'pool', startSec: 0, endSec: 1 }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, ['Could not set the In/Out marks']);
});

test('no project -> NO_PROJECT and nothing is imported', async () => {
  const { placer, calls } = setup({ ctxs: [{ connected: true, projectName: null, projectMediaLocation: null, timeline: null }] });
  for (const mode of ['slot', 'playhead', 'pool']) {
    const r = await placer.place(req({ mode }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'NO_PROJECT');
    assert.equal(r.mode, mode);
    assert.deepEqual(r.warnings, []);
  }
  assert.equal(calls.importFile.length, 0);
});

test('slot or playhead with no timeline -> NO_TIMELINE', async () => {
  const { placer, calls } = setup({ ctxs: [makeCtx({ timeline: null })] });
  assert.equal((await placer.place(req({ mode: 'slot' }))).reason, 'NO_TIMELINE');
  assert.equal((await placer.place(req({ mode: 'playhead', endSec: 4 }))).reason, 'NO_TIMELINE');
  assert.equal(calls.importFile.length, 0);
});

test('playhead with an unreadable playhead -> PLAYHEAD_UNREADABLE before importing', async () => {
  const { placer, calls } = setup({ ctxs: [makeCtx({ timeline: { playheadFrame: null } })] });
  assert.equal((await placer.place(req({ mode: 'playhead', endSec: 4 }))).reason, 'PLAYHEAD_UNREADABLE');
  assert.equal(calls.importFile.length, 0);
});

test('slot with no marks -> NO_MARKS and nothing is imported', async () => {
  const { placer, calls } = setup({ ctxs: [makeCtx({ timeline: { marks: null } })] });
  const r = await placer.place(req());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'NO_MARKS');
  assert.equal(calls.importFile.length, 0);
});

test('an unknown entry or a file missing on disk -> FILE_MISSING', async () => {
  let s = setup({ existing: [] });
  let r = await s.placer.place(req());
  assert.equal(r.reason, 'FILE_MISSING');
  assert.equal(s.calls.importFile.length, 0);
  s = setup();
  r = await s.placer.place(req({ entryId: 'nope' }));
  assert.equal(r.reason, 'FILE_MISSING');
  assert.equal(r.entryId, 'nope');
});

test('a clip from another project folder is copied into the destination and becomes its own entry', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  const { placer, calls, files } = setup({ entries: [other], existing: [OTHER_FILE] });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.deepEqual(calls.mkdirSync, [[DEST, { recursive: true }]]);
  assert.equal(calls.copyFile.length, 1);
  assert.equal(calls.copyFile[0][0], OTHER_FILE);
  const part = calls.copyFile[0][1];
  assert.notEqual(part, COPY, 'copied under a temporary name');
  assert.deepEqual(calls.link, [[part, COPY]], 'then linked into place, which never replaces a file');
  assert.deepEqual(calls.unlink, [part]);
  assert.equal(files.has(part), false);
  assert.ok(files.has(COPY));
  assert.equal(calls.add.filter((f) => 'videoId' in f).length, 1, 'one new entry (the other add is the clip-info write-back)');
  const added = calls.add[0];
  assert.equal(added.path, COPY);
  assert.equal(added.project, 'Proj');
  assert.equal(added.videoId, 'abc');
  assert.equal(added.title, 'Clip');
  assert.deepEqual(added.tags, ['city']);
  assert.equal('id' in added, false);
  assert.equal(calls.importFile[0][0], COPY, 'the copy is imported');
  assert.equal(r.entryId, 'new-1');
  assert.deepEqual(calls.touch, ['new-1']);
});

test("this project's own clip in an old folder layout is imported from where it is, never copied", async () => {
  const oldFile = path.join('D:', 'proj', 'YouTube B-Roll', 'Clip [abc] 1080p.mp4');
  const old = { ...ENTRY, path: oldFile, project: 'Proj' };
  const { placer, calls } = setup({ entries: [old], existing: [oldFile] });
  const r = await placer.place(req());
  assert.equal(r.ok, true);
  assert.equal(calls.copyFile.length, 0);
  assert.equal(calls.mkdirSync.length, 0);
  assert.equal(calls.add.filter((f) => 'videoId' in f).length, 0, 'no new library entry');
  assert.equal(calls.importFile[0][0], oldFile);
  assert.equal(r.entryId, 'e1');
  assert.equal('copied' in r, false);
});

test('an existing destination file is reused, never overwritten', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  const { placer, calls } = setup({ entries: [other], existing: [OTHER_FILE, COPY] });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.equal(calls.copyFile.length, 0);
  assert.equal(calls.link.length, 0);
  assert.equal(calls.importFile[0][0], COPY);
  assert.equal(r.ok, true);
});

test('an existing destination file that is already in the library reuses that entry', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  const here = { ...ENTRY, id: 'e1', path: COPY };
  const { placer, calls } = setup({ entries: [other, here], existing: [OTHER_FILE, COPY] });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.equal(calls.add.filter((f) => 'videoId' in f).length, 0, 'no new entry');
  assert.equal(r.entryId, 'e1');
});

test('a clip already in the destination folder is used in place (case-insensitive folder match)', async () => {
  const lower = { ...ENTRY, path: FILE.toLowerCase() };
  const { placer, calls } = setup({ entries: [lower], existing: [FILE.toLowerCase()] });
  await placer.place(req());
  assert.equal(calls.copyFile.length, 0);
  assert.equal(calls.add.filter((f) => 'videoId' in f).length, 0, 'no new entry');
  assert.equal(calls.importFile[0][0], FILE.toLowerCase());
});

test('the project changed before the import -> PROJECT_CHANGED and nothing is imported', async () => {
  const { placer, calls } = setup({ projectName: 'Another' });
  const r = await placer.place(req());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'PROJECT_CHANGED');
  assert.equal(calls.importFile.length, 0);
});

test('import goes to the Clip Grabber bin; an entry without a licence gets just the URL as the comment', async () => {
  const { placer, calls } = setup();
  await placer.place(req());
  assert.deepEqual(calls.importFile, [[FILE, { binPath: ['Editing Suite', 'Clip Grabber'], comment: 'https://youtu.be/abc' }]]);
});

const LICENCE = { code: 'youtube-standard', name: 'Standard YouTube License', creditRequired: false, commercialOk: false, derivativesOk: false };

test('the licence name is the last line of the comment and of the marker note', async () => {
  const { placer, calls } = setup({ entries: [{ ...ENTRY, licence: LICENCE }] });
  await placer.place(req());
  assert.equal(calls.importFile[0][1].comment, 'https://youtu.be/abc\nStandard YouTube License');
  assert.equal(calls.placeRange[0][2].marker.note, 'Chan\nhttps://youtu.be/abc\nStandard YouTube License');
});

test('an entry without a licence never writes "undefined" into the comment or the note', async () => {
  const { placer, calls } = setup();
  await placer.place(req());
  assert.ok(!/undefined/.test(calls.importFile[0][1].comment));
  assert.ok(!/undefined/.test(calls.placeRange[0][2].marker.note));
  assert.equal(calls.placeRange[0][2].marker.note, 'Chan\nhttps://youtu.be/abc');
});

test('the tags become Resolve Keywords after the import, then are remembered as the suite\'s', async () => {
  const { placer, calls } = setup({ entries: [{ ...ENTRY, tags: ['B-roll'], suiteTagHistory: ['old'] }] });
  const r = await placer.place(req());
  assert.equal(calls.syncKeywords.length, 1);
  assert.deepEqual(calls.syncKeywords[0][1], { add: ['B-roll'], owned: ['old', 'B-roll'] });
  assert.deepEqual(calls.noteSuiteTags, [['e1', ['B-roll']]]);
  assert.deepEqual(r.warnings, []);
});

test('Keywords that could not be written are a warning, in the timeline and the pool modes', async () => {
  for (const mode of ['slot', 'pool']) {
    const { placer } = setup({ keywordsResult: false });
    const r = await placer.place(req({ mode }));
    assert.equal(r.ok, true, mode);
    assert.ok(r.warnings.includes('Could not write the Keywords'), mode);
  }
});

test('a rejected Keywords write is not recorded as written (no noteSuiteTags)', async () => {
  const { placer, calls } = setup({ keywordsResult: false });
  await placer.place(req());
  assert.equal(calls.syncKeywords.length, 1);
  assert.deepEqual(calls.noteSuiteTags, []);
});

test('the copy of another project clip keeps its licence: the comment and the marker note still end with it', async () => {
  const cc = {
    code: 'youtube-cc-by', name: 'Creative Commons Attribution (YouTube)', creditRequired: true, commercialOk: true, derivativesOk: true,
  };
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj', location: 'project', licence: cc, suiteTagHistory: ['old'] };
  const { placer, calls } = setup({ entries: [other], existing: [OTHER_FILE] });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.equal(r.copied, true);
  const added = calls.add[0];
  assert.deepEqual(added.licence, cc);
  assert.deepEqual(added.suiteTagHistory, ['old']);
  assert.equal(calls.importFile[0][0], COPY);
  assert.equal(calls.importFile[0][1].comment, 'https://youtu.be/abc\nCreative Commons Attribution (YouTube)');
  const note = calls.placeRange[0][2].marker.note;
  assert.equal(note.split('\n').pop(), 'Creative Commons Attribution (YouTube)');
});

test('a global clip is used in place: never copied, imported from the shared folder', async () => {
  const shared = path.join('D:', 'shared', 'Clip Grabber', 'Clip [abc] 1080p.mp4');
  const entry = { ...ENTRY, id: 'g1', path: shared, project: 'Old Proj', location: 'global' };
  const { placer, calls } = setup({ entries: [entry], existing: [shared] });
  const r = await placer.place(req({ entryId: 'g1' }));
  assert.equal(r.ok, true);
  assert.equal(calls.copyFile.length, 0);
  assert.equal(calls.mkdirSync.length, 0);
  assert.equal(calls.importFile[0][0], shared);
  assert.equal(r.entryId, 'g1');
  assert.equal('copied' in r, false);
});

test('placement options come from settings', async () => {
  const { placer, calls } = setup();
  await placer.place(req({ withAudio: true }));
  assert.deepEqual(calls.placeRange[0][2], {
    withAudio: true,
    scaling: 'fill',
    clipColor: 'Orange',
    marker: { color: 'Blue', name: 'Clip', note: 'Chan\nhttps://youtu.be/abc', customData: 'editingsuite:abc' },
  });
});

test('disabled clip colour and credit marker pass null', async () => {
  const { placer, calls } = setup({
    settings: { ...SETTINGS, scaling: 'off', clipColor: { enabled: false, color: 'Orange' }, creditMarker: { enabled: false, color: 'Blue' } },
  });
  await placer.place(req());
  assert.deepEqual(calls.placeRange[0][2], { withAudio: false, scaling: 'off', clipColor: null, marker: null });
});

test('library.touch is called after a successful placement, and not after a failed one', async () => {
  let s = setup();
  await s.placer.place(req());
  assert.deepEqual(s.calls.touch, ['e1']);
  s = setup({ placeResult: { placed: false, reason: 'TIMELINE_CHANGED' } });
  const r = await s.placer.place(req());
  assert.deepEqual(r, { ok: false, reason: 'TIMELINE_CHANGED', mode: 'slot', warnings: [], entryId: 'e1' });
  assert.deepEqual(s.calls.touch, []);
});

test('bridge warnings, the shortfall and an audio failure are passed on', async () => {
  const { placer } = setup({
    placeResult: { placed: true, trackIndex: 3, shortBySec: 1.5, audioPlaced: false, warnings: ['Could not set clip color'] },
  });
  const r = await placer.place(req({ withAudio: true }));
  assert.deepEqual(r, {
    ok: true, mode: 'slot', trackIndex: 3, shortBySec: 1.5, shortByFrames: 0,
    warnings: ['Could not set clip color', 'Could not place the audio'], entryId: 'e1',
  });
});

test('a second place while one is running is refused with BUSY', async () => {
  const s = setup();
  const first = s.placer.place(req());
  // The second click arrives while the first is still running.
  const second = await s.placer.place(req());
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'BUSY');
  assert.equal((await first).ok, true);
  assert.equal(s.calls.importFile.length, 1);
  // Once done, the next one runs.
  assert.equal((await s.placer.place(req())).ok, true);
});

// ---- fix round 1

test('a destination file that appears during the copy is reused, never overwritten', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  // Another writer creates the target after the existence check, while the copy runs.
  const { placer, calls, files } = setup({ entries: [other], existing: [OTHER_FILE], onCopy: (f) => f.add(COPY) });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.equal(r.ok, true);
  assert.equal(calls.link.length, 1, 'the link was refused with EEXIST');
  assert.equal(calls.copyFile.filter((c) => c[1] === COPY).length, 0, 'nothing was written to the target');
  assert.equal(files.has(calls.copyFile[0][1]), false, 'the .part file is removed');
  assert.equal(calls.importFile[0][0], COPY);
});

test('where hard links are not supported, the copy falls back to an exclusive copy', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  const { placer, calls, files } = setup({ entries: [other], existing: [OTHER_FILE], linkError: 'ENOTSUP' });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.equal(r.ok, true);
  const part = calls.copyFile[0][1];
  assert.deepEqual(calls.copyFile[1], [part, COPY, require('node:fs').constants.COPYFILE_EXCL]);
  assert.ok(files.has(COPY));
  assert.equal(files.has(part), false);
});

test('the exclusive fallback reuses a target that appeared meanwhile', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  const { placer, calls } = setup({
    entries: [other], existing: [OTHER_FILE], linkError: 'EPERM', onCopy: (f) => f.add(COPY),
  });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.equal(r.ok, true);
  assert.equal(calls.importFile[0][0], COPY);
});

test('a project switch during the copy -> PROJECT_CHANGED and nothing is imported', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  let open = 'Proj';
  const { placer, calls } = setup({
    entries: [other], existing: [OTHER_FILE], projectName: () => open, onCopy: () => { open = 'Another'; },
  });
  const r = await placer.place(req({ entryId: 'e9' }));
  assert.equal(calls.copyFile.length, 1, 'the copy ran first');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'PROJECT_CHANGED');
  assert.equal(r.entryId, 'new-1', 'the copy is still a library entry');
  assert.equal(calls.importFile.length, 0);
});

test('scaling falls back to fill, the settings default', async () => {
  const { placer, calls } = setup({ settings: { ...SETTINGS, scaling: undefined } });
  await placer.place(req());
  assert.equal(calls.placeRange[0][2].scaling, 'fill');
});

// ---- final fix wave: place-time checks (I1) and the unreadable playhead (minor 2)

const slotExpect = (extra) => ({ timelineId: 'tl-1', mode: 'slot', marks: { in: 100, out: 219 }, ...extra });

test('expect matching the snapshot places as usual', async () => {
  const { placer, calls } = setup();
  const r = await placer.place(req({ expect: slotExpect() }));
  assert.equal(r.ok, true);
  assert.equal(calls.placeRange.length, 1);
});

test('expect on another timeline -> TIMELINE_CHANGED and nothing is imported', async () => {
  const { placer, calls } = setup();
  const r = await placer.place(req({ expect: slotExpect({ timelineId: 'tl-OLD' }) }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'TIMELINE_CHANGED');
  assert.equal(calls.importFile.length, 0);
});

test('the player was in free mode but the timeline now has marks -> MODE_CHANGED', async () => {
  const { placer, calls } = setup();
  const r = await placer.place(req({ mode: 'playhead', startSec: 0, endSec: 2, expect: { timelineId: 'tl-1', mode: 'free', marks: null } }));
  assert.equal(r.reason, 'MODE_CHANGED');
  assert.equal(calls.importFile.length, 0);
});

test('the player was in slot mode but the marks were cleared -> MODE_CHANGED, not NO_MARKS', async () => {
  const { placer, calls } = setup({ ctxs: [makeCtx({ timeline: { marks: null } })] });
  const r = await placer.place(req({ expect: slotExpect() }));
  assert.equal(r.reason, 'MODE_CHANGED');
  assert.equal(calls.importFile.length, 0);
});

test('slot mode with In or Out moved since the player showed them -> MARKS_CHANGED', async () => {
  for (const marks of [{ in: 101, out: 219 }, { in: 100, out: 220 }]) {
    const { placer, calls } = setup();
    const r = await placer.place(req({ expect: slotExpect({ marks }) }));
    assert.equal(r.reason, 'MARKS_CHANGED', JSON.stringify(marks));
    assert.equal(calls.importFile.length, 0);
  }
});

test('Add to Media Pool ignores expect: the pool does not use the timeline', async () => {
  const { placer } = setup();
  const r = await placer.place(req({ mode: 'pool', startSec: 0, endSec: 1, expect: { timelineId: 'tl-OLD', mode: 'free', marks: null } }));
  assert.equal(r.ok, true);
});

test('without expect the old behaviour holds (no MODE_CHANGED)', async () => {
  const { placer } = setup();
  const r = await placer.place(req({ mode: 'playhead', startSec: 0, endSec: 2 }));
  assert.equal(r.ok, true);
});

test('a timeline with an unreadable playhead -> PLAYHEAD_UNREADABLE', async () => {
  const { placer, calls } = setup({ ctxs: [makeCtx({ timeline: { playheadFrame: null, marks: null } })] });
  const r = await placer.place(req({ mode: 'playhead', endSec: 4, expect: { timelineId: 'tl-1', mode: 'free', marks: null } }));
  assert.equal(r.reason, 'PLAYHEAD_UNREADABLE');
  assert.equal(calls.importFile.length, 0);
});

// ---- final fix wave: frame exactness (I2, I3)

const placed = (extra) => ({ placed: true, timelineName: 'Main', trackIndex: 2, shortBySec: 0, placedTlFrames: 120, shortByFrames: 0, warnings: [], ...extra });
const writeBacks = (calls) => calls.add.filter((f) => !('videoId' in f));

test('a slot the rates cannot fill exactly is placed, with a warning (R8)', async () => {
  const marks = { in: 100, out: 203, durationFrames: 104 };
  const { placer } = setup({ ctxs: [makeCtx({ timeline: { fps: 30, marks } })], placeResult: placed({ placedTlFrames: 103 }) });
  const r = await placer.place(req());
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, ["Placed 103 of 104 frames — these frame rates can't fill this slot exactly"]);
});

test('the clip running out is a frames warning, not the rate warning', async () => {
  let s = setup({ placeResult: placed({ placedTlFrames: 117, shortByFrames: 3, shortBySec: 0.1 }) });
  let r = await s.placer.place(req());
  assert.deepEqual(r.warnings, ['Clip ran out 3 frames early']);
  assert.equal(r.shortByFrames, 3);
  s = setup({ placeResult: placed({ placedTlFrames: 119, shortByFrames: 1 }) });
  r = await s.placer.place(req());
  assert.deepEqual(r.warnings, ['Clip ran out 1 frame early']);
  // A second or more reads better in seconds (24 fps timeline: 36 frames = 1.5 s).
  s = setup({ placeResult: placed({ placedTlFrames: 84, shortByFrames: 36, shortBySec: 1.5 }) });
  r = await s.placer.place(req());
  assert.deepEqual(r.warnings, ['Clip ran out 1.5s early']);
});

test('playhead: the shortfall is reported only for a real Out, not for "to the end"', async () => {
  let s = setup({ placeResult: placed({ placedTlFrames: 50, shortByFrames: 2 }) });
  let r = await s.placer.place(req({ mode: 'playhead', startSec: 0, endSec: 4 }));
  assert.deepEqual(r.warnings, ['Clip ran out 2 frames early']);
  s = setup({ placeResult: placed({ placedTlFrames: 50, shortByFrames: 2000000 }) });
  r = await s.placer.place(req({ mode: 'playhead', startSec: 0 }));
  assert.deepEqual(r.warnings, []);
  assert.equal(r.shortByFrames, 0);
});

test('pool: an Out past the clip end warns in frames too', async () => {
  const { placer, calls } = setup({ clipInfo: { fps: 30, frames: 100 } });
  const r = await placer.place(req({ mode: 'pool', startSec: 3, endSec: 100 / 30 + 2 / 30 }));
  assert.deepEqual(calls.addToMediaPool[0][1], { inFrame: 90, outFrame: 99 });
  assert.deepEqual(r.warnings, ['Clip ran out 2 frames early']);
});

test("after the import, Resolve's FPS and Frames are written back to the library entry", async () => {
  const { placer, calls, lib } = setup({ clipInfo: { fps: 29.97, frames: 2997 } });
  await placer.place(req());
  assert.deepEqual(writeBacks(calls), [{ path: FILE, fps: 29.97, frames: 2997 }]);
  assert.equal(lib.find((e) => e.id === 'e1').frames, 2997);
  // Unreadable clip info writes nothing.
  const s = setup({ clipInfo: { fps: null, frames: null } });
  await s.placer.place(req());
  assert.deepEqual(writeBacks(s.calls), []);
});

test('the write-back is skipped when the entry already holds those values, and a failure is not fatal', async () => {
  const s = setup({ entries: [{ ...ENTRY, fps: 30, frames: 3000 }] });
  await s.placer.place(req());
  assert.deepEqual(writeBacks(s.calls), []);
  const broken = setup({ clipInfo: null });
  const r = await broken.placer.place(req());
  assert.equal(r.ok, true);
});

// ---- final fix wave: minors 4 and 9

test('the audio track index is passed on when audio was placed', async () => {
  let s = setup({ placeResult: placed({ audioPlaced: true, audioTrackIndex: 3 }) });
  let r = await s.placer.place(req({ withAudio: true }));
  assert.equal(r.audioTrackIndex, 3);
  s = setup({ placeResult: placed({ audioPlaced: false }) });
  r = await s.placer.place(req({ withAudio: true }));
  assert.equal('audioTrackIndex' in r, false);
});

test('a placement that made a copy in this project says so (copied: true), even when it fails after the copy', async () => {
  const other = { ...ENTRY, id: 'e9', path: OTHER_FILE, project: 'Old Proj' };
  let s = setup({ entries: [other], existing: [OTHER_FILE] });
  let r = await s.placer.place(req({ entryId: 'e9' }));
  assert.equal(r.copied, true);
  s = setup({ entries: [other], existing: [OTHER_FILE], projectName: 'Another' });
  r = await s.placer.place(req({ entryId: 'e9' }));
  assert.equal(r.reason, 'PROJECT_CHANGED');
  assert.equal(r.copied, true);
  s = setup();
  r = await s.placer.place(req());
  assert.equal('copied' in r, false, 'no copy, no flag');
});
