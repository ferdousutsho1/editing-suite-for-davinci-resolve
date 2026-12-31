'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBridge, SCALE_FILL_VALUE, SCALE_FIT_VALUE } = require('../plugin/core/resolve-bridge');

// Every Resolve object method returns a Promise, so the fakes do too.
function fakeItem(start, end) {
  return { GetStart: async () => start, GetEnd: async () => end };
}

function fakeFolder(name, clips = []) {
  const children = [];
  return {
    GetName: async () => name,
    GetClipList: async () => clips,
    GetSubFolderList: async () => children,
    _name: name,
    _clips: clips,
    _children: children,
  };
}

// Builds a fake Resolve. video/audio are arrays of tracks, each an array of [start, end] items.
function makeEnv({
  project = true,
  timeline = true,
  id = 'A',
  start = 86400,
  tlFps = '24',
  marks = { video: { in: 100, out: 219 } },
  video = [[[86000, 87000]], []],
  audio = [[]],
  bins = [],
  importResult,
  clips = [],
  currentFolder,
  dropFrame = '0',
  width = '1920',
  height = '1080',
  timecode = '01:00:04:04',
} = {}) {
  const calls = { append: [], addTrack: [], setFolder: [], importMedia: [], addSubFolder: [], moveClips: [] };
  const videoTracks = video.map((t) => t.map(([s, e]) => fakeItem(s, e)));
  const audioTracks = audio.map((t) => t.map(([s, e]) => fakeItem(s, e)));

  const tl = {
    GetUniqueId: async () => id,
    GetName: async () => 'Timeline 1',
    GetStartFrame: async () => start,
    GetSetting: async (k) => ({
      timelineFrameRate: tlFps,
      timelineDropFrameTimecode: dropFrame,
      timelineResolutionWidth: width,
      timelineResolutionHeight: height,
    }[k] ?? ''),
    GetMarkInOut: async () => marks,
    GetCurrentTimecode: async () => timecode,
    GetTrackCount: async (type) => (type === 'video' ? videoTracks.length : audioTracks.length),
    GetItemListInTrack: async (type, i) => (type === 'video' ? videoTracks : audioTracks)[i - 1] || [],
    AddTrack: async (type) => {
      calls.addTrack.push(type);
      (type === 'video' ? videoTracks : audioTracks).push([]);
      return true;
    },
  };

  const root = fakeFolder('Master');
  const folders = bins.map((n) => fakeFolder(n, n === 'YouTube B-Roll' ? clips : []));
  let current = currentFolder || root;

  const mp = {
    GetRootFolder: async () => root,
    GetCurrentFolder: async () => current,
    SetCurrentFolder: async (f) => { calls.setFolder.push(f._name); current = f; return true; },
    AddSubFolder: async (parent, name) => {
      calls.addSubFolder.push(name);
      const f = fakeFolder(name);
      (parent === root ? folders : parent._children).push(f);
      return f;
    },
    MoveClips: async (items, target) => {
      calls.moveClips.push([items, target]);
      target._clips.push(...items);
      return env.moveResult === undefined ? true : env.moveResult;
    },
    ImportMedia: async (paths) => {
      calls.importMedia.push(paths);
      return importResult === undefined ? [{ id: 'imported' }] : importResult;
    },
    AppendToTimeline: async (infos) => {
      calls.append.push(infos);
      if (env.appendResult !== undefined) return env.appendResult;
      const items = infos.map((info) => fakeTimelineItem(info.mediaType === 1 ? 'video' : 'audio', env.itemBehaviour));
      env.appended.push(...items);
      return items;
    },
  };
  root.GetSubFolderList = async () => folders;

  const proj = {
    GetName: async () => 'Editing Suite',
    GetSetting: async (k) => (k === 'projectMediaLocation' ? 'D:/Media' : ''),
    GetCurrentTimeline: async () => (timeline ? tl : null),
    GetMediaPool: async () => mp,
  };
  const env = {
    calls,
    tl,
    mp,
    root,
    folders,
    appendResult: undefined,
    appended: [],
    itemBehaviour: {},
    resolve: {
      GetProjectManager: async () => ({ GetCurrentProject: async () => (project ? proj : null) }),
    },
  };
  return env;
}

// A TimelineItem as AppendToTimeline returns it. Records option calls in item.calls.
// behaviour.<Method> = 'reject' | false makes that method reject or answer false.
function fakeTimelineItem(kind, behaviour = {}) {
  const calls = [];
  const method = (name, ok) => async (...args) => {
    calls.push([name, ...args]);
    if (behaviour[name] === 'reject') throw new Error(`${name} failed`);
    if (behaviour[name] === false) return false;
    return ok;
  };
  return {
    kind,
    calls,
    SetProperty: method('SetProperty', true),
    SetClipColor: method('SetClipColor', true),
    AddMarker: method('AddMarker', true),
    SetFades: method('SetFades', true),
  };
}

function fakeClip({ fps = '30', frames = '3000', resolution = '1920x1080', duration, metadata } = {}) {
  const marks = [];
  const item = {
    marks,
    cleared: 0,
    GetClipProperty: async (k) => ({
      FPS: fps, Frames: frames, Resolution: resolution, Duration: duration, 'File Path': 'C:/x/clip.mp4',
    }[k]),
    SetMarkInOut: async (i, o) => { marks.push([i, o]); return true; },
    ClearMarkInOut: async () => { item.cleared++; return true; },
    SetMetadata: async (k, v) => { (metadata || (item.meta = item.meta || {}))[k] = v; return true; },
  };
  return item;
}

const SNAP = {
  projectName: 'Editing Suite',
  timelineId: 'A',
  timelineName: 'Timeline 1',
  marks: { in: 100, out: 219, durationFrames: 120 },
};

// ---------------------------------------------------------------- getContext

test('getContext returns disconnected when Resolve is unreachable', async () => {
  const ctx = await createBridge(async () => null).getContext();
  assert.deepEqual(ctx, { connected: false, projectName: null, projectMediaLocation: null, timeline: null });
});

test('getContext returns disconnected when getResolve throws', async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    const ctx = await createBridge(async () => { throw new Error('boom'); }).getContext();
    assert.equal(ctx.connected, false);
  } finally {
    console.error = orig;
  }
});

test('getContext returns project, timeline, marks, planned track, playhead, drop frame and size', async () => {
  const env = makeEnv({
    tlFps: '29.97', start: 107892, video: [[[107000, 109000]], []], dropFrame: '1', timecode: '01:00:10;00',
    width: '3840', height: '2160',
  });
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.deepEqual(ctx, {
    connected: true,
    projectName: 'Editing Suite',
    projectMediaLocation: 'D:/Media',
    timeline: {
      id: 'A',
      name: 'Timeline 1',
      fps: 29.97,
      startFrame: 107892,
      marks: { in: 100, out: 219, durationFrames: 120 },
      plannedTrack: { trackIndex: 2, needsNewTrack: false },
      plannedAudioTrack: { trackIndex: 2, needsNewTrack: true },
      playheadFrame: 108192,
      dropFrame: true,
      width: 3840,
      height: 2160,
    },
  });
});

test('getContext: no marks means null marks and null plannedTrack / plannedAudioTrack', async () => {
  const env = makeEnv({ marks: { video: {}, audio: {} } });
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.equal(ctx.timeline.marks, null);
  assert.equal(ctx.timeline.plannedTrack, null);
  assert.equal(ctx.timeline.plannedAudioTrack, null);
});

test('getContext: plannedAudioTrack is the lowest free audio track >= 2 for the marked range', async () => {
  // Marks 100..219 from 86400: record 86500..86620. A2 is busy there, A3 is free.
  const env = makeEnv({ audio: [[[86000, 90000]], [[86450, 86600]], [[90000, 91000]]] });
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.deepEqual(ctx.timeline.plannedAudioTrack, { trackIndex: 3, needsNewTrack: false });
  const full = makeEnv({ audio: [[], [[86400, 87000]]] });
  const c2 = await createBridge(async () => full.resolve).getContext();
  assert.deepEqual(c2.timeline.plannedAudioTrack, { trackIndex: 3, needsNewTrack: true });
  // The video plan is its own.
  assert.deepEqual(c2.timeline.plannedTrack, { trackIndex: 2, needsNewTrack: false });
});

test('plannedAudioTrack is cached like plannedTrack and misses when the audio track count changes', async () => {
  let t = 1000;
  const env = makeEnv({ audio: [[], [], []] });
  const reads = countReads(env);
  const bridge = createBridge(async () => env.resolve, { now: () => t });
  await bridge.getContext();
  const audioReads = () => reads.filter((r) => r.startsWith('audio:')).length;
  const first = audioReads();
  assert.equal(first, 2);
  t += 2000;
  await bridge.getContext();
  assert.equal(audioReads(), first, 'served from the cache');
  await env.tl.AddTrack('audio');
  const ctx = await bridge.getContext();
  assert.equal(audioReads(), first + 3, 'new audio track count');
  assert.equal(ctx.timeline.plannedAudioTrack.trackIndex, 2);
});

test('getContext: plannedTrack asks for a new track when every video track is busy', async () => {
  const env = makeEnv({ video: [[[86400, 87000]], [[86400, 87000]]] });
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.deepEqual(ctx.timeline.plannedTrack, { trackIndex: 3, needsNewTrack: true });
});

