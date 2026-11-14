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

module.exports = { MARK_OUT_INCLUSIVE, APPEND_END_INCLUSIVE, ITEM_END_EXCLUSIVE };
