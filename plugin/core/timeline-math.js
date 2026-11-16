'use strict';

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

// Which part of the source clip fills the marked range, in source-clip frames.
function sourceRange({ offsetSec, durationTlFrames, tlFps, clipFps, clipFrames }) {
  if (!validFps(tlFps) || !validFps(clipFps)) throw new Error('BAD_FPS');
  if (!Number.isFinite(offsetSec) || offsetSec < 0) throw new Error('BAD_INPUT');
  if (!Number.isFinite(durationTlFrames) || durationTlFrames < 1) throw new Error('BAD_INPUT');
  if (!Number.isFinite(clipFrames) || clipFrames < 1) throw new Error('BAD_INPUT');
  const startFrame = Math.round(offsetSec * clipFps);
  if (startFrame >= clipFrames) throw new Error('OFFSET_PAST_END');
  // Largest source-frame count whose rounded placed length does not exceed the
  // mark. Rounding first fills near-equal rates exactly (120 tl frames of
  // 23.976 on a 24 fps timeline -> 120, not floor(119.88) = 119); the loop then
  // backs off any count that would still round past the Out mark.
  let want = Math.round((durationTlFrames * clipFps) / tlFps);
  while (want > 0 && Math.round((want * tlFps) / clipFps) > durationTlFrames) want--;
  const srcFrames = Math.min(want, clipFrames - startFrame);
  // want never rounds past durationTlFrames; the min() only guards the clip-end clamp.
  const placedTlFrames = Math.min(durationTlFrames, Math.round((srcFrames * tlFps) / clipFps));
  if (srcFrames < 1 || placedTlFrames < 1) throw new Error('EMPTY_RANGE');
  return {
    startFrame,
    endFrame: startFrame + srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0),
    srcFrames,
    placedTlFrames,
    shortBySec: Math.round(((want - srcFrames) / clipFps) * 10) / 10,
  };
}

const TIMECODE_RE = /^(\d{2}):(\d{2}):(\d{2})[:;](\d{2})$/;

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
  const [h, min, s, f] = m.slice(1).map(Number);
  const nominal = Math.round(fps);
  if (min > 59 || s > 59 || f >= nominal) throw new Error('BAD_TIMECODE');
  let frames = ((h * 60 + min) * 60 + s) * nominal + f;
  if (dropFrame && (nominal === 30 || nominal === 60)) {
    const totalMinutes = h * 60 + min;
    frames -= (nominal / 15) * (totalMinutes - Math.floor(totalMinutes / 10));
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
  const end = Math.min(Math.round(endSec * clipFps), clipFrames);
  const srcFrames = end - startFrame;
  const placedTlFrames = Math.round((srcFrames * tlFps) / clipFps);
  if (srcFrames < 1 || placedTlFrames < 1) throw new Error('EMPTY_RANGE');
  return {
    startFrame,
    endFrame: startFrame + srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0),
    srcFrames,
    placedTlFrames,
  };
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

module.exports = {
  MARK_OUT_INCLUSIVE, APPEND_END_INCLUSIVE, ITEM_END_EXCLUSIVE,
  markRange, sourceRange, pickTrack, timecodeToFrames, freeRange,
};
