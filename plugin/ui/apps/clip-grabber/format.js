'use strict';

// Pure display formatting for the Clip Grabber screen: timecode, speed/ETA,
// the timeline status line, result chips and download progress passes.
// No DOM, no Node-only APIs.
//
// Loads as CommonJS (node tests) or as a plain <script>, where it attaches
// globalThis.ClipGrabberFormat. Same pattern as apps/clip-grabber/url.js.
(function () {
  var pad2 = function (n) { return (n < 10 ? '0' : '') + n; };
  var validFps = function (fps) { return typeof fps === 'number' && isFinite(fps) && fps > 0; };

  // Frames -> HH:MM:SS:FF, non-drop-frame. Fractional rates (23.976, 29.97,
  // 59.94) count frames on their rounded base, as Resolve's NDF display does.
  function timecode(frames, fps) {
    if (!validFps(fps) || typeof frames !== 'number' || !isFinite(frames)) return '--:--:--:--';
    var base = Math.round(fps);
    var f = Math.max(0, Math.floor(frames));
    var ff = f % base;
    var totalSec = Math.floor(f / base);
    var ss = totalSec % 60;
    var mm = Math.floor(totalSec / 60) % 60;
    var hh = Math.floor(totalSec / 3600);
    return pad2(hh) + ':' + pad2(mm) + ':' + pad2(ss) + ':' + pad2(ff);
  }

  // Seconds -> "9:56" or "1:02:03" (video durations, ETA, the "Start at" field).
  function clock(sec) {
    if (typeof sec !== 'number' || !isFinite(sec) || sec < 0) return null;
    var s = Math.round(sec);
    var h = Math.floor(s / 3600);
    var m = Math.floor(s / 60) % 60;
    var r = s % 60;
    return h > 0 ? h + ':' + pad2(m) + ':' + pad2(r) : m + ':' + pad2(r);
  }

  // Bytes per second -> "8.4 MB/s" (binary units, like yt-dlp reports them).
  function speed(bps) {
    if (typeof bps !== 'number' || !isFinite(bps) || bps <= 0) return null;
    var units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    var v = bps;
    var i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    var text = i === 0 || v >= 100 ? String(Math.round(v)) : v.toFixed(1);
    return text + ' ' + units[i];
  }

  function eta(sec) {
    var c = clock(sec);
    return c === null ? null : c + ' left';
  }

  // "just now", "4 min ago", "2 h ago", "3 d ago".
  function ago(thenMs, nowMs) {
    var d = Math.max(0, (nowMs - thenMs) / 1000);
    if (!isFinite(d) || d < 60) return 'just now';
    if (d < 3600) return Math.floor(d / 60) + ' min ago';
    if (d < 86400) return Math.floor(d / 3600) + ' h ago';
    return Math.floor(d / 86400) + ' d ago';
  }

  // plannedTrack comes from pickTrack ({trackIndex, needsNewTrack}); a bare
  // number is accepted too.
  function trackLabel(planned) {
    var n = planned && typeof planned === 'object' ? planned.trackIndex : planned;
    return typeof n === 'number' && isFinite(n) ? 'V' + n : null;
  }

  // The live line under the preview card. kind: marks | no-marks | disconnected.
  function statusFor(ctx) {
    if (ctx && ctx.timedOut) {
      return { kind: 'disconnected', text: 'Resolve not responding — downloads still work' };
    }
    if (!ctx || !ctx.connected) {
      return { kind: 'disconnected', text: 'Resolve not connected — downloads still work' };
    }
    if (ctx.projectName == null) {
      return { kind: 'disconnected', text: 'No project open — downloads still work' };
    }
    var tl = ctx.timeline;
    if (!tl) return { kind: 'no-marks', text: 'No timeline open — will add to the Media Pool only' };
    if (!tl.marks) return { kind: 'no-marks', text: 'No In/Out marks — will add to the Media Pool only' };
    var parts = ['Timeline In/Out'];
    if (validFps(tl.fps)) {
      var start = typeof tl.startFrame === 'number' ? tl.startFrame : 0;
      parts[0] += ' ' + timecode(start + tl.marks.in, tl.fps) + ' → ' + timecode(start + tl.marks.out, tl.fps);
      parts.push((tl.marks.durationFrames / tl.fps).toFixed(1) + 's');
    }
    var track = trackLabel(tl.plannedTrack);
    if (track) parts.push('will place on ' + track);
    return { kind: 'marks', text: parts.join(' · ') };
  }

  var REASONS = {
    NO_MARKS: 'There were no In/Out marks when you clicked',
    TIMELINE_CHANGED: 'You switched timelines during the download',
    NO_TIMELINE: 'No timeline was open, or it could not be read',
    OFFSET_PAST_END: '"Start at" is past the end of the clip',
    EMPTY_RANGE: 'The In/Out range is empty',
    APPEND_FAILED: 'Resolve did not accept the clip on the timeline',
    PROJECT_CHANGED: 'You switched projects during the download',
  };

  // "Downloading" for the first pass; "Downloading 2/2" once yt-dlp starts a
  // second stream (audio after video). The total is not known up front.
  function downloadLabel(pass) {
    return pass > 1 ? 'Downloading ' + pass + '/' + pass : 'Downloading';
  }

  // Chip for a queue row. kind: neutral | active | ok | warn | bad | action.
  // `action: 'placeAgain'` means the chip is a button. `pass` is the download
  // pass from progressStep (optional).
  function resultChip(job, pass) {
    var s = job && job.status;
    if (s === 'queued') return { kind: 'neutral', text: 'Queued' };
    if (s === 'downloading') return { kind: 'active', text: downloadLabel(pass || 1) };
    if (s === 'converting') return { kind: 'active', text: 'Converting' };
    if (s === 'importing') return { kind: 'active', text: 'Importing' };
    if (s === 'cancelled') return { kind: 'neutral', text: 'Cancelled' };
    if (s === 'error') {
      if (job.code === 'FILE_MISSING') {
        return { kind: 'action', action: 'downloadAgain', text: 'Download again', tooltip: job.message || null };
      }
      return { kind: 'bad', text: job.message || 'Failed', tooltip: job.message || null };
    }
    if (s !== 'done') return { kind: 'neutral', text: String(s || '') };

    var placed = job.result && job.result.placed;
    if (!placed) return { kind: 'neutral', text: 'Saved' };
    if (placed.placed) {
      var t = trackLabel(placed.trackIndex);
      return { kind: 'ok', text: t ? 'Placed on ' + t : 'Placed' };
    }
    switch (placed.reason) {
      case 'NO_MARKS':
        return { kind: 'neutral', text: 'In Media Pool', tooltip: REASONS.NO_MARKS };
      case 'TIMELINE_CHANGED': {
        var name = job.timelineName || placed.timelineName;
        return {
          kind: 'action',
          action: 'placeAgain',
          text: name ? 'Place on ' + name : 'Place on timeline',
          tooltip: REASONS.TIMELINE_CHANGED + '. Switch back to it, then click to place the clip at its In/Out.',
        };
      }
      case 'PROJECT_CHANGED': {
        var proj = placed.projectName || 'the project';
        return {
          kind: 'warn',
          action: 'importInto',
          text: 'Saved — open ' + proj + ' to import',
          actionText: 'Import into ' + proj,
          projectName: placed.projectName || null,
          tooltip: REASONS.PROJECT_CHANGED + '. The file is saved; open ' + proj + ' in Resolve, then import it.',
        };
      }
      case 'OFFSET_PAST_END':
        return { kind: 'warn', text: 'Start is past the end', tooltip: 'In Media Pool. ' + REASONS.OFFSET_PAST_END };
      default:
        return { kind: 'neutral', text: 'In Media Pool', tooltip: REASONS[placed.reason] || placed.reason || null };
    }
  }

  // One progress update for one job. prev is the last returned state (or null).
  // Returns {phase, pass, max}: `max` is what the bar shows.
  // - A new phase (downloading -> converting -> importing) starts over at pass 1.
  // - Within a phase the bar never moves backwards...
  // - ...except in 'downloading', where a drop of more than 30 points below the
  //   max means yt-dlp started its next stream: a new pass, starting from there.
  var NEW_PASS_DROP = 30;
  function progressStep(prev, phase, percent) {
    var p = typeof percent === 'number' && isFinite(percent) ? Math.min(100, Math.max(0, percent)) : null;
    if (!prev || prev.phase !== phase) return { phase: phase, pass: 1, max: p };
    if (p === null) return prev;
    if (phase === 'downloading' && prev.max !== null && prev.max - p > NEW_PASS_DROP) {
      return { phase: phase, pass: prev.pass + 1, max: p };
    }
    return { phase: phase, pass: prev.pass, max: prev.max === null || p > prev.max ? p : prev.max };
  }

  // progressStep per job id.
  function createProgressTracker() {
    var seen = Object.create(null);
    return {
      update: function (id, phase, percent) {
        seen[id] = progressStep(seen[id] || null, phase, percent);
        return seen[id];
      },
      forget: function (id) { delete seen[id]; },
    };
  }

  // Probe errors that usually mean yt-dlp is out of date.
  function suggestsUpdate(message) {
    return /update|outdated|unable to extract|nsig|signature|sign in to confirm|http error 403|refused/i.test(String(message || ''));
  }

  // First link in a drop: text/uri-list (one URL per line, '#' lines are
  // comments), else the first line of text/plain. '' when there is none.
  function droppedText(uriList, plain) {
    var lines = String(uriList || '').split(/\r?\n/).map(function (l) { return l.trim(); })
      .filter(function (l) { return l && l.charAt(0) !== '#'; });
    if (lines.length) return lines[0];
    var t = String(plain || '').trim();
    return t ? t.split(/\r?\n/)[0].trim() : '';
  }

  // Quality key for downloading a history height again: standard heights
  // as-is, anything else (a non-standard 'best') as 'best'.
  var STANDARD_HEIGHTS = [2160, 1440, 1080, 720, 480];
  function requeueQuality(height) {
    return STANDARD_HEIGHTS.indexOf(height) !== -1 ? height : 'best';
  }

  var HDR_TIP = 'Only an HDR version exists at this quality; colours may look washed out on an SDR timeline';
  // Tooltip for a quality pill (null when there is nothing to say).
  function qualityTitle(o) {
    if (!o || !o.available) return 'Not available for this video';
    var tips = [];
    if (o.converts) tips.push('Needs converting from VP9 — takes longer');
    if (o.hdr) tips.push(HDR_TIP);
    return tips.length ? tips.join('. ') : null;
  }

  // Resolves like `promise`, or rejects with Error('TIMEOUT') after `ms`.
  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('TIMEOUT')); }, ms);
      Promise.resolve(promise).then(
        function (v) { clearTimeout(timer); resolve(v); },
        function (e) { clearTimeout(timer); reject(e); });
    });
  }

  // Per-key in-flight guard for buttons that start work (re-place, download).
  // run(key, fn) calls fn() unless that key is busy, and returns its promise
  // (or null when it was ignored). The key stays busy until the promise settles
  // and at least minMs has passed, so a fast IPC round trip still swallows the
  // second click of a double-click.
  function createInFlight(minMs) {
    var busy = Object.create(null);
    var hold = typeof minMs === 'number' ? minMs : 0;
    return {
      busy: function (key) { return !!busy[key]; },
      run: function (key, fn) {
        if (busy[key]) return null;
        busy[key] = true;
        var started = Date.now();
        var release = function () {
          var left = hold - (Date.now() - started);
          if (left > 0) setTimeout(function () { delete busy[key]; }, left);
          else delete busy[key];
        };
        var p;
        try { p = Promise.resolve(fn()); } catch (err) { p = Promise.reject(err); }
        p.then(release, release);
        return p;
      },
    };
  }

  var api = {
    timecode: timecode,
    clock: clock,
    speed: speed,
    eta: eta,
    ago: ago,
    trackLabel: trackLabel,
    statusFor: statusFor,
    resultChip: resultChip,
    downloadLabel: downloadLabel,
    progressStep: progressStep,
    createProgressTracker: createProgressTracker,
    suggestsUpdate: suggestsUpdate,
    withTimeout: withTimeout,
    createInFlight: createInFlight,
    droppedText: droppedText,
    requeueQuality: requeueQuality,
    qualityTitle: qualityTitle,
    HDR_TIP: HDR_TIP,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ClipGrabberFormat = api;
})();
