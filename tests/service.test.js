'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createGrabberService } = require('../plugin/apps/clip-grabber/service');

const video = (id, vcodec, width, height, tbr, fps) => ({ format_id: id, vcodec, acodec: 'none', width, height, tbr, fps });
const audio = (id, acodec, abr) => ({ format_id: id, vcodec: 'none', acodec, width: null, height: null, abr, tbr: abr });
const info = {
  duration: 42,
  formats: [
    video('137', 'avc1.640028', 1920, 1080, 4000, 30),
    video('271', 'vp9', 2560, 1440, 8000, 60),
    audio('140', 'mp4a.40.2', 129),
  ],
};

const REFUSED = 'YouTube refused this download. Try "Update yt-dlp" in Settings.';
const refused = () => Object.assign(new Error(REFUSED), { code: 'HTTP_403' });
const NO_FORMAT = 'YouTube no longer offers that format. Try "Update yt-dlp" in Settings.';
const noFormat = () => Object.assign(new Error(NO_FORMAT), { code: 'FORMAT_UNAVAILABLE' });
const DEST = path.join('D:', 'proj', 'media');
const OTHER = path.join('D:', 'other');
const FILE = path.join(DEST, 'My Clip [abc] 1080p.mp4');

const STANDARD_LICENCE = {
  code: 'youtube-standard', name: 'Standard YouTube License', url: 'https://www.youtube.com/static?template=terms',
  creditRequired: false, commercialOk: false, derivativesOk: false,
};

function makeJob(extra) {
  return Object.assign({
    id: 'j1', url: 'https://youtu.be/abc', videoId: 'abc', title: 'My Clip', channel: 'Chan',
    thumbnail: 'th.jpg', duration: 42, quality: 1080, info, destDir: DEST, projectName: 'Proj',
  }, extra);
}

function setup({ history = [], existing = new Set(), downloadImpl, encoder, probeImpl, categoryTags = ['broll'], addImpl, library: libraryExtra } = {}) {
  const calls = { download: [], copyFile: [], mkdirSync: [], libraryAdd: [], enqueue: [], progress: [], probe: [], bridge: [], link: [], unlink: [] };
  const settings = { get: () => ({ importAudio: true, categoryTags: { broll: categoryTags } }) };
  // `history` here is the library's newest-first LibraryEntry[].
  const library = {
    findByVideo: (videoId, height) => history.filter((e) => e.videoId === videoId && e.height === height),
    add: (e) => {
      calls.libraryAdd.push(e);
      if (addImpl) return addImpl(e);
      return Object.assign({ id: 'entry-' + calls.libraryAdd.length }, e);
    },
    ...libraryExtra,
  };
  const analyzer = { enqueue: (entry) => { calls.enqueue.push(entry); } };
  // Any bridge call is a failure: downloads never touch Resolve.
  const bridge = new Proxy({}, { get: (_t, k) => (...a) => { calls.bridge.push([k, a]); throw new Error('bridge.' + String(k) + ' called'); } });
  const ytdlp = {
    download: async (args, tools, opts) => {
      calls.download.push({ args, tools, opts });
      if (downloadImpl) return downloadImpl(args, tools, opts, calls.download.length);
      return args.destPath;
    },
  };
  const fs = {
    existsSync: (p) => existing.has(p),
    mkdirSync: (p, o) => { calls.mkdirSync.push([p, o]); },
    copyFile: async (from, to) => { calls.copyFile.push([from, to]); },
    link: async (from, to) => { calls.link.push([from, to]); },
    unlink: async (p) => { calls.unlink.push(p); },
  };
  const tools = { ytdlp: 'yt-dlp.exe', ffmpeg: 'ffmpeg.exe' };
  const probe = probeImpl ? async (url, opts) => { calls.probe.push([url, opts]); return probeImpl(url, opts); } : undefined;
  const service = createGrabberService({ settings, library, analyzer, bridge, ytdlp, fs, tools, encoder, probe });
  return { service, calls, tools };
}

