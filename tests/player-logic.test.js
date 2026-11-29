'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('../plugin/ui/apps/clip-grabber/player-logic');
const TM = require('../plugin/core/timeline-math');

const key = (k, extra) => Object.assign({ key: k, shiftKey: false, ctrlKey: false, altKey: false, targetIsField: false }, extra);

// ---- slotWindow ----------------------------------------------------------

test('slotWindow: 24 fps timeline, 30 fps clip, 120 slot frames is ~5 s of source', () => {
  const w = P.slotWindow({ slotTlFrames: 120, tlFps: 24, clipFps: 30, clipDurationSec: 60 });
  // The measured floor rule (R22b): 151 source frames place as floor(151 x 24/30) = 120 timeline frames.
  assert.equal(w.srcFrames, 151);
  assert.equal(w.lengthSec, 151 / 30);
  assert.ok(Math.abs(w.lengthSec - 5) < 1 / 30, 'within one source frame of 5 s');
  assert.equal(w.shortBySec, 0);
});

test('slotWindow: equal rates give the slot length exactly', () => {
  const w = P.slotWindow({ slotTlFrames: 120, tlFps: 24, clipFps: 24, clipDurationSec: 60 });
  assert.equal(w.lengthSec, 5);
  assert.equal(w.shortBySec, 0);
});

test('slotWindow uses timeline-math sourceRange (offset 0, clipFrames = round(duration x fps))', () => {
  const args = { slotTlFrames: 150, tlFps: 29.97, clipFps: 30, clipDurationSec: 33.3 };
  const r = TM.sourceRange({ offsetSec: 0, durationTlFrames: 150, tlFps: 29.97, clipFps: 30, clipFrames: Math.round(33.3 * 30) });
  const w = P.slotWindow(args);
  assert.equal(w.srcFrames, r.srcFrames);
  assert.equal(w.lengthSec, r.srcFrames / 30);
});

test('window covers whole clip when clip shorter than slot', () => {
  const w = P.slotWindow({ slotTlFrames: 300, tlFps: 30, clipFps: 30, clipDurationSec: 6 });
  assert.equal(w.lengthSec, 6);
  assert.equal(w.shortBySec, 4);
  const mixed = P.slotWindow({ slotTlFrames: 240, tlFps: 24, clipFps: 30, clipDurationSec: 6 });
  assert.equal(mixed.lengthSec, 6);
  assert.equal(mixed.shortBySec, 4);
});

test('slotWindow: null when it cannot be computed', () => {
  assert.equal(P.slotWindow({ slotTlFrames: 120, tlFps: null, clipFps: 30, clipDurationSec: 10 }), null);
  assert.equal(P.slotWindow({ slotTlFrames: 120, tlFps: 24, clipFps: 30, clipDurationSec: 0 }), null);
  assert.equal(P.slotWindow({ slotTlFrames: 0, tlFps: 24, clipFps: 30, clipDurationSec: 10 }), null);
});

// ---- clampWindow / snap ---------------------------------------------------

test('clampWindow keeps the window inside the clip', () => {
  assert.equal(P.clampWindow(9, 2, 10), 8);
  assert.equal(P.clampWindow(-1, 2, 10), 0);
  assert.equal(P.clampWindow(3, 2, 10), 3);
  assert.equal(P.clampWindow(3, 12, 10), 0); // longer than the clip: starts at 0
});

test('slot change re-clamps window', () => {
  const start = 8;
  assert.equal(P.clampWindow(start, 1, 10), 8);
  assert.equal(P.clampWindow(start, 4, 10), 6);
});

test('snapTo snaps within the threshold only', () => {
  assert.equal(P.snapTo(4.05, [4.0, 9.0], 100), 4.0);
  assert.equal(P.snapTo(4.2, [4.0], 100), 4.2); // 20 px away
  assert.equal(P.snapTo(8.95, [4.0, 9.0], 100), 9.0);
  assert.equal(P.snapTo(4.2, [4.0], 100, 25), 4.0);
  assert.equal(P.snapTo(4.2, [], 100), 4.2);
  assert.equal(P.snapTo(4.2, null, 100), 4.2);
});

test('snapTo picks the nearest cut', () => {
  assert.equal(P.snapTo(5.04, [5.0, 5.1], 100), 5.0);
  assert.equal(P.snapTo(5.07, [5.0, 5.1], 100), 5.1);
});