test('getContext: without marks it does not read any track items', async () => {
  const env = makeEnv({ marks: { video: {}, audio: {} } });
  let reads = 0;
  env.tl.GetItemListInTrack = async () => { reads++; return []; };
  await createBridge(async () => env.resolve).getContext();
  assert.equal(reads, 0);
});

test('getContext handles no current timeline', async () => {
  const env = makeEnv({ timeline: false });
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.equal(ctx.connected, true);
  assert.equal(ctx.timeline, null);
});

test('getContext: invalid timeline fps becomes null', async () => {
  for (const bad of ['', 'abc', '0', '-24']) {
    const env = makeEnv({ tlFps: bad });
    const ctx = await createBridge(async () => env.resolve).getContext();
    assert.equal(ctx.timeline.fps, null, `fps ${JSON.stringify(bad)}`);
  }
});

test('getContext logs and reports disconnected when a Resolve call throws', async () => {
  const env = makeEnv();
  env.tl.GetMarkInOut = async () => { throw new Error('api down'); };
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a);
  try {
    const ctx = await createBridge(async () => env.resolve).getContext();
    assert.equal(ctx.connected, false);
  } finally {
    console.error = orig;
  }
  assert.ok(logged.length >= 1);
});

// ---------------------------------------------------------------- slot placement (the v1 placeClip cases)

// The v1 placeClip wrapper is gone (Task 7); its cases run through placeRange
// with a slot target and no placement options, as the wrapper did.
function v1Bridge(getResolve) {
  const bridge = createBridge(getResolve);
  return {
    placeClip: (item, snap, { bringAudio = false, offsetSec = 0 } = {}) => bridge.placeRange(
      item,
      snap && { kind: 'slot', timelineId: snap.timelineId, timelineName: snap.timelineName, marks: snap.marks, offsetSec },
      { withAudio: bringAudio },
    ),
  };
}


test('slot (v1): timeline changed -> TIMELINE_CHANGED and nothing appended', async () => {
  const env = makeEnv({ id: 'B' });
  const r = await v1Bridge(async () => env.resolve).placeClip(fakeClip(), SNAP, { bringAudio: false, offsetSec: 2 });
  assert.deepEqual(r, { placed: false, reason: 'TIMELINE_CHANGED' });
  assert.equal(env.calls.append.length, 0);
});

test('slot (v1): marks null -> NO_MARKS', async () => {
  const env = makeEnv();
  const r = await v1Bridge(async () => env.resolve)
    .placeClip(fakeClip(), { ...SNAP, marks: null }, { bringAudio: false, offsetSec: 2 });
  assert.deepEqual(r, { placed: false, reason: 'NO_MARKS' });
  assert.equal(env.calls.append.length, 0);
});

test('slot (v1): null snapshot or no current timeline -> NO_TIMELINE', async () => {
  const env = makeEnv();
  const bridge = v1Bridge(async () => env.resolve);
  assert.deepEqual(await bridge.placeClip(fakeClip(), null, { offsetSec: 0 }), { placed: false, reason: 'NO_TIMELINE' });
  const none = makeEnv({ timeline: false });
  assert.deepEqual(
    await v1Bridge(async () => none.resolve).placeClip(fakeClip(), SNAP, { offsetSec: 0 }),
    { placed: false, reason: 'NO_TIMELINE' },
  );
});

test('slot (v1): invalid timeline fps -> NO_TIMELINE', async () => {
  const env = makeEnv({ tlFps: '' });
  const r = await v1Bridge(async () => env.resolve).placeClip(fakeClip(), SNAP, { bringAudio: false, offsetSec: 2 });
  assert.deepEqual(r, { placed: false, reason: 'NO_TIMELINE' });
  assert.equal(env.calls.append.length, 0);
});

test('slot (v1) places the marked length on the first free track >= V2', async () => {
  const env = makeEnv(); // V1 occupied at the marks, V2 free
  const item = fakeClip({ fps: '30', frames: '3000' });
  const r = await v1Bridge(async () => env.resolve).placeClip(item, SNAP, { bringAudio: false, offsetSec: 2 });
  assert.deepEqual(r, { placed: true, timelineName: 'Timeline 1', trackIndex: 2, shortBySec: 0, placedTlFrames: 120, shortByFrames: 0, warnings: [] });
  assert.equal(env.calls.append.length, 1);
  assert.deepEqual(env.calls.append[0], [
    { mediaPoolItem: item, startFrame: 60, endFrame: 211, mediaType: 1, trackIndex: 2, recordFrame: 86500 },
  ]);
  assert.equal(env.calls.addTrack.length, 0);
});

test('slot (v1) adds a video track when all are busy, using oldCount + 1', async () => {
  const env = makeEnv({ video: [[[86400, 87000]], [[86400, 87000]]] });
  const item = fakeClip();
  const r = await v1Bridge(async () => env.resolve).placeClip(item, SNAP, { bringAudio: false, offsetSec: 2 });
  assert.deepEqual(env.calls.addTrack, ['video']);
  assert.equal(env.calls.append.length, 1);
  assert.equal(env.calls.append[0][0].trackIndex, 3);
  assert.equal(r.trackIndex, 3);
  assert.equal(r.placed, true);
});

test('slot (v1) with bringAudio makes a second append with mediaType 2', async () => {
  const env = makeEnv({ audio: [[[86000, 87000]], []] });
  const item = fakeClip();
  const r = await v1Bridge(async () => env.resolve).placeClip(item, SNAP, { bringAudio: true, offsetSec: 2 });
  assert.equal(r.placed, true);
  assert.equal(env.calls.append.length, 2);
  assert.deepEqual(env.calls.append[1], [
    { mediaPoolItem: item, startFrame: 60, endFrame: 211, mediaType: 2, trackIndex: 2, recordFrame: 86500 },
  ]);
});

test('slot (v1) bringAudio adds an audio track when the audio tracks are busy', async () => {
  const env = makeEnv({ audio: [[[86000, 87000]]] });
  await v1Bridge(async () => env.resolve).placeClip(fakeClip(), SNAP, { bringAudio: true, offsetSec: 2 });
  assert.deepEqual(env.calls.addTrack, ['audio']);
  assert.equal(env.calls.append[1][0].trackIndex, 2);
});

test('slot (v1): offset past the end -> OFFSET_PAST_END', async () => {
  const env = makeEnv();
  const r = await v1Bridge(async () => env.resolve)
    .placeClip(fakeClip({ fps: '30', frames: '3000' }), SNAP, { bringAudio: false, offsetSec: 100 });
  assert.deepEqual(r, { placed: false, reason: 'OFFSET_PAST_END' });
  assert.equal(env.calls.append.length, 0);
});

test('slot (v1): unusable clip properties -> NO_TIMELINE', async () => {
  const env = makeEnv();
  const r = await v1Bridge(async () => env.resolve)
    .placeClip(fakeClip({ fps: 'x', frames: '3000' }), SNAP, { bringAudio: false, offsetSec: 2 });
  assert.deepEqual(r, { placed: false, reason: 'NO_TIMELINE' });
});

test('slot (v1): a slot that no source length fits -> EMPTY_RANGE', async () => {
  const env = makeEnv({ tlFps: '60' });
  // R22b: one 24 fps source frame places 2 frames at 60 fps, past a 1-frame mark.
  const item = fakeClip({ fps: '24', frames: '3000' });
  const r = await v1Bridge(async () => env.resolve)
    .placeClip(item, { ...SNAP, marks: { in: 100, out: 100, durationFrames: 1 } }, { bringAudio: false, offsetSec: 0 });
  assert.deepEqual(r, { placed: false, reason: 'EMPTY_RANGE' });
  assert.equal(env.calls.append.length, 0);
});

test('slot (v1): one source frame left still places one frame (R22b)', async () => {
  const env = makeEnv();
  const item = fakeClip({ fps: '60', frames: '3000' });
  const r = await v1Bridge(async () => env.resolve)
    .placeClip(item, SNAP, { bringAudio: false, offsetSec: 2999 / 60 });
  assert.equal(r.placed, true);
  assert.equal(env.calls.append[0][0].startFrame, 2999);
  assert.equal(env.calls.append[0][0].endFrame, 3000);
});

test('slot (v1): a non-finite offsetSec -> NO_TIMELINE, as in v1', async () => {
  for (const offsetSec of [NaN, Infinity, -1]) {
    const env = makeEnv();
    const r = await v1Bridge(async () => env.resolve).placeClip(fakeClip(), SNAP, { bringAudio: false, offsetSec });
    assert.deepEqual(r, { placed: false, reason: 'NO_TIMELINE' }, String(offsetSec));
    assert.equal(env.calls.append.length, 0);
  }
});

test('slot (v1) reports shortBySec when the clip ends before the marked length', async () => {
  const env = makeEnv();
  // 90 source frames left of 150 wanted -> 2 s short at 30 fps.
  const r = await v1Bridge(async () => env.resolve)
    .placeClip(fakeClip({ fps: '30', frames: '150' }), SNAP, { bringAudio: false, offsetSec: 2 });
  assert.equal(r.placed, true);
  assert.equal(r.shortBySec, 2);
  assert.equal(env.calls.append[0][0].endFrame, 150);
});

test('slot (v1): empty or falsy AppendToTimeline result -> APPEND_FAILED', async () => {
  for (const result of [[], null, false]) {
    const env = makeEnv();
    env.appendResult = result;
    const r = await v1Bridge(async () => env.resolve).placeClip(fakeClip(), SNAP, { bringAudio: false, offsetSec: 2 });
    assert.deepEqual(r, { placed: false, reason: 'APPEND_FAILED' });
  }
});

