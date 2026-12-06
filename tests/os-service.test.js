'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { createShelfService } = require('../plugin/apps/open-shelf/service');
const { named } = require('../plugin/apps/open-shelf/licence');

const GiB = 1024 ** 3;
const TAGS = { music: ['BGM'], sfx: ['SFX'], video: ['Stock Video'], image: ['Stock Image'], gif: ['GIF'], sticker: ['Sticker'] };

const rendition = (id, url, ext, extra) => ({ id, label: id, url, ext, width: null, height: null, fps: null, sizeBytes: null, auth: null, ...extra });

const RESULTS = {
  'pexels:9': {
    source: 'pexels', sourceId: '9', category: 'video', title: 'Ocean', creator: 'Ann',
    creatorUrl: 'https://www.pexels.com/@ann', sourceUrl: 'https://www.pexels.com/video/ocean-9/',
    thumbnail: 'https://images.pexels.com/9.jpg', duration: 12, width: 1920, height: 1080,
    licence: { ...named('pexels'), creditLine: '' },
    renditions: [
      rendition('hd', 'https://videos.pexels.com/9-hd.mp4', 'mp4', { width: 1920, height: 1080, fps: 25 }),
      rendition('uhd', 'https://videos.pexels.com/9-uhd.mp4', 'mp4', { width: 3840, height: 2160, fps: 25 }),
    ],
  },
  'giphy:s1': {
    source: 'giphy', sourceId: 's1', category: 'sticker', title: 'Wave', creator: 'Gif Co',
    sourceUrl: 'https://giphy.com/stickers/s1', thumbnail: '', duration: null, width: 200, height: 200,
    licence: { ...named('giphy'), creditLine: 'Wave by Gif Co' },
    renditions: [rendition('gif', 'https://media.giphy.com/s1.gif', 'gif')],
  },
  'giphy:g1': {
    source: 'giphy', sourceId: 'g1', category: 'gif', title: 'Cat', creator: 'Gif Co',
    sourceUrl: 'https://giphy.com/gifs/g1', licence: { ...named('giphy'), creditLine: '' },
    renditions: [rendition('gif', 'https://media.giphy.com/g1.gif', 'gif')],
  },
  'freesound:1': {
    source: 'freesound', sourceId: '1', category: 'sfx', title: 'Rain', creator: 'bob',
    sourceUrl: 'https://freesound.org/s/1/', duration: 3, licence: { ...named('unknown'), creditLine: '' },
    renditions: [
      rendition('preview-hq', 'https://cdn.freesound.org/1.mp3', 'mp3'),
      rendition('original', 'https://freesound.org/apiv2/sounds/1/download/', 'wav', { auth: 'freesound' }),
    ],
  },
  'big:1': {
    source: 'big', sourceId: '1', category: 'video', title: 'Huge', licence: null,
    renditions: [rendition('a', 'https://cdn.example/huge.mp4', 'mp4'), rendition('b', 'https://cdn.example/b.mp4', 'mp4', { sizeBytes: 3 * GiB })],
  },
  'plain:1': {
    source: 'plain', sourceId: '1', category: 'video', title: 'Plain', licence: null,
    renditions: [rendition('a', 'http://cdn.example/a.mp4', 'mp4'), rendition('r', 'https://cdn.example/redirect.mp4', 'mp4')],
  },
  'evil:1': {
    source: 'evil', sourceId: '1', category: 'video', title: 'Evil', licence: null,
    renditions: [
      rendition('climb', 'https://cdn.example/a.mp4', '/../x'),
      rendition('ads', 'https://cdn.example/download', 'mp4:evil'),
    ],
  },
  'evil:../../x': {
    source: 'evil', sourceId: '../../x', category: 'video', title: 'Climb', licence: null,
    renditions: [rendition('a', 'https://cdn.example/a.mp4', 'mp4')],
  },
  'arch:long': {
    source: 'arch', sourceId: 'long', category: 'video', title: 'Reel', licence: null,
    renditions: [
      rendition(`${'A'.repeat(64)}.mp4`, 'https://cdn.example/a.mp4', 'mp4'),
      rendition(`${'A'.repeat(64)}_512kb.mp4`, 'https://cdn.example/a_512kb.mp4', 'mp4'),
    ],
  },
  'odd:1': {
    source: 'odd', sourceId: '1', category: 'video', title: 'Odd', licence: null,
    renditions: [rendition('a:b', 'https://cdn.example/ab1.mp4', 'mp4'), rendition('a?b', 'https://cdn.example/ab2.mp4', 'mp4')],
  },
  'jam:1': {
    source: 'jam', sourceId: '1', category: 'music', title: 'Song', licence: null,
    renditions: [rendition('ogg', 'https://cdn.example/song.ogg', 'ogg')],
  },
};

