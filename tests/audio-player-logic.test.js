'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../plugin/ui/apps/open-shelf/audio-player-logic');

// ---- clampFades -------------------------------------------------------------------

test('clampFades: fades longer than the clip share it in proportion', () => {
  assert.deepEqual(A.clampFades({ fadeInSec: 2, fadeOutSec: 2, lengthSec: 3 }), { fadeInSec: 1.5, fadeOutSec: 1.5 });
  const r = A.clampFades({ fadeInSec: 1, fadeOutSec: 3, lengthSec: 2 });
  assert.equal(r.fadeInSec, 0.5);
  assert.equal(r.fadeOutSec, 1.5);
});

test('clampFades: each fade is 0 to 30 seconds; fades that fit are kept', () => {
  assert.deepEqual(A.clampFades({ fadeInSec: 0.5, fadeOutSec: 1, lengthSec: 10 }), { fadeInSec: 0.5, fadeOutSec: 1 });
  assert.deepEqual(A.clampFades({ fadeInSec: -2, fadeOutSec: 45, lengthSec: 600 }), { fadeInSec: 0, fadeOutSec: 30 });
  assert.deepEqual(A.clampFades({ fadeInSec: 'x', fadeOutSec: NaN, lengthSec: 10 }), { fadeInSec: 0, fadeOutSec: 0 });
});

test('clampFades: an unknown length caps nothing but the 30 s; a zero length leaves no fade', () => {
  assert.deepEqual(A.clampFades({ fadeInSec: 4, fadeOutSec: 40 }), { fadeInSec: 4, fadeOutSec: 30 });
  assert.deepEqual(A.clampFades({ fadeInSec: 4, fadeOutSec: 1, lengthSec: 0 }), { fadeInSec: 0, fadeOutSec: 0 });
});

// ---- slotNote -----------------------------------------------------------------------

test('slotNote: looping a clip shorter than the slot says how many times it plays', () => {
  assert.equal(A.slotNote({ clipSec: 2, startSec: 0, slotSec: 5, loop: true }), 'Repeats 3× to fill');
  // From 1.5 s: 0.5 s, then 2 s twice, then 0.5 s.
  assert.equal(A.slotNote({ clipSec: 2, startSec: 1.5, slotSec: 5, loop: true }), 'Repeats 4× to fill');
  assert.equal(A.slotNote({ clipSec: 2, startSec: 0, slotSec: 4, loop: true }), 'Repeats 2× to fill');
});

test('slotNote: without the loop a short clip ends before Out', () => {
  assert.equal(A.slotNote({ clipSec: 2, startSec: 0, slotSec: 3.2, loop: false }), 'Ends 1.2s before Out');
  assert.equal(A.slotNote({ clipSec: 10, startSec: 8, slotSec: 5, loop: false }), 'Ends 3.0s before Out');
});

test('slotNote: null when the clip fills the slot, looped or not', () => {
  assert.equal(A.slotNote({ clipSec: 10, startSec: 0, slotSec: 5, loop: false }), null);
  assert.equal(A.slotNote({ clipSec: 10, startSec: 2, slotSec: 5, loop: true }), null);
  assert.equal(A.slotNote({ clipSec: 5, startSec: 0, slotSec: 5, loop: false }), null);
  assert.equal(A.slotNote({ clipSec: 0, startSec: 0, slotSec: 5, loop: true }), null);
});

// ---- defaultFades -------------------------------------------------------------------

test('defaultFades reads audioFades[kind], else the built-in defaults', () => {
  assert.deepEqual(A.defaultFades('music', { audioFades: { music: { in: 0.5, out: 2 }, sfx: { in: 0, out: 0 } } }), { fadeInSec: 0.5, fadeOutSec: 2 });
  assert.deepEqual(A.defaultFades('sfx', { audioFades: { sfx: { in: 0, out: 0.2 } } }), { fadeInSec: 0, fadeOutSec: 0.2 });
  assert.deepEqual(A.defaultFades('music', {}), { fadeInSec: 0, fadeOutSec: 1 });
  assert.deepEqual(A.defaultFades('sfx', null), { fadeInSec: 0, fadeOutSec: 0 });
  assert.deepEqual(A.defaultFades('music', { audioFades: { music: { in: -1, out: 99 } } }), { fadeInSec: 0, fadeOutSec: 30 });
});

// ---- placedSec and the place request ------------------------------------------------

test('placedSec: the slot (looped, or the clip is long enough), else what is left of the clip', () => {
  assert.equal(A.placedSec({ mode: 'slot', clipSec: 2, startSec: 0, slotSec: 5, loop: true }), 5);
  assert.equal(A.placedSec({ mode: 'slot', clipSec: 2, startSec: 0, slotSec: 5, loop: false }), 2);
  assert.equal(A.placedSec({ mode: 'slot', clipSec: 20, startSec: 3, slotSec: 5, loop: false }), 5);
  assert.equal(A.placedSec({ mode: 'playhead', clipSec: 20, inSec: 3, outSec: 7.5 }), 4.5);
});

test('placeRequest: slot sends the start, loop and fades; playhead and pool send In and Out; never withAudio', () => {
  const expect = { timelineId: 'tl', mode: 'slot', marks: { in: 0, out: 9 } };
  assert.deepEqual(A.placeRequest({ entryId: 'e1', mode: 'slot', startSec: 1.25, inSec: 0, outSec: 9, loop: true, fadeInSec: 0.5, fadeOutSec: 1, expect }), {
    entryId: 'e1', mode: 'slot', startSec: 1.25, loop: true, fadeInSec: 0.5, fadeOutSec: 1, expect,
  });
  assert.deepEqual(A.placeRequest({ entryId: 'e1', mode: 'playhead', startSec: 4, inSec: 2, outSec: 6, loop: true, fadeInSec: 0, fadeOutSec: 1, expect }), {
    entryId: 'e1', mode: 'playhead', startSec: 2, endSec: 6, loop: false, fadeInSec: 0, fadeOutSec: 1, expect,
  });
  const pool = A.placeRequest({ entryId: 'e1', mode: 'pool', inSec: 2, outSec: 6, fadeInSec: 1, fadeOutSec: 1 });
  assert.deepEqual(pool, { entryId: 'e1', mode: 'pool', startSec: 2, endSec: 6 });
  assert.equal('withAudio' in pool, false);
});

// ---- place messages -----------------------------------------------------------------

test('placeMessages: audio lands on an A track; warnings follow as toasts', () => {
  assert.deepEqual(A.placeMessages({ ok: true, mode: 'slot', trackIndex: 3, warnings: ['Sound ends 1.2s before Out'] }, 'audio'), [
    { kind: 'success', text: 'Placed on A3' },
    { kind: 'warn', text: 'Sound ends 1.2s before Out' },
  ]);
  assert.deepEqual(A.placeMessages({ ok: true, mode: 'playhead', trackIndex: 2, warnings: [] }, 'video'), [{ kind: 'success', text: 'Placed on V2' }]);
  assert.deepEqual(A.placeMessages({ ok: true, mode: 'pool', warnings: [] }, 'still'), [{ kind: 'success', text: 'Added to Media Pool' }]);
  assert.deepEqual(A.placeMessages({ ok: false, reason: 'BAD_CATEGORY', warnings: [] }, 'audio'), [{ kind: 'error', text: "This file can't be placed." }]);
  assert.deepEqual(A.placeMessages({ ok: false, reason: 'NO_MARKS', warnings: [] }, 'audio'), [{ kind: 'warn', text: 'Set In and Out on the timeline first.' }]);
});
