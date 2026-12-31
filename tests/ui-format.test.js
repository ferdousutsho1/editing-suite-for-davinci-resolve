'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../plugin/ui/apps/clip-grabber/format');

test('timecode at 24 fps', () => {
  assert.equal(F.timecode(86400, 24), '01:00:00:00');
  assert.equal(F.timecode(86400 + 100, 24), '01:00:04:04');
  assert.equal(F.timecode(86400 + 219, 24), '01:00:09:03');
  assert.equal(F.timecode(23, 24), '00:00:00:23');
});

test('timecode at 25 fps', () => {
  assert.equal(F.timecode(90000, 25), '01:00:00:00');
  assert.equal(F.timecode(25 * 3730 + 24, 25), '01:02:10:24');
});

test('timecode at 29.97 fps counts on a 30-frame base (non-drop)', () => {
  assert.equal(F.timecode(108000, 29.97), '01:00:00:00');
  assert.equal(F.timecode(108000 + 29, 29.97), '01:00:00:29');
  assert.equal(F.timecode(108000 + 30, 29.97), '01:00:01:00');
});

test('timecode at 30 fps', () => {
  assert.equal(F.timecode(30 * 3730, 30), '01:02:10:00');
  assert.equal(F.timecode(30 * 3735 + 15, 30), '01:02:15:15');
});

test('timecode with bad input', () => {
  assert.equal(F.timecode(100, null), '--:--:--:--');
  assert.equal(F.timecode(NaN, 24), '--:--:--:--');
  assert.equal(F.timecode(-5, 24), '00:00:00:00');
});

test('clock formats durations', () => {
  assert.equal(F.clock(596), '9:56');
  assert.equal(F.clock(45), '0:45');
  assert.equal(F.clock(3723), '1:02:03');
  assert.equal(F.clock(null), null);
  assert.equal(F.clock(-1), null);
});

test('speed formats bytes per second', () => {
  assert.equal(F.speed(512), '512 B/s');
  assert.equal(F.speed(1536), '1.5 KB/s');
  assert.equal(F.speed(8.4 * 1024 * 1024), '8.4 MB/s');
  assert.equal(F.speed(150 * 1024 * 1024), '150 MB/s');
  assert.equal(F.speed(2 * 1024 ** 3), '2.0 GB/s');
  assert.equal(F.speed(0), null);
  assert.equal(F.speed(null), null);
});

test('eta formats seconds left', () => {
  assert.equal(F.eta(12), '0:12 left');
  assert.equal(F.eta(3725), '1:02:05 left');
  assert.equal(F.eta(null), null);
});

test('ago', () => {
  assert.equal(F.ago(0, 30e3), 'just now');
  assert.equal(F.ago(0, 4 * 60e3), '4 min ago');
  assert.equal(F.ago(0, 2 * 3600e3), '2 h ago');
  assert.equal(F.ago(0, 3 * 86400e3), '3 d ago');
});

const tl = (over) => ({
  connected: true,
  projectName: 'Editing Suite',
  projectMediaLocation: null,
  timeline: {
    id: 'tl1', name: 'Timeline 1', fps: 24, startFrame: 86400,
    marks: { in: 100, out: 219, durationFrames: 120 },
    plannedTrack: { trackIndex: 2, needsNewTrack: false },
    ...over,
  },
});

test('status: marks', () => {
  assert.deepEqual(F.statusFor(tl()), {
    kind: 'marks',
    text: 'Timeline In/Out 01:00:04:04 → 01:00:09:03 · 5.0s',
  });
});

test('status: marks at 29.97 uses the real rate for seconds', () => {
  const s = F.statusFor(tl({ fps: 29.97, startFrame: 108000, marks: { in: 0, out: 149, durationFrames: 150 } }));
  assert.equal(s.text, 'Timeline In/Out 01:00:00:00 → 01:00:04:29 · 5.0s');
});

test('status: no fps, and no planned track (the player shows it now)', () => {
  assert.equal(F.statusFor(tl({ fps: null })).text, 'Timeline In/Out');
  assert.doesNotMatch(F.statusFor(tl({ plannedTrack: 3 })).text, /will place/);
});

test('trackLabel', () => {
  assert.equal(F.trackLabel({ trackIndex: 2 }), 'V2');
  assert.equal(F.trackLabel(3), 'V3');
  assert.equal(F.trackLabel(null), null);
});

test('status: no marks, no timeline, no project, disconnected', () => {
  assert.deepEqual(F.statusFor(tl({ marks: null })), { kind: 'no-marks', text: 'No In/Out marks — the player places at the playhead' });
  assert.equal(F.statusFor({ ...tl(), timeline: null }).kind, 'no-marks');
  assert.equal(F.statusFor({ connected: true, projectName: null, timeline: null }).kind, 'disconnected');
  assert.deepEqual(F.statusFor({ connected: false }), { kind: 'disconnected', text: 'Resolve not connected — downloads still work' });
  assert.equal(F.statusFor(null).kind, 'disconnected');
});