// https.get stand-in. `plan(url, n, res)` -> {status, headers} and writes the body to res.
function fakeHttp(plan = () => ({})) {
  const requests = [];
  const get = (url, opts, cb) => {
    requests.push({ url, headers: opts.headers });
    const req = new EventEmitter();
    req.destroy = () => { req.destroyed = true; };
    const res = new PassThrough();
    const step = plan(url, requests.length, res) || {};
    res.statusCode = step.status || 200;
    res.headers = step.headers || {};
    if (!step.status || step.status === 200) {
      if (step.body !== null) setImmediate(() => res.end(step.body === undefined ? 'DATA' : step.body));
    } else {
      setImmediate(() => res.end());
    }
    setImmediate(() => cb(res));
    return req;
  };
  return { get, requests };
}

const PROBES = {
  mp4: '  Duration: 00:00:12.00, start: 0.000000\n  Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080 [SAR 1:1 DAR 16:9], 25 fps, 25 tbr',
  mov: '  Duration: 00:00:02.00, start: 0.000000\n  Stream #0:0: Video: prores (4444) (ap4h / 0x68347061), yuva444p12le, 200x200, 10 fps, 10 tbr',
  wav: '  Duration: 00:00:03.50, bitrate: 1536 kb/s\n  Stream #0:0: Audio: pcm_s16le, 48000 Hz, stereo',
};

// A fake ffmpeg: conversions write their output, probes describe the file by extension,
// alpha checks report `alphaYmin`.
function fakeRun(calls, { alphaYmin = [255], convertCode = 0, onConvert } = {}) {
  return async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (args.includes('alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN')) {
      return { code: 0, stdout: '', stderr: alphaYmin.map((v) => `lavfi.signalstats.YMIN=${v}`).join('\n') };
    }
    const last = args[args.length - 1];
    if (args.length === 4 && args[2] === '-i') {
      return { code: 1, stdout: '', stderr: PROBES[path.extname(last).slice(1)] || '' };
    }
    if (onConvert) await onConvert(args, opts);
    if (convertCode === 0) fs.writeFileSync(last, 'CONVERTED');
    return { code: convertCode, stdout: '', stderr: '' };
  };
}

function fakeLibrary(existing = []) {
  const added = [];
  return {
    added,
    findBySource: (source, sourceId, rendition) => existing.filter((e) => e.source === source && e.sourceId === sourceId && e.rendition === rendition),
    add: (fields) => { added.push(fields); return { id: `entry-${added.length}`, ...fields }; },
  };
}

function setup({ http = fakeHttp(), runOpts, library = fakeLibrary(), token = 'tok', ffmpeg = 'ffmpeg.exe', createWindow, capturesDir } = {}) {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'os-service-'));
  const calls = [];
  const enqueued = [];
  const service = createShelfService({
    settings: { get: () => ({ categoryTags: TAGS }) },
    library,
    analyzer: { enqueue: (e) => enqueued.push(e) },
    http,
    aggregator: { result: (id) => RESULTS[id] || null },
    freesoundAuth: { accessToken: async () => token },
    tools: { ffmpeg },
    run: fakeRun(calls, runOpts),
    encoder: 'libx264',
    createWindow,
    capturesDir,
  });
  const run = (job, opts) => service.runJob({ id: 'job-1', destDir: dest, projectName: 'Proj', location: 'project', ...job }, opts);
  return { service, run, dest, calls, enqueued, library, http };
}

