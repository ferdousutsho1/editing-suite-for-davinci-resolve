'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createGrabberService } = require('../plugin/apps/clip-grabber/service');

const video = (id, vcodec, width, height, tbr) => ({ format_id: id, vcodec, acodec: 'none', width, height, tbr });
const audio = (id, acodec, abr) => ({ format_id: id, vcodec: 'none', acodec, width: null, height: null, abr, tbr: abr });
const info = {
  formats: [
    video('137', 'avc1.640028', 1920, 1080, 4000),
    video('271', 'vp9', 2560, 1440, 8000),
    audio('140', 'mp4a.40.2', 129),
  ],
};

const REFUSED = 'YouTube refused this download. Try "Update yt-dlp" in Settings.';
const DEST = path.join('D:', 'proj', 'media');
const OTHER = path.join('D:', 'other');
const FILE = path.join(DEST, 'My Clip [abc] 1080p.mp4');

const MARKS = { in: 10, out: 20, durationFrames: 240 };
const SNAP = { projectName: 'Proj', timelineId: 't1', timelineName: 'Main', marks: MARKS };

function makeJob(extra) {
  return Object.assign({
    id: 'j1', url: 'https://youtu.be/abc', videoId: 'abc', title: 'My Clip', channel: 'Chan',
    thumbnail: 'th.jpg', quality: 1080, info, offsetSec: 2, destDir: DEST,
    importToResolve: true, snapshot: SNAP,
  }, extra);
}

function setup({ history = [], existing = new Set(), downloadImpl, importImpl, encoder, bringAudio = false, projectName = 'Proj', probeImpl } = {}) {
  const calls = { download: [], copyFile: [], mkdirSync: [], importFile: [], placeClip: [], addHistory: [], progress: [], getProjectName: 0, probe: [] };
  const settings = {
    get: () => ({ binName: 'YouTube B-Roll', bringAudio, history }),
    addHistory: (e) => { calls.addHistory.push(e); },
  };
  const bridge = {
    getProjectName: async () => { calls.getProjectName++; return typeof projectName === 'function' ? projectName() : projectName; },
    importFile: async (p, o) => {
      calls.importFile.push([p, o]);
      if (importImpl) return importImpl(p, o);
      return { item: p };
    },
    placeClip: async (item, snap, o) => { calls.placeClip.push([item, snap, o]); return { placed: true, track: 2 }; },
  };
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
  };
  const tools = { ytdlp: 'yt-dlp.exe', ffmpeg: 'ffmpeg.exe' };
  const service = createGrabberService({ settings, bridge, ytdlp, fs, tools, encoder });
  return { service, calls, tools };
}

test('no cache: downloads, imports, places, records history; returns {path, placed}', async () => {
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
  assert.deepEqual(calls.importFile, [[FILE, { binName: 'YouTube B-Roll', comment: 'https://youtu.be/abc' }]]);
  assert.equal(calls.placeClip.length, 1);
  assert.deepEqual(calls.placeClip[0][1], SNAP);
  assert.deepEqual(calls.placeClip[0][2], { bringAudio: false, offsetSec: 2 });
  assert.deepEqual(r, { path: FILE, placed: { placed: true, track: 2 } });
  assert.ok(calls.progress.some((p) => p.phase === 'importing'));
});

test('ytdlp progress is forwarded unchanged', async () => {
  const p1 = { phase: 'downloading', percent: 5, speedBps: 10, etaSec: 3 };
  const { service, calls } = setup({
    downloadImpl: async (args, tools, opts) => { opts.onProgress(p1); return args.destPath; },
  });
  await service.runJob(makeJob({ importToResolve: false }), { onProgress: (p) => calls.progress.push(p) });
  assert.deepEqual(calls.progress, [{ phase: 'downloading', height: 1080 }, p1]);
});

test('R19: the chosen height is reported once, before downloading', async () => {
  const { service, calls } = setup();
  await service.runJob(makeJob({ quality: 'best' }), { onProgress: (p) => calls.progress.push(p) });
  assert.deepEqual(calls.progress[0], { phase: 'downloading', height: 1440 });
  assert.equal(calls.progress.filter((p) => 'height' in p).length, 1);
});

test('R19: a cached job reports the cached height', async () => {
  const existing = new Set([FILE]);
  const history = [{ videoId: 'abc', height: 1080, path: FILE }];
  const { service, calls } = setup({ history, existing });
  await service.runJob(makeJob({ cached: { path: FILE, height: 1080 }, info: undefined }), { onProgress: (p) => calls.progress.push(p) });
  assert.deepEqual(calls.progress[0], { phase: 'downloading', height: 1080 });
});

test('bringAudio from settings is passed to placeClip', async () => {
  const { service, calls } = setup({ bringAudio: true });
  await service.runJob(makeJob(), {});
  assert.equal(calls.placeClip[0][2].bringAudio, true);
});

test('cache use hit: ytdlp.download is never called, existing file is imported', async () => {
  const hist = [{ videoId: 'abc', height: 1080, path: FILE }];
  const { service, calls } = setup({ history: hist, existing: new Set([FILE]) });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 0);
  assert.equal(calls.copyFile.length, 0);
  assert.equal(r.path, FILE);
  assert.equal(calls.importFile[0][0], FILE);
});