test('slot (v1): Resolve unreachable -> NO_TIMELINE', async () => {
  const r = await v1Bridge(async () => null).placeClip(fakeClip(), SNAP, { offsetSec: 2 });
  assert.deepEqual(r, { placed: false, reason: 'NO_TIMELINE' });
});

// ---------------------------------------------------------------- importFile

test('importFile creates the bin when missing, imports, sets the comment and restores the folder', async () => {
  const env = makeEnv();
  const startFolder = env.root;
  const imported = fakeClip();
  const envItem = imported;
  env.mp.ImportMedia = async (p) => { env.calls.importMedia.push(p); return [envItem]; };
  const item = await createBridge(async () => env.resolve)
    .importFile('C:/x/clip.mp4', { binPath: ['YouTube B-Roll'], comment: 'https://youtu.be/abc' });
  assert.equal(item, imported);
  assert.deepEqual(env.calls.addSubFolder, ['YouTube B-Roll']);
  assert.deepEqual(env.calls.importMedia, [['C:/x/clip.mp4']]);
  assert.deepEqual(env.calls.setFolder, ['YouTube B-Roll', 'Master']);
  assert.equal((await env.mp.GetCurrentFolder()), startFolder);
  assert.equal(imported.meta.Comments, 'https://youtu.be/abc');
});

test('importFile reuses an existing bin', async () => {
  const env = makeEnv({ bins: ['Other', 'YouTube B-Roll'] });
  const imported = fakeClip();
  env.mp.ImportMedia = async () => [imported];
  await createBridge(async () => env.resolve).importFile('C:/x/clip.mp4', { binPath: ['YouTube B-Roll'], comment: 'u' });
  assert.deepEqual(env.calls.addSubFolder, []);
  assert.deepEqual(env.calls.setFolder, ['YouTube B-Roll', 'Master']);
});

test('importFile restores the folder and throws when the import returns nothing', async () => {
  const env = makeEnv({ bins: ['YouTube B-Roll'], importResult: [] });
  await assert.rejects(
    createBridge(async () => env.resolve).importFile('C:/x/clip.mp4', { binPath: ['YouTube B-Roll'], comment: 'u' }),
    /import/i,
  );
  assert.deepEqual(env.calls.setFolder, ['YouTube B-Roll', 'Master']);
});

test('importFile falls back to the existing pool item for a duplicate path', async () => {
  const existing = fakeClip();
  const env = makeEnv({ bins: ['YouTube B-Roll'], importResult: [], clips: [existing] });
  const item = await createBridge(async () => env.resolve)
    .importFile('C:/x/clip.mp4', { binPath: ['YouTube B-Roll'], comment: 'u' });
  assert.equal(item, existing);
  assert.equal(existing.meta.Comments, 'u');
});

test('importFile throws when Resolve is not connected', async () => {
  await assert.rejects(
    createBridge(async () => null).importFile('C:/x/clip.mp4', { binPath: ['b'], comment: 'c' }),
    /not connected/i,
  );
});

// ---------------------------------------------------------------- bin tree

const SHELF_SFX = ['Editing Suite', 'Open Shelf', 'SFX'];

test('importFile creates each missing level of binPath in order, then reuses all three', async () => {
  const env = makeEnv();
  env.mp.ImportMedia = async () => [fakeClip()];
  const bridge = createBridge(async () => env.resolve);
  await bridge.importFile('C:/x/a.wav', { binPath: SHELF_SFX });
  assert.deepEqual(env.calls.addSubFolder, ['Editing Suite', 'Open Shelf', 'SFX']);
  assert.deepEqual(env.calls.setFolder, ['SFX', 'Master']);
  await bridge.importFile('C:/x/b.wav', { binPath: SHELF_SFX });
  assert.deepEqual(env.calls.addSubFolder, ['Editing Suite', 'Open Shelf', 'SFX'], 'nothing is created again');
});

test('importFile creates only the levels that are missing', async () => {
  const env = makeEnv({ bins: ['Editing Suite'] });
  env.mp.ImportMedia = async () => [fakeClip()];
  await createBridge(async () => env.resolve).importFile('C:/x/a.wav', { binPath: SHELF_SFX });
  assert.deepEqual(env.calls.addSubFolder, ['Open Shelf', 'SFX']);
});

test('importFile syncs the Keywords of the imported item when keywords are given', async () => {
  const env = makeEnv();
  const store = {};
  const imported = metaClip(store);
  env.mp.ImportMedia = async () => [imported];
  await createBridge(async () => env.resolve).importFile('C:/x/a.wav', {
    binPath: ['Editing Suite'], comment: 'c', keywords: { add: ['SFX'], owned: ['SFX'] },
  });
  assert.equal(store.Keywords, 'SFX');
  assert.equal(store.Comments, 'c');
});

// A clip whose metadata lives in `store`; setFails makes SetMetadata reject.
function metaClip(store, { setFails = false, filePath = 'C:/x/clip.mp4' } = {}) {
  return {
    GetMetadata: async (k) => store[k],
    SetMetadata: async (k, v) => {
      if (setFails) throw new Error('SetMetadata failed');
      store[k] = v;
      return true;
    },
    GetClipProperty: async (k) => (k === 'File Path' ? filePath : undefined),
  };
}

test("syncKeywords keeps the user's own keywords, drops owned ones and appends the missing tags with a comma and space", async () => {
  const store = { Keywords: 'client, SFX, old' };
  const bridge = createBridge(async () => makeEnv().resolve);
  const ok = await bridge.syncKeywords(metaClip(store), { add: ['SFX', 'whoosh'], owned: ['SFX', 'old'] });
  assert.equal(ok, true);
  assert.equal(store.Keywords, 'client, SFX, whoosh');
});

test("syncKeywords compares case-insensitively, keeps the user's spelling and order, and never duplicates", async () => {
  const store = { Keywords: 'sfx,Client Tag, OLD ,,whoosh' };
  const bridge = createBridge(async () => makeEnv().resolve);
  await bridge.syncKeywords(metaClip(store), { add: ['SFX', 'Whoosh', 'new'], owned: ['old'] });
  assert.equal(store.Keywords, 'sfx, Client Tag, whoosh, new');
});

test('syncKeywords handles an empty or missing Keywords field and duplicate tags in add', async () => {
  const store = {};
  const bridge = createBridge(async () => makeEnv().resolve);
  await bridge.syncKeywords(metaClip(store), { add: ['BGM', 'bgm'], owned: ['BGM'] });
  assert.equal(store.Keywords, 'BGM');
});

test('syncKeywords resolves false, without throwing, when SetMetadata rejects', async () => {
  const bridge = createBridge(async () => makeEnv().resolve);
  const ok = await bridge.syncKeywords(metaClip({ Keywords: 'a' }, { setFails: true }), { add: ['x'], owned: [] });
  assert.equal(ok, false);
});

test('syncKeywords resolves false when SetMetadata answers false', async () => {
  const item = { GetMetadata: async () => '', SetMetadata: async () => false };
  assert.equal(await createBridge(async () => makeEnv().resolve).syncKeywords(item, { add: ['x'], owned: [] }), false);
});

// ---------------------------------------------------------------- findClipsUnder

function seedTree(env, names, clipsByLevel) {
  let parent = env.root;
  for (const [i, n] of names.entries()) {
    const f = fakeFolder(n, clipsByLevel[i] || []);
    (parent === env.root ? env.folders : parent._children).push(f);
    parent = f;
  }
}

test('findClipsUnder walks the bin and its sub-bins, and does not create bins', async () => {
  const env = makeEnv();
  seedTree(env, SHELF_SFX, [[], [metaClip({}, { filePath: 'C:/a.wav' })], [metaClip({}, { filePath: 'C:/b.wav' })]]);
  const found = await createBridge(async () => env.resolve).findClipsUnder(['Editing Suite', 'Open Shelf']);
  assert.deepEqual(found.map((c) => c.filePath).sort(), ['C:/a.wav', 'C:/b.wav']);
  assert.ok(found.every((c) => c.item && typeof c.item.GetMetadata === 'function'));
  assert.deepEqual(env.calls.addSubFolder, []);
});

test('findClipsUnder answers [] without creating bins when a level is missing', async () => {
  const env = makeEnv({ bins: ['Editing Suite'] });
  assert.deepEqual(await createBridge(async () => env.resolve).findClipsUnder(SHELF_SFX), []);
  assert.deepEqual(env.calls.addSubFolder, []);
});

// ---------------------------------------------------------------- legacy bin

test('legacyBinState reports whether the top-level bin exists and how many clips it holds', async () => {
  const env = makeEnv({ bins: ['YouTube B-Roll'], clips: [fakeClip(), fakeClip()] });
  const bridge = createBridge(async () => env.resolve);
  assert.deepEqual(await bridge.legacyBinState('YouTube B-Roll'), { exists: true, clipCount: 2 });
  assert.deepEqual(await bridge.legacyBinState('Nope'), { exists: false, clipCount: 0 });
});