const tmpGone = (dest) => !fs.existsSync(path.join(dest, '.editingsuite-tmp', 'job-1'));

test('a Pexels rendition lands at <dest>\\Ocean [pexels-9-hd].mp4 as a Stock Video entry', async () => {
  const { run, dest, library, enqueued, http, calls } = setup();
  const progress = [];
  const r = await run({ resultId: 'pexels:9', renditionId: 'hd' }, { onProgress: (p) => progress.push(p) });
  const file = path.join(dest, 'Ocean [pexels-9-hd].mp4');
  assert.equal(r.path, file);
  assert.equal(r.entryId, 'entry-1');
  assert.equal(fs.readFileSync(file, 'utf8'), 'DATA');
  assert.equal(http.requests[0].url, 'https://videos.pexels.com/9-hd.mp4');
  assert.equal(http.requests[0].headers.Authorization, undefined);
  assert.ok(tmpGone(dest), 'the job temp folder is deleted');
  assert.equal(fs.existsSync(path.join(dest, '.editingsuite-tmp')), false);
  const e = library.added[0];
  assert.equal(e.kind, 'video');
  assert.deepEqual(e.tags, ['Stock Video']);
  assert.equal(e.app, 'open-shelf');
  assert.equal(e.source, 'pexels');
  assert.equal(e.sourceId, '9');
  assert.equal(e.rendition, 'hd');
  assert.equal(e.title, 'Ocean');
  assert.equal(e.creator, 'Ann');
  assert.equal(e.sourceUrl, 'https://www.pexels.com/video/ocean-9/');
  assert.equal(e.licence.code, 'pexels');
  assert.equal(e.location, 'project');
  assert.equal(e.project, 'Proj');
  assert.equal(e.hasAlpha, false);
  assert.equal(e.path, file);
  // Probed from the filed file.
  assert.equal(e.width, 1920);
  assert.equal(e.height, 1080);
  assert.equal(e.fps, 25);
  assert.equal(e.frames, 300);
  assert.equal(e.duration, 12);
  assert.equal(enqueued.length, 1);
  assert.equal(calls.length, 1, 'only the probe ran: an MP4 is kept as it is');
  assert.equal(progress[0].phase, 'downloading');
  assert.ok(progress.some((p) => p.percent === null || typeof p.percent === 'number'));
});

test('a GIPHY sticker is converted to ProRes 4444 .mov with hasAlpha, and the GIF is not kept', async () => {
  const { run, dest, library, calls } = setup();
  const progress = [];
  const r = await run({ resultId: 'giphy:s1', renditionId: 'gif' }, { onProgress: (p) => progress.push(p) });
  assert.equal(r.path, path.join(dest, 'Wave [giphy-s1-gif].mov'));
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'CONVERTED');
  const convert = calls.find((c) => c.args.includes('prores_ks'));
  assert.ok(convert.args.join(' ').includes('-profile:v 4444 -pix_fmt yuva444p10le'));
  assert.ok(!calls.some((c) => c.args.includes('alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN')), 'stickers are always alpha');
  assert.equal(library.added[0].hasAlpha, true);
  assert.equal(library.added[0].kind, 'sticker');
  assert.deepEqual(library.added[0].tags, ['Sticker']);
  assert.ok(progress.some((p) => p.phase === 'converting'));
  assert.deepEqual(fs.readdirSync(dest), ['Wave [giphy-s1-gif].mov']);
});