test('snapWindow snaps either edge to a cut', () => {
  // start 3.97 is 3 px from 4.0
  assert.equal(P.snapWindow(3.97, 2, [4.0], 100), 4.0);
  // end 5.98 is 2 px from 6.0, so the start moves to 4.0
  assert.equal(P.snapWindow(3.98, 2, [6.0], 100), 4.0);
  assert.equal(P.snapWindow(3.5, 2, [6.0], 100), 3.5);
});

test('snapFrame rounds to whole source frames', () => {
  assert.equal(P.snapFrame(1.016, 30), 1);
  assert.equal(P.snapFrame(1.02, 30), 31 / 30);
  assert.equal(P.snapFrame(-0.01, 30), 0);
});

test('frameWindow: on a frame and inside the clip', () => {
  assert.equal(P.frameWindow(1.02, 2, 10, 30), 31 / 30);
  assert.equal(P.frameWindow(9, 2, 10, 30), 8);
  assert.equal(P.frameWindow(-3, 2, 10, 30), 0);
  // 151 frames of 30 on a 12 s clip: the last start that fits is frame 209.
  const s = P.frameWindow(20, 151 / 30, 12, 30);
  assert.equal(s, 209 / 30);
  assert.ok(s + 151 / 30 <= 12 + 1e-9);
});

// ---- handles / nudge ------------------------------------------------------

test('clampHandles keeps In < Out inside the clip', () => {
  assert.deepEqual(P.clampHandles({ inSec: -1, outSec: 4 }, 10, 0.1), { inSec: 0, outSec: 4 });
  assert.deepEqual(P.clampHandles({ inSec: 2, outSec: 12 }, 10, 0.1), { inSec: 2, outSec: 10 });
  assert.deepEqual(P.clampHandles({ inSec: 5, outSec: 5 }, 10, 0.5), { inSec: 5, outSec: 5.5 });
  // Moving In past Out stops one minimum before it.
  assert.deepEqual(P.clampHandles({ inSec: 6, outSec: 5 }, 10, 0.5, 'in'), { inSec: 4.5, outSec: 5 });
  // Out at the very start pushes In back.
  assert.deepEqual(P.clampHandles({ inSec: 0, outSec: 0 }, 10, 0.5, 'out'), { inSec: 0, outSec: 0.5 });
  assert.deepEqual(P.clampHandles({ inSec: 9.9, outSec: 10 }, 10, 0.5), { inSec: 9.5, outSec: 10 });
});

test('nudge moves by whole frames and never below 0', () => {
  assert.equal(P.nudge(1, { frames: 1, fps: 30 }), 31 / 30);
  assert.equal(P.nudge(1, { frames: -30, fps: 30 }), 0);
  assert.equal(P.nudge(0.01, { frames: -1, fps: 30 }), 0);
  assert.equal(P.nudge(1.01, { frames: 0, fps: 30 }), 1); // snaps to a frame
});

// ---- mode / keys ----------------------------------------------------------

const ctxWith = (marks, fps = 24) => ({ connected: true, projectName: 'P', timeline: { id: 't', name: 'T', fps, startFrame: 0, marks } });

test('modeFor: slot with marks, free without', () => {
  assert.equal(P.modeFor(ctxWith({ in: 0, out: 119, durationFrames: 120 })), 'slot');
  assert.equal(P.modeFor(ctxWith(null)), 'free');
  assert.equal(P.modeFor({ connected: true, projectName: 'P', timeline: null }), 'free');
  assert.equal(P.modeFor(null), 'free');
  assert.equal(P.modeFor(ctxWith({ in: 0, out: 119, durationFrames: 120 }, null)), 'free'); // unreadable rate
});

test('marks cleared switches to free', () => {
  const marks = { in: 100, out: 219, durationFrames: 120 };
  assert.equal(P.modeFor(ctxWith(marks)), 'slot');
  assert.equal(P.modeFor(ctxWith(null)), 'free');
});

test('keyAction: the brief cases', () => {
  assert.equal(P.keyAction(key(' '), 'slot'), 'playPause');
  assert.equal(P.keyAction(key('i'), 'free'), 'markIn');
  assert.equal(P.keyAction(key('i'), 'slot'), null);
  assert.equal(P.keyAction(key('ArrowRight', { shiftKey: true }), 'slot'), 'nudgeFwdBig');
  // Fix round 1: Enter in a text field stays with that field (its own submit), never a place.
  assert.equal(P.keyAction(key('Enter', { targetIsField: true }), 'slot'), null);
  assert.equal(P.keyAction(key('j', { targetIsField: true }), 'slot'), null);
});

