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
  // Resolve places by source frames and rounds, so placed timeline length is the contract.
  for (const durationTlFrames of [1, 2, 13, 24, 25, 26, 49, 120, 125, 1001]) {
    const r = sourceRange({ offsetSec: 0, durationTlFrames, tlFps: 25, clipFps: 24, clipFrames: 100000 });
    assert.ok(r.placedTlFrames <= durationTlFrames, `${durationTlFrames}: placed ${r.placedTlFrames}`);
    assert.ok(r.placedTlFrames >= durationTlFrames - Math.ceil(25 / 24), `${durationTlFrames}: placed ${r.placedTlFrames}`);
  }
  // One source frame (1.04 timeline frames) now fills a 1-frame range exactly.
  const one = sourceRange({ offsetSec: 0, durationTlFrames: 1, tlFps: 25, clipFps: 24, clipFrames: 100000 });
  assert.equal(one.srcFrames, 1);
  assert.equal(one.placedTlFrames, 1);
  // 120 tl frames at 25 = 4.8 s = 115.2 source frames: 115 places 120.
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 25, clipFps: 24, clipFrames: 100000 }).srcFrames, 115);
});

test('sourceRange: exact ratios are not lost to floating point; srcFrames fits the R22 definition', () => {
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 48, tlFps: 23.976, clipFps: 29.97, clipFrames: 3000 }).srcFrames, 60);
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 3000 }).srcFrames, 150);
  for (const d of [1, 7, 100, 1000, 12345]) {
    assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: d, tlFps: 29.97, clipFps: 29.97, clipFrames: 1e6 }).srcFrames, d);
    const tl = 23.976, clip = 59.94;
    const src = sourceRange({ offsetSec: 0, durationTlFrames: d, tlFps: tl, clipFps: clip, clipFrames: 1e6 }).srcFrames;
    assert.ok(Math.round((src * tl) / clip) <= d, `${d}: ${src} frames place past the mark`);
    assert.ok(Math.abs(src - (d * clip) / tl) <= 0.5 + 1e-6, `${d}: ${src} is not the nearest count`);
  }
  // tl 23.976 / clip 59.94 at d=1: 3 source frames place 1, 4 would place 2.
  const tl = 23.976, clip = 59.94;
  const src = sourceRange({ offsetSec: 0, durationTlFrames: 1, tlFps: tl, clipFps: clip, clipFrames: 1e6 }).srcFrames;
  assert.equal(src, 3);
  assert.ok(Math.round((src * tl) / clip) <= 1);
  assert.ok(Math.round(((src + 1) * tl) / clip) > 1);
});

// ---- R22: near-equal frame rates fill the mark exactly, still without overshoot

test('sourceRange: 23.976 clip on a 24 fps timeline fills a 120-frame mark exactly', () => {
  const r = sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 24, clipFps: 23.976, clipFrames: 100000 });
  assert.equal(r.srcFrames, 120);
  assert.equal(r.placedTlFrames, 120);
});

test('sourceRange: 29.97 clip on a 30 fps timeline fills a 300-frame mark exactly', () => {
  const r = sourceRange({ offsetSec: 0, durationTlFrames: 300, tlFps: 30, clipFps: 29.97, clipFrames: 100000 });
  assert.equal(r.placedTlFrames, 300);
});

test('sourceRange: sweep over common frame-rate pairings never overshoots and falls short by less than one source frame', () => {
  const rates = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
  for (const tlFps of rates) {
    for (const clipFps of rates) {
      for (const durationTlFrames of [1, 2, 13, 120, 1000]) {
        const label = `tl ${tlFps} / clip ${clipFps} / ${durationTlFrames} frames`;
        let r;
        try {
          r = sourceRange({ offsetSec: 0, durationTlFrames, tlFps, clipFps, clipFrames: 1e6 });
        } catch (e) {
          assert.equal(e.message, 'EMPTY_RANGE', `${label}: unexpected error ${e.message}`);
          continue;
        }
        assert.ok(r.placedTlFrames <= durationTlFrames, `${label}: placed ${r.placedTlFrames}`);
        assert.ok(r.placedTlFrames >= durationTlFrames - Math.ceil(tlFps / clipFps), `${label}: placed ${r.placedTlFrames}`);
      }
    }
  }
});
