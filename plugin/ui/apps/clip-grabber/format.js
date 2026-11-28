'use strict';

// Pure display formatting for the Clip Grabber screen: timecode, speed/ETA,
// the timeline status line, queue chips, download progress passes, and the
// quality list and search helpers (sizes, views, duration filter, preselect).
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

  // Seconds -> "9:56" or "1:02:03" (video durations, ETA); null when unknown.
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
    if (!tl) return { kind: 'no-marks', text: 'No timeline open — the player can add clips to the Media Pool' };
    if (!tl.marks) return { kind: 'no-marks', text: 'No In/Out marks — the player places at the playhead' };
    var parts = ['Timeline In/Out'];
    if (validFps(tl.fps)) {
      var start = typeof tl.startFrame === 'number' ? tl.startFrame : 0;
      parts[0] += ' ' + timecode(start + tl.marks.in, tl.fps) + ' → ' + timecode(start + tl.marks.out, tl.fps);
      parts.push((tl.marks.durationFrames / tl.fps).toFixed(1) + 's');
    }
    return { kind: 'marks', text: parts.join(' · ') };
  }

  // "Downloading" for the first pass; "Downloading 2/2" once yt-dlp starts a
  // second stream (audio after video). The total is not known up front.
  function downloadLabel(pass) {
    return pass > 1 ? 'Downloading ' + pass + '/' + pass : 'Downloading';
  }

  // Chip for a queue row. kind: neutral | active | bad. `pass` is the download
  // pass from progressStep (optional). Downloads never place (v2): a finished
  // job is in the library, and the queue row offers Open (the player).
  function resultChip(job, pass) {
    var s = job && job.status;
    if (s === 'queued') return { kind: 'neutral', text: 'Queued' };
    if (s === 'downloading') return { kind: 'active', text: downloadLabel(pass || 1) };
    if (s === 'converting') return { kind: 'active', text: 'Converting' };
    if (s === 'cancelled') return { kind: 'neutral', text: 'Cancelled' };
    if (s === 'error') return { kind: 'bad', text: job.message || 'Failed', tooltip: job.message || null };
    if (s === 'done') return { kind: 'neutral', text: 'Saved' };
    return { kind: 'neutral', text: String(s || '') };
  }

  // One progress update for one job. prev is the last returned state (or null).
  // Returns {phase, pass, max}: `max` is what the bar shows.
  // - A new phase (downloading -> converting) starts over at pass 1.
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

  // Tooltips for the quality list's tags (HDR: the approved mockup sentence).
  var HDR_TIP = 'Only an HDR version exists at this quality; colours may look washed out on an SDR timeline';
  var CONVERTS_TIP = 'Needs converting from VP9 — takes longer';

  // Rounds to at most `digits` decimals and drops trailing zeros: 1.40 -> "1.4".
  var trimmed = function (v, digits) { return String(Number(v.toFixed(digits))); };
  var isCount = function (n) { return typeof n === 'number' && isFinite(n) && n >= 0; };

  // Bytes -> "182 MB", "1.4 GB", "~1.21 GB" (approx). Decimal units, like file
  // sizes in Explorer's details pane are usually quoted. '' when unknown.
  var BYTE_UNITS = [['B', 0], ['KB', 0], ['MB', 1], ['GB', 2], ['TB', 2]];
  function formatBytes(n, approx) {
    if (!isCount(n)) return '';
    var i = 0;
    var v = n;
    while (v >= 1000 && i < BYTE_UNITS.length - 1) { v /= 1000; i++; }
    // Below 10 a unit keeps its decimals (5.4 MB, 1.21 GB); from 10 up one fewer (12.3 GB, 182 MB).
    var digits = v >= 10 ? Math.max(0, BYTE_UNITS[i][1] - 1) : BYTE_UNITS[i][1];
    var text = trimmed(v, digits);
    if (Number(text) >= 1000 && i < BYTE_UNITS.length - 1) { i++; text = trimmed(v / 1000, BYTE_UNITS[i][1]); }
    return (approx ? '~' : '') + text + ' ' + BYTE_UNITS[i][0];
  }

  // A quality-list entry ({label, codecLabel, sizeBytes, sizeApprox} from the
  // probe) as its columns: ['1080p60', 'H.264', '~182 MB'], unknown parts left out.
  function qualityParts(q) {
    if (!q) return [];
    var label = q.label || (typeof q.height === 'number' ? q.height + 'p' : '');
    return [label, q.codecLabel || '', formatBytes(q.sizeBytes, q.sizeApprox)].filter(Boolean);
  }
  // ...and as one line: '1080p60 · H.264 · ~182 MB'.
  function qualityLine(q) {
    return qualityParts(q).join(' · ');
  }

  // View counts the way YouTube shows them: "312K views", "1.2M views".
  var VIEW_UNITS = [['', 1], ['K', 1e3], ['M', 1e6], ['B', 1e9]];
  function formatViews(n) {
    if (!isCount(n)) return '';
    var c = Math.round(n);
    if (c < 1000) return c + (c === 1 ? ' view' : ' views');
    var i = 1;
    while (i < VIEW_UNITS.length - 1 && c >= VIEW_UNITS[i + 1][1]) i++;
    var v = c / VIEW_UNITS[i][1];
    var text = trimmed(v, v >= 10 ? 0 : 1);
    // 999,999 rounds to "1000K": say "1M" instead.
    if (Number(text) >= 1000 && i < VIEW_UNITS.length - 1) { i++; text = trimmed(c / VIEW_UNITS[i][1], 1); }
    return text + VIEW_UNITS[i][0] + ' views';
  }

  // Seconds -> "9:56" or "1:02:03"; '' when unknown.
  function formatDuration(sec) {
    return clock(sec) || '';
  }

  // The search duration filter: 'any' | 'short' (< 240 s) | 'medium' (240–1200 s,
  // both inclusive) | 'long' (> 1200 s). Unknown durations only pass 'any'.
  // DUPLICATE of filterByDuration in apps/clip-grabber/search.js (a main-process
  // CommonJS module the sandboxed renderer cannot load); keep the boundaries in
  // step. tests/ui-format.test.js checks both give the same answers.
  var SHORT_MAX_SEC = 240;
  var MEDIUM_MAX_SEC = 1200;
  function filterByDuration(results, bucket) {
    var list = Array.isArray(results) ? results : [];
    if (!bucket || bucket === 'any') return list;
    return list.filter(function (r) {
      var d = r ? r.duration : null;
      if (typeof d !== 'number' || !isFinite(d)) return false;
      if (bucket === 'short') return d < SHORT_MAX_SEC;
      if (bucket === 'medium') return d >= SHORT_MAX_SEC && d <= MEDIUM_MAX_SEC;
      if (bucket === 'long') return d > MEDIUM_MAX_SEC;
      return true;
    });
  }

  // Search pages joined by videoId: a later page can repeat a video (YouTube's
  // order shifts between fetches); the copy already shown stays where it is.
  function mergeResults(shown, more) {
    var out = [];
    var seen = Object.create(null);
    [shown, more].forEach(function (list) {
      (Array.isArray(list) ? list : []).forEach(function (r) {
        if (!r || typeof r.videoId !== 'string' || !r.videoId || seen[r.videoId]) return;
        seen[r.videoId] = true;
        out.push(r);
      });
    });
    return out;
  }

  // The quality row to preselect after a probe: the stored default height when
  // the video has it, else the nearest lower height, else (or for 'best' or
  // nothing stored) the highest. Returns a height, or null for an empty list.
  function preselectQuality(qualities, storedHeight) {
    var heights = (Array.isArray(qualities) ? qualities : [])
      .map(function (q) { return q && q.height; })
      .filter(function (hgt) { return typeof hgt === 'number' && isFinite(hgt); })
      .sort(function (a, b) { return b - a; });
    if (!heights.length) return null;
    var want = typeof storedHeight === 'string' && /^\d+$/.test(storedHeight) ? Number(storedHeight) : storedHeight;
    if (typeof want !== 'number' || !isFinite(want)) return heights[0];
    var lower = heights.filter(function (hgt) { return hgt <= want; });
    return lower.length ? lower[0] : heights[0];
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
    HDR_TIP: HDR_TIP,
    CONVERTS_TIP: CONVERTS_TIP,
    formatBytes: formatBytes,
    qualityParts: qualityParts,
    qualityLine: qualityLine,
    formatViews: formatViews,
    formatDuration: formatDuration,
    filterByDuration: filterByDuration,
    mergeResults: mergeResults,
    preselectQuality: preselectQuality,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ClipGrabberFormat = api;
})();
