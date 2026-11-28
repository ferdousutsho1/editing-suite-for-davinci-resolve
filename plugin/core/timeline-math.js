'use strict';

// Works both as a CommonJS module (main process, tests) and as a plain browser
// <script> (the player, via ../core/timeline-math.js): when `module` is undefined
// it attaches globalThis.ClipGrabberTimelineMath instead. Same pattern as
// apps/clip-grabber/url.js. No require() and no Node-only APIs.
(function () {
  // Frame-convention constants for the DaVinci Resolve scripting API.
  // Measured empirically against Resolve Studio 21.1 on a 30 fps timeline with a 300-frame 30 fps clip.

  // Timeline Out mark is inclusive: SetMarkInOut(100, 219) reads back {in:100,out:219} and a render of
  // MarkIn=100/MarkOut=219 produced 120 frames (ffprobe nb_read_frames=120), so frames = out - in + 1.
  const MARK_OUT_INCLUSIVE = true;

  // AppendToTimeline endFrame is NOT inclusive (exclusive): startFrame 0 / endFrame 59 -> item duration 59;
  // 10..19 -> 9; 0..60 -> 60; 0..300 -> 300 (whole clip). So frames = endFrame - startFrame.
  const APPEND_END_INCLUSIVE = false;

  // TimelineItem GetEnd() is exclusive: GetEnd() - GetStart() === GetDuration() (59 - 0 === 59; 160 - 100 === 60).
  const ITEM_END_EXCLUSIVE = true;

  // Timeline mark range from Resolve's GetMarkInOut() result. Null unless both video marks are set.
  function markRange(markInOut) {
    const v = markInOut && markInOut.video;
    if (!v || !Number.isFinite(v.in) || !Number.isFinite(v.out) || v.out < v.in) return null;
    return { in: v.in, out: v.out, durationFrames: v.out - v.in + (MARK_OUT_INCLUSIVE ? 1 : 0) };
  }

  const validFps = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

  // A frame rate as an exact fraction [num, den] of BigInts. NTSC rates are
  // N x 1000/1001 (29.97 is 30000/1001), so ratios such as 29.97 / 59.94 = 1/2
  // stay exact: 120 x 29.97 / 59.94 is 59.999... in floating point, not 60.
  const NTSC_BASES = [24, 30, 48, 60, 120];
  function exactRate(fps) {
    for (const n of NTSC_BASES) {
      if (Math.abs(fps - (n * 1000) / 1001) < 0.01) return [BigInt(n * 1000), 1001n];
    }
    return [BigInt(Math.round(fps * 1000)), 1000n];
  }

  // srcFrames x tlFps / clipFps as the fraction a/b (BigInt).
  function rateRatio(clipFps, tlFps) {
    const [tn, td] = exactRate(tlFps);
    const [cn, cd] = exactRate(clipFps);
    return [tn * cd, td * cn];
  }

  // Timeline frames Resolve gives `srcFrames` source frames when appended (R22b).
  // Measured in Resolve Studio 21.1: 474 appends (timelines 29.97 / 23.976 / 24,
  // clips 30 / 24 / 23.976 / 59.94 / 25, 16 lengths, source starts 0 and 7) all
  // gave GetDuration() === max(1, floor(srcFrames x tlRate / clipRate)) with exact
  // rates. Resolve truncates (121 frames of 30 on 29.97 -> 120, not 121) and never
  // places less than one frame.
  function placedLength(srcFrames, clipFps, tlFps) {
    if (!validFps(tlFps) || !validFps(clipFps)) throw new Error('BAD_FPS');
    if (!Number.isFinite(srcFrames) || srcFrames < 1) return 0;
    const [a, b] = rateRatio(clipFps, tlFps);
    return Math.max(1, Number((BigInt(Math.floor(srcFrames)) * a) / b));
  }

  // Largest source-frame count whose placed length does not exceed `tlFrames`
  // (0 when even one source frame places more): floor(src x a/b) <= d  <=>  src x a < (d+1) x b.
  function maxSrcFrames(tlFrames, clipFps, tlFps) {
    const [a, b] = rateRatio(clipFps, tlFps);
    const fit = Number(((BigInt(Math.floor(tlFrames)) + 1n) * b - 1n) / a);
    return fit >= 1 && placedLength(fit, clipFps, tlFps) <= tlFrames ? fit : 0;
  }

  // Which part of the source clip fills the marked range, in source-clip frames.
  function sourceRange({ offsetSec, durationTlFrames, tlFps, clipFps, clipFrames }) {
    if (!validFps(tlFps) || !validFps(clipFps)) throw new Error('BAD_FPS');
    if (!Number.isFinite(offsetSec) || offsetSec < 0) throw new Error('BAD_INPUT');
    if (!Number.isFinite(durationTlFrames) || durationTlFrames < 1) throw new Error('BAD_INPUT');
    if (!Number.isFinite(clipFrames) || clipFrames < 1) throw new Error('BAD_INPUT');
    const startFrame = Math.round(offsetSec * clipFps);
    if (startFrame >= clipFrames) throw new Error('OFFSET_PAST_END');
    // R22/R22b: the largest source length whose measured placed length still fits
    // the mark. placedLength is monotonic, so this fills the mark exactly whenever
    // any source length can, and never goes past Out.
    const want = maxSrcFrames(durationTlFrames, clipFps, tlFps);
    const srcFrames = Math.min(want, clipFrames - startFrame);
    if (srcFrames < 1) throw new Error('EMPTY_RANGE');
    const placedTlFrames = placedLength(srcFrames, clipFps, tlFps);
    return {
      startFrame,
      endFrame: startFrame + srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0),
      srcFrames,
      placedTlFrames,
      shortBySec: Math.round(((want - srcFrames) / clipFps) * 10) / 10,
      // Timeline frames lost because the clip ended (0 when it lasted). A placed
      // length below durationTlFrames with shortByFrames 0 is the rates (R8):
      // no source length places exactly that many frames.
      shortByFrames: srcFrames < want ? placedLength(want, clipFps, tlFps) - placedTlFrames : 0,
    };
  }

  const TIMECODE_RE = /^(\d{2}):(\d{2}):(\d{2})([:;])(\d{2})$/;

  // Frames from 00:00:00:00 for a Resolve timecode such as '01:00:10;00'.
  // Drop frame (29.97 / 59.94) skips 2 (or 4) frame numbers at the start of
  // every minute except each 10th minute. Measured against Resolve 21.1: on a
  // 29.97 DF timeline, SetCurrentTimecode('01:00:10;00') and an append at
  // timecodeToFrames('01:00:10;00', 29.97, true) = 108192 put the item's
  // GetStart() at 108192, and GetCurrentVideoItem() at that timecode is that item.
  function timecodeToFrames(tc, fps, dropFrame) {
    if (!validFps(fps)) throw new Error('BAD_FPS');
    const m = typeof tc === 'string' ? TIMECODE_RE.exec(tc) : null;
    if (!m) throw new Error('BAD_TIMECODE');
    const [h, min, s, f] = [m[1], m[2], m[3], m[5]].map(Number);
    const nominal = Math.round(fps);
    if (min > 59 || s > 59 || f >= nominal) throw new Error('BAD_TIMECODE');
    let frames = ((h * 60 + min) * 60 + s) * nominal + f;
    // Resolve writes ';' before the frames field only for drop-frame timecode, so
    // a ';' at 30/60 nominal means drop frame whatever the flag says.
    if ((dropFrame || m[4] === ';') && (nominal === 30 || nominal === 60)) {
      const drop = nominal / 15;
      // Labels ;00 / ;01 (;00..;03 at 60) of each minute not divisible by 10 do not exist.
      if (s === 0 && f < drop && min % 10 !== 0) throw new Error('BAD_TIMECODE');
      const totalMinutes = h * 60 + min;
      frames -= drop * (totalMinutes - Math.floor(totalMinutes / 10));
    }
    return frames;
  }

  // A free source range [startSec, endSec) in source-clip frames, for placement
  // at the playhead. Unlike sourceRange there is no slot to fill: the placed
  // length is whatever the range lasts at the timeline rate.
  function freeRange({ startSec, endSec, tlFps, clipFps, clipFrames }) {
    if (!validFps(tlFps) || !validFps(clipFps)) throw new Error('BAD_FPS');
    if (!Number.isFinite(startSec) || startSec < 0 || !Number.isFinite(endSec)) throw new Error('BAD_INPUT');
    if (!Number.isFinite(clipFrames) || clipFrames < 1) throw new Error('BAD_INPUT');
    const startFrame = Math.round(startSec * clipFps);
    const askedEnd = Math.round(endSec * clipFps);
    const end = Math.min(askedEnd, clipFrames);
    const srcFrames = end - startFrame;
    if (srcFrames < 1) throw new Error('EMPTY_RANGE');
    const placedTlFrames = placedLength(srcFrames, clipFps, tlFps);
    return {
      startFrame,
      endFrame: startFrame + srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0),
      srcFrames,
      placedTlFrames,
      // Timeline frames of the asked range past the clip end (0 when it fits).
      // Huge for an "until the end" endSec: callers only report it for a real Out.
      shortByFrames: askedEnd > end ? placedLength(askedEnd - startFrame, clipFps, tlFps) - placedTlFrames : 0,
    };
  }

  // The endFrame of a sourceRange / freeRange result (in the AppendToTimeline
  // convention, APPEND_END_INCLUSIVE) as the inclusive Out that Media Pool marks use.
  function exclusiveToInclusiveOut(endFrame) {
    return APPEND_END_INCLUSIVE ? endFrame : endFrame - 1;
  }

  // Lowest track >= 2 with nothing overlapping [recStart, recEnd); tracks[0] is track 1 and never used.
  // If every existing track is busy (or only track 1 exists), a new track is needed.
  function pickTrack(tracks, recStart, recEnd) {
    const overlaps = (item) => {
      const itemEnd = ITEM_END_EXCLUSIVE ? item.end : item.end + 1;
      return item.start < recEnd && itemEnd > recStart;
    };
    for (let i = 1; i < tracks.length; i++) {
      if (!tracks[i].some(overlaps)) return { trackIndex: i + 1, needsNewTrack: false };
    }
    return { trackIndex: Math.max(tracks.length, 1) + 1, needsNewTrack: true };
  }

  var api = {
    MARK_OUT_INCLUSIVE, APPEND_END_INCLUSIVE, ITEM_END_EXCLUSIVE,
    markRange, sourceRange, pickTrack, timecodeToFrames, freeRange,
    placedLength, exclusiveToInclusiveOut,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ClipGrabberTimelineMath = api;
})();
