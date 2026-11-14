'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MARK_OUT_INCLUSIVE, APPEND_END_INCLUSIVE, markRange, sourceRange, pickTrack } = require('../plugin/core/timeline-math');

test('markRange: duration follows the measured out-mark convention', () => {
  const r = markRange({ video: { in: 100, out: 219 } });
  assert.equal(r.in, 100);
  assert.equal(r.out, 219);
  assert.equal(r.durationFrames, 120 - (MARK_OUT_INCLUSIVE ? 0 : 1));
});

test('markRange: null without both in and out', () => {
  assert.equal(markRange({ video: { in: 100 } }), null);
  assert.equal(markRange({}), null);
  assert.equal(markRange({ video: { in: 200, out: 100 } }), null);
  assert.equal(markRange({ video: { in: NaN, out: 5 } }), null);
});

test('sourceRange: mixed fps 24 tl / 30 clip', () => {
  const r = sourceRange({ offsetSec: 2, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 3000 });
  assert.equal(r.startFrame, 60);
  assert.equal(r.srcFrames, 150);
  assert.equal(r.placedTlFrames, 120);
  assert.equal(r.shortBySec, 0);
  assert.equal(r.endFrame, 210); // literal, valid while APPEND_END_INCLUSIVE is false
  assert.equal(r.endFrame, r.startFrame + r.srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0));
});

test('sourceRange: 23.976 tl / 29.97 clip', () => {
  const r = sourceRange({ offsetSec: 0, durationTlFrames: 48, tlFps: 23.976, clipFps: 29.97, clipFrames: 3000 });
  assert.equal(r.srcFrames, 60);
});

test('sourceRange: clip runs out', () => {
  const r = sourceRange({ offsetSec: 8, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 300 });
  assert.equal(r.startFrame, 240);
  assert.equal(r.srcFrames, 60);
  assert.equal(r.placedTlFrames, 48);
  assert.equal(r.shortBySec, 3);
});

test('sourceRange: offset past end throws', () => {
  assert.throws(
    () => sourceRange({ offsetSec: 10, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 300 }),
    /OFFSET_PAST_END/
  );
});

test('sourceRange: bad fps throws BAD_FPS', () => {
  const base = { offsetSec: 0, durationTlFrames: 120, clipFrames: 300 };
  assert.throws(() => sourceRange({ ...base, tlFps: 0, clipFps: 30 }), /BAD_FPS/);
  assert.throws(() => sourceRange({ ...base, tlFps: 24, clipFps: NaN }), /BAD_FPS/);
  assert.throws(() => sourceRange({ ...base, tlFps: undefined, clipFps: 30 }), /BAD_FPS/);
});

test('sourceRange: endFrame follows the append convention', () => {
  const r = sourceRange({ offsetSec: 0, durationTlFrames: 60, tlFps: 30, clipFps: 30, clipFrames: 300 });
  assert.equal(r.endFrame, r.startFrame + r.srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0));
});

test('pickTrack: only V1 exists, so a new track 2 is needed', () => {
  assert.deepEqual(pickTrack([[{ start: 0, end: 1000 }]], 100, 200), { trackIndex: 2, needsNewTrack: true });
});

test('pickTrack: skips an overlapping track and takes the next empty one', () => {
  assert.deepEqual(
    pickTrack([[{ start: 0, end: 1000 }], [{ start: 50, end: 150 }], []], 100, 200),
    { trackIndex: 3, needsNewTrack: false }
  );
});

test('pickTrack: touching items do not overlap', () => {
  assert.deepEqual(
    pickTrack([[{ start: 0, end: 1000 }], [{ start: 0, end: 100 }]], 100, 200),
    { trackIndex: 2, needsNewTrack: false }
  );
});

test('pickTrack: V1 is never used even when empty', () => {
  assert.deepEqual(pickTrack([[]], 100, 200), { trackIndex: 2, needsNewTrack: true });
});

test('pickTrack: all existing tracks >= 2 busy adds a new track after them', () => {
  const busy = [{ start: 0, end: 1000 }];
  assert.deepEqual(pickTrack([busy, busy, busy], 100, 200), { trackIndex: 4, needsNewTrack: true });
});

test('pickTrack: item starting exactly at recEnd is not an overlap', () => {
  assert.deepEqual(
    pickTrack([[], [{ start: 200, end: 300 }]], 100, 200),
    { trackIndex: 2, needsNewTrack: false }
  );
});

test('sourceRange: zero-length placement throws EMPTY_RANGE', () => {
  // 1 source frame left, which rounds to 0 timeline frames
  assert.throws(
    () => sourceRange({ offsetSec: 4.99, durationTlFrames: 120, tlFps: 24, clipFps: 60, clipFrames: 300 }),
    /EMPTY_RANGE/
  );
  // 1 timeline frame at 60 fps against a 24 fps clip rounds to 0 source frames
  assert.throws(
    () => sourceRange({ offsetSec: 0, durationTlFrames: 1, tlFps: 60, clipFps: 24, clipFrames: 300 }),
    /EMPTY_RANGE/
  );
});

test('sourceRange: invalid non-fps inputs throw BAD_INPUT', () => {
  const ok = { offsetSec: 1, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 300 };
  assert.throws(() => sourceRange({ ...ok, offsetSec: -1 }), /BAD_INPUT/);
  assert.throws(() => sourceRange({ ...ok, offsetSec: NaN }), /BAD_INPUT/);
  assert.throws(() => sourceRange({ ...ok, clipFrames: undefined }), /BAD_INPUT/);
  assert.throws(() => sourceRange({ ...ok, durationTlFrames: -5 }), /BAD_INPUT/);
  assert.throws(() => sourceRange({ ...ok, durationTlFrames: 0 }), /BAD_INPUT/);
});

// ---- one-frame overshoot (final review minor #16)

test('sourceRange: 25 fps timeline / 24 fps source never places past the marked range', () => {
  for (const durationTlFrames of [2, 13, 24, 25, 26, 49, 120, 125, 1001]) {
    const r = sourceRange({ offsetSec: 0, durationTlFrames, tlFps: 25, clipFps: 24, clipFrames: 100000 });
    assert.ok(r.placedTlFrames <= durationTlFrames, `${durationTlFrames}: placed ${r.placedTlFrames}`);
    assert.ok((r.srcFrames * 25) / 24 <= durationTlFrames + 1e-9, `${durationTlFrames}: source covers ${(r.srcFrames * 25) / 24}`);
  }
  // A 1-frame range cannot hold one whole 24 fps frame (1.04 timeline frames): EMPTY_RANGE, not an overshoot.
  assert.throws(() => sourceRange({ offsetSec: 0, durationTlFrames: 1, tlFps: 25, clipFps: 24, clipFrames: 100000 }), /EMPTY_RANGE/);
  // 120 tl frames at 25 = 4.8 s = 115.2 source frames: 115, not 116 (116 would run 0.33 frames past Out).
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 25, clipFps: 24, clipFrames: 100000 }).srcFrames, 115);
});

test('sourceRange: exact ratios are not floored down by floating point', () => {
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 48, tlFps: 23.976, clipFps: 29.97, clipFrames: 3000 }).srcFrames, 60);
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 3000 }).srcFrames, 150);
  for (const d of [1, 7, 100, 1000, 12345]) {
    assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: d, tlFps: 29.97, clipFps: 29.97, clipFrames: 1e6 }).srcFrames, d);
    assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: d, tlFps: 23.976, clipFps: 59.94, clipFrames: 1e6 }).srcFrames, d * 2.5 | 0);
  }
});