test('moveLegacyBin moves the top-level clips into Editing Suite/Clip Grabber and leaves the old bin', async () => {
  const clips = [fakeClip(), fakeClip()];
  const env = makeEnv({ bins: ['YouTube B-Roll'], clips });
  const r = await createBridge(async () => env.resolve).moveLegacyBin('YouTube B-Roll');
  assert.deepEqual(r, { moved: 2 });
  assert.equal(env.calls.moveClips.length, 1);
  const [items, target] = env.calls.moveClips[0];
  assert.deepEqual(items, clips);
  assert.equal(target._name, 'Clip Grabber');
  assert.deepEqual(env.calls.addSubFolder, ['Editing Suite', 'Clip Grabber']);
  assert.ok(env.folders.some((f) => f._name === 'YouTube B-Roll'), 'the old bin stays');
});

test('moveLegacyBin answers {moved: 0} for a missing or empty bin and moves nothing', async () => {
  const env = makeEnv({ bins: ['YouTube B-Roll'] });
  const bridge = createBridge(async () => env.resolve);
  assert.deepEqual(await bridge.moveLegacyBin('YouTube B-Roll'), { moved: 0 });
  assert.deepEqual(await bridge.moveLegacyBin('Nope'), { moved: 0 });
  assert.deepEqual(env.calls.moveClips, []);
  assert.deepEqual(env.calls.addSubFolder, []);
});

test('moveLegacyBin throws when Resolve refuses the move', async () => {
  const env = makeEnv({ bins: ['YouTube B-Roll'], clips: [fakeClip()] });
  env.moveResult = false;
  await assert.rejects(createBridge(async () => env.resolve).moveLegacyBin('YouTube B-Roll'), /move/i);
});

// ---------------------------------------------------------------- getProjectName

test('getProjectName returns the open project name, or null without a project or Resolve', async () => {
  assert.equal(await createBridge(async () => makeEnv().resolve).getProjectName(), 'Editing Suite');
  assert.equal(await createBridge(async () => makeEnv({ project: false }).resolve).getProjectName(), null);
  assert.equal(await createBridge(async () => null).getProjectName(), null);
});

// ---------------------------------------------------------------- poll cost (final review #5)

// Counts GetItemListInTrack calls per "type:index".
function countReads(env) {
  const reads = [];
  const orig = env.tl.GetItemListInTrack;
  env.tl.GetItemListInTrack = async (type, i) => { reads.push(`${type}:${i}`); return orig(type, i); };
  return reads;
}

test('getContext never reads the items on track 1 (it is never a candidate)', async () => {
  const env = makeEnv({ video: [[[86000, 87000]], [], []] });
  const reads = countReads(env);
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.deepEqual(ctx.timeline.plannedTrack, { trackIndex: 2, needsNewTrack: false });
  assert.deepEqual(reads.sort(), ['video:2', 'video:3']);
});

test('getContext with only V1 plans a new V2 without reading V1', async () => {
  const env = makeEnv({ video: [[[86000, 87000]]] });
  const reads = countReads(env);
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.deepEqual(ctx.timeline.plannedTrack, { trackIndex: 2, needsNewTrack: true });
  assert.deepEqual(reads, []);
});

test('slot (v1) never reads the items on V1 or A1', async () => {
  const env = makeEnv({ audio: [[[86000, 87000]], []] });
  const reads = countReads(env);
  const r = await v1Bridge(async () => env.resolve).placeClip(fakeClip(), SNAP, { bringAudio: true, offsetSec: 2 });
  assert.equal(r.placed, true);
  assert.ok(!reads.includes('video:1') && !reads.includes('audio:1'), reads.join(','));
  assert.ok(reads.includes('video:2') && reads.includes('audio:2'));
});

