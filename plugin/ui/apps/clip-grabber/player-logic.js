'use strict';

// Pure logic for the Clip Grabber player: the slot window, In/Out handles,
// snapping, the key map, readouts and place-result messages. No DOM.
//
// Loads as CommonJS (node tests) or as a plain <script>, where it attaches
// globalThis.ClipGrabberPlayerLogic. Same pattern as apps/clip-grabber/url.js.
// The slot maths is core/timeline-math.js (loaded first as a script, as
// globalThis.ClipGrabberTimelineMath): never re-implemented here.
(function () {
  var isNode = typeof module !== 'undefined' && module.exports;
  var TM = isNode ? require('../../../core/timeline-math.js') : globalThis.ClipGrabberTimelineMath;
  var F = isNode ? require('./format.js') : globalThis.ClipGrabberFormat;

  var validFps = function (fps) { return typeof fps === 'number' && isFinite(fps) && fps > 0; };
  var finite = function (n) { return typeof n === 'number' && isFinite(n); };
  var clamp = function (v, lo, hi) { return Math.min(hi, Math.max(lo, v)); };
  var pad2 = function (n) { return (n < 10 ? '0' : '') + n; };

  // ---- Slot window --------------------------------------------------------

  // How much of the source a marked slot takes, starting at offset 0: the
  // timeline-math sourceRange (measured floor rule, exact NTSC rates). The
  // window length is srcFrames / clipFps; a clip shorter than the slot gives a
  // window over the whole clip and shortBySec > 0. Null when it can't be computed.
  // `clipFrames`, when known (Resolve's Frames, or the analysed stream), is the
  // clip length; else round(clipDurationSec x clipFps).
  function slotWindow(o) {
    var a = o || {};
    if (!validFps(a.tlFps) || !validFps(a.clipFps) || !finite(a.clipDurationSec) || a.clipDurationSec <= 0) return null;
    if (!finite(a.slotTlFrames) || a.slotTlFrames < 1) return null;
    var frames = finite(a.clipFrames) && a.clipFrames >= 1 ? Math.floor(a.clipFrames) : Math.max(1, Math.round(a.clipDurationSec * a.clipFps));
    var r;
    try {
      r = TM.sourceRange({
        offsetSec: 0,
        durationTlFrames: a.slotTlFrames,
        tlFps: a.tlFps,
        clipFps: a.clipFps,
        clipFrames: frames,
      });
    } catch (err) {
      return null;
    }
    return {
      lengthSec: r.srcFrames / a.clipFps, shortBySec: r.shortBySec, srcFrames: r.srcFrames,
      placedTlFrames: r.placedTlFrames, shortByFrames: r.shortByFrames,
    };
  }

  // The slot box's note: the clip is shorter than the slot, or (R8) these rates
  // can't fill it exactly. '' when the window fills the slot.
  function slotNote(w, slotTlFrames, tlFps) {
    if (!w || !finite(slotTlFrames)) return '';
    if (w.shortByFrames > 0) {
      var sec = validFps(tlFps) ? w.shortByFrames / tlFps : 0;
      return 'The clip is ' + (sec >= 1 ? sec.toFixed(1) + 's' : w.shortByFrames + (w.shortByFrames === 1 ? ' frame' : ' frames')) + ' shorter than the slot';
    }
    if (w.placedTlFrames < slotTlFrames) {
      return 'Fills ' + w.placedTlFrames + ' of ' + slotTlFrames + " frames — these frame rates can't fill this slot exactly";
    }
    return '';
  }

  // The clip's rate and length for the player, best source first: Resolve's FPS
  // and Frames (written to the entry after an import), the analysed video
  // stream, then yt-dlp's fps (often 30 for a 29.97 stream) and the container length.
  function clipTiming(entry, video, containerSec) {
    var e = entry || {};
    if (validFps(e.fps) && finite(e.frames) && e.frames > 0) {
      return { fps: e.fps, frames: e.frames, durationSec: e.frames / e.fps, source: 'resolve' };
    }
    if (video && validFps(video.fps) && finite(video.frames) && video.frames > 0) {
      return { fps: video.fps, frames: video.frames, durationSec: video.frames / video.fps, source: 'analysis' };
    }
    var fps = validFps(e.fps) ? e.fps : 30;
    var sec = finite(containerSec) && containerSec > 0 ? containerSec : finite(e.duration) && e.duration > 0 ? e.duration : 0;
    return { fps: fps, frames: Math.round(sec * fps), durationSec: sec, source: 'container' };
  }

  // The window start, kept so the whole window stays inside the clip.
  function clampWindow(startSec, lengthSec, clipDurationSec) {
    return Math.max(0, Math.min(startSec, clipDurationSec - lengthSec));
  }

  // The nearest cut within thresholdPx (at pxPerSec), else timeSec unchanged.
  function snapTo(timeSec, cuts, pxPerSec, thresholdPx) {
    var limit = (thresholdPx == null ? 8 : thresholdPx) / (pxPerSec > 0 ? pxPerSec : 1);
    var best = timeSec;
    var bestDist = Infinity;
    (cuts || []).forEach(function (c) {
      var d = Math.abs(c - timeSec);
      if (d <= limit && d < bestDist) { best = c; bestDist = d; }
    });
    return best;
  }

  // A window start on a whole source frame that keeps the window inside the clip.
  function frameWindow(startSec, lengthSec, clipDurationSec, fps) {
    var s = snapFrame(clampWindow(startSec, lengthSec, clipDurationSec), fps);
    if (validFps(fps) && s + lengthSec > clipDurationSec + 1e-9) {
      s = Math.max(0, Math.floor((clipDurationSec - lengthSec) * fps + 1e-6) / fps);
    }
    return s;
  }

  // A window start with either edge snapped to a cut (whichever is closer).
  function snapWindow(startSec, lengthSec, cuts, pxPerSec, thresholdPx) {
    var s = snapTo(startSec, cuts, pxPerSec, thresholdPx);
    var e = snapTo(startSec + lengthSec, cuts, pxPerSec, thresholdPx);
    var ds = s !== startSec ? Math.abs(s - startSec) : Infinity;
    var de = e !== startSec + lengthSec ? Math.abs(e - (startSec + lengthSec)) : Infinity;
    if (ds === Infinity && de === Infinity) return startSec;
    return ds <= de ? s : e - lengthSec;
  }

  // Seconds on a whole source frame (never below 0).
  function snapFrame(sec, fps) {
    if (!validFps(fps) || !finite(sec)) return Math.max(0, sec || 0);
    return Math.max(0, Math.round(sec * fps)) / fps;
  }

  // ---- Free-mode handles ---------------------------------------------------

  // In/Out inside [0, clipDurationSec] and at least minSec apart. `moving`
  // ('in' | 'out', default 'out') is the handle that gives way when they meet.
  function clampHandles(handles, clipDurationSec, minSec, moving) {
    var min = finite(minSec) && minSec > 0 ? minSec : 1 / 30;
    var dur = Math.max(min, clipDurationSec);
    var inSec = clamp(handles.inSec, 0, dur - min);
    var outSec = clamp(handles.outSec, min, dur);
    if (outSec - inSec < min) {
      if (moving === 'in') inSec = Math.max(0, outSec - min);
      else outSec = Math.min(dur, inSec + min);
      if (outSec - inSec < min) inSec = outSec - min;
    }
    return { inSec: inSec, outSec: outSec };
  }

  // timeSec moved by a whole number of frames, on a frame, never below 0.
  function nudge(timeSec, o) {
    var fps = o && validFps(o.fps) ? o.fps : 30;
    var frames = o && finite(o.frames) ? o.frames : 0;
    return Math.max(0, Math.round(timeSec * fps) + frames) / fps;
  }

  // ---- Mode and keys ---------------------------------------------------------

  // Slot mode while the timeline has In/Out marks (and a readable rate), else free.
  function modeFor(ctx) {
    var tl = ctx && ctx.timeline;
    return tl && tl.marks && validFps(tl.fps) ? 'slot' : 'free';
  }

  // One keydown as a player action, or null. In a text field only Esc counts:
  // Enter there is the field's own submit and never places. A held Enter
  // (e.repeat) never places again.
  function keyAction(e, mode) {
    if (!e || typeof e.key !== 'string') return null;
    var k = e.key;
    if (k === 'Escape') return 'close';
    if (k === 'Enter') return e.ctrlKey || e.altKey || e.targetIsField || e.repeat ? null : 'place';
    if (e.targetIsField) return null;
    var lower = k.length === 1 ? k.toLowerCase() : k;
    if (e.ctrlKey || e.metaKey) {
      if (e.altKey || e.shiftKey) return null;
      if (lower === 'f') return 'focusSearch';
      if (lower === 'v') return 'pasteLink';
      return null;
    }
    if (e.altKey) return null;
    switch (lower) {
      case ' ': return 'playPause';
      case 'j': return 'shuttleBack';
      case 'k': return 'stop';
      case 'l': return 'shuttleFwd';
      case 'i': return mode === 'free' ? 'markIn' : null;
      case 'o': return mode === 'free' ? 'markOut' : null;
      case 'ArrowLeft': return e.shiftKey ? 'nudgeBackBig' : 'nudgeBack';
      case 'ArrowRight': return e.shiftKey ? 'nudgeFwdBig' : 'nudgeFwd';
      case '/': return 'focusSearch';
      case '?': return 'help';
      default: return null;
    }
  }

  // The ? overlay, in the approved order.
  var SHORTCUTS = [
    ['Play / pause', 'Space'], ['Shuttle back / stop / forward', 'J  K  L'],
    ['Set In (free mode)', 'I'], ['Set Out (free mode)', 'O'],
    ['Nudge 1 frame', '← →'], ['Nudge 1 second', 'Shift ← →'],
    ['Place (primary action)', 'Enter'], ['Close player', 'Esc'],
    ['Search', 'Ctrl F  /'], ['Paste a link', 'Ctrl V'],
    ['Drag without snapping', 'Alt'], ['This list', '?'],
  ];

  // ---- Readouts ---------------------------------------------------------------

  // Seconds as "0:12.4" (or "1:02:05.5").
  function fmtSec(sec) {
    var t = finite(sec) && sec > 0 ? Math.round(sec * 10) : 0;
    var h = Math.floor(t / 36000);
    var m = Math.floor(t / 600) % 60;
    var s = (t % 600) / 10;
    var ss = s.toFixed(1);
    if (s < 10) ss = '0' + ss;
    return h > 0 ? h + ':' + pad2(m) + ':' + ss : m + ':' + ss;
  }

  // Timeline frames as Resolve shows them: HH:MM:SS:FF, or HH:MM:SS;FF for
  // drop-frame 29.97 / 59.94 (the inverse of timeline-math timecodeToFrames).
  // dropFrame alone does not make a whole-number rate drop frame.
  function tlTimecode(frames, fps, dropFrame) {
    if (!validFps(fps) || !finite(frames)) return '--:--:--:--';
    var base = Math.round(fps);
    var f = Math.max(0, Math.floor(frames));
    var sep = ':';
    if (dropFrame && (base === 30 || base === 60) && Math.abs(fps - base) > 0.001) {
      var drop = base / 15;
      var per10 = Math.round(fps * 600);
      var perMin = base * 60 - drop;
      var d = Math.floor(f / per10);
      var m = f % per10;
      f += drop * 9 * d + (m > drop ? drop * Math.floor((m - drop) / perMin) : 0);
      sep = ';';
    }
    var ff = f % base;
    var total = Math.floor(f / base);
    return pad2(Math.floor(total / 3600)) + ':' + pad2(Math.floor(total / 60) % 60) + ':' + pad2(total % 60) + sep + pad2(ff);
  }

  // The "Timeline slot" box: range, detail line and the one-line readout.
  // opts.track: 'video' (default) names the planned video track (V2), 'audio' the planned
  // audio track (A3, Open Shelf's music and SFX), false none (Open Shelf's GIFs and
  // stickers go on top, not on the lowest free track).
  function slotReadout(tl, opts) {
    var start = tl && finite(tl.startFrame) ? tl.startFrame : 0;
    var marks = tl && tl.marks;
    if (!marks || !validFps(tl.fps)) return { range: '', detail: '', text: '' };
    var range = tlTimecode(start + marks.in, tl.fps, tl.dropFrame) + ' → ' + tlTimecode(start + marks.out, tl.fps, tl.dropFrame);
    var secs = (marks.durationFrames / tl.fps).toFixed(1) + 's';
    var which = opts && opts.track !== undefined ? opts.track : 'video';
    var track = which === 'audio' ? audioTrackLabel(tl.plannedAudioTrack) : which === false ? null : F.trackLabel(tl.plannedTrack);
    return {
      range: range,
      detail: secs + (track ? ' · will place on ' + track : ''),
      text: 'Slot ' + range + ' · ' + secs + (track ? ' · ' + track : ''),
    };
  }

  function audioTrackLabel(planned) {
    var n = planned && typeof planned === 'object' ? planned.trackIndex : planned;
    return finite(n) ? 'A' + n : null;
  }

  function freeReadout(inSec, outSec) {
    var range = 'In ' + fmtSec(inSec) + ' → Out ' + fmtSec(outSec);
    var lengthText = Math.max(0, outSec - inSec).toFixed(1) + 's';
    return { range: range, lengthText: lengthText, text: range + ' · ' + lengthText };
  }

  function codecLabel(codec) {
    if (!codec) return null;
    var c = String(codec).toLowerCase();
    if (/^(avc|h264)/.test(c)) return 'H.264';
    if (/^(hev|hvc|h265|hevc)/.test(c)) return 'H.265';
    if (/^av01|^av1/.test(c)) return 'AV1';
    if (/^vp0?9/.test(c)) return 'VP9';
    if (/^vp0?8/.test(c)) return 'VP8';
    return String(codec).toUpperCase();
  }

  // "Urban Frames · 1:00 · 1080p60 H.264" for a library entry (an Open Shelf entry
  // has a creator instead of a channel).
  function metaLine(entry) {
    var e = entry || {};
    var q = e.height ? e.height + 'p' + (validFps(e.fps) ? Math.round(e.fps) : '') : '';
    var codec = codecLabel(e.codec);
    if (codec) q = q ? q + ' ' + codec : codec;
    return [e.channel || e.creator, F.clock(e.duration), q].filter(Boolean).join(' · ');
  }

  // ---- Open Shelf: stills and looping video -------------------------------------------

  // An image's length on the timeline: exactly the slot when the timeline has In/Out
  // marks, else the imageDurationSec setting (default 5 s).
  function stillDurationSec(settings, marks, tlFps) {
    if (marks && finite(marks.durationFrames) && marks.durationFrames > 0 && validFps(tlFps)) return marks.durationFrames / tlFps;
    var s = settings && settings.imageDurationSec;
    return finite(s) && s > 0 ? s : 5;
  }

  // How many pieces fill slotSec from startSec when the clip repeats from its start
  // (the first piece runs from startSec to the end of the clip). 1 when it fits.
  function loopPieces(clipSec, startSec, slotSec) {
    if (!(finite(clipSec) && clipSec > 0) || !finite(slotSec)) return 1;
    var first = clipSec - Math.max(0, finite(startSec) ? startSec : 0);
    var rest = slotSec - first;
    return rest > 1e-6 ? 1 + Math.ceil(rest / clipSec - 1e-9) : 1;
  }

  // The slot note for a clip that repeats to fill the slot (Open Shelf video, GIFs,
  // stickers, and audio with Loop on), or null when it fits.
  function videoLoopNote(o) {
    var a = o || {};
    var pieces = loopPieces(a.clipSec, a.startSec, a.slotSec);
    return pieces > 1 ? 'Repeats ' + pieces + '× to fill' : null;
  }

  // ---- Placing ------------------------------------------------------------------

  var REASON_MESSAGES = {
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
    PLAYHEAD_UNREADABLE: "Can't read the playhead position — click in the timeline and try again.",
    MODE_CHANGED: 'The timeline marks changed — the player has switched mode. Check it and place again.',
    MARKS_CHANGED: 'The timeline In/Out changed — check the window and place again.',
  };
  // Failures that mean the player showed an out-of-date context: read it again now.
  var STALE_REASONS = { MODE_CHANGED: 1, MARKS_CHANGED: 1, TIMELINE_CHANGED: 1 };
  function refreshesContext(outcome) {
    return !!(outcome && !outcome.ok && STALE_REASONS[outcome.reason]);
  }

  // What the player shows for this context, sent with every Place so the placer
  // can refuse when Resolve has moved on (MODE_CHANGED / MARKS_CHANGED / TIMELINE_CHANGED).
  function placeExpect(ctx) {
    var tl = ctx && ctx.timeline;
    var slot = modeFor(ctx) === 'slot';
    return {
      timelineId: tl && typeof tl.id === 'string' ? tl.id : null,
      mode: slot ? 'slot' : 'free',
      marks: slot ? { in: tl.marks.in, out: tl.marks.out } : null,
    };
  }
  // Failures the user can't fix by changing what's open in Resolve.
  var ERROR_REASONS = { FILE_MISSING: 1, APPEND_FAILED: 1 };

  // A PlaceOutcome as toasts: [{kind: 'success'|'warn'|'error', text}], one per warning.
  function placeMessages(outcome, withAudio) {
    var o = outcome || { ok: false, reason: 'APPEND_FAILED' };
    var out = [];
    if (!o.ok) {
      out.push({ kind: ERROR_REASONS[o.reason] ? 'error' : 'warn', text: REASON_MESSAGES[o.reason] || String(o.reason || 'Placement failed.') });
    } else if (o.mode === 'pool') {
      out.push({ kind: 'success', text: 'Added to Media Pool with In/Out set' });
    } else {
      var text = finite(o.trackIndex) ? 'Placed on V' + o.trackIndex : 'Placed';
      if (withAudio && finite(o.audioTrackIndex)) text += ' + A' + o.audioTrackIndex;
      out.push({ kind: 'success', text: text });
      // A placer that reports shortByFrames puts "Clip ran out ..." in its warnings itself.
      if (!finite(o.shortByFrames) && finite(o.shortBySec) && o.shortBySec > 0) {
        out.push({ kind: 'warn', text: 'Clip ran out ' + o.shortBySec.toFixed(1) + 's early' });
      }
    }
    (Array.isArray(o.warnings) ? o.warnings : []).forEach(function (w) { out.push({ kind: 'warn', text: String(w) }); });
    return out;
  }

  // Why a place action can't run with this context (a tooltip), or null.
  // action: 'slot' | 'playhead' | 'pool'.
  function disabledReason(ctx, action) {
    if (ctx && ctx.timedOut) return REASON_MESSAGES.RESOLVE_BUSY;
    if (!ctx || !ctx.connected || ctx.projectName == null) return REASON_MESSAGES.NO_PROJECT;
    if (action === 'pool') return null;
    var tl = ctx.timeline;
    if (!tl) return REASON_MESSAGES.NO_TIMELINE;
    if (action === 'slot' && !tl.marks) return REASON_MESSAGES.NO_MARKS;
    if (action === 'playhead' && !(typeof tl.playheadFrame === 'number' && Math.floor(tl.playheadFrame) === tl.playheadFrame)) {
      return REASON_MESSAGES.PLAYHEAD_UNREADABLE;
    }
    return null;
  }

  // What to do when a download finishes:
  //   'open'  the download the user just started, while they are idle or still on its card;
  //   'toast' that download, but the user moved on (a field has focus, another
  //           link's card, another clip in the player): offer Open, never steal focus;
  //   'none'  any other job (the queue's usual toast).
  function shouldAutoOpen(o) {
    var a = o || {};
    if (!a.watchedJobId || a.jobId !== a.watchedJobId) return 'none';
    if (a.focusInField || a.playerOpenFor) return 'toast';
    if (a.cardVideoId && a.jobVideoId && a.cardVideoId !== a.jobVideoId) return 'toast';
    return 'open';
  }

  function readyText(title) {
    return (title || 'The clip') + ' is ready';
  }

  // The download height ("Download again") for a file of `height`: the nearest standard bucket.
  var DOWNLOAD_HEIGHTS = [2160, 1440, 1080, 720, 480];
  function downloadHeight(height) {
    if (!finite(height) || height <= 0) return null;
    return DOWNLOAD_HEIGHTS.reduce(function (best, hgt) {
      return Math.abs(hgt - height) < Math.abs(best - height) ? hgt : best;
    }, DOWNLOAD_HEIGHTS[0]);
  }

  var api = {
    slotWindow: slotWindow,
    slotNote: slotNote,
    clipTiming: clipTiming,
    clampWindow: clampWindow,
    snapTo: snapTo,
    snapWindow: snapWindow,
    snapFrame: snapFrame,
    frameWindow: frameWindow,
    clampHandles: clampHandles,
    nudge: nudge,
    modeFor: modeFor,
    keyAction: keyAction,
    SHORTCUTS: SHORTCUTS,
    fmtSec: fmtSec,
    tlTimecode: tlTimecode,
    slotReadout: slotReadout,
    freeReadout: freeReadout,
    codecLabel: codecLabel,
    metaLine: metaLine,
    REASON_MESSAGES: REASON_MESSAGES,
    placeMessages: placeMessages,
    placeExpect: placeExpect,
    refreshesContext: refreshesContext,
    disabledReason: disabledReason,
    downloadHeight: downloadHeight,
    shouldAutoOpen: shouldAutoOpen,
    readyText: readyText,
    stillDurationSec: stillDurationSec,
    videoLoopNote: videoLoopNote,
  };
  if (isNode) module.exports = api;
  else globalThis.ClipGrabberPlayerLogic = api;
})();