test('keyAction: the whole map', () => {
  const cases = [
    ['j', {}, 'shuttleBack'], ['k', {}, 'stop'], ['l', {}, 'shuttleFwd'], ['J', { shiftKey: true }, 'shuttleBack'],
    ['o', {}, 'markOut', 'free'], ['O', { shiftKey: true }, 'markOut', 'free'], ['o', {}, null, 'slot'],
    ['ArrowLeft', {}, 'nudgeBack'], ['ArrowRight', {}, 'nudgeFwd'], ['ArrowLeft', { shiftKey: true }, 'nudgeBackBig'],
    ['Enter', {}, 'place'], ['Enter', { repeat: true }, null], ['Escape', {}, 'close'], ['Escape', { targetIsField: true }, 'close'],
    ['f', { ctrlKey: true }, 'focusSearch'], ['F', { ctrlKey: true, shiftKey: true }, null], ['/', {}, 'focusSearch'],
    ['v', { ctrlKey: true }, 'pasteLink'], ['v', { ctrlKey: true, targetIsField: true }, null],
    ['?', { shiftKey: true }, 'help'], ['f', {}, null], ['v', {}, null], ['x', {}, null],
    ['j', { ctrlKey: true }, null], ['k', { altKey: true }, null], [' ', { ctrlKey: true }, null],
    ['/', { targetIsField: true }, null], ['?', { targetIsField: true }, null],
  ];
  for (const [k, extra, want, mode] of cases) {
    assert.equal(P.keyAction(key(k, extra), mode || 'free'), want, `${JSON.stringify(k)} ${JSON.stringify(extra)} ${mode || 'free'}`);
  }
  assert.equal(P.keyAction(null, 'free'), null);
});

// ---- readouts ---------------------------------------------------------------

test('fmtSec: m:ss.s, with hours when needed', () => {
  assert.equal(P.fmtSec(12.4), '0:12.4');
  assert.equal(P.fmtSec(17.94), '0:17.9');
  assert.equal(P.fmtSec(59.97), '1:00.0');
  assert.equal(P.fmtSec(3725.5), '1:02:05.5');
  assert.equal(P.fmtSec(0), '0:00.0');
  assert.equal(P.fmtSec(NaN), '0:00.0');
});

test('tlTimecode: non-drop, and drop frame round-trips with timecodeToFrames', () => {
  assert.equal(P.tlTimecode(86400 + 100, 24, false), '01:00:04:04');
  assert.equal(P.tlTimecode(108000, 29.97, false), '01:00:00:00');
  for (const tc of ['01:00:10;00', '00:01:00;02', '00:09:59;29', '00:10:00;00', '01:23:45;12', '00:00:00;00']) {
    assert.equal(P.tlTimecode(TM.timecodeToFrames(tc, 29.97, true), 29.97, true), tc);
  }
  for (const tc of ['00:01:00;04', '01:00:00;00', '00:59:59;59']) {
    assert.equal(P.tlTimecode(TM.timecodeToFrames(tc, 59.94, true), 59.94, true), tc);
  }
  // dropFrame alone does not make a 25 or 30 fps timeline drop frame.
  assert.equal(P.tlTimecode(1800, 30, true), '00:01:00:00');
  assert.equal(P.tlTimecode(null, 24, false), '--:--:--:--');
});

test('slotReadout: the timeline slot box and the one-line readout', () => {
  const tl = { fps: 24, startFrame: 86400, dropFrame: false, marks: { in: 100, out: 219, durationFrames: 120 }, plannedTrack: { trackIndex: 2 } };
  const r = P.slotReadout(tl);
  assert.equal(r.range, '01:00:04:04 → 01:00:09:03');
  assert.equal(r.detail, '5.0s · will place on V2');
  assert.equal(r.text, 'Slot 01:00:04:04 → 01:00:09:03 · 5.0s · V2');
  const noTrack = P.slotReadout(Object.assign({}, tl, { plannedTrack: null }));
  assert.equal(noTrack.text, 'Slot 01:00:04:04 → 01:00:09:03 · 5.0s');
  assert.equal(noTrack.detail, '5.0s');
});