test('concurrent getContext calls share one in-flight read', async () => {
  const env = makeEnv();
  let managers = 0;
  const orig = env.resolve.GetProjectManager;
  env.resolve.GetProjectManager = async () => { managers++; await new Promise((r) => setTimeout(r, 10)); return orig(); };
  const bridge = createBridge(async () => env.resolve);
  const [a, b, c] = await Promise.all([bridge.getContext(), bridge.getContext(), bridge.getContext()]);
  assert.equal(managers, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
  await bridge.getContext(); // a later call reads again
  assert.equal(managers, 2);
});

test('getContext times out: disconnected when there is no earlier answer', async () => {
  const bridge = createBridge(() => new Promise(() => {}), { contextTimeoutMs: 20 });
  const ctx = await bridge.getContext();
  assert.deepEqual(ctx, { connected: false, projectName: null, projectMediaLocation: null, timeline: null });
});

test('getContext times out: the last good context, marked stale, and a hung read is not repeated', async () => {
  const env = makeEnv();
  let hang = false;
  let managers = 0;
  const orig = env.resolve.GetProjectManager;
  env.resolve.GetProjectManager = () => { managers++; return hang ? new Promise(() => {}) : orig(); };
  const bridge = createBridge(async () => env.resolve, { contextTimeoutMs: 20 });
  const good = await bridge.getContext();
  assert.equal(good.stale, undefined);
  hang = true;
  const s1 = await bridge.getContext();
  assert.deepEqual(s1, { ...good, stale: true });
  const s2 = await bridge.getContext();
  assert.equal(s2.stale, true);
  assert.equal(managers, 2, 'the hung read is shared, not started again');
});

test('plannedTrack is cached for 3 s per timeline, marks and video track count', async () => {
  let t = 1000;
  const env = makeEnv({ video: [[[86000, 87000]], []] });
  const reads = countReads(env);
  const bridge = createBridge(async () => env.resolve, { now: () => t });
  await bridge.getContext();
  const first = reads.length;
  assert.ok(first > 0);
  t += 2000;
  const ctx = await bridge.getContext();
  assert.equal(reads.length, first, 'served from the cache');
  assert.deepEqual(ctx.timeline.plannedTrack, { trackIndex: 2, needsNewTrack: false });
  t += 1500; // 3.5 s after the read
  await bridge.getContext();
  assert.equal(reads.length, first * 2, 'expired after 3 s');
});

test('plannedTrack cache misses when the marks or the video track count change', async () => {
  const t = 1000;
  const env = makeEnv({ video: [[[86000, 87000]], []] });
  const reads = countReads(env);
  const bridge = createBridge(async () => env.resolve, { now: () => t });
  await bridge.getContext();
  const n = reads.length;
  env.tl.GetMarkInOut = async () => ({ video: { in: 100, out: 300 } });
  await bridge.getContext();
  assert.ok(reads.length > n, 'new marks');
  const m = reads.length;
  await env.tl.AddTrack('video');
  const ctx = await bridge.getContext();
  assert.ok(reads.length > m, 'new track count');
  assert.equal(ctx.timeline.plannedTrack.trackIndex, 2);
});

// ---------------------------------------------------------------- getContext additions

test('getContext: playheadFrame is null when the timecode is unreadable; size and drop frame parse safely', async () => {
  const env = makeEnv({ timecode: 'garbage', width: '', height: 'x', dropFrame: '0' });
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.equal(ctx.timeline.playheadFrame, null);
  assert.equal(ctx.timeline.dropFrame, false);
  assert.equal(ctx.timeline.width, null);
  assert.equal(ctx.timeline.height, null);
  assert.equal(ctx.connected, true);
});

test('getContext: non-drop playhead at 24 fps', async () => {
  const env = makeEnv(); // 01:00:04:04 at 24 fps
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.equal(ctx.timeline.playheadFrame, 86500);
  assert.equal(ctx.timeline.dropFrame, false);
  assert.equal(ctx.timeline.width, 1920);
  assert.equal(ctx.timeline.height, 1080);
});

// ---------------------------------------------------------------- placeRange

const SLOT = { kind: 'slot', timelineId: 'A', timelineName: 'Timeline 1', marks: SNAP.marks, offsetSec: 2 };
const PLAYHEAD = { kind: 'playhead', timelineId: 'A', timelineName: 'Timeline 1', recordFrame: 86500, startSec: 2, endSec: 7 };
const NO_OPTS = { withAudio: false, scaling: 'off', clipColor: null, marker: null };

test('placeRange slot: same append as v1 placeClip', async () => {
  const env = makeEnv();
  const item = fakeClip({ fps: '30', frames: '3000' });
  const r = await createBridge(async () => env.resolve).placeRange(item, SLOT, NO_OPTS);
  assert.deepEqual(r, { placed: true, timelineName: 'Timeline 1', trackIndex: 2, shortBySec: 0, placedTlFrames: 120, shortByFrames: 0, warnings: [] });
  assert.deepEqual(env.calls.append, [[
    { mediaPoolItem: item, startFrame: 60, endFrame: 211, mediaType: 1, trackIndex: 2, recordFrame: 86500 },
  ]]);
});

test('placeRange playhead: freeRange source range at the given recordFrame', async () => {
  const env = makeEnv(); // V1 busy over 86000..87000, V2 free
  const item = fakeClip({ fps: '30', frames: '3000' });
  const r = await createBridge(async () => env.resolve).placeRange(item, PLAYHEAD, NO_OPTS);
  assert.equal(r.placed, true);
  assert.equal(r.trackIndex, 2);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(env.calls.append, [[
    { mediaPoolItem: item, startFrame: 60, endFrame: 210, mediaType: 1, trackIndex: 2, recordFrame: 86500 },
  ]]);
});

test('placeRange playhead with withAudio appends audio at the same recordFrame', async () => {
  const env = makeEnv({ audio: [[], []] });
  const r = await createBridge(async () => env.resolve)
    .placeRange(fakeClip(), { ...PLAYHEAD, recordFrame: 90000 }, { ...NO_OPTS, withAudio: true });
  assert.equal(r.placed, true);
  assert.equal(r.audioPlaced, true);
  assert.equal(r.audioTrackIndex, env.calls.append[1][0].trackIndex, 'the audio track is reported');
  assert.ok(Number.isInteger(r.audioTrackIndex) && r.audioTrackIndex >= 2);
  assert.equal(env.calls.append[1][0].mediaType, 2);
  assert.equal(env.calls.append[1][0].recordFrame, 90000);
});

test('placeRange keeps the v1 checks', async () => {
  const env = makeEnv({ id: 'B' });
  const bridge = createBridge(async () => env.resolve);
  assert.deepEqual(await bridge.placeRange(fakeClip(), PLAYHEAD, NO_OPTS), { placed: false, reason: 'TIMELINE_CHANGED' });
  assert.deepEqual(await bridge.placeRange(fakeClip(), null, NO_OPTS), { placed: false, reason: 'NO_TIMELINE' });
  assert.deepEqual(await bridge.placeRange(fakeClip(), { ...PLAYHEAD, kind: 'x' }, NO_OPTS), { placed: false, reason: 'NO_TIMELINE' });

  const ok = createBridge(async () => makeEnv().resolve);
  assert.deepEqual(await ok.placeRange(fakeClip(), { ...SLOT, marks: null }, NO_OPTS), { placed: false, reason: 'NO_MARKS' });
  assert.deepEqual(await ok.placeRange(fakeClip(), { ...PLAYHEAD, recordFrame: null }, NO_OPTS), { placed: false, reason: 'NO_TIMELINE' });
  assert.deepEqual(await ok.placeRange(fakeClip(), { ...PLAYHEAD, startSec: 5, endSec: 5 }, NO_OPTS), { placed: false, reason: 'EMPTY_RANGE' });
  assert.deepEqual(await ok.placeRange(fakeClip(), { ...SLOT, offsetSec: 100 }, NO_OPTS), { placed: false, reason: 'OFFSET_PAST_END' });

  const failing = makeEnv();
  failing.appendResult = [];
  assert.deepEqual(
    await createBridge(async () => failing.resolve).placeRange(fakeClip(), PLAYHEAD, NO_OPTS),
    { placed: false, reason: 'APPEND_FAILED' },
  );
});

// ---------------------------------------------------------------- placement options

const MARKER = { color: 'Blue', name: 'Title', note: 'Chan\nurl', customData: 'editingsuite:id' };

test('options: the measured Scaling values (Resolve 21.1: SCALE_FIT 2, SCALE_FILL 3)', () => {
  assert.equal(SCALE_FILL_VALUE, 3);
  assert.equal(SCALE_FIT_VALUE, 2);
});

test('options: a 9:16 clip on a 16:9 timeline with fill sets Scaling to the Fill value', async () => {
  const env = makeEnv();
  const r = await createBridge(async () => env.resolve)
    .placeRange(fakeClip({ resolution: '1080x1920' }), PLAYHEAD, { ...NO_OPTS, scaling: 'fill' });
  assert.equal(r.placed, true);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(env.appended[0].calls, [['SetProperty', 'Scaling', SCALE_FILL_VALUE]]);
});

test('options: fit uses the Fit value', async () => {
  const env = makeEnv();
  await createBridge(async () => env.resolve)
    .placeRange(fakeClip({ resolution: '1440x1080' }), PLAYHEAD, { ...NO_OPTS, scaling: 'fit' });
  assert.deepEqual(env.appended[0].calls, [['SetProperty', 'Scaling', SCALE_FIT_VALUE]]);
});

test('options: the scaling value comes from the resolve object when it exposes the constants', async () => {
  const env = makeEnv();
  env.resolve.SCALE_FILL = 7;
  env.resolve.SCALE_FIT = Promise.resolve(6);
  const bridge = createBridge(async () => env.resolve);
  await bridge.placeRange(fakeClip({ resolution: '1080x1920' }), PLAYHEAD, { ...NO_OPTS, scaling: 'fill' });
  await bridge.placeRange(fakeClip({ resolution: '1080x1920' }), { ...PLAYHEAD, recordFrame: 95000 }, { ...NO_OPTS, scaling: 'fit' });
  assert.deepEqual(env.appended[0].calls, [['SetProperty', 'Scaling', 7]]);
  assert.deepEqual(env.appended[1].calls, [['SetProperty', 'Scaling', 6]]);
});

test('options: a non-numeric constant on the resolve object falls back to the measured value', async () => {
  const env = makeEnv();
  env.resolve.SCALE_FILL = async () => 3; // a proxied method, not a value
  await createBridge(async () => env.resolve)
    .placeRange(fakeClip({ resolution: '1080x1920' }), PLAYHEAD, { ...NO_OPTS, scaling: 'fill' });
  assert.deepEqual(env.appended[0].calls, [['SetProperty', 'Scaling', SCALE_FILL_VALUE]]);
});

test('options: an unreadable clip resolution skips scaling with a warning', async () => {
  for (const [resolution, scaling] of [['', 'fill'], ['abc', 'fit']]) {
    const env = makeEnv();
    const r = await createBridge(async () => env.resolve)
      .placeRange(fakeClip({ resolution }), PLAYHEAD, { ...NO_OPTS, scaling });
    assert.equal(r.placed, true);
    assert.deepEqual(r.warnings, ['Could not check the clip shape for scaling'], `${resolution} ${scaling}`);
    assert.deepEqual(env.appended[0].calls, []);
  }
});

test('options: no scaling for a matching aspect or for scaling off', async () => {
  const cases = [['1920x1080', 'fill'], ['1280x720', 'fill'], ['1080x1920', 'off'], ['', 'off']];
  for (const [resolution, scaling] of cases) {
    const env = makeEnv();
    const r = await createBridge(async () => env.resolve)
      .placeRange(fakeClip({ resolution }), PLAYHEAD, { ...NO_OPTS, scaling });
    assert.equal(r.placed, true);
    assert.deepEqual(r.warnings, []);
    assert.deepEqual(env.appended[0].calls, [], `${resolution} ${scaling}`);
  }
});

test('options: clip colour on video and audio, credit marker on video', async () => {
  const env = makeEnv({ audio: [[], []] });
  const r = await createBridge(async () => env.resolve).placeRange(fakeClip(), PLAYHEAD, {
    withAudio: true, scaling: 'fill', clipColor: 'Orange', marker: MARKER,
  });
  assert.equal(r.placed, true);
  assert.deepEqual(r.warnings, []);
  const [video, audio] = env.appended;
  assert.equal(video.kind, 'video');
  assert.equal(audio.kind, 'audio');
  assert.deepEqual(video.calls, [
    ['SetClipColor', 'Orange'],
    ['AddMarker', 0, 'Blue', 'Title', 'Chan\nurl', 1, 'editingsuite:id'],
  ]);
  assert.deepEqual(audio.calls, [['SetClipColor', 'Orange']]);
});

test('options: SetClipColor rejecting still places, with a warning', async () => {
  const env = makeEnv();
  env.itemBehaviour = { SetClipColor: 'reject' };
  const orig = console.error;
  console.error = () => {};
  try {
    const r = await createBridge(async () => env.resolve)
      .placeRange(fakeClip(), PLAYHEAD, { ...NO_OPTS, clipColor: 'Orange', marker: MARKER });
    assert.equal(r.placed, true);
    assert.deepEqual(r.warnings, ['Could not set clip color']);
    assert.equal(env.appended[0].calls.at(-1)[0], 'AddMarker', 'later options still run');
  } finally {
    console.error = orig;
  }
});

test('options: false answers become warnings too', async () => {
  const env = makeEnv({ audio: [[], []] });
  env.itemBehaviour = { SetProperty: false, SetClipColor: false, AddMarker: false };
  const r = await createBridge(async () => env.resolve).placeRange(fakeClip({ resolution: '1080x1920' }), PLAYHEAD, {
    withAudio: true, scaling: 'fill', clipColor: 'Orange', marker: MARKER,
  });
  assert.equal(r.placed, true);
  assert.deepEqual(r.warnings, [
    'Could not set scaling', 'Could not set clip color', 'Could not set audio clip color', 'Could not add the credit marker',
  ]);
});

test('placeRange without options applies none', async () => {
  const env = makeEnv();
  const r = await createBridge(async () => env.resolve).placeRange(fakeClip({ resolution: '1080x1920' }), SLOT);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(env.appended[0].calls, []);
});

test('the v1 placeClip wrapper is gone', () => {
  assert.equal('placeClip' in createBridge(async () => null), false);
});

// ---------------------------------------------------------------- clipInfo

test('clipInfo reads the clip FPS and frame count', async () => {
  const bridge = createBridge(async () => null);
  assert.deepEqual(await bridge.clipInfo(fakeClip({ fps: '29.97', frames: '1800' })), { fps: 29.97, frames: 1800 });
  assert.deepEqual(await bridge.clipInfo(fakeClip({ fps: 'x', frames: '' })), { fps: null, frames: null });
  const broken = { GetClipProperty: async () => { throw new Error('gone'); } };
  assert.deepEqual(await bridge.clipInfo(broken), { fps: null, frames: null });
});

// ---------------------------------------------------------------- addToMediaPool

test('addToMediaPool sets inclusive Media Pool marks', async () => {
  const item = fakeClip();
  const r = await createBridge(async () => makeEnv().resolve).addToMediaPool(item, { inFrame: 60, outFrame: 209 });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(item.marks, [[60, 209]]);
});

test('addToMediaPool: bad frames, a false answer or a rejection -> ok false', async () => {
  const bridge = createBridge(async () => makeEnv().resolve);
  const item = fakeClip();
  for (const bad of [{ inFrame: -1, outFrame: 5 }, { inFrame: 10, outFrame: 9 }, { inFrame: 1.5, outFrame: 9 }, {}]) {
    assert.deepEqual(await bridge.addToMediaPool(item, bad), { ok: false }, JSON.stringify(bad));
  }
  assert.deepEqual(item.marks, []);
  item.SetMarkInOut = async () => false;
  assert.deepEqual(await bridge.addToMediaPool(item, { inFrame: 0, outFrame: 9 }), { ok: false });
  item.SetMarkInOut = async () => { throw new Error('x'); };
  const orig = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await bridge.addToMediaPool(item, { inFrame: 0, outFrame: 9 }), { ok: false });
  } finally {
    console.error = orig;
  }
});