test('a finished download is added to the library and queued for analysis; Resolve is never touched', async () => {
  const { service, calls, tools } = setup();
  const r = await service.runJob(makeJob(), { signal: new AbortController().signal, onProgress: (p) => calls.progress.push(p) });
  assert.equal(calls.download.length, 1);
  const d = calls.download[0];
  assert.equal(d.args.url, 'https://youtu.be/abc');
  assert.equal(d.args.formatSpec, '137+140');
  assert.deepEqual(d.args.transcode, { video: false, audio: false });
  assert.equal(d.args.destPath, FILE);
  assert.equal(d.args.tmpDir, path.join(DEST, '.editingsuite-tmp', 'j1'));
  assert.equal(d.tools, tools);
  assert.deepEqual(calls.bridge, []);
  assert.equal(calls.libraryAdd.length, 1);
  assert.deepEqual(calls.enqueue, [{ id: 'entry-1', ...calls.libraryAdd[0] }]);
  assert.deepEqual(r, { path: FILE, entryId: 'entry-1' });
  assert.equal(calls.progress.some((p) => p.phase === 'importing'), false);
});

test('library.add gets the full v2 entry, with the project from the job and the default tags', async () => {
  const { service, calls } = setup();
  await service.runJob(makeJob(), {});
  assert.deepEqual(calls.libraryAdd[0], {
    videoId: 'abc', url: 'https://youtu.be/abc', title: 'My Clip', channel: 'Chan', thumbnail: 'th.jpg',
    duration: 42, height: 1080, fps: 30, codec: 'avc1', path: FILE, project: 'Proj', tags: ['broll'],
    app: 'clip-grabber', kind: 'broll', location: 'project', licence: STANDARD_LICENCE,
  });
});

test('the entry records where the file is kept (location) and the video licence from yt-dlp', async () => {
  const { service, calls } = setup();
  await service.runJob(makeJob({ location: 'global', info: { ...info, license: 'Creative Commons Attribution license (reuse allowed)' } }), {});
  assert.equal(calls.libraryAdd[0].location, 'global');
  assert.equal(calls.libraryAdd[0].licence.code, 'youtube-cc-by');
  assert.equal(calls.libraryAdd[0].licence.creditRequired, true);
});

test('a VP9 download is recorded as the H.265 it is converted to', async () => {
  const { service, calls } = setup({ encoder: 'libx265' });
  await service.runJob(makeJob({ quality: 1440 }), {});
  assert.equal(calls.libraryAdd[0].codec, 'hevc');
  assert.equal(calls.libraryAdd[0].fps, 60);
  assert.equal(calls.libraryAdd[0].height, 1440);
});

test('missing duration falls back to the info duration; no project is recorded as null', async () => {
  const { service, calls } = setup();
  await service.runJob(makeJob({ duration: undefined, projectName: null }), {});
  assert.equal(calls.libraryAdd[0].duration, 42);
  assert.equal(calls.libraryAdd[0].project, null);
});

test('a failing analyzer does not fail the download', async () => {
  const s = createGrabberService({
    settings: { get: () => ({ categoryTags: { broll: [] } }) },
    library: { findByVideo: () => [], add: (e) => ({ id: 'x', ...e }) },
    analyzer: { enqueue: () => { throw new Error('boom'); } },
    ytdlp: { download: async (a) => a.destPath },
    fs: { existsSync: () => false, mkdirSync() {}, copyFile: async () => {} },
    tools: {},
  });
  const orig = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await s.runJob(makeJob(), {}), { path: FILE, entryId: 'x' });
  } finally {
    console.error = orig;
  }
});

test('a job carries no snapshot and needs no importToResolve', async () => {
  const { service, calls } = setup();
  const job = makeJob();
  assert.equal('snapshot' in job, false);
  assert.equal('importToResolve' in job, false);
  await service.runJob(job, {});
  assert.deepEqual(calls.bridge, []);
});

test('abort after the download: CANCELLED, nothing is recorded', async () => {
  const ac = new AbortController();
  const { service, calls } = setup({ downloadImpl: async (args) => { ac.abort(); return args.destPath; } });
  await assert.rejects(() => service.runJob(makeJob(), { signal: ac.signal }), /CANCELLED/);
  assert.equal(calls.libraryAdd.length, 0);
  assert.equal(calls.enqueue.length, 0);
});

