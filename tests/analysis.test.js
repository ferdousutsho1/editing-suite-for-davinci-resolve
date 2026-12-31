'use strict';

const { VERSION } = require('../plugin/core/music-key');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const analysis = require('../plugin/apps/clip-grabber/analysis');

const {
  SENSITIVITY, filmstripCount, buildFilmstripArgs, buildSceneArgs, parseSceneTimes,
  buildProxyArgs, cacheDirFor, createAnalyzer,
} = analysis;

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-test-'));
}

function makeEntry(root, extra = {}) {
  return Object.assign(
    { id: 'e1', videoId: 'abc', height: 1080, path: path.join(root, 'clip.mp4'), duration: 10 },
    extra,
  );
}

const SHOWINFO = [
  '[Parsed_showinfo_1 @ 0000] n:   0 pts:  30 pts_time:1.2      duration: 1',
  '[Parsed_showinfo_1 @ 0000] n:   1 pts:  45 pts_time:1.5      duration: 1',
  '[Parsed_showinfo_1 @ 0000] n:   2 pts: 120 pts_time:4.0      duration: 1',
  '[Parsed_showinfo_1 @ 0000] n:   3 pts: 120 pts_time:4.0      duration: 1',
  '[Parsed_showinfo_1 @ 0000] n:   4 pts: 292 pts_time:9.75     duration: 1',
].join('\n');

// A fake ffmpeg: writes the output file named by the last arg, or reports showinfo on stderr.
function fakeRun(calls, { failOn, codeFor } = {}) {
  return async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (failOn && failOn(args)) throw new Error('ffmpeg exploded');
    const code = codeFor ? codeFor(args) : 0;
    if (args.includes('-f') && args.includes('null')) return { code, stdout: '', stderr: SHOWINFO };
    const out = args[args.length - 1];
    if (out && out !== '-') fs.writeFileSync(out, 'x');
    return { code, stdout: '', stderr: '' };
  };
}

function waitReady(analyzer, id) {
  return new Promise((resolve) => {
    analyzer.on('ready', (entryId, st) => {
      if (entryId === id) resolve(st);
    });
  });
}

function make(run, settingsValue = { sceneDetection: { enabled: true, sensitivity: 'medium' } }) {
  return createAnalyzer({
    run,
    getFfmpeg: () => 'ffmpeg',
    settings: { get: () => settingsValue },
    lowPriority: false,
  });
}

test('SENSITIVITY thresholds', () => {
  assert.deepEqual(SENSITIVITY, { low: 0.45, medium: 0.35, high: 0.25 });
});

test('filmstripCount clamps round(d / 2) to 20..120', () => {
  assert.equal(filmstripCount(10), 20);
  assert.equal(filmstripCount(100), 50);
  assert.equal(filmstripCount(1000), 120);
  assert.equal(filmstripCount(0), 20);
});

test('buildFilmstripArgs carries the pinned flags', () => {
  const a = buildFilmstripArgs('in.mp4', 'out.jpg', { durationSec: 100, count: 50 });
  const vf = a[a.indexOf('-vf') + 1];
  assert.equal(vf, 'fps=0.5,scale=160:-2,tile=50x1');
  assert.ok(a.join(' ').includes('-frames:v 1 -q:v 4 -y'));
  assert.ok(a.includes('-nostats'));
  assert.equal(a[a.indexOf('-i') + 1], 'in.mp4');
  assert.equal(a[a.length - 1], 'out.jpg');
});

test('buildSceneArgs selects on the scene score and shows info', () => {
  const a = buildSceneArgs('in.mp4', 0.35);
  assert.equal(a[a.indexOf('-vf') + 1], "scale=320:-2,select='gt(scene,0.35)',showinfo");
  assert.ok(a.join(' ').endsWith('-an -f null -'));
  assert.ok(a.includes('-nostats'));
});

