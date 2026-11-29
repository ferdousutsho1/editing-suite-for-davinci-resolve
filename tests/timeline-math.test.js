'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MARK_OUT_INCLUSIVE, APPEND_END_INCLUSIVE, markRange, sourceRange, pickTrack, timecodeToFrames, freeRange,
  placedLength, maxSrcFrames, exclusiveToInclusiveOut, loopPieces, stillPieces, secondsToTlFrames, pickTopTrack,
} = require('../plugin/core/timeline-math');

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
  // R22b: Resolve floors the placed length, so 151 source frames place floor(120.8) = 120.
  assert.equal(r.srcFrames, 151);
  assert.equal(r.placedTlFrames, 120);
  assert.equal(r.shortBySec, 0);
  assert.equal(r.endFrame, 211); // literal, valid while APPEND_END_INCLUSIVE is false
  assert.equal(r.endFrame, r.startFrame + r.srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0));
});

test('sourceRange: 23.976 tl / 29.97 clip', () => {
  const r = sourceRange({ offsetSec: 0, durationTlFrames: 48, tlFps: 23.976, clipFps: 29.97, clipFrames: 3000 });
  assert.equal(r.srcFrames, 61); // R22b: floor(61 x 0.8) = 48
  assert.equal(r.placedTlFrames, 48);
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
  // R22b: Resolve places at least 1 timeline frame (measured: 1 frame of 59.94 on 24 -> 1),
  // so 1 source frame left is no longer empty.
  const one = sourceRange({ offsetSec: 4.99, durationTlFrames: 120, tlFps: 24, clipFps: 60, clipFrames: 300 });
  assert.equal(one.srcFrames, 1);
  assert.equal(one.placedTlFrames, 1);
  // 1 timeline frame at 60 fps against a 24 fps clip: even 1 source frame places 2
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
  // R22b: 116 source frames place floor(120.83) = 120 (was 115 under rounding).
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 25, clipFps: 24, clipFrames: 100000 }).srcFrames, 116);
});

test('sourceRange: exact ratios are not lost to floating point; srcFrames is the largest that fits (R22b)', () => {
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 48, tlFps: 23.976, clipFps: 29.97, clipFrames: 3000 }).srcFrames, 61);
  assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 3000 }).srcFrames, 151);
  for (const d of [1, 7, 100, 1000, 12345]) {
    assert.equal(sourceRange({ offsetSec: 0, durationTlFrames: d, tlFps: 29.97, clipFps: 29.97, clipFrames: 1e6 }).srcFrames, d);
    const tl = 23.976, clip = 59.94;
    const src = sourceRange({ offsetSec: 0, durationTlFrames: d, tlFps: tl, clipFps: clip, clipFrames: 1e6 }).srcFrames;
    assert.equal(placedLength(src, clip, tl), d, `${d}: ${src} frames do not fill the mark`);
    assert.ok(placedLength(src + 1, clip, tl) > d, `${d}: ${src} is not the largest count`);
  }
  // tl 23.976 / clip 59.94 at d=1: 4 source frames place 1 (measured), 5 place 2 (measured).
  const src = sourceRange({ offsetSec: 0, durationTlFrames: 1, tlFps: 23.976, clipFps: 59.94, clipFrames: 1e6 }).srcFrames;
  assert.equal(src, 4);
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

// ---------------------------------------------------------------- R22b: measured placement length