test('freeReadout', () => {
  const r = P.freeReadout(12.4, 17.9);
  assert.equal(r.range, 'In 0:12.4 → Out 0:17.9');
  assert.equal(r.text, 'In 0:12.4 → Out 0:17.9 · 5.5s');
  assert.equal(r.lengthText, '5.5s');
});

test('metaLine and codecLabel', () => {
  assert.equal(P.metaLine({ channel: 'Urban Frames', duration: 60, height: 1080, fps: 60, codec: 'avc1' }), 'Urban Frames · 1:00 · 1080p60 H.264');
  assert.equal(P.metaLine({ channel: null, duration: null, height: 2160, fps: 29.97, codec: 'hev1' }), '2160p30 H.265');
  assert.equal(P.metaLine({}), '');
  assert.equal(P.codecLabel('av01.0.08M'), 'AV1');
  assert.equal(P.codecLabel('vp09'), 'VP9');
  assert.equal(P.codecLabel('prores'), 'PRORES');
  assert.equal(P.codecLabel(null), null);
});

// ---- place outcome -> toasts ----------------------------------------------------

test('reason messages', () => {
  const want = {
    NO_PROJECT: 'Open a project in Resolve first.',
    NO_TIMELINE: 'Open a timeline first.',
    NO_MARKS: 'Set In and Out on the timeline first.',
    FILE_MISSING: 'The file was moved or deleted.',
    PROJECT_CHANGED: 'The project changed — try again.',
    TIMELINE_CHANGED: 'The timeline changed — try again.',
    OFFSET_PAST_END: 'That start point is past the end of the clip.',
    EMPTY_RANGE: 'That range is too short.',
    APPEND_FAILED: "Resolve couldn't place the clip.",
    RESOLVE_BUSY: "Resolve isn't responding — try again.",
    BUSY: 'Still placing the last clip…',
  };
  for (const [reason, text] of Object.entries(want)) {
    assert.deepEqual(P.placeMessages({ ok: false, reason, warnings: [] }, false)[0].text, text);
  }
  assert.equal(P.placeMessages({ ok: false, reason: 'WHAT' }, false)[0].text, 'WHAT');
});

test('placeMessages: success, audio, shortfall and each warning', () => {
  assert.deepEqual(P.placeMessages({ ok: true, mode: 'slot', trackIndex: 2, shortBySec: 0, warnings: [] }, false),
    [{ kind: 'success', text: 'Placed on V2' }]);
  assert.deepEqual(P.placeMessages({ ok: true, mode: 'slot', trackIndex: 3, audioTrackIndex: 2, shortBySec: 1.5, warnings: ['Could not set scaling'] }, true), [
    { kind: 'success', text: 'Placed on V3 + A2' },
    { kind: 'warn', text: 'Clip ran out 1.5s early' },
    { kind: 'warn', text: 'Could not set scaling' },
  ]);
  // Audio track only when it was asked for and reported.
  assert.equal(P.placeMessages({ ok: true, mode: 'playhead', trackIndex: 2, audioTrackIndex: 2, warnings: [] }, false)[0].text, 'Placed on V2');
  assert.equal(P.placeMessages({ ok: true, mode: 'playhead', trackIndex: 2, warnings: [] }, true)[0].text, 'Placed on V2');
  assert.deepEqual(P.placeMessages({ ok: true, mode: 'pool', warnings: ['Could not set the In/Out marks'] }, false), [
    { kind: 'success', text: 'Added to Media Pool with In/Out set' },
    { kind: 'warn', text: 'Could not set the In/Out marks' },
  ]);
  assert.equal(P.placeMessages({ ok: false, reason: 'APPEND_FAILED' }, false)[0].kind, 'error');
  assert.equal(P.placeMessages({ ok: false, reason: 'NO_MARKS' }, false)[0].kind, 'warn');
  assert.equal(P.placeMessages(null, false)[0].kind, 'error');
});