test('ytdlp progress is forwarded unchanged', async () => {
  const p1 = { phase: 'downloading', percent: 5, speedBps: 10, etaSec: 3 };
  const { service, calls } = setup({
    downloadImpl: async (args, tools, opts) => { opts.onProgress(p1); return args.destPath; },
  });
  await service.runJob(makeJob(), { onProgress: (p) => calls.progress.push(p) });
  assert.deepEqual(calls.progress, [{ phase: 'downloading', height: 1080 }, p1]);
});

test('R19: the chosen height is reported once, before downloading', async () => {
  const { service, calls } = setup();
  await service.runJob(makeJob({ quality: 'best' }), { onProgress: (p) => calls.progress.push(p) });
  assert.deepEqual(calls.progress[0], { phase: 'downloading', height: 1440 });
  assert.equal(calls.progress.filter((p) => 'height' in p).length, 1);
});

test('cache use hit: ytdlp.download is never called, existing file is imported', async () => {
  const hist = [{ videoId: 'abc', height: 1080, path: FILE }];
  const { service, calls } = setup({ history: hist, existing: new Set([FILE]) });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 0);
  assert.equal(calls.copyFile.length, 0);
  assert.equal(r.path, FILE);
});

test('cache copy hit: copied through a .part and linked into place (never over a file), after creating destDir, no download', async () => {
  const from = path.join(OTHER, 'My Clip [abc] 1080p.mp4');
  const hist = [{ videoId: 'abc', height: 1080, path: from }];
  const { service, calls } = setup({ history: hist, existing: new Set([from]) });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 0);
  assert.deepEqual(calls.copyFile, [[from, FILE + '.part']]);
  assert.deepEqual(calls.link, [[FILE + '.part', FILE]]);
  assert.deepEqual(calls.unlink, [FILE + '.part']);
  assert.deepEqual(calls.mkdirSync[0], [DEST, { recursive: true }]);
  assert.equal(r.path, FILE);
});

test('quality unavailable surfaces QUALITY_UNAVAILABLE', async () => {
  const { service } = setup();
  await assert.rejects(() => service.runJob(makeJob({ quality: 2160 }), {}),
    (e) => e.code === 'QUALITY_UNAVAILABLE' && e.message === "That quality isn't available for this video.");
});

test('R11: retries once when YouTube refused the download', async () => {
  const { service, calls } = setup({
    downloadImpl: async (args, t, o, n) => {
      if (n === 1) throw refused();
      return args.destPath;
    },
  });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 2);
  assert.equal(r.path, FILE);
});

test('R11: retries only once', async () => {
  const { service, calls } = setup({
    downloadImpl: async () => { throw refused(); },
  });
  await assert.rejects(() => service.runJob(makeJob(), {}), /YouTube refused this download/);
  assert.equal(calls.download.length, 2);
  assert.equal(calls.libraryAdd.length, 0);
});

test('R11: never retries on CANCELLED', async () => {
  const { service, calls } = setup({ downloadImpl: async () => { throw new Error('CANCELLED'); } });
  await assert.rejects(() => service.runJob(makeJob(), {}), /CANCELLED/);
  assert.equal(calls.download.length, 1);
});

test('R11: never retries on other errors', async () => {
  const { service, calls } = setup({ downloadImpl: async () => { throw new Error('Network down'); } });
  await assert.rejects(() => service.runJob(makeJob(), {}), /Network down/);
  assert.equal(calls.download.length, 1);
});

test('encoder: string is passed to download when a transcode is needed', async () => {
  const { service, calls } = setup({ encoder: 'hevc_nvenc' });
  await service.runJob(makeJob({ quality: 1440 }), {});
  assert.equal(calls.download[0].args.transcode.video, true);
  assert.equal(calls.download[0].opts.encoder, 'hevc_nvenc');
});

test('encoder: async function is awaited when a transcode is needed', async () => {
  let asked = 0;
  const { service, calls } = setup({ encoder: async () => { asked++; return 'h264_nvenc'; } });
  await service.runJob(makeJob({ quality: 1440 }), {});
  assert.equal(asked, 1);
  assert.equal(calls.download[0].opts.encoder, 'h264_nvenc');
});