// Measured in Resolve Studio 21.1 (Task 6 fix round 1): AppendToTimeline of n source frames
// (source start 0 and 7 gave identical lengths) -> TimelineItem.GetDuration(). 474 samples, all
// match max(1, floor(n x tlRate / clipRate)) with exact NTSC rates (N x 1000/1001).
const MEASURED_N = [1, 2, 3, 4, 5, 7, 10, 11, 13, 50, 100, 119, 120, 121, 200, 239];
const MEASURED = {
  29.97: {
    30: [1, 1, 2, 3, 4, 6, 9, 10, 12, 49, 99, 118, 119, 120, 199, 238],
    24: [1, 2, 3, 4, 6, 8, 12, 13, 16, 62, 124, 148, 149, 151, 249, 298],
    23.976: [1, 2, 3, 5, 6, 8, 12, 13, 16, 62, 125, 148, 150, 151, 250, 298],
    59.94: [1, 1, 1, 2, 2, 3, 5, 5, 6, 25, 50, 59, 60, 60, 100, 119],
    25: [1, 2, 3, 4, 5, 8, 11, 13, 15, 59, 119, 142, 143, 145, 239, 286],
  },
  23.976: {
    30: [1, 1, 2, 3, 3, 5, 7, 8, 10, 39, 79, 95, 95, 96, 159, 191],
    24: [1, 1, 2, 3, 4, 6, 9, 10, 12, 49, 99, 118, 119, 120, 199, 238],
    23.976: [1, 2, 3, 4, 5, 7, 10, 11, 13, 50, 100, 119, 120, 121, 200, 239],
    59.94: [1, 1, 1, 1, 2, 2, 4, 4, 5, 20, 40, 47, 48, 48, 80, 95],
    25: [1, 1, 2, 3, 4, 6, 9, 10, 12, 47, 95, 114, 115, 116, 191, 229],
  },
  24: {
    30: [1, 1, 2, 3, 4, 5, 8, 8, 10, 40, 80, 95, 96, 96, 160, 191],
    24: [1, 2, 3, 4, 5, 7, 10, 11, 13, 50, 100, 119, 120, 121, 200, 239],
    23.976: [1, 2, 3, 4, 5, 7, 10, 11, 13, 50, 100, 119, 120, 121, 200, 239],
    59.94: [1, 1, 1, 1, 2, 2, 4, 4, 5, 20, 40, 47, 48, 48, 80, 95],
    25: [1, 1, 2, 3, 4, 6, 9, 10, 12, 48, 96, 114, 115, 116, 192, 229],
  },
};

test('placedLength matches every length measured in Resolve 21.1', () => {
  for (const [tl, byClip] of Object.entries(MEASURED)) {
    for (const [clip, lengths] of Object.entries(byClip)) {
      MEASURED_N.forEach((n, i) => {
        assert.equal(placedLength(n, Number(clip), Number(tl)), lengths[i], `${n} frames of ${clip} on ${tl}`);
      });
    }
  }
});

test('placedLength: under 1 source frame places nothing', () => {
  assert.equal(placedLength(0, 30, 24), 0);
  assert.equal(placedLength(-3, 30, 24), 0);
});

test('R22b: a 120-frame slot is filled exactly at 30-on-29.97 and 24-on-23.976', () => {
  const a = sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 29.97, clipFps: 30, clipFrames: 100000 });
  assert.equal(a.placedTlFrames, 120);
  assert.equal(a.srcFrames, 121);
  const b = sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 23.976, clipFps: 24, clipFrames: 100000 });
  assert.equal(b.placedTlFrames, 120);
  assert.equal(b.srcFrames, 121);
});

test('R22b sweep: never past Out, and exactly the slot wherever some source length achieves it', () => {
  const tlRates = [29.97, 23.976, 24, 25, 30, 50, 59.94, 60];
  const clipRates = [30, 24, 23.976, 59.94, 25, 29.97, 50, 60];
  for (const tlFps of tlRates) {
    for (const clipFps of clipRates) {
      for (const d of [1, 2, 13, 120, 1000]) {
        const label = `tl ${tlFps} / clip ${clipFps} / ${d} frames`;
        // Is d reachable by any source length? placedLength is monotonic, so search near d x clip / tl.
        const guess = Math.floor((d * clipFps) / tlFps);
        let achievable = false;
        for (let src = Math.max(1, guess - 3); src <= guess + 3; src++) {
          if (placedLength(src, clipFps, tlFps) === d) achievable = true;
        }
        let r;
        try {
          r = sourceRange({ offsetSec: 0, durationTlFrames: d, tlFps, clipFps, clipFrames: 1e6 });
        } catch (e) {
          assert.equal(e.message, 'EMPTY_RANGE', `${label}: unexpected error ${e.message}`);
          assert.ok(!achievable, `${label}: achievable but EMPTY_RANGE`);
          continue;
        }
        assert.ok(r.placedTlFrames <= d, `${label}: placed ${r.placedTlFrames}`);
        assert.equal(r.placedTlFrames, placedLength(r.srcFrames, clipFps, tlFps), label);
        if (achievable) assert.equal(r.placedTlFrames, d, `${label}: achievable but placed ${r.placedTlFrames}`);
      }
    }
  }
});