test('parseSceneTimes de-duplicates and enforces the minimum gap', () => {
  assert.deepEqual(parseSceneTimes(SHOWINFO), [1.2, 4.0, 9.75]);
  assert.deepEqual(parseSceneTimes(SHOWINFO, { minGapSec: 0 }), [1.2, 1.5, 4.0, 9.75]);
  assert.deepEqual(parseSceneTimes('no showinfo here'), []);
  assert.deepEqual(parseSceneTimes(''), []);
});

test('buildProxyArgs makes a 540p H.264 + AAC faststart file', () => {
  const a = buildProxyArgs('in.mp4', 'p.mp4');
  const s = a.join(' ');
  assert.ok(s.includes('-vf scale=-2:540 -c:v libx264 -preset veryfast -crf 23 -c:a aac -b:a 128k -movflags +faststart -y'));
  assert.equal(a[a.length - 1], 'p.mp4');
});

test('cacheDirFor sits beside the clip', () => {
  const e = { path: path.join('C:', 'v', 'clip.mp4'), videoId: 'abc', height: 720 };
  assert.equal(cacheDirFor(e), path.join('C:', 'v', '.editingsuite-cache', 'abc-720'));
});

test('analyzer: enqueueing the same entry twice runs filmstrip + scenes once', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(fakeRun(calls));
  const entry = makeEntry(root);
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(calls.length, 2);
  assert.equal(st.status, 'ready');
  const s = analyzer.status(entry);
  assert.equal(s.status, 'ready');
  assert.equal(s.frames, 20);
  assert.deepEqual(s.scenes, [1.2, 4.0, 9.75]);
  assert.equal(s.filmstrip, path.join(cacheDirFor(entry), 'filmstrip.jpg'));
  const json = JSON.parse(fs.readFileSync(path.join(cacheDirFor(entry), 'scenes.json'), 'utf8'));
  assert.deepEqual(json, { scenes: [1.2, 4.0, 9.75], frames: 20, durationSec: 10, video: null });
  assert.equal(calls[0].args[calls[0].args.indexOf('-i') + 1], entry.path);
});

test('analyzer: an existing cache is ready with no ffmpeg run', async () => {
  const root = tmpRoot();
  const entry = makeEntry(root);
  const dir = cacheDirFor(entry);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'filmstrip.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'scenes.json'), JSON.stringify({ scenes: [2.5], frames: 33, durationSec: 66 }));
  const calls = [];
  const analyzer = make(fakeRun(calls));
  const s = analyzer.status(entry);
  assert.equal(s.status, 'ready');
  assert.equal(s.frames, 33);
  assert.deepEqual(s.scenes, [2.5]);
  analyzer.enqueue(entry);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 0);
});

test('analyzer: a corrupt cache is not ready', () => {
  const root = tmpRoot();
  const entry = makeEntry(root);
  const dir = cacheDirFor(entry);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'filmstrip.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'scenes.json'), '{nope');
  assert.notEqual(make(fakeRun([])).status(entry).status, 'ready');
});

test('analyzer: a run failure sets failed and still emits ready', async () => {
  const root = tmpRoot();
  const analyzer = make(fakeRun([], { failOn: () => true }));
  const entry = makeEntry(root);
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(st.status, 'failed');
  assert.equal(analyzer.status(entry).status, 'failed');
});

test('analyzer: scene detection off leaves scenes empty and skips the scene pass', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(fakeRun(calls), { sceneDetection: { enabled: false, sensitivity: 'medium' } });
  const entry = makeEntry(root);
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(st.status, 'ready');
  assert.deepEqual(analyzer.status(entry).scenes, []);
  assert.equal(calls.length, 1);
});

test('analyzer: sensitivity setting picks the scene threshold', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(fakeRun(calls), { sceneDetection: { enabled: true, sensitivity: 'high' } });
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(makeEntry(root));
  await ready;
  const sceneCall = calls.find((c) => c.args.includes('null'));
  assert.ok(sceneCall.args.join(' ').includes('gt(scene,0.25)'));
});