test('encoder: function is not called when no transcode is needed', async () => {
  let asked = 0;
  const { service, calls } = setup({ encoder: async () => { asked++; return 'x'; } });
  await service.runJob(makeJob(), {});
  assert.equal(asked, 0);
  assert.equal(calls.download[0].opts.encoder, undefined);
});

test('signal is forwarded to download', async () => {
  const ac = new AbortController();
  const { service, calls } = setup();
  await service.runJob(makeJob(), { signal: ac.signal });
  assert.equal(calls.download[0].opts.signal, ac.signal);
});

test('an already-aborted signal throws CANCELLED before any work', async () => {
  const ac = new AbortController();
  ac.abort();
  const { service, calls } = setup();
  await assert.rejects(() => service.runJob(makeJob(), { signal: ac.signal }), /CANCELLED/);
  assert.equal(calls.download.length, 0);
});

test('abort during a refused download: no R11 retry, CANCELLED', async () => {
  const ac = new AbortController();
  const { service, calls } = setup({
    downloadImpl: async () => { ac.abort(); throw refused(); },
  });
  await assert.rejects(() => service.runJob(makeJob(), { signal: ac.signal }), /CANCELLED/);
  assert.equal(calls.download.length, 1);
});


test('a file already at the destination (not in history) is used, never downloaded over', async () => {
  const { service, calls } = setup({ existing: new Set([FILE]) });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 0);
  assert.equal(r.path, FILE);
  assert.equal(calls.libraryAdd[0].path, FILE);
});

// ---- R11 scope (final review minor #18)

test('R11: "Requested format is not available" is not retried as-is; it re-probes once and re-picks', async () => {
  const fresh = { formats: [video('299', 'avc1.64002a', 1920, 1080, 6000), audio('140', 'mp4a.40.2', 129)] };
  const { service, calls } = setup({
    probeImpl: async () => fresh,
    downloadImpl: async (args, t, o, n) => { if (n === 1) throw noFormat(); return args.destPath; },
  });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.probe.length, 1);
  assert.equal(calls.probe[0][0], 'https://youtu.be/abc');
  assert.deepEqual(calls.download.map((d) => d.args.formatSpec), ['137+140', '299+140']);
  assert.equal(r.path, FILE);
});

test('R11: a re-probe that changes the height downloads and records the new height', async () => {
  const fresh = { formats: [video('136', 'avc1.4d401f', 1280, 720, 2000), audio('140', 'mp4a.40.2', 129)] };
  const { service, calls } = setup({
    probeImpl: async () => fresh,
    downloadImpl: async (args, t, o, n) => { if (n === 1) throw noFormat(); return args.destPath; },
  });
  const r = await service.runJob(makeJob({ quality: 'best' }), { onProgress: (p) => calls.progress.push(p) });
  assert.equal(r.path, path.join(DEST, 'My Clip [abc] 720p.mp4'));
  assert.equal(calls.libraryAdd[0].height, 720);
  assert.deepEqual(calls.progress.filter((p) => 'height' in p).map((p) => p.height), [1440, 720]);
});

test('R11: format unavailable twice fails after one re-probe', async () => {
  const { service, calls } = setup({ probeImpl: async () => info, downloadImpl: async () => { throw noFormat(); } });
  await assert.rejects(() => service.runJob(makeJob(), {}), (e) => e.code === 'FORMAT_UNAVAILABLE');
  assert.equal(calls.probe.length, 1);
  assert.equal(calls.download.length, 2);
});

test('R11: a re-probe that no longer has the quality fails with QUALITY_UNAVAILABLE', async () => {
  const { service } = setup({
    probeImpl: async () => ({ formats: [video('136', 'avc1.4d401f', 1280, 720, 2000)] }),
    downloadImpl: async () => { throw noFormat(); },
  });
  await assert.rejects(() => service.runJob(makeJob({ quality: 1080 }), {}), (e) => e.code === 'QUALITY_UNAVAILABLE');
});

test('R11: format unavailable without a probe function is not retried', async () => {
  const { service, calls } = setup({ downloadImpl: async () => { throw noFormat(); } });
  await assert.rejects(() => service.runJob(makeJob(), {}), /no longer offers/);
  assert.equal(calls.download.length, 1);
});