test('exclusiveToInclusiveOut turns an exclusive end frame into an inclusive Media Pool Out', () => {
  assert.equal(exclusiveToInclusiveOut(210), 209);
  const r = freeRange({ startSec: 2, endSec: 7, tlFps: 24, clipFps: 30, clipFrames: 3000 });
  assert.equal(exclusiveToInclusiveOut(r.endFrame), 209);
});

// ---------------------------------------------------------------- timecodeToFrames

test('timecodeToFrames: non-drop counts nominal frames from 00:00:00:00', () => {
  assert.equal(timecodeToFrames('01:00:00:00', 24, false), 86400);
  assert.equal(timecodeToFrames('00:00:01:05', 25, false), 30);
  assert.equal(timecodeToFrames('00:00:00:00', 30, false), 0);
});

test('timecodeToFrames: drop-frame 29.97 drops 2 frame numbers a minute except every 10th', () => {
  assert.equal(timecodeToFrames('00:01:00;02', 29.97, true), 1800);
  assert.equal(timecodeToFrames('00:10:00;00', 29.97, true), 17982);
  assert.equal(timecodeToFrames('01:00:00;00', 29.97, true), 107892);
  // Measured in Resolve 21.1: a 29.97 DF timeline starting 01:00:00;00 has start frame 107892,
  // and the playhead at 01:00:10;00 / 01:01:00;02 sits on record frames 108192 / 109692.
  assert.equal(timecodeToFrames('01:00:10;00', 29.97, true), 108192);
  assert.equal(timecodeToFrames('01:01:00;02', 29.97, true), 109692);
});

test('timecodeToFrames: drop-frame 59.94 drops 4 frame numbers a minute', () => {
  assert.equal(timecodeToFrames('01:00:00;00', 59.94, true), 215784);
  assert.equal(timecodeToFrames('00:01:00;04', 59.94, true), 3600);
});

test('timecodeToFrames accepts ; or : before the frames field', () => {
  assert.equal(timecodeToFrames('00:10:00:00', 29.97, true), 17982);
  assert.equal(timecodeToFrames('01:00:00;00', 24, false), 86400);
});

test('timecodeToFrames: 29.97 without drop frame counts 30 frame numbers a second', () => {
  assert.equal(timecodeToFrames('00:01:00:00', 29.97, false), 1800);
});

test('timecodeToFrames: a ; separator at 30/60 nominal implies drop frame even when the flag is false', () => {
  assert.equal(timecodeToFrames('00:10:00;00', 29.97, false), 17982);
  assert.equal(timecodeToFrames('01:00:00;00', 59.94, false), 215784);
  assert.equal(timecodeToFrames('00:01:00;02', 30, false), 1800);
});

test('timecodeToFrames rejects drop-frame labels that do not exist', () => {
  assert.throws(() => timecodeToFrames('00:01:00;00', 29.97, true), /BAD_TIMECODE/);
  assert.throws(() => timecodeToFrames('00:01:00;01', 29.97, true), /BAD_TIMECODE/);
  assert.throws(() => timecodeToFrames('00:01:00:01', 29.97, true), /BAD_TIMECODE/);
  assert.throws(() => timecodeToFrames('00:02:00;03', 59.94, true), /BAD_TIMECODE/);
  // every 10th minute keeps its labels, and non-zero seconds are never dropped
  assert.equal(timecodeToFrames('00:10:00;00', 29.97, true), 17982);
  assert.equal(timecodeToFrames('00:00:00;00', 29.97, true), 0);
  assert.equal(timecodeToFrames('00:01:01;00', 29.97, true), 1828);
  // a non-drop timeline has no such gaps
  assert.equal(timecodeToFrames('00:01:00:00', 29.97, false), 1800);
});