test('disabledReason for each place action', () => {
  const marks = { in: 0, out: 119, durationFrames: 120 };
  const ok = ctxWith(marks);
  ok.timeline.playheadFrame = 10;
  assert.equal(P.disabledReason(ok, 'slot'), null);
  assert.equal(P.disabledReason(ok, 'playhead'), null);
  assert.equal(P.disabledReason(ok, 'pool'), null);
  assert.equal(P.disabledReason(null, 'pool'), 'Open a project in Resolve first.');
  assert.equal(P.disabledReason({ connected: true, projectName: null }, 'slot'), 'Open a project in Resolve first.');
  const noTl = { connected: true, projectName: 'P', timeline: null };
  assert.equal(P.disabledReason(noTl, 'pool'), null);
  assert.equal(P.disabledReason(noTl, 'playhead'), 'Open a timeline first.');
  assert.equal(P.disabledReason(noTl, 'slot'), 'Open a timeline first.');
  assert.equal(P.disabledReason(ctxWith(null), 'slot'), 'Set In and Out on the timeline first.');
  // A timeline whose playhead could not be read has its own reason.
  assert.equal(P.disabledReason(ctxWith(null), 'playhead'), "Can't read the playhead position — click in the timeline and try again.");
  assert.equal(P.REASON_MESSAGES.PLAYHEAD_UNREADABLE, "Can't read the playhead position — click in the timeline and try again.");
  assert.equal(P.disabledReason({ connected: false, timedOut: true }, 'pool'), "Resolve isn't responding — try again.");
});

test('keyAction: a held key repeats only for moves, never for place', () => {
  assert.equal(P.keyAction(key('Enter', { repeat: true }), 'slot'), null);
  assert.equal(P.keyAction(key('ArrowRight', { repeat: true }), 'slot'), 'nudgeFwd');
  assert.equal(P.keyAction(key('Escape', { repeat: true }), 'slot'), 'close');
});

// ---- auto-open --------------------------------------------------------------

const auto = (over) => P.shouldAutoOpen(Object.assign({
  watchedJobId: 'j1', jobId: 'j1', playerOpenFor: null, focusInField: false, cardVideoId: null, jobVideoId: 'vA',
}, over));

test('shouldAutoOpen: the watched download opens while the user is idle or on its card', () => {
  assert.equal(auto({}), 'open');
  assert.equal(auto({ cardVideoId: 'vA' }), 'open');
});

test('shouldAutoOpen: not the watched download, or none watched -> none', () => {
  assert.equal(auto({ jobId: 'j2' }), 'none');
  assert.equal(auto({ watchedJobId: null }), 'none');
});

test('shouldAutoOpen: a field has focus -> toast, never steal it', () => {
  assert.equal(auto({ focusInField: true }), 'toast');
  assert.equal(auto({ focusInField: true, cardVideoId: 'vA' }), 'toast');
});

test('shouldAutoOpen: the user moved on to another card or clip -> toast', () => {
  assert.equal(auto({ cardVideoId: 'vB' }), 'toast');
  assert.equal(auto({ playerOpenFor: 'other-entry' }), 'toast');
});

test('readyToast: title is ready', () => {
  assert.equal(P.readyText('City dusk'), 'City dusk is ready');
  assert.equal(P.readyText(''), 'The clip is ready');
});

test('downloadHeight: the standard bucket nearest the file', () => {
  assert.equal(P.downloadHeight(1080), 1080);
  assert.equal(P.downloadHeight(1076), 1080);
  assert.equal(P.downloadHeight(360), 480);
  assert.equal(P.downloadHeight(4320), 2160);
  assert.equal(P.downloadHeight(null), null);
});

// ---- loading in the browser -------------------------------------------------------

test('player-logic and timeline-math load as plain scripts without leaking globals', () => {
  const ctx = { console };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  vm.runInContext(read('plugin/core/timeline-math.js'), ctx);
  vm.runInContext(read('plugin/ui/apps/clip-grabber/format.js'), ctx);
  vm.runInContext(read('plugin/ui/apps/clip-grabber/player-logic.js'), ctx);
  const names = Object.keys(ctx).filter((k) => !['console', 'globalThis'].includes(k)).sort();
  assert.deepEqual(names, ['ClipGrabberFormat', 'ClipGrabberPlayerLogic', 'ClipGrabberTimelineMath']);
  assert.equal(typeof ctx.ClipGrabberTimelineMath.sourceRange, 'function');
  const w = ctx.ClipGrabberPlayerLogic.slotWindow({ slotTlFrames: 120, tlFps: 24, clipFps: 24, clipDurationSec: 60 });
  assert.equal(w.lengthSec, 5);
  assert.equal(ctx.ClipGrabberPlayerLogic.metaLine({ channel: 'C', duration: 60 }), 'C · 1:00');
});

// ---- final fix wave: place-time checks (I1)