test('analyzer: a missing duration is probed from ffmpeg -i stderr', async () => {
  const root = tmpRoot();
  const calls = [];
  const base = fakeRun(calls);
  const run = async (cmd, args, opts) => {
    if (args.length === 3 && args[1] === '-i') {
      calls.push({ cmd, args, opts });
      return { code: 1, stdout: '', stderr: '  Duration: 00:01:40.50, start: 0.000000, bitrate: 1000 kb/s' };
    }
    return base(cmd, args, opts);
  };
  const analyzer = make(run);
  const entry = makeEntry(root, { duration: null });
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  await ready;
  const s = analyzer.status(entry);
  assert.equal(s.status, 'ready');
  assert.equal(s.frames, 50);
});

test('analyzer: entries run one at a time', async () => {
  const root = tmpRoot();
  let active = 0;
  let maxActive = 0;
  const base = fakeRun([]);
  const run = async (cmd, args, opts) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 15));
    try {
      return await base(cmd, args, opts);
    } finally {
      active -= 1;
    }
  };
  const analyzer = make(run);
  const a = makeEntry(root, { id: 'a', videoId: 'va' });
  const b = makeEntry(root, { id: 'b', videoId: 'vb' });
  const done = Promise.all([waitReady(analyzer, 'a'), waitReady(analyzer, 'b')]);
  analyzer.enqueue(a);
  analyzer.enqueue(b);
  await done;
  assert.equal(maxActive, 1);
});

test('analyzer: lowPriority passes onSpawn and tolerates a dead pid', async () => {
  const root = tmpRoot();
  const seen = [];
  const run = async (cmd, args, opts) => {
    seen.push(typeof opts.onSpawn);
    // A pid that does not exist: setPriority throws, which must be swallowed.
    opts.onSpawn({ pid: 2147483646 });
    return fakeRun([])(cmd, args, opts);
  };
  const analyzer = createAnalyzer({
    run,
    getFfmpeg: () => 'ffmpeg',
    settings: { get: () => ({ sceneDetection: { enabled: true, sensitivity: 'medium' } }) },
  });
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(makeEntry(root));
  const st = await ready;
  assert.equal(st.status, 'ready');
  assert.ok(seen.length > 0 && seen.every((t) => t === 'function'));
});

test('analyzer: proxy builds once and reuses the file', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(fakeRun(calls));
  const entry = makeEntry(root);
  const p1 = await analyzer.proxy(entry);
  const p2 = await analyzer.proxy(entry);
  assert.equal(p1, path.join(cacheDirFor(entry), 'proxy.mp4'));
  assert.equal(p2, p1);
  assert.ok(fs.existsSync(p1));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args.join(' ').includes('scale=-2:540'));
});

test('analyzer: a proxy failure rejects', async () => {
  const root = tmpRoot();
  const analyzer = make(fakeRun([], { failOn: () => true }));
  await assert.rejects(analyzer.proxy(makeEntry(root)), /ffmpeg exploded/);
});

const isScene = (args) => args.includes('null');
const isFilmstrip = (args) => args.some((a) => /tile=/.test(a));
const isProxy = (args) => args.includes('libx264');