test('timecodeToFrames throws BAD_TIMECODE on a malformed string', () => {
  for (const bad of ['1:2:3', '', '01:00:00', '01:00:00:00:00', 'aa:bb:cc:dd', '00:60:00:00', '00:00:60:00', '00:00:00:30', null, undefined, 86400]) {
    assert.throws(() => timecodeToFrames(bad, 30, false), /BAD_TIMECODE/, String(bad));
  }
});

test('timecodeToFrames throws BAD_FPS on an unusable frame rate', () => {
  for (const bad of [0, -24, NaN, '24']) {
    assert.throws(() => timecodeToFrames('00:00:00:00', bad, false), /BAD_FPS/, String(bad));
  }
});

// ---------------------------------------------------------------- freeRange

test('freeRange: source frames from seconds, placed length at the timeline rate', () => {
  assert.deepEqual(
    freeRange({ startSec: 2, endSec: 7, tlFps: 24, clipFps: 30, clipFrames: 3000 }),
    { startFrame: 60, endFrame: 210 - (APPEND_END_INCLUSIVE ? 1 : 0), srcFrames: 150, placedTlFrames: 120, shortByFrames: 0 },
  );
});

test('freeRange: endSec past the clip end clamps to the clip', () => {
  assert.deepEqual(
    freeRange({ startSec: 2, endSec: 200, tlFps: 30, clipFps: 30, clipFrames: 300 }),
    { startFrame: 60, endFrame: 300 - (APPEND_END_INCLUSIVE ? 1 : 0), srcFrames: 240, placedTlFrames: 240, shortByFrames: 5700 },
  );
});

test('freeRange: endSec <= startSec, a start past the end, or under 1 frame -> EMPTY_RANGE', () => {
  const base = { tlFps: 24, clipFps: 30, clipFrames: 3000 };
  assert.throws(() => freeRange({ ...base, startSec: 5, endSec: 5 }), /EMPTY_RANGE/);
  assert.throws(() => freeRange({ ...base, startSec: 5, endSec: 4 }), /EMPTY_RANGE/);
  assert.throws(() => freeRange({ ...base, startSec: 100, endSec: 101 }), /EMPTY_RANGE/);
  assert.throws(() => freeRange({ ...base, startSec: 1, endSec: 1.01 }), /EMPTY_RANGE/);
});

test('freeRange: placed length follows the measured rule; 1 source frame places at least 1', () => {
  const one = freeRange({ startSec: 0, endSec: 1 / 60, tlFps: 24, clipFps: 60, clipFrames: 3000 });
  assert.equal(one.srcFrames, 1);
  assert.equal(one.placedTlFrames, 1);
  // 121 frames of 30 on 29.97 place 120 (measured), not round(120.88) = 121
  const r = freeRange({ startSec: 0, endSec: 121 / 30, tlFps: 29.97, clipFps: 30, clipFrames: 3000 });
  assert.equal(r.srcFrames, 121);
  assert.equal(r.placedTlFrames, 120);
});

test('freeRange: BAD_FPS and BAD_INPUT as sourceRange', () => {
  const base = { startSec: 0, endSec: 1, tlFps: 24, clipFps: 30, clipFrames: 3000 };
  assert.throws(() => freeRange({ ...base, tlFps: 0 }), /BAD_FPS/);
  assert.throws(() => freeRange({ ...base, clipFps: NaN }), /BAD_FPS/);
  assert.throws(() => freeRange({ ...base, startSec: -1 }), /BAD_INPUT/);
  assert.throws(() => freeRange({ ...base, startSec: NaN }), /BAD_INPUT/);
  assert.throws(() => freeRange({ ...base, endSec: Infinity }), /BAD_INPUT/);
  assert.throws(() => freeRange({ ...base, clipFrames: 0 }), /BAD_INPUT/);
});