// ---------------------------------------------------------------- fix round 1

test('getContext: a rejected GetCurrentTimecode only nulls playheadFrame', async () => {
  const env = makeEnv();
  env.tl.GetCurrentTimecode = async () => { throw new Error('no playhead'); };
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.equal(ctx.connected, true);
  assert.deepEqual(ctx.timeline.marks, { in: 100, out: 219, durationFrames: 120 });
  assert.deepEqual(ctx.timeline.plannedTrack, { trackIndex: 2, needsNewTrack: false });
  assert.equal(ctx.timeline.playheadFrame, null);
  assert.equal(ctx.timeline.width, 1920);
});

test('getContext: rejected drop-frame / resolution reads only null those fields', async () => {
  const env = makeEnv();
  const orig = env.tl.GetSetting;
  env.tl.GetSetting = async (k) => {
    if (k === 'timelineDropFrameTimecode' || k === 'timelineResolutionWidth' || k === 'timelineResolutionHeight') {
      throw new Error('no setting');
    }
    return orig(k);
  };
  const ctx = await createBridge(async () => env.resolve).getContext();
  assert.equal(ctx.connected, true);
  assert.equal(ctx.timeline.fps, 24);
  assert.equal(ctx.timeline.dropFrame, false);
  assert.equal(ctx.timeline.width, null);
  assert.equal(ctx.timeline.height, null);
  assert.equal(ctx.timeline.playheadFrame, 86500);
});

test('placeRange never throws after a successful append when the option reads reject', async () => {
  const env = makeEnv();
  const orig = env.tl.GetSetting;
  env.tl.GetSetting = async (k) => {
    if (k === 'timelineResolutionWidth') throw new Error('no setting');
    return orig(k);
  };
  const item = fakeClip({ resolution: '1080x1920' });
  const r = await createBridge(async () => env.resolve)
    .placeRange(item, PLAYHEAD, { ...NO_OPTS, scaling: 'fill', clipColor: 'Orange' });
  assert.equal(r.placed, true);
  assert.deepEqual(r.warnings, ['Could not check the clip shape for scaling']);
  assert.deepEqual(env.appended[0].calls, [['SetClipColor', 'Orange']], 'scaling skipped, colour still applied');

  const env2 = makeEnv();
  const clip = fakeClip();
  const getProp = clip.GetClipProperty;
  clip.GetClipProperty = async (k) => {
    if (k === 'Resolution') throw new Error('no prop');
    return getProp(k);
  };
  const r2 = await createBridge(async () => env2.resolve).placeRange(clip, PLAYHEAD, { ...NO_OPTS, scaling: 'fill' });
  assert.equal(r2.placed, true);
  assert.deepEqual(r2.warnings, ['Could not check the clip shape for scaling']);
  assert.deepEqual(env2.appended[0].calls, []);

  // With scaling off nothing is read, so nothing is warned about.
  const env3 = makeEnv();
  const r3 = await createBridge(async () => env3.resolve).placeRange(clip, PLAYHEAD, { ...NO_OPTS, scaling: 'off' });
  assert.deepEqual(r3.warnings, []);
});

test('options: the audio item is coloured even when the video SetClipColor fails', async () => {
  const env = makeEnv({ audio: [[], []] });
  let n = 0;
  env.mp.AppendToTimeline = async (infos) => {
    env.calls.append.push(infos);
    // the video item (first append) fails SetClipColor; the audio item works
    const item = fakeTimelineItem(infos[0].mediaType === 1 ? 'video' : 'audio', n++ === 0 ? { SetClipColor: 'reject' } : {});
    env.appended.push(item);
    return [item];
  };
  const orig = console.error;
  console.error = () => {};
  try {
    const r = await createBridge(async () => env.resolve)
      .placeRange(fakeClip(), PLAYHEAD, { ...NO_OPTS, withAudio: true, clipColor: 'Orange' });
    assert.equal(r.placed, true);
    assert.deepEqual(r.warnings, ['Could not set clip color']);
    assert.deepEqual(env.appended[1].calls, [['SetClipColor', 'Orange']]);
  } finally {
    console.error = orig;
  }
});

// ---- final fix wave: placed length and shortfall in frames (I2, I3)

test('placeRange slot reports the placed length and the clip-end shortfall in timeline frames', async () => {
  // 24 fps clip on a 30 fps timeline, 104 marked frames: 103 is the most these rates place (R8).
  const env = makeEnv({ tlFps: '30' });
  const marks = { in: 100, out: 203, durationFrames: 104 };
  const r = await createBridge(async () => env.resolve)
    .placeRange(fakeClip({ fps: '24', frames: '2400' }), { ...SLOT, marks, offsetSec: 0 }, NO_OPTS);
  assert.equal(r.placedTlFrames, 103);
  assert.equal(r.shortByFrames, 0);
  // A 30 fps clip with 100 frames left of the 120 wanted on a 30 fps timeline.
  const env2 = makeEnv({ tlFps: '30' });
  const r2 = await createBridge(async () => env2.resolve)
    .placeRange(fakeClip({ fps: '30', frames: '100' }), { ...SLOT, offsetSec: 0 }, NO_OPTS);
  assert.equal(r2.placedTlFrames, 100);
  assert.equal(r2.shortByFrames, 20);
});

// ---------------------------------------------------------------- placeMedia (Open Shelf)

const { SCALE_CROP_VALUE } = require('../plugin/core/resolve-bridge');

// A 30 fps timeline starting at frame 0, so a slot's record frame is its In mark.
const mediaEnv = (o = {}) => makeEnv({ tlFps: '30', start: 0, video: [[], []], audio: [[], []], ...o });
const slotOf = (inFrame, durationFrames, extra = {}) => ({
  kind: 'slot', timelineId: 'A', timelineName: 'Timeline 1',
  marks: { in: inFrame, out: inFrame + durationFrames - 1, durationFrames }, startSec: 0, ...extra,
});
const MEDIA_OPTS = { media: 'video', loop: false, trackRule: 'lowest', scaling: 'off', clipColor: null, marker: null, fadeInSec: 0, fadeOutSec: 0 };
const AUDIO_3S = { fps: '24', frames: '', duration: '00:00:03:00' }; // 72 source frames at the clip's 24 fps

test('placeMedia: a looped 60-frame clip fills a 150-frame slot with 3 pieces in one append', async () => {
  const env = mediaEnv();
  const item = fakeClip({ fps: '30', frames: '60' });
  const r = await createBridge(async () => env.resolve).placeMedia(item, slotOf(100, 150), { ...MEDIA_OPTS, loop: true });
  assert.deepEqual(r, {
    placed: true, timelineName: 'Timeline 1', trackIndex: 2, pieces: 3, placedTlFrames: 150, shortByFrames: 0, warnings: [],
  });
  assert.deepEqual(env.calls.append, [[
    { mediaPoolItem: item, startFrame: 0, endFrame: 60, mediaType: 1, trackIndex: 2, recordFrame: 100 },
    { mediaPoolItem: item, startFrame: 0, endFrame: 60, mediaType: 1, trackIndex: 2, recordFrame: 160 },
    { mediaPoolItem: item, startFrame: 0, endFrame: 30, mediaType: 1, trackIndex: 2, recordFrame: 220 },
  ]]);
});

test('placeMedia: the first piece starts at startSec, the repeats at frame 0', async () => {
  const env = mediaEnv();
  const item = fakeClip({ fps: '30', frames: '60' });
  await createBridge(async () => env.resolve).placeMedia(item, slotOf(100, 150, { startSec: 1 }), { ...MEDIA_OPTS, loop: true });
  assert.deepEqual(env.calls.append[0].map((i) => [i.startFrame, i.endFrame, i.recordFrame]), [[30, 60, 100], [0, 60, 130], [0, 60, 190]]);
});

test('placeMedia: the track is picked once, for the whole placed range', async () => {
  // V2 is busy only where the third piece would land: every piece goes on a new V3.
  const env = mediaEnv({ video: [[], [[230, 300]]] });
  const r = await createBridge(async () => env.resolve)
    .placeMedia(fakeClip({ fps: '30', frames: '60' }), slotOf(100, 150), { ...MEDIA_OPTS, loop: true });
  assert.equal(r.trackIndex, 3);
  assert.deepEqual(env.calls.addTrack, ['video']);
  assert.deepEqual(env.calls.append[0].map((i) => i.trackIndex), [3, 3, 3]);
});