test('cache copy hit: fs.copyFile(from, to) after creating destDir, no download', async () => {
  const from = path.join(OTHER, 'My Clip [abc] 1080p.mp4');
  const hist = [{ videoId: 'abc', height: 1080, path: from }];
  const { service, calls } = setup({ history: hist, existing: new Set([from]) });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 0);
  assert.deepEqual(calls.copyFile, [[from, FILE]]);
  assert.deepEqual(calls.mkdirSync[0], [DEST, { recursive: true }]);
  assert.equal(r.path, FILE);
  assert.equal(calls.importFile[0][0], FILE);
});

test('importToResolve false: bridge never called, placed is null, history still added', async () => {
  const { service, calls } = setup();
  const r = await service.runJob(makeJob({ importToResolve: false }), {});
  assert.equal(calls.importFile.length, 0);
  assert.equal(calls.placeClip.length, 0);
  assert.equal(r.placed, null);
  assert.equal(r.path, FILE);
  assert.equal(calls.addHistory.length, 1);
});

test('snapshot with marks null: imports but does not place; NO_MARKS', async () => {
  const { service, calls } = setup();
  const r = await service.runJob(makeJob({ snapshot: Object.assign({}, SNAP, { marks: null }) }), {});
  assert.equal(calls.importFile.length, 1);
  assert.equal(calls.placeClip.length, 0);
  assert.deepEqual(r.placed, { placed: false, reason: 'NO_MARKS' });
});

test('snapshot null: imports but does not place; NO_MARKS', async () => {
  const { service, calls } = setup();
  const r = await service.runJob(makeJob({ snapshot: null }), {});
  assert.equal(calls.importFile.length, 1);
  assert.equal(calls.placeClip.length, 0);
  assert.deepEqual(r.placed, { placed: false, reason: 'NO_MARKS' });
});

test('addHistory is called once with the full entry', async () => {
  const { service, calls } = setup();
  await service.runJob(makeJob(), {});
  assert.equal(calls.addHistory.length, 1);
  const h = calls.addHistory[0];
  assert.equal(h.videoId, 'abc');
  assert.equal(h.url, 'https://youtu.be/abc');
  assert.equal(h.title, 'My Clip');
  assert.equal(h.channel, 'Chan');
  assert.equal(h.thumbnail, 'th.jpg');
  assert.equal(h.height, 1080);
  assert.equal(h.path, FILE);
  assert.equal(h.project, 'Proj');
  assert.ok(!Number.isNaN(Date.parse(h.at)));
});

test('history project is null without a snapshot', async () => {
  const { service, calls } = setup();
  await service.runJob(makeJob({ snapshot: null, importToResolve: false }), {});
  assert.equal(calls.addHistory[0].project, null);
});

test('history is recorded before import, so a failed import still leaves it', async () => {
  const { service, calls } = setup({
    importImpl: async () => { throw new Error('Resolve not reachable'); },
  });
  await assert.rejects(() => service.runJob(makeJob(), {}), /Resolve not reachable/);
  assert.equal(calls.addHistory.length, 1);
  assert.equal(calls.addHistory[0].path, FILE);
});

test('cached job (R2): skips pickFormats and uses the file via findCached with cached.height', async () => {
  const hist = [{ videoId: 'abc', height: 720, path: path.join(DEST, 'old [abc] 720p.mp4') }];
  const existing = new Set([hist[0].path]);
  // info is null: pickFormats would throw if it were called.
  const { service, calls } = setup({ history: hist, existing });
  const r = await service.runJob(makeJob({ info: null, quality: 'best', cached: { path: hist[0].path, height: 720 } }), {});
  assert.equal(calls.download.length, 0);
  assert.equal(r.path, hist[0].path);
  assert.equal(calls.addHistory[0].height, 720);
});

test('cached job (R2): copies when the file lives in another folder', async () => {
  const from = path.join(OTHER, 'old [abc] 720p.mp4');
  const { service, calls } = setup({ history: [{ videoId: 'abc', height: 720, path: from }], existing: new Set([from]) });
  const r = await service.runJob(makeJob({ info: null, cached: { path: from, height: 720 } }), {});
  assert.deepEqual(calls.copyFile, [[from, path.join(DEST, 'old [abc] 720p.mp4')]]);
  assert.equal(r.path, path.join(DEST, 'old [abc] 720p.mp4'));
});

test('cached job (R2): file gone throws FILE_MISSING and nothing downloads or imports', async () => {
  const hist = [{ videoId: 'abc', height: 720, path: path.join(DEST, 'old [abc] 720p.mp4') }];
  const { service, calls } = setup({ history: hist, existing: new Set() });
  await assert.rejects(
    () => service.runJob(makeJob({ info: null, cached: { path: hist[0].path, height: 720 } }), {}),
    (e) => e.message === 'FILE_MISSING',
  );
  assert.equal(calls.download.length, 0);
  assert.equal(calls.importFile.length, 0);
  assert.equal(calls.addHistory.length, 0);
});