// ---- final fix wave: shortByFrames (I2) and the rate under-fill (I3)

test('sourceRange: shortByFrames is 0 when the clip lasts, else the timeline frames the clip end cost', () => {
  const full = sourceRange({ offsetSec: 2, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 3000 });
  assert.equal(full.shortByFrames, 0);
  // 60 source frames left of 151 wanted: 48 placed instead of 120.
  const out = sourceRange({ offsetSec: 8, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 300 });
  assert.equal(out.shortByFrames, 72);
  assert.ok(Number.isInteger(out.shortByFrames));
  // One frame short on equal rates.
  const one = sourceRange({ offsetSec: 0, durationTlFrames: 120, tlFps: 30, clipFps: 30, clipFrames: 119 });
  assert.equal(one.shortByFrames, 1);
});

test('sourceRange: 24 fps clip on a 30 fps timeline cannot fill 104 frames (R8): 103, not short', () => {
  const r = sourceRange({ offsetSec: 0, durationTlFrames: 104, tlFps: 30, clipFps: 24, clipFrames: 2400 });
  assert.equal(r.srcFrames, 83); // floor(83 x 1.25) = 103; 84 would place 105
  assert.equal(r.placedTlFrames, 103);
  assert.equal(r.shortByFrames, 0, 'the clip did not run out: the rates are why');
});

test('sourceRange: 30 fps clip on a 60 fps timeline fills even slots only', () => {
  const odd = sourceRange({ offsetSec: 0, durationTlFrames: 105, tlFps: 60, clipFps: 30, clipFrames: 3000 });
  assert.equal(odd.placedTlFrames, 104);
  assert.equal(odd.shortByFrames, 0);
  const even = sourceRange({ offsetSec: 0, durationTlFrames: 104, tlFps: 60, clipFps: 30, clipFrames: 3000 });
  assert.equal(even.placedTlFrames, 104);
});

test('freeRange: shortByFrames counts the requested frames past the clip end, in timeline frames', () => {
  const inside = freeRange({ startSec: 1, endSec: 3, tlFps: 30, clipFps: 30, clipFrames: 300 });
  assert.equal(inside.shortByFrames, 0);
  // Out at 10.1 s on a 300-frame clip: 3 frames past the end.
  const past = freeRange({ startSec: 9, endSec: 10.1, tlFps: 30, clipFps: 30, clipFrames: 300 });
  assert.equal(past.srcFrames, 30);
  assert.equal(past.shortByFrames, 3);
  // At 24 on 60: 2 source frames past the end are 5 timeline frames.
  const mixed = freeRange({ startSec: 0, endSec: 102 / 24, tlFps: 60, clipFps: 24, clipFrames: 100 });
  assert.equal(mixed.shortByFrames, 5);
});

test('loopPieces: a looped clip fills the slot exactly across rates', () => {
  const tlFps = 24000 / 1001;
  const r = loopPieces({ startSec: 0, durationTlFrames: 150, tlFps, clipFps: 30, clipFrames: 60, loop: true });
  const sum = r.pieces.reduce((n, p) => n + p.placedTlFrames, 0);
  assert.equal(sum, r.placedTlFrames);
  // Best achievable: whole 60-frame passes plus a final piece of maxSrcFrames of the remainder.
  const whole = placedLength(60, 30, tlFps);
  let expected = 0;
  while (expected + whole <= 150) expected += whole;
  const last = maxSrcFrames(150 - expected, 30, tlFps);
  if (last) expected += placedLength(last, 30, tlFps);
  assert.equal(r.placedTlFrames, expected);
  assert.equal(r.shortByFrames, 0);
  // Same-rate slot is filled exactly: 60 + 60 + 30.
  const same = loopPieces({ startSec: 0, durationTlFrames: 150, tlFps: 30, clipFps: 30, clipFrames: 60, loop: true });
  assert.equal(same.placedTlFrames, 150);
  assert.deepEqual(same.pieces.map((p) => p.endFrame - p.startFrame), [60, 60, 30]);
});