test('analyzer: a non-zero filmstrip exit fails, writes no scenes.json and leaves no files', async () => {
  const root = tmpRoot();
  const analyzer = make(fakeRun([], { codeFor: (a) => (isFilmstrip(a) ? 1 : 0) }));
  const entry = makeEntry(root);
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(st.status, 'failed');
  assert.match(st.error, /ANALYSIS_FAILED: filmstrip/);
  const dir = cacheDirFor(entry);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('analyzer: a non-zero scene-pass exit is failed, not ready with empty scenes', async () => {
  const root = tmpRoot();
  const analyzer = make(fakeRun([], { codeFor: (a) => (isScene(a) ? 1 : 0) }));
  const entry = makeEntry(root);
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(st.status, 'failed');
  assert.match(st.error, /ANALYSIS_FAILED: scenes/);
  assert.equal(fs.existsSync(path.join(cacheDirFor(entry), 'scenes.json')), false);
  assert.notEqual(analyzer.status(entry).status, 'ready');
});

test('analyzer: the filmstrip is written as a .part and renamed on success', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(fakeRun(calls));
  const entry = makeEntry(root);
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  await ready;
  assert.ok(calls[0].args[calls[0].args.length - 1].endsWith('filmstrip.part.jpg'));
  assert.deepEqual(fs.readdirSync(cacheDirFor(entry)).sort(), ['filmstrip.jpg', 'scenes.json']);
});

test('analyzer: a non-zero proxy exit rejects and leaves no proxy.mp4 or .part', async () => {
  const root = tmpRoot();
  const analyzer = make(fakeRun([], { codeFor: (a) => (isProxy(a) ? 1 : 0) }));
  const entry = makeEntry(root);
  await assert.rejects(analyzer.proxy(entry), /ANALYSIS_FAILED: proxy/);
  const dir = cacheDirFor(entry);
  assert.equal(fs.existsSync(path.join(dir, 'proxy.mp4')), false);
  assert.equal(fs.existsSync(path.join(dir, 'proxy.part.mp4')), false);
});

test('analyzer: a throwing ready listener does not strand the queue', async () => {
  const root = tmpRoot();
  const analyzer = make(fakeRun([]));
  const origError = console.error;
  console.error = () => {};
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const seen = [];
    analyzer.on('ready', (id) => {
      seen.push(id);
      throw new Error('listener boom');
    });
    analyzer.enqueue(makeEntry(root, { id: 'a', videoId: 'va' }));
    analyzer.enqueue(makeEntry(root, { id: 'b', videoId: 'vb' }));
    for (let i = 0; i < 100 && seen.length < 2; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(seen.sort(), ['a', 'b']);
    assert.equal(analyzer.status(makeEntry(root, { id: 'b', videoId: 'vb' })).status, 'ready');
    // The cached nextTick path is guarded too.
    analyzer.enqueue(makeEntry(root, { id: 'c', videoId: 'va' }));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(unhandled, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = origError;
  }
});

test('analyzer: a failed entry is retried by enqueue', async () => {
  const root = tmpRoot();
  let broken = true;
  const calls = [];
  const analyzer = make(fakeRun(calls, { codeFor: () => (broken ? 1 : 0) }));
  const entry = makeEntry(root);
  const first = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  assert.equal((await first).status, 'failed');
  broken = false;
  const second = new Promise((resolve) => analyzer.once('ready', (id, st) => resolve(st)));
  analyzer.enqueue(entry);
  assert.equal(analyzer.status(entry).status, 'queued');
  assert.equal((await second).status, 'ready');
  assert.equal(analyzer.status(entry).status, 'ready');
});

// ---- final fix wave: the real stream rate and frame count (I2)

const STREAM = (rate) => [
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':",
  '  Duration: 00:00:10.01, start: 0.000000, bitrate: 4500 kb/s',
  '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 4396 kb/s, ' + rate + ' (default)',
  '  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)',
].join('\n');

test('parseVideoStream: the fps of the first video stream, exact for NTSC rates', () => {
  const { parseVideoStream } = analysis;
  assert.equal(parseVideoStream(STREAM('29.97 fps, 29.97 tbr, 30k tbn')), 30000 / 1001);
  assert.equal(parseVideoStream(STREAM('23.98 fps, 23.98 tbr, 24k tbn')), 24000 / 1001);
  assert.equal(parseVideoStream(STREAM('59.94 fps, 59.94 tbr, 60k tbn')), 60000 / 1001);
  assert.equal(parseVideoStream(STREAM('25 fps, 25 tbr, 12800 tbn')), 25);
  assert.equal(parseVideoStream(STREAM('30 fps, 30 tbr, 15360 tbn')), 30);
  // No fps field: tbr.
  assert.equal(parseVideoStream(STREAM('24 tbr, 1k tbn')), 24);
  // Cover art is not the video.
  const art = '  Stream #0:0: Video: mjpeg (Baseline), yuvj420p, 600x600, 90k tbr, 90k tbn (attached pic)\n' + STREAM('50 fps, 50 tbr, 12800 tbn');
  assert.equal(parseVideoStream(art), 50);
  assert.equal(parseVideoStream('no streams here'), null);
  assert.equal(parseVideoStream(''), null);
});

test('analyzer: scenes.json and the status carry the stream fps and frames, read from the filmstrip run', async () => {
  const root = tmpRoot();
  const calls = [];
  const base = fakeRun(calls);
  const run = async (cmd, args, opts) => {
    const r = await base(cmd, args, opts);
    return isFilmstripArgs(args) ? { ...r, stderr: STREAM('29.97 fps, 29.97 tbr, 30k tbn') } : r;
  };
  const analyzer = make(run);
  const entry = makeEntry(root, { duration: 10 });
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  const st = await ready;
  // Duration 10.01 s (from ffmpeg, not the rounded 10 from yt-dlp) x 30000/1001 = 300.0 -> 300.
  assert.deepEqual(st.video, { fps: 30000 / 1001, frames: 300 });
  assert.equal(calls.length, 2, 'no extra ffmpeg run');
  const json = JSON.parse(fs.readFileSync(path.join(cacheDirFor(entry), 'scenes.json'), 'utf8'));
  assert.deepEqual(json.video, { fps: 30000 / 1001, frames: 300 });
  // A fresh analyzer reads it back from the cache.
  assert.deepEqual(make(fakeRun([])).status(entry).video, { fps: 30000 / 1001, frames: 300 });
});

test('analyzer: with no duration, the probe run gives the rate too', async () => {
  const root = tmpRoot();
  const base = fakeRun([]);
  const run = async (cmd, args, opts) => {
    if (args.length === 3 && args[1] === '-i') return { code: 1, stdout: '', stderr: STREAM('25 fps, 25 tbr, 12800 tbn') };
    return base(cmd, args, opts);
  };
  const analyzer = make(run);
  const entry = makeEntry(root, { duration: null });
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  const st = await ready;
  assert.deepEqual(st.video, { fps: 25, frames: 250 });
});

test('analyzer: an unreadable rate leaves video null; an old cache without it reads as null', async () => {
  const root = tmpRoot();
  const analyzer = make(fakeRun([]));
  const entry = makeEntry(root);
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(entry);
  assert.equal((await ready).video, null);
  const old = makeEntry(tmpRoot());
  const dir = cacheDirFor(old);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'filmstrip.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'scenes.json'), JSON.stringify({ scenes: [], frames: 20, durationSec: 10 }));
  assert.equal(make(fakeRun([])).status(old).video, null);
});

function isFilmstripArgs(args) { return args.some((a) => /tile=/.test(a)); }

// ---- final fix wave: lifecycle (I4) and a cheaper analysis (minor 8)

// A fake ffmpeg that takes `ms` and honours the AbortSignal the way proc.run does.
function slowRun(calls, ms = 40) {
  const base = fakeRun([]);
  return (cmd, args, opts = {}) => {
    calls.push({ args, signal: opts.signal });
    return new Promise((resolve, reject) => {
      if (opts.signal && opts.signal.aborted) { reject(new Error('CANCELLED')); return; }
      const t = setTimeout(() => resolve(base(cmd, args, opts)), ms);
      if (opts.signal) opts.signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('CANCELLED')); }, { once: true });
    });
  };
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('analyzer: every ffmpeg run gets an AbortSignal', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(slowRun(calls, 1));
  const ready = waitReady(analyzer, 'e1');
  analyzer.enqueue(makeEntry(root));
  await ready;
  assert.ok(calls.length > 0 && calls.every((c) => c.signal && typeof c.signal.aborted === 'boolean'));
});

