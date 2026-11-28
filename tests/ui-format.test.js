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

test('requeueQuality keeps a standard height and maps anything else to best', () => {
  assert.equal(F.requeueQuality(1080), 1080);
  assert.equal(F.requeueQuality(2160), 2160);
  assert.equal(F.requeueQuality(1012), 'best');
  assert.equal(F.requeueQuality(null), 'best');
});

test('qualityTitle explains unavailable, converts and HDR options', () => {
  assert.equal(F.qualityTitle({ available: false }), 'Not available for this video');
  assert.equal(F.qualityTitle({ available: true }), null);
  assert.match(F.qualityTitle({ available: true, converts: true }), /VP9/);
  assert.match(F.qualityTitle({ available: true, hdr: true }), /Only an HDR version exists at this quality; colours may look washed out on an SDR timeline/);
  const both = F.qualityTitle({ available: true, converts: true, hdr: true });
  assert.match(both, /VP9/);
  assert.match(both, /HDR/);
});