test('placeExpect: what the player shows, for the placer to compare', () => {
  const tl = { id: 'tl-1', fps: 24, marks: { in: 100, out: 219, durationFrames: 120 } };
  assert.deepEqual(P.placeExpect({ timeline: tl }), { timelineId: 'tl-1', mode: 'slot', marks: { in: 100, out: 219 } });
  assert.deepEqual(P.placeExpect({ timeline: { ...tl, marks: null } }), { timelineId: 'tl-1', mode: 'free', marks: null });
  assert.deepEqual(P.placeExpect({ timeline: { ...tl, fps: null } }), { timelineId: 'tl-1', mode: 'free', marks: null },
    'no readable rate: the player is in free mode');
  assert.deepEqual(P.placeExpect({ timeline: null }), { timelineId: null, mode: 'free', marks: null });
  assert.deepEqual(P.placeExpect(null), { timelineId: null, mode: 'free', marks: null });
});

test('MODE_CHANGED and MARKS_CHANGED: messages, and they refresh the context', () => {
  assert.equal(P.placeMessages({ ok: false, reason: 'MODE_CHANGED' })[0].text,
    'The timeline marks changed — the player has switched mode. Check it and place again.');
  assert.equal(P.placeMessages({ ok: false, reason: 'MARKS_CHANGED' })[0].text,
    'The timeline In/Out changed — check the window and place again.');
  assert.equal(P.placeMessages({ ok: false, reason: 'MARKS_CHANGED' })[0].kind, 'warn');
  for (const r of ['MODE_CHANGED', 'MARKS_CHANGED', 'TIMELINE_CHANGED']) assert.equal(P.refreshesContext({ ok: false, reason: r }), true, r);
  for (const o of [{ ok: false, reason: 'NO_MARKS' }, { ok: true }, null]) assert.equal(P.refreshesContext(o), false);
});

// ---- final fix wave: frame exactness (I2, I3)

test("clipTiming: Resolve's FPS/Frames first, then the analysis, then yt-dlp fps and the container length", () => {
  const resolve = P.clipTiming({ fps: 29.97, frames: 2997 }, { fps: 30000 / 1001, frames: 2998 }, 100.2);
  assert.deepEqual(resolve, { fps: 29.97, frames: 2997, durationSec: 2997 / 29.97, source: 'resolve' });
  const analysed = P.clipTiming({ fps: 30 }, { fps: 30000 / 1001, frames: 2998 }, 100.2);
  assert.deepEqual(analysed, { fps: 30000 / 1001, frames: 2998, durationSec: 2998 / (30000 / 1001), source: 'analysis' });
  const container = P.clipTiming({ fps: 24 }, null, 10.5);
  assert.deepEqual(container, { fps: 24, frames: 252, durationSec: 10.5, source: 'container' });
  // Nothing known: 30 fps and the entry's duration.
  assert.deepEqual(P.clipTiming({ duration: 12 }, null, NaN), { fps: 30, frames: 360, durationSec: 12, source: 'container' });
  assert.deepEqual(P.clipTiming({}, null, 0), { fps: 30, frames: 0, durationSec: 0, source: 'container' });
});

test('slotWindow: clipFrames, when given, is the clip length (not duration x fps)', () => {
  const w = P.slotWindow({ slotTlFrames: 120, tlFps: 30, clipFps: 30, clipDurationSec: 4, clipFrames: 119 });
  assert.equal(w.srcFrames, 119);
  assert.equal(w.shortByFrames, 1);
  assert.equal(w.placedTlFrames, 119);
});

test('slotNote: the clip is short, or the rates cannot fill the slot (R8), or nothing', () => {
  const rates = P.slotWindow({ slotTlFrames: 104, tlFps: 30, clipFps: 24, clipDurationSec: 100 });
  assert.equal(rates.placedTlFrames, 103);
  assert.equal(P.slotNote(rates, 104, 30), "Fills 103 of 104 frames — these frame rates can't fill this slot exactly");
  const odd = P.slotWindow({ slotTlFrames: 105, tlFps: 60, clipFps: 30, clipDurationSec: 100 });
  assert.equal(P.slotNote(odd, 105, 60), "Fills 104 of 105 frames — these frame rates can't fill this slot exactly");
  const exact = P.slotWindow({ slotTlFrames: 120, tlFps: 24, clipFps: 30, clipDurationSec: 100 });
  assert.equal(P.slotNote(exact, 120, 24), '');
  const short = P.slotWindow({ slotTlFrames: 120, tlFps: 30, clipFps: 30, clipDurationSec: 2 });
  assert.equal(P.slotNote(short, 120, 30), 'The clip is 2.0s shorter than the slot');
  const oneFrame = P.slotWindow({ slotTlFrames: 120, tlFps: 30, clipFps: 30, clipDurationSec: 4, clipFrames: 119 });
  assert.equal(P.slotNote(oneFrame, 120, 30), 'The clip is 1 frame shorter than the slot');
  assert.equal(P.slotNote(null, 120, 30), '');
});