test('analyzer.dispose aborts the run in progress, clears the queue and refuses later work', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(slowRun(calls, 200));
  const heard = [];
  analyzer.on('ready', (id) => heard.push(id));
  analyzer.enqueue(makeEntry(root, { id: 'a', videoId: 'va' }));
  analyzer.enqueue(makeEntry(root, { id: 'b', videoId: 'vb' }));
  const queuedProxy = analyzer.proxy(makeEntry(root, { id: 'c', videoId: 'vc' }));
  await tick();
  assert.equal(calls.length, 1, 'a is running');
  const t0 = Date.now();
  await analyzer.dispose();
  assert.ok(Date.now() - t0 < 150, 'did not wait for the run to finish');
  assert.equal(calls[0].signal.aborted, true);
  await assert.rejects(queuedProxy, /CANCELLED/);
  await tick(250);
  assert.equal(calls.length, 1, 'nothing else ran');
  assert.deepEqual(heard, [], 'an aborted run reports nothing');
  analyzer.enqueue(makeEntry(root, { id: 'd', videoId: 'vd' }));
  await tick(20);
  assert.equal(calls.length, 1, 'enqueue after dispose is a no-op');
  await assert.rejects(analyzer.proxy(makeEntry(root, { id: 'e', videoId: 've' })), /DISPOSED/);
});