test('placeMedia: a still is sized by Media Pool marks at its own fps, appended with no range, then the marks are cleared', async () => {
  for (const [fps, out] of [['30', 119], ['24', 95]]) {
    const env = mediaEnv();
    const item = fakeClip({ fps, frames: '1' });
    const order = [];
    const setMarks = item.SetMarkInOut;
    item.SetMarkInOut = async (i, o) => { order.push('mark'); return setMarks(i, o); };
    item.ClearMarkInOut = async () => { order.push('clear'); return true; };
    const append = env.mp.AppendToTimeline;
    env.mp.AppendToTimeline = async (infos) => { order.push('append'); return append(infos); };
    const r = await createBridge(async () => env.resolve).placeMedia(item, slotOf(0, 120), { ...MEDIA_OPTS, media: 'still' });
    assert.equal(r.placed, true);
    assert.equal(r.placedTlFrames, 120, fps);
    assert.equal(r.pieces, 1);
    assert.deepEqual(item.marks, [[0, out]], fps);
    assert.deepEqual(env.calls.append, [[{ mediaPoolItem: item, mediaType: 1, trackIndex: 2, recordFrame: 0 }]]);
    assert.deepEqual(order, ['mark', 'append', 'clear']);
  }
});

test('placeMedia: a still at the playhead lasts durationSec', async () => {
  const env = mediaEnv();
  const item = fakeClip({ fps: '30', frames: '1' });
  const target = { kind: 'playhead', timelineId: 'A', timelineName: 'Timeline 1', recordFrame: 500, startSec: 0, durationSec: 5 };
  const r = await createBridge(async () => env.resolve).placeMedia(item, target, { ...MEDIA_OPTS, media: 'still' });
  assert.equal(r.placedTlFrames, 150);
  assert.deepEqual(item.marks, [[0, 149]]);
  assert.equal(env.calls.append[0][0].recordFrame, 500);
  assert.equal(item.cleared, 1);
});

test('placeMedia: refused still marks fail the placement; a failed clear is only a warning', async () => {
  const env = mediaEnv();
  const item = fakeClip({ fps: '30', frames: '1' });
  item.SetMarkInOut = async () => false;
  const bridge = createBridge(async () => env.resolve);
  assert.deepEqual(await bridge.placeMedia(item, slotOf(0, 120), { ...MEDIA_OPTS, media: 'still' }), { placed: false, reason: 'APPEND_FAILED' });
  assert.equal(env.calls.append.length, 0);
  assert.equal(item.cleared, 1, 'the marks are cleared even then');

  const item2 = fakeClip({ fps: '30', frames: '1' });
  item2.ClearMarkInOut = async () => false;
  const r = await bridge.placeMedia(item2, slotOf(0, 120), { ...MEDIA_OPTS, media: 'still' });
  assert.equal(r.placed, true);
  assert.deepEqual(r.warnings, ['Could not clear the Media Pool marks']);
});

test('placeMedia: audio length comes from Duration, appended with mediaType 2 on the audio tracks', async () => {
  const env = mediaEnv();
  const item = fakeClip(AUDIO_3S);
  const r = await createBridge(async () => env.resolve)
    .placeMedia(item, slotOf(100, 150), { ...MEDIA_OPTS, media: 'audio', loop: true, scaling: 'fill' });
  // 72 frames at 24 fps place 90 at 30 fps; the remaining 60 take 48 source frames.
  assert.deepEqual(env.calls.append, [[
    { mediaPoolItem: item, startFrame: 0, endFrame: 72, mediaType: 2, trackIndex: 2, recordFrame: 100 },
    { mediaPoolItem: item, startFrame: 0, endFrame: 48, mediaType: 2, trackIndex: 2, recordFrame: 190 },
  ]]);
  assert.equal(r.pieces, 2);
  assert.deepEqual(r.warnings, [], 'no scaling on audio');
  assert.deepEqual(env.appended.map((i) => i.calls), [[], []]);
});

test('placeMedia: unlooped audio shorter than the slot ends early and reports the shortfall', async () => {
  const env = mediaEnv();
  const r = await createBridge(async () => env.resolve)
    .placeMedia(fakeClip(AUDIO_3S), slotOf(100, 150), { ...MEDIA_OPTS, media: 'audio' });
  assert.equal(r.pieces, 1);
  assert.equal(r.placedTlFrames, 90);
  assert.equal(r.shortByFrames, 60);
});

test('placeMedia: fades in timeline frames, the fade-in on the first piece and the fade-out on the last', async () => {
  const env = mediaEnv();
  await createBridge(async () => env.resolve).placeMedia(fakeClip(AUDIO_3S), slotOf(100, 150), {
    ...MEDIA_OPTS, media: 'audio', loop: true, fadeInSec: 0.5, fadeOutSec: 1,
  });
  assert.deepEqual(env.appended.map((i) => i.calls), [
    [['SetFades', { FadeIn: 15, FadeOut: 0 }]],
    [['SetFades', { FadeIn: 0, FadeOut: 30 }]],
  ]);
});

test('placeMedia: a single piece gets both fades, each clamped to its length; a zero fade is not set', async () => {
  const env = mediaEnv();
  const bridge = createBridge(async () => env.resolve);
  const audio = { ...MEDIA_OPTS, media: 'audio' };
  await bridge.placeMedia(fakeClip(AUDIO_3S), slotOf(100, 60), { ...audio, fadeInSec: 0.5, fadeOutSec: 1 });
  await bridge.placeMedia(fakeClip(AUDIO_3S), slotOf(400, 60), { ...audio, fadeInSec: 0, fadeOutSec: 10 });
  await bridge.placeMedia(fakeClip(AUDIO_3S), slotOf(700, 150), { ...audio, loop: true, fadeInSec: 0, fadeOutSec: 0.5 });
  await bridge.placeMedia(fakeClip(AUDIO_3S), slotOf(1000, 60), { ...audio, fadeInSec: 0, fadeOutSec: 0 });
  assert.deepEqual(env.appended.map((i) => i.calls), [
    [['SetFades', { FadeIn: 15, FadeOut: 30 }]],
    [['SetFades', { FadeIn: 0, FadeOut: 60 }]],
    [], [['SetFades', { FadeIn: 0, FadeOut: 15 }]],
    [],
  ]);
});

test('placeMedia: a sticker over V2 in the range goes on V3 with crop scaling', async () => {
  const env = mediaEnv({ video: [[[0, 1000]], [[50, 400]], []] });
  const r = await createBridge(async () => env.resolve).placeMedia(
    fakeClip({ fps: '30', frames: '600', resolution: '400x400' }), slotOf(100, 150),
    { ...MEDIA_OPTS, trackRule: 'top', scaling: 'crop', loop: true },
  );
  assert.equal(r.trackIndex, 3);
  assert.deepEqual(env.calls.addTrack, []);
  assert.equal(SCALE_CROP_VALUE, 1);
  assert.deepEqual(env.appended[0].calls, [['SetProperty', 'Scaling', SCALE_CROP_VALUE]]);
});

test('placeMedia: top goes above every busy track, even past a free lower one, adding a track', async () => {
  const env = mediaEnv({ video: [[], [], [[100, 200]]] }); // V2 free, V3 busy
  env.resolve.SCALE_CROP = 9;
  const r = await createBridge(async () => env.resolve).placeMedia(
    fakeClip({ fps: '30', frames: '600' }), slotOf(100, 150), { ...MEDIA_OPTS, trackRule: 'top', scaling: 'crop' },
  );
  assert.equal(r.trackIndex, 4);
  assert.deepEqual(env.calls.addTrack, ['video']);
  assert.deepEqual(env.appended[0].calls, [['SetProperty', 'Scaling', 9]], 'crop read from the resolve object');
});

test('placeMedia: scaling and colour on every piece, the marker on the first only', async () => {
  const env = mediaEnv();
  const r = await createBridge(async () => env.resolve).placeMedia(
    fakeClip({ fps: '30', frames: '60', resolution: '1080x1920' }), slotOf(100, 150),
    { ...MEDIA_OPTS, loop: true, scaling: 'fill', clipColor: 'Purple', marker: MARKER },
  );
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(env.appended.map((i) => i.calls), [
    [['SetProperty', 'Scaling', SCALE_FILL_VALUE], ['SetClipColor', 'Purple'], ['AddMarker', 0, 'Blue', 'Title', 'Chan\nurl', 1, 'editingsuite:id']],
    [['SetProperty', 'Scaling', SCALE_FILL_VALUE], ['SetClipColor', 'Purple']],
    [['SetProperty', 'Scaling', SCALE_FILL_VALUE], ['SetClipColor', 'Purple']],
  ]);
});

test('placeMedia: fill / fit only when the shapes differ, with a warning when they cannot be read', async () => {
  const env = mediaEnv();
  const bridge = createBridge(async () => env.resolve);
  const same = await bridge.placeMedia(fakeClip({ resolution: '1280x720' }), slotOf(100, 30), { ...MEDIA_OPTS, scaling: 'fit' });
  assert.deepEqual(same.warnings, []);
  assert.deepEqual(env.appended[0].calls, []);
  const unread = await bridge.placeMedia(fakeClip({ resolution: '' }), slotOf(300, 30), { ...MEDIA_OPTS, scaling: 'fill' });
  assert.equal(unread.placed, true);
  assert.deepEqual(unread.warnings, ['Could not check the clip shape for scaling']);
});