test('placeMessages: with shortByFrames (the placer warns in frames) there is no seconds toast', () => {
  assert.deepEqual(P.placeMessages({ ok: true, mode: 'slot', trackIndex: 2, shortBySec: 0.1, shortByFrames: 3, warnings: ['Clip ran out 3 frames early'] }, false), [
    { kind: 'success', text: 'Placed on V2' },
    { kind: 'warn', text: 'Clip ran out 3 frames early' },
  ]);
});

// ---- Open Shelf: stills and looping video (Task 18) ------------------------------------

test('stillDurationSec: the slot length when the timeline has marks, else imageDurationSec', () => {
  assert.equal(P.stillDurationSec({ imageDurationSec: 3 }, { in: 0, out: 119, durationFrames: 120 }, 24), 5);
  assert.equal(P.stillDurationSec({ imageDurationSec: 3 }, null, 24), 3);
  assert.equal(P.stillDurationSec({}, null, 24), 5);
  assert.equal(P.stillDurationSec({ imageDurationSec: 0 }, null, 24), 5);
  // Marks without a usable rate fall back to the setting.
  assert.equal(P.stillDurationSec({ imageDurationSec: 7 }, { durationFrames: 120 }, 0), 7);
});

test('videoLoopNote: a clip shorter than the slot repeats to fill it; null when it fits', () => {
  assert.equal(P.videoLoopNote({ clipSec: 2, startSec: 0, slotSec: 5 }), 'Repeats 3× to fill');
  assert.equal(P.videoLoopNote({ clipSec: 2, startSec: 1, slotSec: 5 }), 'Repeats 3× to fill');
  assert.equal(P.videoLoopNote({ clipSec: 10, startSec: 0, slotSec: 5 }), null);
  assert.equal(P.videoLoopNote({ clipSec: 5, startSec: 0, slotSec: 5 }), null);
  assert.equal(P.videoLoopNote({ clipSec: 0, startSec: 0, slotSec: 5 }), null);
});

test('slotReadout: {track: false} leaves the planned video track out (audio, GIFs on top)', () => {
  const tl = { fps: 24, startFrame: 86400, marks: { in: 0, out: 119, durationFrames: 120 }, plannedTrack: { trackIndex: 2 } };
  assert.equal(P.slotReadout(tl).detail, '5.0s · will place on V2');
  const r = P.slotReadout(tl, { track: false });
  assert.equal(r.detail, '5.0s');
  assert.equal(r.text, 'Slot 01:00:00:00 → 01:00:04:23 · 5.0s');
});

test('slotReadout: {track: \'audio\'} names the planned audio track', () => {
  const tl = { fps: 24, startFrame: 86400, marks: { in: 0, out: 119, durationFrames: 120 }, plannedTrack: { trackIndex: 2 }, plannedAudioTrack: { trackIndex: 3, needsNewTrack: false } };
  assert.equal(P.slotReadout(tl, { track: 'audio' }).detail, '5.0s · will place on A3');
  assert.equal(P.slotReadout(tl, { track: 'audio' }).text, 'Slot 01:00:00:00 → 01:00:04:23 · 5.0s · A3');
  assert.equal(P.slotReadout(Object.assign({}, tl, { plannedAudioTrack: null }), { track: 'audio' }).detail, '5.0s');
  assert.equal(P.slotReadout(tl, { track: 'video' }).detail, '5.0s · will place on V2');
});

test('metaLine: a shelf entry shows its creator where a YouTube one shows its channel', () => {
  assert.equal(P.metaLine({ creator: 'Ann', duration: 12, height: 1080, fps: 25 }), 'Ann · 0:12 · 1080p25');
  assert.equal(P.metaLine({ channel: 'Blender', creator: 'Ann', duration: 12 }), 'Blender · 0:12');
});
