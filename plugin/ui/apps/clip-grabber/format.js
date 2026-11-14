'use strict';

// Pure display formatting for the Clip Grabber screen: timecode, speed/ETA,
// the timeline status line, result chips, the progress clamp and the
// download-folder preview. No DOM, no Node-only APIs.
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
  };

  // Chip for a queue row. kind: neutral | active | ok | warn | bad | action.
  // `action: 'placeAgain'` means the chip is a button.
  function resultChip(job) {
    var s = job && job.status;
    if (s === 'queued') return { kind: 'neutral', text: 'Queued' };
    if (s === 'downloading') return { kind: 'active', text: 'Downloading' };
    if (s === 'converting') return { kind: 'active', text: 'Converting' };
    if (s === 'importing') return { kind: 'active', text: 'Importing' };
    if (s === 'cancelled') return { kind: 'neutral', text: 'Cancelled' };
    if (s === 'error') return { kind: 'bad', text: job.message || 'Failed', tooltip: job.message || null };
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
      case 'TIMELINE_CHANGED':
        return {
          kind: 'action',
          action: 'placeAgain',
          text: placed.timelineName ? 'Place on ' + placed.timelineName : 'Place on timeline',
          tooltip: REASONS.TIMELINE_CHANGED + '. Places it on the current timeline at its In/Out.',
        };
      case 'OFFSET_PAST_END':
        return { kind: 'warn', text: 'Start is past the end', tooltip: 'In Media Pool. ' + REASONS.OFFSET_PAST_END };
      default:
        return { kind: 'neutral', text: 'In Media Pool', tooltip: REASONS[placed.reason] || placed.reason || null };
    }
  }

  // yt-dlp's percent restarts for each stream and can jump. The bar never
  // moves backwards within one job+phase; a new phase starts from its own value.
  function createProgressClamp() {
    var seen = Object.create(null);
    return {
      value: function (id, phase, percent) {
        var rec = seen[id];
        var p = typeof percent === 'number' && isFinite(percent) ? Math.min(100, Math.max(0, percent)) : null;
        if (!rec || rec.phase !== phase) {
          rec = seen[id] = { phase: phase, max: p };
          return p;
        }
        if (p !== null && (rec.max === null || p > rec.max)) rec.max = p;
        return rec.max;
      },
      forget: function (id) { delete seen[id]; },
    };
  }

  // Mirrors core/paths.js (sanitizeFilename + resolveDestination) for display
  // only; the main process decides the real folder. Windows paths.
  var RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
  // eslint-disable-next-line no-control-regex
  var ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;
  function stripTrailing(s) { return s.replace(/[. ]+$/, ''); }
  function sanitizeFilename(name) {
    var s = String(name == null ? '' : name).replace(ILLEGAL, ' ').replace(/\s+/g, ' ').trim();
    s = stripTrailing(s);
    if (RESERVED.test(s)) s = '_' + s;
    if (s.length > 120) {
      s = s.slice(0, 120);
      var last = s.charCodeAt(s.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
      s = stripTrailing(s);
    }
    return s || 'clip';
  }
  function joinWin(dir, name) {
    var d = String(dir).replace(/\//g, '\\').replace(/\\+$/, '');
    return d + '\\' + name;
  }
  function destinationFor(o) {
    if (o.override) return o.override;
    if (o.projectMediaLocation) return joinWin(o.projectMediaLocation, o.binName || 'YouTube B-Roll');
    return joinWin(o.globalRoot, sanitizeFilename(o.projectName));
  }

  // Probe errors that usually mean yt-dlp is out of date.
  function suggestsUpdate(message) {
    return /update|outdated|unable to extract|nsig|signature|sign in to confirm|http error 403|refused/i.test(String(message || ''));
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
    createProgressClamp: createProgressClamp,
    sanitizeFilename: sanitizeFilename,
    destinationFor: destinationFor,
    suggestsUpdate: suggestsUpdate,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ClipGrabberFormat = api;
})();