test('a GIF is measured for alpha: transparent -> .mov, opaque -> H.264 .mp4', async () => {
  const clear = setup({ runOpts: { alphaYmin: [255, 255, 0] } });
  const a = await clear.run({ resultId: 'giphy:g1', renditionId: 'gif' });
  assert.equal(path.basename(a.path), 'Cat [giphy-g1-gif].mov');
  assert.equal(clear.library.added[0].hasAlpha, true);

  const opaque = setup({ runOpts: { alphaYmin: [255, 255] } });
  const b = await opaque.run({ resultId: 'giphy:g1', renditionId: 'gif' });
  assert.equal(path.basename(b.path), 'Cat [giphy-g1-gif].mp4');
  assert.equal(opaque.library.added[0].hasAlpha, false);
  const h264 = opaque.calls.find((c) => c.args.includes('libx264'));
  assert.ok(h264.args.join(' ').includes('-pix_fmt yuv420p'));
});

test('Ogg music is converted to WAV and probed for its duration', async () => {
  const { run, library } = setup();
  const r = await run({ resultId: 'jam:1', renditionId: 'ogg' });
  assert.equal(path.basename(r.path), 'Song [jam-1-ogg].wav');
  assert.equal(library.added[0].duration, 3.5);
  assert.equal(library.added[0].kind, 'music');
  assert.deepEqual(library.added[0].tags, ['BGM']);
});

test('a file over 2 GiB fails with FILE_TOO_LARGE, and the temp folder is deleted', async () => {
  const http = fakeHttp(() => ({ headers: { 'content-length': String(3 * GiB) }, body: null }));
  const { run, dest, library } = setup({ http });
  await assert.rejects(run({ resultId: 'big:1', renditionId: 'a' }), { code: 'FILE_TOO_LARGE' });
  assert.ok(tmpGone(dest));
  assert.equal(library.added.length, 0);
  // A rendition that says it is too large is refused before any request.
  const second = setup();
  await assert.rejects(second.run({ resultId: 'big:1', renditionId: 'b' }), { code: 'FILE_TOO_LARGE' });
  assert.equal(second.http.requests.length, 0);
});

test('a Freesound original sends Authorization: Bearer <token>; without a login it fails with LOGIN_REQUIRED', async () => {
  const { run, http } = setup({ token: 'abc123' });
  await run({ resultId: 'freesound:1', renditionId: 'original' });
  assert.equal(http.requests[0].headers.Authorization, 'Bearer abc123');

  const out = setup({ token: null });
  await assert.rejects(out.run({ resultId: 'freesound:1', renditionId: 'original' }), { code: 'LOGIN_REQUIRED' });
  assert.equal(out.http.requests.length, 0);
  assert.ok(tmpGone(out.dest));
});

test('the bearer token never follows a redirect to another host', async () => {
  const http = fakeHttp((url) => (url.includes('/download/')
    ? { status: 302, headers: { location: 'https://cdn.freesound.org/file.wav' } }
    : {}));
  const { run } = setup({ http, token: 'abc123' });
  await run({ resultId: 'freesound:1', renditionId: 'original' });
  assert.equal(http.requests[0].headers.Authorization, 'Bearer abc123');
  assert.equal(http.requests[1].url, 'https://cdn.freesound.org/file.wav');
  assert.equal(http.requests[1].headers.Authorization, undefined);
});

test('only https: downloads: a plain http rendition and a redirect to http are refused', async () => {
  const { run, http } = setup({
    http: fakeHttp((url) => (url.includes('redirect') ? { status: 302, headers: { location: 'http://cdn.example/a.mp4' } } : {})),
  });
  await assert.rejects(run({ resultId: 'plain:1', renditionId: 'a' }), { code: 'FILE_URL_NOT_HTTPS' });
  assert.equal(http.requests.length, 0);
  await assert.rejects(run({ resultId: 'plain:1', renditionId: 'r' }), { code: 'FILE_URL_NOT_HTTPS' });
  assert.equal(http.requests.length, 1, 'the http: redirect is never requested');
});