test('result chips: downloads only, no placement chips', () => {
  const done = { status: 'done', entryId: 'e1', result: { path: 'x', entryId: 'e1' } };
  assert.deepEqual(F.resultChip(done), { kind: 'neutral', text: 'Saved' });
  assert.deepEqual(F.resultChip({ status: 'error', message: 'boom' }), { kind: 'bad', text: 'boom', tooltip: 'boom' });
  // The v1 FILE_MISSING "Download again" chip is gone: the player offers it.
  assert.equal(F.resultChip({ status: 'error', code: 'FILE_MISSING', message: 'gone' }).kind, 'bad');
  assert.equal(F.resultChip({ status: 'downloading' }).kind, 'active');
  assert.equal(F.resultChip({ status: 'converting' }).text, 'Converting');
  assert.equal(F.resultChip({ status: 'queued' }).text, 'Queued');
  assert.equal(F.resultChip({ status: 'cancelled' }).text, 'Cancelled');
  for (const c of [F.resultChip(done), F.resultChip({ status: 'importing' })]) assert.equal(c.action, undefined);
});

test('progressStep never goes back within a phase and resets on a new phase', () => {
  let st = F.progressStep(null, 'downloading', 10);
  assert.deepEqual(st, { phase: 'downloading', pass: 1, max: 10 });
  st = F.progressStep(st, 'downloading', 60);
  assert.equal(st.max, 60);
  st = F.progressStep(st, 'downloading', 45); // a jitter of 15 points: held
  assert.deepEqual(st, { phase: 'downloading', pass: 1, max: 60 });
  st = F.progressStep(st, 'downloading', 30); // exactly 30 below: still the same pass
  assert.deepEqual(st, { phase: 'downloading', pass: 1, max: 60 });
  st = F.progressStep(st, 'downloading', null);
  assert.equal(st.max, 60);
  st = F.progressStep(st, 'downloading', 120);
  assert.equal(st.max, 100);
  st = F.progressStep(st, 'converting', 5);
  assert.deepEqual(st, { phase: 'converting', pass: 1, max: 5 });
  st = F.progressStep(st, 'converting', 0); // big drops outside downloading are held
  assert.deepEqual(st, { phase: 'converting', pass: 1, max: 5 });
});

test('progressStep: a drop of more than 30 points while downloading starts a new pass', () => {
  let st = F.progressStep(null, 'downloading', 0);
  st = F.progressStep(st, 'downloading', 100);
  st = F.progressStep(st, 'downloading', 2); // audio stream restarts
  assert.deepEqual(st, { phase: 'downloading', pass: 2, max: 2 });
  st = F.progressStep(st, 'downloading', 50);
  assert.deepEqual(st, { phase: 'downloading', pass: 2, max: 50 });
  st = F.progressStep(st, 'downloading', 10);
  assert.equal(st.pass, 3);
  // A drop from a null max is not a new pass.
  st = F.progressStep(F.progressStep(null, 'downloading', null), 'downloading', 3);
  assert.deepEqual(st, { phase: 'downloading', pass: 1, max: 3 });
});

test('downloadLabel and the downloading chip show the pass', () => {
  assert.equal(F.downloadLabel(1), 'Downloading');
  assert.equal(F.downloadLabel(2), 'Downloading 2/2');
  assert.equal(F.resultChip({ status: 'downloading' }).text, 'Downloading');
  assert.equal(F.resultChip({ status: 'downloading' }, 2).text, 'Downloading 2/2');
});

test('createProgressTracker keeps state per job and forgets', () => {
  const tr = F.createProgressTracker();
  tr.update('a', 'downloading', 90);
  assert.equal(tr.update('a', 'downloading', 5).pass, 2);
  assert.equal(tr.update('b', 'downloading', 5).pass, 1);
  tr.forget('a');
  assert.deepEqual(tr.update('a', 'downloading', 1), { phase: 'downloading', pass: 1, max: 1 });
});

test('status: a timed-out poll says Resolve is not responding', () => {
  assert.deepEqual(F.statusFor({ connected: false, timedOut: true }), {
    kind: 'disconnected', text: 'Resolve not responding — downloads still work',
  });
});

test('withTimeout resolves, passes rejections through, and times out', async () => {
  assert.equal(await F.withTimeout(Promise.resolve(7), 50), 7);
  await assert.rejects(F.withTimeout(Promise.reject(new Error('boom')), 50), /boom/);
  await assert.rejects(F.withTimeout(new Promise(() => {}), 10), { message: 'TIMEOUT' });
});

test('createInFlight ignores a second run while the first is pending', async () => {
  const g = F.createInFlight(0);
  let calls = 0;
  let finish;
  const fn = () => { calls++; return new Promise((r) => { finish = r; }); };
  const p1 = g.run('tile:v1:720', fn);
  assert.ok(p1);
  assert.equal(g.run('tile:v1:720', fn), null); // double click
  assert.equal(calls, 1);
  assert.ok(g.busy('tile:v1:720'));
  assert.ok(g.run('tile:v2:720', () => Promise.resolve())); // other keys are independent
  finish('ok');
  assert.equal(await p1, 'ok');
  await new Promise((r) => setImmediate(r));
  assert.ok(!g.busy('tile:v1:720'));
  assert.ok(g.run('tile:v1:720', fn)); // free again once settled
  assert.equal(calls, 2);
});

test('createInFlight holds the key for at least minMs and releases after a rejection', async () => {
  const g = F.createInFlight(40);
  const p = g.run('k', () => Promise.reject(new Error('nope')));
  await assert.rejects(p, /nope/);
  assert.ok(g.busy('k')); // fast failure, still inside the hold window
  assert.equal(g.run('k', () => Promise.resolve()), null);
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(!g.busy('k'));
  const thrown = F.createInFlight(0);
  await assert.rejects(thrown.run('t', () => { throw new Error('sync'); }), /sync/);
  await new Promise((r) => setImmediate(r));
  assert.ok(!thrown.busy('t'));
});