test('loopPieces: pieces are contiguous and later ones restart at frame 0', () => {
  const r = loopPieces({ startSec: 0.5, durationTlFrames: 150, tlFps: 30, clipFps: 30, clipFrames: 60, loop: true });
  assert.equal(r.pieces[0].startFrame, 15);
  assert.equal(r.pieces[0].recordOffset, 0);
  for (let i = 1; i < r.pieces.length; i++) {
    assert.equal(r.pieces[i].recordOffset, r.pieces[i - 1].recordOffset + r.pieces[i - 1].placedTlFrames);
    assert.equal(r.pieces[i].startFrame, 0);
  }
  assert.equal(r.placedTlFrames, 150);
});

test('loopPieces: without loop it is one piece equal to sourceRange', () => {
  const r = loopPieces({ startSec: 0, durationTlFrames: 150, tlFps: 30, clipFps: 30, clipFrames: 60, loop: false });
  assert.equal(r.pieces.length, 1);
  assert.equal(r.shortByFrames, 90);
  const s = sourceRange({ offsetSec: 0, durationTlFrames: 150, tlFps: 30, clipFps: 30, clipFrames: 60 });
  assert.deepEqual(r.pieces[0], { startFrame: s.startFrame, endFrame: s.endFrame, recordOffset: 0, placedTlFrames: s.placedTlFrames });
  assert.equal(r.shortByFrames, s.shortByFrames);
});

test('loopPieces: a 1-frame clip in a huge slot throws TOO_MANY_PIECES', () => {
  assert.throws(
    () => loopPieces({ startSec: 0, durationTlFrames: 100000, tlFps: 30, clipFps: 30, clipFrames: 1, loop: true }),
    /TOO_MANY_PIECES/,
  );
});

test('stillPieces: srcFrames come from the still fps through the floor rule (R7)', () => {
  const r = stillPieces({ durationTlFrames: 150, stillFps: 24, tlFps: 30 });
  assert.equal(r.srcFrames, 120);
  assert.equal(r.placedTlFrames, 150);
  assert.equal(r.shortByFrames, 0);
  assert.deepEqual(r.pieces, [{ startFrame: 0, endFrame: 120, recordOffset: 0, placedTlFrames: 150 }]);
  // Facts: a 75-frame mark at 24 fps places 93 frames on a 30 fps timeline.
  assert.equal(placedLength(75, 24, 30), 93);
});

test('stillPieces: rates that cannot hit the slot report the under-fill', () => {
  const r = stillPieces({ durationTlFrames: 150, stillFps: 24, tlFps: 60 });
  assert.equal(r.srcFrames, 60);
  assert.equal(r.shortByFrames, 150 - r.placedTlFrames);
  assert.ok(r.shortByFrames >= 0);
});

test('secondsToTlFrames: rounds, minimum one frame', () => {
  assert.equal(secondsToTlFrames(5, 30), 150);
  assert.equal(secondsToTlFrames(0.001, 30), 1);
  assert.equal(secondsToTlFrames(1.01, 24000 / 1001), 24);
});

test('pickTopTrack: lands above the highest busy track in range', () => {
  const busy = [{ start: 0, end: 100 }];
  assert.deepEqual(pickTopTrack([busy, [], busy], 10, 50), { trackIndex: 4, needsNewTrack: true });
  assert.deepEqual(pickTopTrack([busy, [], busy, []], 10, 50), { trackIndex: 4, needsNewTrack: false });
  assert.deepEqual(pickTopTrack([busy], 10, 50), { trackIndex: 2, needsNewTrack: true });
  assert.deepEqual(pickTopTrack([[], []], 10, 50), { trackIndex: 2, needsNewTrack: false });
  assert.deepEqual(pickTopTrack([[]], 10, 50), { trackIndex: 2, needsNewTrack: true });
  // A busy track outside the range does not count.
  assert.deepEqual(pickTopTrack([busy, [], [{ start: 500, end: 600 }]], 10, 50), { trackIndex: 2, needsNewTrack: false });
});