test('analyzer: a proxy goes to the front of the queue, after the run in progress', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(slowRun(calls, 20));
  const b = makeEntry(root, { id: 'b', videoId: 'vb' });
  const doneB = waitReady(analyzer, 'b');
  analyzer.enqueue(makeEntry(root, { id: 'a', videoId: 'va' }));
  analyzer.enqueue(b);
  analyzer.enqueue(makeEntry(root, { id: 'x', videoId: 'vx' }));
  await tick();
  await analyzer.proxy(makeEntry(root, { id: 'c', videoId: 'vc' }));
  await doneB;
  const order = calls.map((c) => c.args.find((s) => /\.(part\.jpg|part\.mp4)$/.test(s)) || (c.args.includes('null') ? 'scenes' : '?'))
    .map((s) => path.basename(path.dirname(s)) + '/' + path.basename(s));
  const proxyAt = order.findIndex((s) => s.endsWith('proxy.part.mp4'));
  const bAt = order.findIndex((s) => s.startsWith('vb-'));
  assert.ok(proxyAt > 0 && proxyAt < bAt, order.join(', '));
});

test('analyzer.forget drops queued work for the entry and aborts its run in progress', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(slowRun(calls, 150));
  const heard = [];
  analyzer.on('ready', (id) => heard.push(id));
  const a = makeEntry(root, { id: 'a', videoId: 'va' });
  const b = makeEntry(root, { id: 'b', videoId: 'vb' });
  analyzer.enqueue(a);
  analyzer.enqueue(b);
  const bProxy = analyzer.proxy(b);
  await tick();
  await analyzer.forget('b'); // queued only
  await assert.rejects(bProxy, /CANCELLED/);
  assert.equal(analyzer.status(b).status, 'none');
  const t0 = Date.now();
  await analyzer.forget('a'); // running: resolves once the run has ended
  assert.ok(Date.now() - t0 < 120);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(analyzer.status(a).status, 'none');
  await tick(200);
  assert.equal(calls.length, 1, 'b never ran');
  assert.deepEqual(heard, []);
  // Forgetting is not disposing: new work still runs.
  const ready = waitReady(analyzer, 'a');
  analyzer.enqueue(a);
  assert.equal((await ready).status, 'ready');
});