test('suggestsUpdate', () => {
  assert.ok(F.suggestsUpdate('ERROR: [youtube] x: Unable to extract nsig'));
  assert.ok(F.suggestsUpdate('YouTube refused this download (HTTP Error 403)'));
  assert.ok(!F.suggestsUpdate("That doesn't look like a video link."));
});

test('loads as a browser script and exposes globalThis.ClipGrabberFormat', () => {
  const src = fs.readFileSync(path.join(__dirname, '../plugin/ui/apps/clip-grabber/format.js'), 'utf8');
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  assert.equal(sandbox.ClipGrabberFormat.timecode(86400, 24), '01:00:00:00');
  assert.equal(Object.keys(sandbox).sort().join(','), 'ClipGrabberFormat,globalThis');
});

// ---- final fix wave

test('droppedText takes the first URL of text/uri-list, skipping comments', () => {
  assert.equal(F.droppedText('# comment\r\nhttps://youtu.be/abc\r\nhttps://x', 'ignored'), 'https://youtu.be/abc');
  assert.equal(F.droppedText('', '  https://youtu.be/abc \nmore'), 'https://youtu.be/abc');
  assert.equal(F.droppedText('#only a comment', ''), '');
  assert.equal(F.droppedText(undefined, undefined), '');
});

test('quality tag tooltips: HDR is the approved mockup sentence', () => {
  assert.equal(F.HDR_TIP, 'Only an HDR version exists at this quality; colours may look washed out on an SDR timeline');
  assert.match(F.CONVERTS_TIP, /VP9/);
});

// ---- v2 Task 10: quality list and search

test('formatBytes: decimal units, ~ for estimates, empty when unknown', () => {
  assert.equal(F.formatBytes(182_000_000, true), '~182 MB');
  assert.equal(F.formatBytes(1_400_000_000, false), '1.4 GB');
  assert.equal(F.formatBytes(1_210_000_000, true), '~1.21 GB');
  assert.equal(F.formatBytes(640_000_000, true), '~640 MB');
  assert.equal(F.formatBytes(96_000_000), '96 MB');
  assert.equal(F.formatBytes(5_400_000), '5.4 MB');
  assert.equal(F.formatBytes(800_000), '800 KB');
  assert.equal(F.formatBytes(12_345_000_000), '12.3 GB');
  assert.equal(F.formatBytes(null), '');
  assert.equal(F.formatBytes(undefined, true), '');
  assert.equal(F.formatBytes(NaN), '');
  assert.equal(F.formatBytes(-1), '');
});