test('placeMedia: a failing option is one warning, however many pieces fail it, and the rest still run', async () => {
  const env = mediaEnv();
  env.itemBehaviour = { SetClipColor: false, SetFades: 'reject' };
  const orig = console.error;
  console.error = () => {};
  try {
    const r = await createBridge(async () => env.resolve).placeMedia(
      fakeClip({ fps: '30', frames: '60' }), slotOf(100, 150),
      { ...MEDIA_OPTS, loop: true, clipColor: 'Purple', marker: MARKER, fadeInSec: 1, fadeOutSec: 1 },
    );
    assert.equal(r.placed, true);
    assert.deepEqual(r.warnings, ['Could not set clip color', 'Could not set the fades']);
    assert.equal(env.appended[0].calls.filter((c) => c[0] === 'AddMarker').length, 1);
  } finally {
    console.error = orig;
  }
});

test('placeMedia at the playhead: one freeRange piece; no end means the clip end and no shortfall', async () => {
  const env = mediaEnv();
  const item = fakeClip({ fps: '30', frames: '300' });
  const bridge = createBridge(async () => env.resolve);
  const base = { kind: 'playhead', timelineId: 'A', timelineName: 'Timeline 1', recordFrame: 1000, startSec: 2 };
  const toEnd = await bridge.placeMedia(item, base, MEDIA_OPTS);
  assert.deepEqual(env.calls.append[0], [{ mediaPoolItem: item, startFrame: 60, endFrame: 300, mediaType: 1, trackIndex: 2, recordFrame: 1000 }]);
  assert.equal(toEnd.pieces, 1);
  assert.equal(toEnd.shortByFrames, 0);
  const pastEnd = await bridge.placeMedia(item, { ...base, recordFrame: 5000, endSec: 12 }, MEDIA_OPTS);
  assert.equal(pastEnd.placedTlFrames, 240);
  assert.equal(pastEnd.shortByFrames, 60);
});

test('placeMedia keeps the placement reasons and adds TOO_MANY_PIECES', async () => {
  const bridge = createBridge(async () => mediaEnv().resolve);
  const clip = () => fakeClip({ fps: '30', frames: '60' });
  assert.deepEqual(await createBridge(async () => mediaEnv({ id: 'B' }).resolve).placeMedia(clip(), slotOf(0, 30), MEDIA_OPTS),
    { placed: false, reason: 'TIMELINE_CHANGED' });
  assert.deepEqual(await createBridge(async () => mediaEnv({ timeline: false }).resolve).placeMedia(clip(), slotOf(0, 30), MEDIA_OPTS),
    { placed: false, reason: 'NO_TIMELINE' });
  assert.deepEqual(await bridge.placeMedia(clip(), null, MEDIA_OPTS), { placed: false, reason: 'NO_TIMELINE' });
  assert.deepEqual(await bridge.placeMedia(clip(), slotOf(0, 30, { startSec: 100 }), MEDIA_OPTS), { placed: false, reason: 'OFFSET_PAST_END' });
  const empty = { kind: 'playhead', timelineId: 'A', timelineName: 'Timeline 1', recordFrame: 0, startSec: 1, endSec: 1 };
  assert.deepEqual(await bridge.placeMedia(clip(), empty, MEDIA_OPTS), { placed: false, reason: 'EMPTY_RANGE' });
  assert.deepEqual(await bridge.placeMedia(fakeClip({ fps: '30', frames: '1' }), slotOf(0, 600), { ...MEDIA_OPTS, loop: true }),
    { placed: false, reason: 'TOO_MANY_PIECES' });
  assert.deepEqual(await bridge.placeMedia(fakeClip({ fps: '30', frames: '' }), slotOf(0, 30), { ...MEDIA_OPTS, media: 'audio' }),
    { placed: false, reason: 'NO_TIMELINE' }, 'no Frames and no Duration');
  const failing = mediaEnv();
  failing.appendResult = [];
  assert.deepEqual(await createBridge(async () => failing.resolve).placeMedia(clip(), slotOf(0, 30), MEDIA_OPTS),
    { placed: false, reason: 'APPEND_FAILED' });
});

test('clipInfo reads an audio clip length from its Duration', async () => {
  const bridge = createBridge(async () => null);
  assert.deepEqual(await bridge.clipInfo(fakeClip(AUDIO_3S)), { fps: 24, frames: 72 });
  assert.deepEqual(await bridge.clipInfo(fakeClip({ fps: '24', frames: '', duration: 'x' })), { fps: 24, frames: null });
});

// ---- fix round 1: what AppendToTimeline actually placed

const FORCED = { color: 'Yellow', name: 'Whoosh', note: 'CC BY 4.0', customData: 'editingsuite:freesound-1-hq' };

test('placeMedia: a non-array, empty or all-null AppendToTimeline answer is APPEND_FAILED, forced marker or not', async () => {
  for (const answer of [true, {}, [], [null, null, null]]) {
    const env = mediaEnv();
    env.appendResult = answer;
    const r = await createBridge(async () => env.resolve).placeMedia(
      fakeClip({ fps: '30', frames: '60' }), slotOf(100, 150), { ...MEDIA_OPTS, loop: true, marker: FORCED, clipColor: 'Blue' },
    );
    assert.deepEqual(r, { placed: false, reason: 'APPEND_FAILED' }, JSON.stringify(answer));
  }
});

test('placeMedia: fewer items than pieces is placed with a warning, and counts and options follow what was appended', async () => {
  const env = mediaEnv();
  env.mp.AppendToTimeline = async (infos) => {
    env.calls.append.push(infos);
    const items = infos.slice(0, 2).map(() => fakeTimelineItem('video'));
    env.appended.push(...items);
    return items;
  };
  const r = await createBridge(async () => env.resolve).placeMedia(
    fakeClip({ fps: '30', frames: '60' }), slotOf(100, 150),
    { ...MEDIA_OPTS, loop: true, clipColor: 'Blue', marker: FORCED, fadeInSec: 1, fadeOutSec: 1 },
  );
  assert.equal(r.placed, true);
  assert.equal(r.pieces, 2);
  assert.equal(r.placedTlFrames, 120);
  assert.deepEqual(r.warnings, ['Only 2 of 3 pieces were placed']);
  assert.deepEqual(env.appended.map((i) => i.calls), [
    [['SetClipColor', 'Blue'], ['AddMarker', 0, 'Yellow', 'Whoosh', 'CC BY 4.0', 1, 'editingsuite:freesound-1-hq'],
      ['SetFades', { FadeIn: 30, FadeOut: 0 }]],
    [['SetClipColor', 'Blue'], ['SetFades', { FadeIn: 0, FadeOut: 30 }]],
  ]);
});

test('placeMedia: a missing first item moves the forced marker and the fade-in to the first appended one', async () => {
  const env = mediaEnv();
  env.mp.AppendToTimeline = async (infos) => {
    env.calls.append.push(infos);
    const items = [null, fakeTimelineItem('audio'), fakeTimelineItem('audio')];
    env.appended.push(items[1], items[2]);
    return items;
  };
  const r = await createBridge(async () => env.resolve).placeMedia(
    fakeClip({ fps: '30', frames: '60' }), slotOf(100, 150),
    { ...MEDIA_OPTS, loop: true, marker: FORCED, fadeInSec: 0.5, fadeOutSec: 0.5 },
  );
  assert.equal(r.placed, true);
  assert.equal(r.pieces, 2);
  assert.equal(r.placedTlFrames, 90);
  assert.deepEqual(r.warnings, ['Only 2 of 3 pieces were placed']);
  assert.deepEqual(env.appended.map((i) => i.calls), [
    [['AddMarker', 0, 'Yellow', 'Whoosh', 'CC BY 4.0', 1, 'editingsuite:freesound-1-hq'], ['SetFades', { FadeIn: 15, FadeOut: 0 }]],
    [['SetFades', { FadeIn: 0, FadeOut: 15 }]],
  ]);
});

// ---------------------------------------------------------------- listAudio

test('listAudio finds audio files in every bin by extension, with bin and length', async () => {
  const clip = (props, name) => ({ GetName: async () => name, GetClipProperty: async (k) => props[k] });
  const env = makeEnv();
  seedTree(env, ['Audio', 'Beds'], [
    [clip({ 'File Path': 'C:/m/a.MP3', Duration: '00:01:48:12', FPS: 24 }, 'a.MP3'), clip({ 'File Path': 'C:/v/b.mp4' }, 'b')],
    [clip({ 'File Path': 'C:/m/c.wav', Duration: '', FPS: 24 }, 'c'), clip({ 'File Path': '' }, 'Timeline 1')],
  ]);
  const r = await createBridge(async () => env.resolve).listAudio();
  assert.deepEqual(r, { projectName: 'Editing Suite', clips: [
    { filePath: 'C:/m/a.MP3', name: 'a.MP3', bin: 'Audio', durationSec: 108.5 },
    { filePath: 'C:/m/c.wav', name: 'c', bin: 'Audio / Beds', durationSec: null },
  ] });
  assert.equal(await createBridge(async () => makeEnv({ project: false }).resolve).listAudio(), null);
  assert.equal(await createBridge(async () => null).listAudio(), null);
});