test('scene and filmstrip passes are cheap: 2 decoder threads, the scene pass on a 320 px picture', () => {
  const scene = buildSceneArgs('in.mp4', 0.35);
  assert.equal(scene[scene.indexOf('-vf') + 1], "scale=320:-2,select='gt(scene,0.35)',showinfo");
  const strip = buildFilmstripArgs('in.mp4', 'out.jpg', { durationSec: 100, count: 50 });
  for (const a of [scene, strip]) {
    assert.equal(a[a.indexOf('-threads') + 1], '2');
    assert.ok(a.indexOf('-threads') < a.indexOf('-i'), 'decoder option, before the input');
  }
  assert.equal(buildProxyArgs('in.mp4', 'p.mp4').includes('-threads'), false, 'the proxy is waited for: full speed');
});

// ---- Open Shelf entries (Task 11)

test('cacheDirFor names an Open Shelf entry by its entryKey', () => {
  const e = { app: 'open-shelf', source: 'freesound', sourceId: '1', rendition: 'original', path: path.join('C:', 'sfx', 'Rain [freesound-1].wav') };
  assert.equal(cacheDirFor(e), path.join('C:', 'sfx', '.editingsuite-cache', 'freesound-1-original'));
});

test('cacheDirFor keeps a rendition id with path characters inside the cache root', () => {
  const e = { app: 'open-shelf', source: 'archive', sourceId: 'x', rendition: 'sub/../clip.mp4', path: path.join('C:', 'v', 'a.mp4') };
  const dir = cacheDirFor(e);
  assert.equal(path.dirname(dir), path.join('C:', 'v', '.editingsuite-cache'));
});

test('buildWaveformArgs draws one mono amber waveform, 1600x120', () => {
  const a = analysis.buildWaveformArgs('in.wav', 'w.png');
  const s = a.join(' ');
  assert.ok(s.includes('-filter_complex aformat=channel_layouts=mono,showwavespic=s=1600x120:colors=#f0a24a -frames:v 1'));
  assert.equal(a[a.indexOf('-i') + 1], 'in.wav');
  assert.equal(a[a.length - 1], 'w.png');
});

test('analyzer: a music or SFX entry gets waveform.png and no filmstrip or scenes', async () => {
  for (const kind of ['music', 'sfx']) {
    const root = tmpRoot();
    const calls = [];
    const analyzer = make(fakeRun(calls));
    const entry = {
      id: 'a-' + kind, app: 'open-shelf', kind, source: 'freesound', sourceId: '1', rendition: 'original',
      path: path.join(root, 'Rain [freesound-1].wav'), duration: 3,
    };
    const ready = waitReady(analyzer, entry.id);
    analyzer.enqueue(entry);
    const st = await ready;
    // Music is also decoded once, to hear its key and tempo.
    assert.equal(calls.length, kind === 'music' ? 2 : 1, kind);
    const a = calls[0].args;
    assert.equal(a[a.indexOf('-filter_complex') + 1], 'aformat=channel_layouts=mono,showwavespic=s=1600x120:colors=#f0a24a');
    assert.equal(a[a.indexOf('-i') + 1], entry.path);
    assert.equal(st.status, 'ready');
    assert.equal(st.filmstrip, null);
    assert.deepEqual(st.scenes, []);
    const dir = cacheDirFor(entry);
    assert.equal(st.waveform, path.join(dir, 'waveform.png'));
    assert.ok(fs.existsSync(path.join(dir, 'waveform.png')));
    assert.ok(!fs.existsSync(path.join(dir, 'filmstrip.jpg')));
    // Read back from disk by a fresh analyzer, with no ffmpeg run.
    const calls2 = [];
    const again = make(fakeRun(calls2));
    assert.equal(again.status(entry).status, 'ready');
    assert.equal(again.status(entry).waveform, path.join(dir, 'waveform.png'));
    assert.equal(calls2.length, 0);
  }
});