test('quality unavailable surfaces QUALITY_UNAVAILABLE', async () => {
  const { service } = setup();
  await assert.rejects(() => service.runJob(makeJob({ quality: 2160 }), {}), /QUALITY_UNAVAILABLE/);
});

test('R11: retries once when YouTube refused the download', async () => {
  const { service, calls } = setup({
    downloadImpl: async (args, t, o, n) => {
      if (n === 1) throw new Error(REFUSED);
      return args.destPath;
    },
  });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 2);
  assert.equal(r.path, FILE);
});

test('R11: retries only once', async () => {
  const { service, calls } = setup({
    downloadImpl: async () => { throw new Error(REFUSED); },
  });
  await assert.rejects(() => service.runJob(makeJob(), {}), /YouTube refused this download/);
  assert.equal(calls.download.length, 2);
  assert.equal(calls.addHistory.length, 0);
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
  await service.runJob(makeJob({ quality: 1440, importToResolve: false }), {});
  assert.equal(calls.download[0].args.transcode.video, true);
  assert.equal(calls.download[0].opts.encoder, 'hevc_nvenc');
});

test('encoder: async function is awaited when a transcode is needed', async () => {
  let asked = 0;
  const { service, calls } = setup({ encoder: async () => { asked++; return 'h264_nvenc'; } });
  await service.runJob(makeJob({ quality: 1440, importToResolve: false }), {});
  assert.equal(asked, 1);
  assert.equal(calls.download[0].opts.encoder, 'h264_nvenc');
});

test('encoder: function is not called when no transcode is needed', async () => {
  let asked = 0;
  const { service, calls } = setup({ encoder: async () => { asked++; return 'x'; } });
  await service.runJob(makeJob({ importToResolve: false }), {});
  assert.equal(asked, 0);
  assert.equal(calls.download[0].opts.encoder, undefined);
});

test('signal is forwarded to download', async () => {
  const ac = new AbortController();
  const { service, calls } = setup();
  await service.runJob(makeJob({ importToResolve: false }), { signal: ac.signal });
  assert.equal(calls.download[0].opts.signal, ac.signal);
});

test('an already-aborted signal throws CANCELLED before any work', async () => {
  const ac = new AbortController();
  ac.abort();
  const { service, calls } = setup();
  await assert.rejects(() => service.runJob(makeJob(), { signal: ac.signal }), /CANCELLED/);
  assert.equal(calls.download.length, 0);
});

test('abort during importFile: CANCELLED and placeClip is not called', async () => {
  const ac = new AbortController();
  const { service, calls } = setup({
    importImpl: async (p) => { ac.abort(); return { item: p }; },
  });
  await assert.rejects(() => service.runJob(makeJob(), { signal: ac.signal }), /CANCELLED/);
  assert.equal(calls.importFile.length, 1);
  assert.equal(calls.placeClip.length, 0);
});

test('abort during a refused download: no R11 retry, CANCELLED', async () => {
  const ac = new AbortController();
  const { service, calls } = setup({
    downloadImpl: async () => { ac.abort(); throw new Error(REFUSED); },
  });
  await assert.rejects(() => service.runJob(makeJob(), { signal: ac.signal }), /CANCELLED/);
  assert.equal(calls.download.length, 1);
});

// ---- project switched mid-download (final review #4)

test('PROJECT_CHANGED: another project is open, so nothing is imported; the file and history stay', async () => {
  const { service, calls } = setup({ projectName: 'Other' });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.download.length, 1);
  assert.equal(calls.importFile.length, 0);
  assert.equal(calls.placeClip.length, 0);
  assert.equal(calls.addHistory.length, 1);
  assert.deepEqual(r, { path: FILE, placed: { placed: false, reason: 'PROJECT_CHANGED', projectName: 'Proj' } });
});

test('PROJECT_CHANGED: no project open at import time also skips the import', async () => {
  const { service, calls } = setup({ projectName: null });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.importFile.length, 0);
  assert.equal(r.placed.reason, 'PROJECT_CHANGED');
});

test('PROJECT_CHANGED: the project is read after the download, just before the import', async () => {
  let open = 'Proj';
  const { service, calls } = setup({
    projectName: () => open,
    downloadImpl: async (args) => { open = 'Other'; return args.destPath; },
  });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.importFile.length, 0);
  assert.equal(r.placed.reason, 'PROJECT_CHANGED');
});

test('same project: imports and places as before', async () => {
  const { service, calls } = setup({ projectName: 'Proj' });
  const r = await service.runJob(makeJob(), {});
  assert.equal(calls.importFile.length, 1);
  assert.equal(r.placed.placed, true);
});

test('no snapshot (no timeline at click): the project is not compared and the file is imported', async () => {
  const { service, calls } = setup({ projectName: 'Other' });
  await service.runJob(makeJob({ snapshot: null }), {});
  assert.equal(calls.importFile.length, 1);
});

test('Download only: the project is never queried', async () => {
  const { service, calls } = setup({ projectName: 'Other' });
  await service.runJob(makeJob({ importToResolve: false }), {});
  assert.equal(calls.getProjectName, 0);
});
