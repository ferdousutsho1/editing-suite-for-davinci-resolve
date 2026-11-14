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
    text: 'Timeline In/Out 01:00:04:04 → 01:00:09:03 · 5.0s · will place on V2',
  });
});

test('status: marks at 29.97 uses the real rate for seconds', () => {
  const s = F.statusFor(tl({ fps: 29.97, startFrame: 108000, marks: { in: 0, out: 149, durationFrames: 150 } }));
  assert.equal(s.text, 'Timeline In/Out 01:00:00:00 → 01:00:04:29 · 5.0s · will place on V2');
});

test('status: plannedTrack as a bare number, and no fps', () => {
  assert.match(F.statusFor(tl({ plannedTrack: 3 })).text, /will place on V3$/);
  assert.equal(F.statusFor(tl({ fps: null })).text, 'Timeline In/Out · will place on V2');
});

test('status: no marks, no timeline, no project, disconnected', () => {
  assert.deepEqual(F.statusFor(tl({ marks: null })), { kind: 'no-marks', text: 'No In/Out marks — will add to the Media Pool only' });
  assert.equal(F.statusFor({ ...tl(), timeline: null }).kind, 'no-marks');
  assert.equal(F.statusFor({ connected: true, projectName: null, timeline: null }).kind, 'disconnected');
  assert.deepEqual(F.statusFor({ connected: false }), { kind: 'disconnected', text: 'Resolve not connected — downloads still work' });
  assert.equal(F.statusFor(null).kind, 'disconnected');
});

test('result chips', () => {
  const done = (placed) => ({ status: 'done', result: { path: 'x', placed } });
  assert.deepEqual(F.resultChip(done({ placed: true, trackIndex: 2, shortBySec: 0 })), { kind: 'ok', text: 'Placed on V2' });
  assert.equal(F.resultChip(done({ placed: false, reason: 'NO_MARKS' })).text, 'In Media Pool');
  const changed = F.resultChip(done({ placed: false, reason: 'TIMELINE_CHANGED' }));
  assert.equal(changed.kind, 'action');
  assert.equal(changed.action, 'placeAgain');
  assert.equal(changed.text, 'Place on timeline');
  assert.equal(F.resultChip(done({ placed: false, reason: 'TIMELINE_CHANGED', timelineName: 'Edit 2' })).text, 'Place on Edit 2');
  assert.equal(F.resultChip(done({ placed: false, reason: 'OFFSET_PAST_END' })).text, 'Start is past the end');
  const other = F.resultChip(done({ placed: false, reason: 'APPEND_FAILED' }));
  assert.equal(other.text, 'In Media Pool');
  assert.match(other.tooltip, /did not accept/);
  assert.equal(F.resultChip(done(null)).text, 'Saved');
  assert.deepEqual(F.resultChip({ status: 'error', message: 'boom' }), { kind: 'bad', text: 'boom', tooltip: 'boom' });
  assert.equal(F.resultChip({ status: 'downloading' }).kind, 'active');
  assert.equal(F.resultChip({ status: 'queued' }).text, 'Queued');
});

test('progress clamp never goes back within a phase and resets on a new phase', () => {
  const c = F.createProgressClamp();
  assert.equal(c.value('a', 'downloading', 10), 10);
  assert.equal(c.value('a', 'downloading', 60), 60);
  assert.equal(c.value('a', 'downloading', 3), 60); // audio stream restarts at 0
  assert.equal(c.value('a', 'downloading', null), 60);
  assert.equal(c.value('a', 'downloading', 120), 100);
  assert.equal(c.value('a', 'converting', 5), 5);
  assert.equal(c.value('b', 'downloading', 1), 1); // per job
  c.forget('a');
  assert.equal(c.value('a', 'converting', 2), 2);
});

test('destinationFor mirrors core/paths.resolveDestination', () => {
  const { resolveDestination } = require('../plugin/core/paths');
  const join = path.win32.join;
  const cases = [
    { override: 'D:\\Footage', projectName: 'P', globalRoot: 'C:\\R', binName: 'B' },
    { projectMediaLocation: 'C:\\Media\\', projectName: 'P', globalRoot: 'C:\\R', binName: 'YouTube B-Roll' },
    { projectMediaLocation: 'C:/Media', projectName: 'P', globalRoot: 'C:\\R' },
    { projectName: 'My: Project?', globalRoot: 'C:\\Users\\me\\Documents\\Editing Suite\\Downloads', binName: 'B' },
    { projectName: null, globalRoot: 'C:\\R', binName: 'B' },
    { projectName: 'CON', globalRoot: 'C:\\R' },
  ];
  for (const c of cases) {
    const got = F.destinationFor(c);
    if (process.platform === 'win32') assert.equal(got, resolveDestination(c), JSON.stringify(c));
    else assert.equal(got, c.override || (c.projectMediaLocation ? join(c.projectMediaLocation, c.binName || 'YouTube B-Roll') : join(c.globalRoot, F.sanitizeFilename(c.projectName))));
  }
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