test('analyzer: an image entry is ready at once, with no ffmpeg run and no cache folder', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(fakeRun(calls));
  const entry = { id: 'img', app: 'open-shelf', kind: 'image', source: 'pexels', sourceId: '9', rendition: 'original', path: path.join(root, 'a.jpg') };
  const ready = waitReady(analyzer, 'img');
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(st.status, 'ready');
  assert.equal(st.filmstrip, null);
  assert.equal(calls.length, 0);
  assert.equal(fs.existsSync(path.join(root, '.editingsuite-cache')), false);
});

test('analyzer: a GIF or sticker entry still gets its filmstrip and scenes', async () => {
  const root = tmpRoot();
  const calls = [];
  const analyzer = make(fakeRun(calls));
  const entry = { id: 'st', app: 'open-shelf', kind: 'sticker', source: 'giphy', sourceId: 'g', rendition: 'gif', path: path.join(root, 'a.mov'), duration: 4 };
  const ready = waitReady(analyzer, 'st');
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(st.status, 'ready');
  assert.equal(calls.length, 2);
  assert.equal(st.filmstrip, path.join(cacheDirFor(entry), 'filmstrip.jpg'));
});

const MUSIC = { v: VERSION, key: { name: 'A minor', camelot: '8A', confidence: 'high', alt: { name: 'C major', camelot: '8B' } }, bpm: 120 };
function musicSetup(analyzeMusic, runOptions) {
  const root = tmpRoot();
  const calls = [];
  const analyzer = createAnalyzer({ run: fakeRun(calls, runOptions), getFfmpeg: () => 'ffmpeg', lowPriority: false, analyzeMusic });
  const entry = { id: 'm1', app: 'open-shelf', kind: 'music', source: 's', sourceId: '1', rendition: 'r', path: path.join(root, 'a.mp3'), duration: 3 };
  return { analyzer, calls, entry, dir: cacheDirFor(entry) };
}

test('analyzer: music gets its key and tempo, kept in music.json, and no samples are left behind', async () => {
  const { analyzer, entry, dir } = musicSetup(async (samples) => { assert.ok(samples instanceof Int16Array); return MUSIC; });
  const ready = waitReady(analyzer, entry.id);
  analyzer.enqueue(entry);
  assert.deepEqual((await ready).music, MUSIC);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['music.json', 'scenes.json', 'waveform.png']);
  assert.deepEqual(make(fakeRun([])).status(entry).music, MUSIC);
});

test('analyzer: music cached before key detection is analyzed without redrawing its waveform', async () => {
  const { analyzer, calls, entry, dir } = musicSetup(async () => MUSIC);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'waveform.png'), 'old');
  fs.writeFileSync(path.join(dir, 'scenes.json'), '{"scenes":[],"frames":0}');
  assert.equal(analyzer.status(entry).status, 'none');
  const ready = waitReady(analyzer, entry.id);
  analyzer.enqueue(entry);
  assert.deepEqual((await ready).music, MUSIC);
  assert.equal(calls.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'waveform.png'), 'utf8'), 'old');
});

test('analyzer: a music.json from an older detector is worked out again', async () => {
  const { analyzer, entry, dir } = musicSetup(async () => MUSIC);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, text] of [['waveform.png', 'x'], ['scenes.json', '{}'], ['music.json', '{"key":null,"bpm":90}']]) fs.writeFileSync(path.join(dir, f), text);
  const ready = waitReady(analyzer, entry.id);
  analyzer.enqueue(entry);
  assert.deepEqual((await ready).music, MUSIC);
});

test('analyzer: a failed key detection still gives the waveform, and is not cached', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { analyzer, entry, dir } = musicSetup(async () => { throw new Error('boom'); });
  const ready = waitReady(analyzer, entry.id);
  analyzer.enqueue(entry);
  const st = await ready;
  assert.equal(st.status, 'ready');
  assert.equal(st.music, null);
  assert.ok(!fs.existsSync(path.join(dir, 'music.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'music.part.pcm')));
});