test('an unknown result or rendition is refused; the renderer never names a URL', async () => {
  const { run, http } = setup();
  await assert.rejects(run({ resultId: 'nope:1', renditionId: 'hd' }), { code: 'RESULT_EXPIRED', message: 'That result has expired — search again.' });
  await assert.rejects(run({ resultId: 'pexels:9', renditionId: 'https://evil.example/x.mp4' }), { code: 'RENDITION_UNKNOWN' });
  assert.equal(http.requests.length, 0);
});

test('an earlier download in the same folder is reused; one in another folder is copied', async () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'os-service-other-'));
  const otherFile = path.join(other, 'Ocean [pexels-9-hd].mp4');
  fs.writeFileSync(otherFile, 'OLD');
  const old = {
    id: 'old', path: otherFile, source: 'pexels', sourceId: '9', rendition: 'hd', app: 'open-shelf', kind: 'video',
    title: 'Ocean', tags: ['Stock Video', 'beach'], licence: { code: 'pexels' }, fps: 25, frames: 300,
  };
  const copy = setup({ library: fakeLibrary([old]) });
  const r = await copy.run({ resultId: 'pexels:9', renditionId: 'hd' });
  assert.equal(r.path, path.join(copy.dest, 'Ocean [pexels-9-hd].mp4'));
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'OLD');
  assert.equal(copy.http.requests.length, 0);
  assert.deepEqual(copy.library.added[0].tags, ['Stock Video', 'beach']);
  assert.equal(copy.library.added[0].location, 'project');
  assert.equal(copy.library.added[0].project, 'Proj');

  const same = setup({ library: fakeLibrary([{ ...old, path: otherFile }]) });
  const s = await same.service.runJob({ id: 'job-2', resultId: 'pexels:9', renditionId: 'hd', destDir: other, location: 'project' });
  assert.deepEqual(s, { path: otherFile, entryId: 'old' });
  assert.equal(same.http.requests.length, 0);
  assert.equal(same.library.added.length, 0);
});

test('two renditions of one item with the same ext land as two files and two entries', async () => {
  const { run, dest, http, library } = setup();
  const a = await run({ resultId: 'pexels:9', renditionId: 'hd' });
  const b = await run({ resultId: 'pexels:9', renditionId: 'uhd' });
  assert.notEqual(a.path, b.path);
  assert.equal(path.basename(a.path), 'Ocean [pexels-9-hd].mp4');
  assert.equal(path.basename(b.path), 'Ocean [pexels-9-uhd].mp4');
  assert.deepEqual(fs.readdirSync(dest).sort(), ['Ocean [pexels-9-hd].mp4', 'Ocean [pexels-9-uhd].mp4']);
  assert.equal(http.requests.length, 2, 'the second rendition is downloaded, not taken for the first');
  assert.deepEqual(library.added.map((e) => [e.rendition, path.basename(e.path)]), [
    ['hd', 'Ocean [pexels-9-hd].mp4'], ['uhd', 'Ocean [pexels-9-uhd].mp4'],
  ]);
});

test('long or unsafe rendition ids never share a file name; safe ids are unchanged', async () => {
  const long = setup();
  const a = await long.run({ resultId: 'arch:long', renditionId: `${'A'.repeat(64)}.mp4` });
  const b = await long.run({ resultId: 'arch:long', renditionId: `${'A'.repeat(64)}_512kb.mp4` });
  assert.notEqual(a.path, b.path);
  assert.equal(fs.readdirSync(long.dest).length, 2);
  assert.equal(long.http.requests.length, 2);
  assert.equal(long.library.added.length, 2);
  for (const r of [a, b]) assert.match(path.basename(r.path), /^Reel \[arch-long-A{1,64}-[0-9a-f]{8}\]\.mp4$/);

  const odd = setup();
  const c = await odd.run({ resultId: 'odd:1', renditionId: 'a:b' });
  const d = await odd.run({ resultId: 'odd:1', renditionId: 'a?b' });
  assert.notEqual(c.path, d.path);
  assert.equal(fs.readdirSync(odd.dest).length, 2);

  const safe = setup();
  const e = await safe.run({ resultId: 'pexels:9', renditionId: 'hd' });
  assert.equal(path.basename(e.path), 'Ocean [pexels-9-hd].mp4', 'a SAFE_ID value is used as it is');
});