test('R11: a refusal without the HTTP_403 code is not retried', async () => {
  const { service, calls } = setup({ downloadImpl: async () => { throw new Error(REFUSED); } });
  await assert.rejects(() => service.runJob(makeJob(), {}), /refused/);
  assert.equal(calls.download.length, 1);
});

test('a cache copy whose target already exists uses it and never copies over it', async () => {
  const from = path.join(OTHER, 'My Clip [abc] 1080p.mp4');
  const { service, calls } = setup({ history: [{ videoId: 'abc', height: 1080, path: from }], existing: new Set([from, FILE]) });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.copyFile.length, 0);
  assert.equal(calls.download.length, 0);
  assert.equal(r.path, FILE);
});

// ---- fix round 1: against the REAL library store

test('a re-download that hits the cache keeps the entry tags and project (real createLibrary)', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { createLibrary } = require('../plugin/core/library');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-svc-'));
  try {
    const library = createLibrary(dir, { exists: () => true });
    const first = library.add({ videoId: 'abc', url: 'https://youtu.be/abc', title: 'My Clip', height: 1080, path: FILE, project: 'Proj', tags: [] });
    library.setTags(first.id, ['rain', 'mood']);
    const enqueued = [];
    const service = createGrabberService({
      settings: { get: () => ({ categoryTags: { broll: ['broll'] } }) },
      library,
      analyzer: { enqueue: (e) => enqueued.push(e) },
      ytdlp: { download: async () => { throw new Error('must not download'); } },
      fs: { existsSync: (p) => p === FILE, mkdirSync() {}, copyFile: async () => { throw new Error('must not copy'); } },
      tools: {},
    });
    const r = await service.runJob(makeJob({ projectName: null }), {});
    assert.deepEqual(r, { path: FILE, entryId: first.id });
    const after = library.get(first.id);
    assert.deepEqual(after.tags, ['rain', 'mood']);
    assert.equal(after.project, 'Proj');
    assert.equal(library.list().length, 1);
    assert.deepEqual(enqueued[0].tags, ['rain', 'mood']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- final fix wave: Download again (minor 5)

test('Download again into the same path merges into the old entry: nothing removed', async () => {
  const old = { id: 'old', videoId: 'abc', height: 1080, path: FILE, tags: ['kept'], missing: true };
  const lib = [{ ...old }];
  const removed = [];
  const { service } = setup({
    addImpl: (e) => ({ ...lib.find((x) => x.path === e.path), missing: false }),
    library: { get: (id) => lib.find((x) => x.id === id) || null, remove: (id) => { removed.push(id); return true; }, setTags: () => { throw new Error('no'); } },
  });
  const r = await service.runJob(makeJob({ replacesEntryId: 'old' }), {});
  assert.equal(r.entryId, 'old');
  assert.deepEqual(removed, []);
});

test('Download again into another path copies the old tags onto the new entry and removes the missing one', async () => {
  const old = { id: 'old', videoId: 'abc', height: 1080, path: path.join(OTHER, 'gone.mp4'), tags: ['night', 'Broll'], missing: true };
  const removed = [];
  const tagSets = [];
  const { service } = setup({
    library: {
      get: (id) => (id === 'old' ? { ...old } : null),
      remove: (id) => { removed.push(id); return true; },
      setTags: (id, tags) => { tagSets.push([id, tags]); return { id, tags }; },
    },
  });
  const r = await service.runJob(makeJob({ replacesEntryId: 'old' }), {});
  assert.notEqual(r.entryId, 'old');
  assert.deepEqual(tagSets, [[r.entryId, ['night', 'Broll']]], 'old tags first, the default tag not duplicated (case-insensitive)');
  assert.deepEqual(removed, ['old']);
});

test('Download again never removes an old entry whose file is back on disk', async () => {
  const old = { id: 'old', videoId: 'abc', height: 1080, path: path.join(OTHER, 'back.mp4'), tags: ['x'], missing: false };
  const removed = [];
  const { service } = setup({
    library: { get: () => ({ ...old }), remove: (id) => { removed.push(id); return true; }, setTags: () => null },
  });
  await service.runJob(makeJob({ replacesEntryId: 'old' }), {});
  assert.deepEqual(removed, []);
});