test('qualityLine for the Task 1 fixture 1080 entry', () => {
  const { availableQualities } = require('../plugin/apps/clip-grabber/formats');
  const video = (id, vcodec, width, height, tbr) => ({ format_id: id, vcodec, acodec: 'none', width, height, tbr });
  const info = { formats: [
    { ...video('137', 'avc1.640028', 1920, 1080, 4000), fps: 60, filesize: 150_000_000 },
    video('399', 'av01.0.08M.08', 1920, 1080, 5000),
    { format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', abr: 129, tbr: 129, filesize: 30_000_000 },
  ] };
  const q = availableQualities(info).find((x) => x.height === 1080);
  assert.equal(F.qualityLine(q), '1080p60 · H.264 · 180 MB');
});

test('qualityLine: estimates get ~, unknown sizes and codecs are left out', () => {
  assert.equal(F.qualityLine({ label: '1080p60', codecLabel: 'H.264', sizeBytes: 182e6, sizeApprox: true }), '1080p60 · H.264 · ~182 MB');
  assert.equal(F.qualityLine({ label: '1440p60', codecLabel: 'VP9 → H.265', sizeBytes: null }), '1440p60 · VP9 → H.265');
  assert.equal(F.qualityLine({ label: '480p' }), '480p');
  assert.equal(F.qualityLine({ height: 720 }), '720p');
  assert.deepEqual(F.qualityParts({ label: '720p60', codecLabel: 'H.264', sizeBytes: 96e6 }), ['720p60', 'H.264', '96 MB']);
  assert.equal(F.qualityLine(null), '');
});

test('formatViews', () => {
  assert.equal(F.formatViews(1_234_567), '1.2M views');
  assert.equal(F.formatViews(312_000), '312K views');
  assert.equal(F.formatViews(88_400), '88K views');
  assert.equal(F.formatViews(1_500), '1.5K views');
  assert.equal(F.formatViews(1_000_000), '1M views');
  assert.equal(F.formatViews(19_400_000), '19M views');
  assert.equal(F.formatViews(2_100_000_000), '2.1B views');
  assert.equal(F.formatViews(999), '999 views');
  assert.equal(F.formatViews(1), '1 view');
  assert.equal(F.formatViews(0), '0 views');
  assert.equal(F.formatViews(999_999), '1M views');
  assert.equal(F.formatViews(null), '');
  assert.equal(F.formatViews(-3), '');
});

test('formatDuration', () => {
  assert.equal(F.formatDuration(3723), '1:02:03');
  assert.equal(F.formatDuration(596), '9:56');
  assert.equal(F.formatDuration(58), '0:58');
  assert.equal(F.formatDuration(null), '');
  assert.equal(F.formatDuration(-1), '');
});

test('filterByDuration: the four buckets with the main-side boundaries', () => {
  const r = [null, 0, 239, 240, 1200, 1201, 5000].map((duration, i) => ({ videoId: 'v' + i, duration }));
  const ids = (list) => list.map((x) => x.duration);
  assert.deepEqual(ids(F.filterByDuration(r, 'any')), [null, 0, 239, 240, 1200, 1201, 5000]);
  assert.deepEqual(ids(F.filterByDuration(r)), ids(r));
  assert.deepEqual(ids(F.filterByDuration(r, 'short')), [0, 239]);
  assert.deepEqual(ids(F.filterByDuration(r, 'medium')), [240, 1200]);
  assert.deepEqual(ids(F.filterByDuration(r, 'long')), [1201, 5000]);
  assert.deepEqual(F.filterByDuration(null, 'short'), []);
});

test('filterByDuration matches the main-process search.js filter', () => {
  const S = require('../plugin/apps/clip-grabber/search');
  const r = [null, 0, 120, 239, 240, 600, 1200, 1201, 7200].map((duration, i) => ({ videoId: 'v' + i, duration }));
  for (const b of ['any', 'short', 'medium', 'long']) assert.deepEqual(F.filterByDuration(r, b), S.filterByDuration(r, b), b);
});

test('mergeResults appends new videos and drops ones already shown', () => {
  const a = [{ videoId: 'a', title: 'A' }, { videoId: 'b', title: 'B' }];
  const b = [{ videoId: 'b', title: 'B again' }, { videoId: 'c', title: 'C' }, { videoId: 'c', title: 'C2' }, { title: 'no id' }];
  const m = F.mergeResults(a, b);
  assert.deepEqual(m.map((x) => x.videoId), ['a', 'b', 'c']);
  assert.equal(m[1].title, 'B'); // the first one shown stays
  assert.equal(a.length, 2); // inputs are not changed
  assert.deepEqual(F.mergeResults(null, a).map((x) => x.videoId), ['a', 'b']);
});

const QS = [2160, 1440, 1080, 720, 480].map((height) => ({ height, label: height + 'p' }));

test('preselectQuality: the stored height when available', () => {
  assert.equal(F.preselectQuality(QS, 1080), 1080);
  assert.equal(F.preselectQuality(QS, '720'), 720);
});

test('preselectQuality: else the nearest lower height', () => {
  const list = QS.filter((q) => q.height !== 1080 && q.height !== 720);
  assert.equal(F.preselectQuality(list, 1080), 480);
  assert.equal(F.preselectQuality(QS.filter((q) => q.height !== 1440), 1440), 1080);
});

test('preselectQuality: else (or for best / nothing stored) the highest', () => {
  assert.equal(F.preselectQuality([{ height: 1080 }, { height: 720 }], 480), 1080);
  assert.equal(F.preselectQuality(QS, 'best'), 2160);
  assert.equal(F.preselectQuality(QS, null), 2160);
  assert.equal(F.preselectQuality([{ height: 720 }, { height: 1440 }], 'best'), 1440); // order does not matter
  assert.equal(F.preselectQuality([], 1080), null);
  assert.equal(F.preselectQuality(null, 1080), null);
});

// ---- Library app and keys (Task 11)

test('parseTagInput splits on commas, trims, drops empties and case-insensitive duplicates', () => {
  assert.deepEqual(F.parseTagInput('drone, City ,drone'), ['drone', 'City']);
  assert.deepEqual(F.parseTagInput('  '), []);
  assert.deepEqual(F.parseTagInput(',a,,A, b ,'), ['a', 'b']);
  assert.deepEqual(F.parseTagInput('night drone'), ['night drone'], 'spaces stay inside a tag');
  assert.deepEqual(F.parseTagInput(null), []);
  assert.deepEqual(F.parseTagInput(42), []);
});

test('mergeTags appends new tags to the existing ones, skipping case-insensitive duplicates', () => {
  assert.deepEqual(F.mergeTags(['drone', 'City'], ['city', 'night']), ['drone', 'City', 'night']);
  assert.deepEqual(F.mergeTags(null, ['a']), ['a']);
});

test('tagsProblem explains the library tag rules (40 characters, 20 tags)', () => {
  assert.equal(F.tagsProblem(['ok', 'fine']), null);
  assert.equal(F.tagsProblem(['x'.repeat(40)]), null);
  assert.match(F.tagsProblem(['x'.repeat(41)]), /40 characters/);
  assert.match(F.tagsProblem(Array.from({ length: 21 }, (_, i) => 't' + i)), /20 tags/);
  assert.equal(F.tagsProblem(Array.from({ length: 20 }, (_, i) => 't' + i)), null);
});

test('isTextField: only text-like inputs, textarea, select and contenteditable', () => {
  const input = (type) => ({ tagName: 'INPUT', type });
  for (const t of ['text', 'search', 'url', 'email', 'number', 'password', 'TEXT', undefined, '']) {
    assert.equal(F.isTextField(input(t)), true, String(t));
  }
  for (const t of ['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file']) {
    assert.equal(F.isTextField(input(t)), false, t);
  }
  assert.equal(F.isTextField({ tagName: 'TEXTAREA' }), true);
  assert.equal(F.isTextField({ tagName: 'select' }), true);
  assert.equal(F.isTextField({ tagName: 'BUTTON', type: 'button' }), false);
  assert.equal(F.isTextField({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(F.isTextField({ tagName: 'DIV', isContentEditable: false }), false);
  assert.equal(F.isTextField({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? '' : null) }), true);
  assert.equal(F.isTextField({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? 'false' : null) }), false);
  assert.equal(F.isTextField(null), false);
  assert.equal(F.isTextField({}), false);
});

const LIBE = [
  { id: 'a', project: 'Editing Suite', height: 1080, tags: ['drone', 'City'] },
  { id: 'b', project: 'Brand Film', height: 2160, tags: ['rain'] },
  { id: 'c', project: null, height: 720, tags: ['city', 'Night'] },
  { id: 'd', project: 'Editing Suite', height: 1080, tags: [] },
];

test('libraryOptions: projects, heights and tags from the full list', () => {
  const o = F.libraryOptions(LIBE);
  assert.deepEqual(o.projects, [
    { value: 'p:Brand Film', label: 'Brand Film' },
    { value: 'p:Editing Suite', label: 'Editing Suite' },
    { value: 'none', label: 'No project' },
  ]);
  assert.deepEqual(o.heights, [
    { value: '2160', label: '2160p' }, { value: '1080', label: '1080p' }, { value: '720', label: '720p' },
  ]);
  assert.deepEqual(o.tags, [
    { value: 'City', label: 'City' }, { value: 'drone', label: 'drone' },
    { value: 'Night', label: 'Night' }, { value: 'rain', label: 'rain' },
  ]);
  assert.deepEqual(F.libraryOptions(null), { projects: [], heights: [], keys: [], tags: [] });
  assert.deepEqual(F.libraryOptions([{ id: 'x', height: null, tags: null }]).heights, []);
});

test('libraryFilters turns the toolbar values into library:list filters', () => {
  assert.deepEqual(F.libraryFilters({ query: '  ', project: '', height: '', tag: '' }), {});
  assert.deepEqual(F.libraryFilters({ query: ' city ', project: 'p:Brand Film', height: '1080', tag: 'drone' }),
    { query: 'city', project: 'Brand Film', height: 1080, tag: 'drone' });
  assert.deepEqual(F.libraryFilters({ project: 'none' }), { project: null });
  assert.deepEqual(F.libraryFilters({ height: 'abc' }), {});
  assert.deepEqual(F.libraryFilters(null), {});
});

test('hasLibraryFilters is true when any toolbar filter is set', () => {
  assert.equal(F.hasLibraryFilters({}), false);
  assert.equal(F.hasLibraryFilters({ query: '  ' }), false);
  assert.equal(F.hasLibraryFilters({ tag: 'x' }), true);
});

test('librarySummary counts clips and named projects', () => {
  assert.equal(F.librarySummary(LIBE), '4 clips across 2 projects');
  assert.equal(F.librarySummary([LIBE[0]]), '1 clip across 1 project');
  assert.equal(F.librarySummary([LIBE[2]]), '1 clip');
  assert.equal(F.librarySummary([]), 'No clips yet');
});

test('libraryMeta: duration and project', () => {
  assert.equal(F.libraryMeta({ duration: 60, project: 'Editing Suite' }), '1:00 · Editing Suite');
  assert.equal(F.libraryMeta({ duration: null, project: null }), 'No project');
});

test('addedDate: day and month, with the year when it is not this year', () => {
  const now = new Date(2026, 10, 28, 12).getTime();
  assert.equal(F.addedDate(new Date(2026, 10, 12, 12).toISOString(), now), '12 Nov');
  assert.equal(F.addedDate(new Date(2025, 0, 3, 12).toISOString(), now), '3 Jan 2025');
  assert.equal(F.addedDate('nonsense', now), null);
  assert.equal(F.addedDate(null, now), null);
});

test('gridMove: arrows move by one or by a row, clamped; Home/End; other keys null', () => {
  assert.equal(F.gridMove(0, 'ArrowRight', 5, 2), 1);
  assert.equal(F.gridMove(4, 'ArrowRight', 5, 2), 4);
  assert.equal(F.gridMove(0, 'ArrowLeft', 5, 2), 0);
  assert.equal(F.gridMove(1, 'ArrowDown', 5, 2), 3);
  assert.equal(F.gridMove(3, 'ArrowDown', 5, 2), 4, 'the last row may be short');
  assert.equal(F.gridMove(3, 'ArrowUp', 5, 2), 1);
  assert.equal(F.gridMove(1, 'ArrowUp', 5, 2), 1);
  assert.equal(F.gridMove(2, 'Home', 5, 2), 0);
  assert.equal(F.gridMove(2, 'End', 5, 2), 4);
  assert.equal(F.gridMove(2, 'Enter', 5, 2), null);
  assert.equal(F.gridMove(0, 'ArrowDown', 0, 2), null);
  assert.equal(F.gridMove(0, 'ArrowDown', 3, 0), 1, 'cols below 1 count as 1');
});

test('the settings colour lists match what settings:update accepts', () => {
  const { CLIP_COLORS, MARKER_COLORS } = require('../plugin/apps/clip-grabber/ipc');
  assert.deepEqual(F.CLIP_COLORS, CLIP_COLORS);
  assert.deepEqual(F.MARKER_COLORS, MARKER_COLORS);
});

// ---- final fix wave: the Library duration filter (I5)

test('LENGTHS: the duration filter options shared by Search and the Library', () => {
  assert.deepEqual(F.LENGTHS, [['any', 'Any length'], ['short', 'Under 4 min'], ['medium', '4–20 min'], ['long', 'Over 20 min']]);
});

test('filterLibrary: the toolbar duration bucket on listed entries; unknown durations only under Any', () => {
  const list = [{ id: 'a', duration: 12 }, { id: 'b', duration: 600 }, { id: 'c', duration: 3600 }, { id: 'd', duration: null }, { id: 'e' }];
  const ids = (v) => F.filterLibrary(list, v).map((e) => e.id);
  assert.deepEqual(ids({ duration: '' }), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(ids({ duration: 'any' }), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(ids({}), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(ids({ duration: 'short' }), ['a']);
  assert.deepEqual(ids({ duration: 'medium' }), ['b']);
  assert.deepEqual(ids({ duration: 'long' }), ['c']);
  assert.deepEqual(F.filterLibrary(null, { duration: 'short' }), []);
});

test('hasLibraryFilters counts the duration filter, and libraryFilters leaves it out of library:list', () => {
  assert.equal(F.hasLibraryFilters({ duration: 'long' }), true);
  assert.equal(F.hasLibraryFilters({ duration: 'any' }), false);
  assert.equal(F.hasLibraryFilters({ duration: '' }), false);
  assert.deepEqual(F.libraryFilters({ duration: 'long' }), {});
});

// ---- Task 19: Library types and licences, suite settings, the old bin

const S = require('../plugin/ui/settings/settings-logic');
const LB = require('../plugin/ui/apps/clip-grabber/legacy-bin');

test('LIBRARY_TYPES: the 7 categories in the Global Constraints order, B-roll for Clip Grabber', () => {
  const { CATEGORY_IDS } = require('../plugin/core/categories');
  assert.deepEqual(F.LIBRARY_TYPES.map((t) => t[0]), CATEGORY_IDS.slice());
  assert.deepEqual(F.LIBRARY_TYPES, [
    ['broll', 'B-roll'], ['music', 'Music'], ['sfx', 'SFX'], ['video', 'Videos'], ['image', 'Images'], ['gif', 'GIFs'], ['sticker', 'Stickers'],
  ]);
});

test('LIBRARY_LICENCES: the badges library:list filters on, unknown shown as Unknown', () => {
  assert.deepEqual(F.LIBRARY_LICENCES, [['free', 'No credit needed'], ['credit', 'Credit required'], ['nc', 'Non-commercial'], ['unknown', 'Unknown']]);
});

test('libraryFilters passes the Type and Licence filters as kind and badge, known values only', () => {
  assert.deepEqual(F.libraryFilters({ type: 'music', licence: 'credit' }), { kind: 'music', badge: 'credit' });
  assert.deepEqual(F.libraryFilters({ type: 'unknown' }), {});
  assert.deepEqual(F.libraryFilters({ type: 'podcast', licence: 'cheap' }), {});
  assert.deepEqual(F.libraryFilters({ licence: 'unknown' }), { badge: 'unknown' });
  assert.equal(F.hasLibraryFilters({ type: 'gif' }), true);
  assert.equal(F.hasLibraryFilters({ licence: 'nc' }), true);
});

test('libraryBadge: an entry without a licence is unknown, others follow licence.js classify', () => {
  assert.deepEqual(F.libraryBadge({ licence: null }), { badge: 'unknown', short: 'Unknown', label: 'Licence unknown' });
  assert.deepEqual(F.libraryBadge({}), { badge: 'unknown', short: 'Unknown', label: 'Licence unknown' });
  const by = { code: 'cc-by', name: 'CC BY 4.0', creditRequired: true, commercialOk: true, derivativesOk: true };
  assert.deepEqual(F.libraryBadge({ licence: by }), { badge: 'credit', short: 'Credit', label: 'Credit required' });
  const cc0 = { code: 'cc0', name: 'CC0', creditRequired: false, commercialOk: true, derivativesOk: true };
  assert.deepEqual(F.libraryBadge({ licence: cc0 }), { badge: 'free', short: 'No credit', label: 'No credit needed' });
  assert.equal(F.libraryBadge({ licence: { code: 'unknown' } }).badge, 'nc', 'a recorded unclear licence is non-commercial');
});

test('libraryTypeLabel: the Type filter label of an entry kind', () => {
  assert.equal(F.libraryTypeLabel('broll'), 'B-roll');
  assert.equal(F.libraryTypeLabel('sticker'), 'Stickers');
  assert.equal(F.libraryTypeLabel(null), 'B-roll', 'entries from before the suite are Clip Grabber B-roll');
  assert.equal(F.libraryTypeLabel('nope'), '');
});

test('settings CATEGORIES: the per-category rows, Clip Grabber named as in bins and folders', () => {
  assert.deepEqual(S.CATEGORIES, [
    ['broll', 'Clip Grabber'], ['music', 'Music'], ['sfx', 'SFX'], ['video', 'Videos'], ['image', 'Images'], ['gif', 'GIFs'], ['sticker', 'Stickers'],
  ]);
});

const SRC = (o) => Object.assign({ id: 'x', name: 'X', categories: ['image'], keyFields: [], hasKey: {}, enabled: true, keyUrl: null, browseOnly: false }, o);

test('sourceGroups: keyed rows, no-key rows and browse-only names, registry order kept', () => {
  const list = [
    SRC({ id: 'pexels', name: 'Pexels', keyFields: ['apiKey'] }),
    SRC({ id: 'wikimedia', name: 'Wikimedia Commons' }),
    SRC({ id: 'lottiefiles', name: 'LottieFiles', browseOnly: true }),
    SRC({ id: 'giphy', name: 'GIPHY', keyFields: ['apiKey'] }),
    null,
  ];
  const g = S.sourceGroups(list);
  assert.deepEqual(g.keyed.map((s) => s.id), ['pexels', 'giphy']);
  assert.deepEqual(g.open.map((s) => s.id), ['wikimedia']);
  assert.deepEqual(g.browseOnly.map((s) => s.id), ['lottiefiles']);
  assert.deepEqual(S.sourceGroups(null), { keyed: [], open: [], browseOnly: [] });
});

test('keyStatus: saved, missing, optional and tested keys', () => {
  const pexels = SRC({ id: 'pexels', keyFields: ['apiKey'], requiredKeys: ['apiKey'] });
  assert.deepEqual(S.keyStatus(Object.assign({}, pexels, { hasKey: { apiKey: true } })), { text: 'Key saved', tone: 'ok' });
  assert.deepEqual(S.keyStatus(Object.assign({}, pexels, { hasKey: { apiKey: false } })), { text: 'Add a key', tone: 'warn' });
  const fs = SRC({ id: 'freesound', keyFields: ['clientId', 'clientSecret'], requiredKeys: ['clientSecret'] });
  assert.equal(S.keyStatus(Object.assign({}, fs, { hasKey: { clientId: false, clientSecret: true } })).text, 'Key saved');
  const ov = SRC({ id: 'openverse', keyFields: ['clientId', 'clientSecret'], requiredKeys: [] });
  assert.deepEqual(S.keyStatus(Object.assign({}, ov, { hasKey: {} })), { text: 'Works without a key', tone: 'ok' });
  assert.deepEqual(S.keyStatus(Object.assign({}, ov, { hasKey: { clientId: true, clientSecret: true } })), { text: 'Key saved', tone: 'ok' });
  // Without requiredKeys every key field counts.
  assert.equal(S.keyStatus(SRC({ keyFields: ['a', 'b'], hasKey: { a: true } })).text, 'Add a key');
  assert.deepEqual(S.keyStatus(pexels, { ok: true, message: 'Works.' }), { text: 'Key works', tone: 'ok' });
  assert.deepEqual(S.keyStatus(pexels, { ok: false, message: 'That key was refused' }), { text: 'That key was refused', tone: 'bad' });
  assert.deepEqual(S.keyStatus(SRC({})), { text: 'No key needed', tone: 'ok' });
});

test('keyFieldLabel and keyPlaceholder: never the key, only whether one is saved', () => {
  assert.equal(S.keyFieldLabel('apiKey'), 'API key');
  assert.equal(S.keyFieldLabel('clientId'), 'Client id');
  assert.equal(S.keyFieldLabel('clientSecret'), 'Client secret');
  assert.equal(S.keyFieldLabel('token'), 'token');
  const ov = SRC({ id: 'openverse', keyFields: ['clientId'], requiredKeys: [] });
  assert.equal(S.keyPlaceholder(ov, 'clientId'), 'Client id (optional — raises the rate limit)');
  assert.equal(S.keyPlaceholder(SRC({ keyFields: ['apiKey'], hasKey: { apiKey: true } }), 'apiKey'), '•••••••• (saved — type to replace)');
  assert.equal(S.keyPlaceholder(SRC({ keyFields: ['apiKey'], hasKey: { apiKey: false } }), 'apiKey'), 'API key');
  assert.equal(S.keyPlaceholder(SRC({ keyFields: ['clientId', 'clientSecret'], hasKey: { clientSecret: true } }), 'clientSecret'),
    'Client secret: •••••••• (saved — type to replace)');
});

test('categoryText: a source\'s categories as the tabs name them', () => {
  assert.equal(S.categoryText(['video', 'image']), 'Videos · Images');
  assert.equal(S.categoryText(['sfx', 'music', 'nope']), 'SFX · Music');
  assert.equal(S.categoryText(null), '');
});

test('parseSeconds: a number of seconds within the bounds, or null', () => {
  assert.equal(S.parseSeconds('5', 0.1, 3600), 5);
  assert.equal(S.parseSeconds(' 2.5 ', 0, 30), 2.5);
  assert.equal(S.parseSeconds('2,5', 0, 30), 2.5);
  assert.equal(S.parseSeconds('0', 0.1, 3600), null);
  assert.equal(S.parseSeconds('31', 0, 30), null);
  assert.equal(S.parseSeconds('', 0, 30), null);
  assert.equal(S.parseSeconds('abc', 0, 30), null);
  assert.equal(S.parseSeconds('1e2', 0, 3600), null, 'plain decimals only');
});

test('sharedTagsProblem: the shared tag list rules (40 characters, 200 tags)', () => {
  assert.equal(S.sharedTagsProblem(['ok']), null);
  assert.equal(S.sharedTagsProblem(['x'.repeat(41)]), 'Keep each tag to 40 characters or fewer.');
  assert.equal(S.sharedTagsProblem(Array.from({ length: 201 }, (_, i) => 't' + i)), 'Up to 200 tags.');
});

test('withCategory: one category changed in the categoryTags / categoryColors object, the rest kept', () => {
  const tags = { broll: ['B-roll'], music: ['BGM'] };
  assert.deepEqual(S.withCategory(tags, 'music', ['BGM', 'Chill']), { broll: ['B-roll'], music: ['BGM', 'Chill'] });
  assert.deepEqual(tags.music, ['BGM'], 'the input is not changed');
  assert.deepEqual(S.withCategory(null, 'gif', 'Pink'), { gif: 'Pink' });
});

test('legacyPrompt: only when the old bin exists, has clips and this project was not asked', () => {
  assert.equal(LB.legacyPrompt(null), null);
  assert.equal(LB.legacyPrompt({ name: 'YouTube B-Roll', exists: false, clipCount: 3, asked: false }), null);
  assert.equal(LB.legacyPrompt({ name: 'YouTube B-Roll', exists: true, clipCount: 0, asked: false }), null);
  assert.equal(LB.legacyPrompt({ name: 'YouTube B-Roll', exists: true, clipCount: 3, asked: true }), null);
  assert.deepEqual(LB.legacyPrompt({ name: 'YouTube B-Roll', exists: true, clipCount: 7, asked: false }), {
    name: 'YouTube B-Roll', count: 7,
    message: 'Move the 7 clips in “YouTube B-Roll” into Editing Suite › Clip Grabber?',
  });
  assert.equal(LB.legacyPrompt({ name: 'Old', exists: true, clipCount: 1, asked: false }).message,
    'Move the 1 clip in “Old” into Editing Suite › Clip Grabber?');
  assert.equal(LB.legacyPrompt({ exists: true, clipCount: 2, asked: false }).name, 'YouTube B-Roll');
});

test('legacyMoved: the toast after a move, from what Resolve moved', () => {
  assert.equal(LB.legacyMoved(7), 'Moved 7 clips into Editing Suite › Clip Grabber.');
  assert.equal(LB.legacyMoved(1), 'Moved 1 clip into Editing Suite › Clip Grabber.');
  assert.equal(LB.legacyMoved(0), 'Nothing to move: the bin is already empty.');
});

test('createLegacyChecker: a failing legacyState is asked at most twice per project, then one give-up', async () => {
  let calls = 0;
  const gaveUp = [];
  const states = [];
  const check = LB.createLegacyChecker({
    legacyState: async () => { calls++; throw new Error('Resolve busy'); },
    onState: (s, p) => states.push(p),
    onGiveUp: (p) => gaveUp.push(p),
  });
  for (let i = 0; i < 20; i++) await check('Proj'); // every 1.5 s context poll
  assert.equal(calls, 2);
  assert.deepEqual(gaveUp, ['Proj']);
  assert.deepEqual(states, []);
  assert.equal(LB.GAVE_UP, 'Couldn’t check the old YouTube B-Roll bin.');
});

test('createLegacyChecker: one answer per project; another project is checked on its own; a retry can succeed', async () => {
  const asked = [];
  let fail = true;
  const check = LB.createLegacyChecker({
    legacyState: async () => { asked.push(1); if (fail) { fail = false; throw new Error('x'); } return { exists: false }; },
    onState: (s, p) => asked.push(p),
    onGiveUp: () => assert.fail('no give-up after one failure'),
  });
  await check('A'); // fails
  await check('A'); // retried, answers
  await check('A'); // done
  await check(null);
  await check('B');
  assert.deepEqual(asked, [1, 1, 'A', 1, 'B']);
  // While a dialog is open nothing is asked.
  const busy = LB.createLegacyChecker({ legacyState: async () => assert.fail('asked'), onState() {}, onGiveUp() {}, isBusy: () => true });
  await busy('C');
});

const SONG = { id: 's', kind: 'music', duration: 100, music: { key: { name: 'A minor', camelot: '8A', percent: 48, alt: { name: 'C major', camelot: '8B', percent: 31 } }, bpm: 120 } };

test('musicLabel and musicDetail say the key and tempo, and how sure they are', () => {
  assert.equal(F.musicLabel(SONG), 'A minor 48% · 120 BPM');
  assert.equal(F.musicDetail(SONG), 'Key: A minor (Camelot 8A), 48% sure, could also be C major (31%) · about 120 BPM');
  const sure = { music: { key: { ...SONG.music.key, percent: 95, alt: { name: 'C major', percent: 2 } }, bpm: null } };
  assert.equal(F.musicLabel(sure), 'A minor 95%');
  assert.equal(F.musicDetail(sure), 'Key: A minor (Camelot 8A), 95% sure · no steady beat');
  assert.equal(F.musicDetail({ music: { key: null, bpm: null } }), 'No clear key · no steady beat');
  assert.equal(F.musicLabel({ music: null }), '');
  assert.equal(F.musicDetail(null), '');
});

test('the Library key filter lists the keys heard and keeps matching music', () => {
  const list = [SONG, { id: 'x', music: null }, { id: 'y' }];
  assert.deepEqual(F.libraryOptions(list).keys, [{ value: 'A minor', label: 'A minor (8A)' }]);
  assert.deepEqual(F.filterLibrary(list, { key: 'A minor' }), [SONG]);
  assert.equal(F.filterLibrary(list, { key: '' }).length, 3);
  assert.equal(F.hasLibraryFilters({ key: 'A minor' }), true);
});