test('a file already at the final name counts as downloaded', async () => {
  const { run, dest, http, library } = setup();
  const file = path.join(dest, 'Ocean [pexels-9-hd].mp4');
  fs.writeFileSync(file, 'MINE');
  const r = await run({ resultId: 'pexels:9', renditionId: 'hd' });
  assert.equal(r.path, file);
  assert.equal(fs.readFileSync(file, 'utf8'), 'MINE');
  assert.equal(http.requests.length, 0);
  assert.equal(library.added.length, 1);
});

test('cancelling a conversion deletes the temp folder and files nothing', async () => {
  const ac = new AbortController();
  const { run, dest, library } = setup({
    runOpts: { onConvert: async (args, opts) => { ac.abort(); assert.equal(opts.signal, ac.signal); } },
  });
  await assert.rejects(run({ resultId: 'giphy:s1', renditionId: 'gif' }, { signal: ac.signal }), { message: 'CANCELLED' });
  assert.ok(tmpGone(dest));
  assert.deepEqual(fs.readdirSync(dest), []);
  assert.equal(library.added.length, 0);
});

test('a failed conversion deletes the temp folder too', async () => {
  const { run, dest } = setup({ runOpts: { convertCode: 1 } });
  await assert.rejects(run({ resultId: 'giphy:s1', renditionId: 'gif' }), { code: 'CONVERT_FAILED' });
  assert.ok(tmpGone(dest));
  assert.deepEqual(fs.readdirSync(dest), []);
});

test('a capture skips the download, is named by its content, and its file is not kept', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'os-capture-'));
  const file = path.join(tmp, 'c1.mp3');
  fs.writeFileSync(file, 'MP3DATA');
  const { run, dest, http, library } = setup({ capturesDir: tmp });
  const r = await run({
    capture: { file, suggested: { category: 'music', title: 'Page title', creator: 'Someone', licenceCode: 'pixabay', pageUrl: 'https://pixabay.com/music/x/', siteId: 'pixabay-music' } },
    category: 'music',
    meta: { title: 'Calm Piano', licenceCode: 'pixabay' },
  });
  assert.equal(http.requests.length, 0);
  assert.match(path.basename(r.path), /^Calm Piano \[pixabay-music-[0-9a-f]{12}-capture\]\.mp3$/);
  assert.equal(path.dirname(r.path), dest);
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'MP3DATA');
  assert.equal(fs.existsSync(file), false, 'the captured temp file is gone');
  const e = library.added[0];
  assert.equal(e.rendition, 'capture');
  assert.equal(e.creator, 'Someone');
  assert.equal(e.licence.code, 'pixabay');
  assert.equal(e.sourceUrl, 'https://pixabay.com/music/x/');
});

test('a capture named with a Creative Commons code keeps that licence (not unknown)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'os-capture-'));
  const file = path.join(tmp, 'c2.mp3');
  fs.writeFileSync(file, 'MP3DATA-2');
  const { run, library } = setup({ capturesDir: tmp });
  await run({ capture: { file, suggested: { siteId: 'link' } }, category: 'music', meta: { title: 'Song', creator: 'Ann', licenceCode: 'by' } });
  const e = library.added[0];
  assert.equal(e.licence.code, 'cc-by');
  assert.equal(e.licence.creditRequired, true);
  assert.match(e.licence.creditLine, /^"Song" by Ann \(link\) — CC BY 4\.0 /);
});

test('a capture that fails is kept for another try; one that is cancelled is deleted', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'os-capture-'));
  const file = path.join(tmp, 'c3.gif');
  fs.writeFileSync(file, 'GIF89a');
  const failing = setup({ capturesDir: tmp, runOpts: { convertCode: 1 } });
  const job = { capture: { file, suggested: { siteId: 'tenor' } }, category: 'sticker', meta: { title: 'Wave' } };
  await assert.rejects(failing.run(job), { code: 'CONVERT_FAILED' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'GIF89a', 'the capture is still there to retry');
  assert.ok(tmpGone(failing.dest));

  const ac = new AbortController();
  const cancelling = setup({ capturesDir: tmp, runOpts: { onConvert: async () => { ac.abort(); } } });
  await assert.rejects(cancelling.run(job, { signal: ac.signal }), { message: 'CANCELLED' });
  assert.equal(fs.existsSync(file), false, 'a cancelled capture is let go of');
});

test('a captured file outside the captures folder is never deleted', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'os-capture-'));
  const file = path.join(tmp, 'mine.mp3');
  fs.writeFileSync(file, 'MP3DATA');
  const { run } = setup({ capturesDir: path.join(tmp, 'captures') });
  await run({ capture: { file, suggested: { siteId: 'link' } }, category: 'sfx', meta: { title: 'Boom' } });
  assert.equal(fs.readFileSync(file, 'utf8'), 'MP3DATA');
});

test('a Lottie capture fails with LOTTIE_RENDERER_MISSING until the renderer is vendored', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'os-capture-'));
  const file = path.join(tmp, 'c2.json');
  fs.writeFileSync(file, JSON.stringify({ fr: 30, ip: 0, op: 3, w: 10, h: 10, layers: [] }));
  const service = createShelfService({
    settings: { get: () => ({ categoryTags: TAGS }) },
    library: fakeLibrary(),
    analyzer: { enqueue() {} },
    aggregator: { result: () => null },
    tools: { ffmpeg: 'ffmpeg.exe' },
    run: fakeRun([]),
    createWindow: () => { throw new Error('no window may open'); },
    lottieLibPath: path.join(tmp, 'missing', 'lottie_light.min.js'),
    capturesDir: tmp,
  });
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'os-service-'));
  await assert.rejects(
    service.runJob({ id: 'job-1', capture: { file, suggested: { siteId: 'lottiefiles' } }, category: 'sticker', destDir: dest }),
    { code: 'LOTTIE_RENDERER_MISSING', message: "The Lottie renderer isn't installed yet." },
  );
  assert.deepEqual(fs.readdirSync(dest), []);
  assert.equal(fs.existsSync(file), true, 'the failed capture is kept, not deleted');
});

test('remote ext and ids never steer a file out of destDir', async () => {
  const climb = setup();
  const a = await climb.run({ resultId: 'evil:1', renditionId: 'climb' });
  assert.equal(path.dirname(a.path), climb.dest);
  assert.equal(path.basename(a.path), 'Evil [evil-1-climb].mp4', 'the ext comes from the URL instead');

  const ads = setup();
  const b = await ads.run({ resultId: 'evil:1', renditionId: 'ads' });
  assert.equal(path.dirname(b.path), ads.dest);
  assert.equal(path.basename(b.path), 'Evil [evil-1-ads].bin', 'no NTFS alternate data stream');

  const id = setup();
  const c = await id.run({ resultId: 'evil:../../x', renditionId: 'a' });
  assert.equal(path.dirname(c.path), id.dest);
  assert.match(path.basename(c.path), /^Climb \[evil-[^\\/:]+\]\.mp4$/);
  assert.deepEqual(fs.readdirSync(id.dest), [path.basename(c.path)]);
  for (const s of [climb, ads, id]) assert.ok(tmpGone(s.dest));
});
