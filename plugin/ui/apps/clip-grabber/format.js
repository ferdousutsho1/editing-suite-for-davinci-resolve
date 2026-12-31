'use strict';

// Pure display formatting for the Clip Grabber screen: timecode, speed/ETA,
// the timeline status line, queue chips, download progress passes, and the
// quality list and search helpers (sizes, views, duration filter, preselect),
// and the Library helpers (tags, toolbar options and filters, grid keys).
// No DOM, no Node-only APIs.
//
// Loads as CommonJS (node tests) or as a plain <script>, where it attaches
// globalThis.ClipGrabberFormat. Same pattern as apps/clip-grabber/url.js.
(function () {
  var isNode = typeof module !== 'undefined' && module.exports;
  // licence.js loads before this file in the pages.
  var Lic = isNode ? require('../../../apps/open-shelf/licence.js') : globalThis.OpenShelfLicence;
  var pad2 =function (n) { return (n < 10 ? '0' : '') + n; };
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

  // ---- Library ----------------------------------------------------------------

  // The library's tag rules (core/library.js normalizeTags), for inline messages.
  var MAX_TAG_LENGTH = 40;
  var MAX_TAGS = 20;
  var NO_PROJECT = 'No project';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Adds `more` to `tags`: trimmed, empties dropped, case-insensitive duplicates skipped.
  function mergeTags(tags, more) {
    var out = [];
    var seen = {};
    (Array.isArray(tags) ? tags : []).concat(Array.isArray(more) ? more : []).forEach(function (t) {
      if (typeof t !== 'string') return;
      var v = t.trim();
      var key = v.toLowerCase();
      if (!v || seen[key]) return;
      seen[key] = true;
      out.push(v);
    });
    return out;
  }

  // What the user typed in a tag field: 'drone, City ,drone' -> ['drone', 'City'].
  function parseTagInput(text) {
    return typeof text === 'string' ? mergeTags([], text.split(',')) : [];
  }

  // Why the library would refuse these tags, or null.
  function tagsProblem(tags) {
    var list = Array.isArray(tags) ? tags : [];
    if (list.some(function (t) { return String(t).trim().length > MAX_TAG_LENGTH; })) {
      return 'A tag can be up to ' + MAX_TAG_LENGTH + ' characters.';
    }
    if (list.length > MAX_TAGS) return 'A clip can have up to ' + MAX_TAGS + ' tags.';
    return null;
  }

  // Elements where typing belongs to the element, so single-key shortcuts and
  // Ctrl+V stay out. Checkboxes, radios and buttons are not text fields.
  var TEXT_INPUTS = ['text', 'search', 'url', 'email', 'number', 'password'];
  function isTextField(el) {
    if (!el || typeof el !== 'object') return false;
    if (el.isContentEditable === true) return true;
    if (el.isContentEditable === undefined && typeof el.getAttribute === 'function') {
      var ce = el.getAttribute('contenteditable');
      if (ce === '' || ce === 'true') return true;
    }
    var tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    return TEXT_INPUTS.indexOf(String(el.type || 'text').toLowerCase()) !== -1;
  }

  var byLabel = function (a, b) { return a.label.toLowerCase() < b.label.toLowerCase() ? -1 : a.label.toLowerCase() > b.label.toLowerCase() ? 1 : 0; };

  // The toolbar's select options, from the whole library. Project values are
  // 'p:<name>' or 'none' (no project); heights and tags are their own values.
  function libraryOptions(entries) {
    var list = Array.isArray(entries) ? entries : [];
    var projects = {};
    var noProject = false;
    var heights = {};
    var tags = {};
    var keys = {};
    list.forEach(function (e) {
      if (!e) return;
      if (typeof e.project === 'string' && e.project) projects[e.project] = true;
      else noProject = true;
      if (typeof e.height === 'number' && isFinite(e.height) && e.height > 0) heights[e.height] = true;
      if (musicKeyOf(e)) keys[musicKeyOf(e).name] = musicKeyOf(e);
      (Array.isArray(e.tags) ? e.tags : []).forEach(function (t) {
        if (typeof t !== 'string' || !t.trim()) return;
        var key = t.trim().toLowerCase();
        if (!tags[key]) tags[key] = t.trim();
      });
    });
    var p = Object.keys(projects).map(function (n) { return { value: 'p:' + n, label: n }; }).sort(byLabel);
    if (noProject && list.length) p.push({ value: 'none', label: NO_PROJECT });
    return {
      projects: p,
      heights: Object.keys(heights).map(Number).sort(function (a, b) { return b - a; })
        .map(function (n) { return { value: String(n), label: n + 'p' }; }),
      keys: Object.keys(keys).map(function (k) { return { value: k, label: k + ' (' + keys[k].camelot + ')' }; }).sort(byLabel),
      tags: Object.keys(tags).map(function (k) { return { value: tags[k], label: tags[k] }; }).sort(byLabel),
    };
  }

  // The toolbar's values ({query, project, height, tag}, as the fields hold them)
  // as library:list filters. Empty values are left out.
  function libraryFilters(v) {
    var o = v || {};
    var out = {};
    var q = typeof o.query === 'string' ? o.query.trim() : '';
    if (q) out.query = q;
    if (o.project === 'none') out.project = null;
    else if (typeof o.project === 'string' && o.project.indexOf('p:') === 0 && o.project.length > 2) out.project = o.project.slice(2);
    var hgt = typeof o.height === 'string' && /^\d+$/.test(o.height) ? Number(o.height) : null;
    if (hgt) out.height = hgt;
    if (typeof o.tag === 'string' && o.tag) out.tag = o.tag;
    if (optionValue(LIBRARY_TYPES, o.type)) out.kind = o.type;
    if (optionValue(LIBRARY_LICENCES, o.licence)) out.badge = o.licence;
    return out;
  }

  // The Library's Type filter: the suite's categories (core/categories.js) in order, as
  // the Library names them; and its Licence filter: library:list's badges.
  var LIBRARY_TYPES = [['broll', 'B-roll'], ['music', 'Music'], ['sfx', 'SFX'], ['video', 'Videos'], ['image', 'Images'], ['gif', 'GIFs'], ['sticker', 'Stickers']];
  var LIBRARY_LICENCES = [['free', 'No credit needed'], ['credit', 'Credit required'], ['nc', 'Non-commercial'], ['unknown', 'Unknown']];
  var BADGE_SHORT = { free: 'No credit', credit: 'Credit', nc: 'Non-commercial', unknown: 'Unknown' };
  function optionValue(list, v) {
    return typeof v === 'string' && list.some(function (o) { return o[0] === v; });
  }

  // An entry's Type label; an entry saved before the suite had other apps is B-roll.
  function libraryTypeLabel(kind) {
    var k = kind == null ? 'broll' : kind;
    var row = LIBRARY_TYPES.filter(function (t) { return t[0] === k; })[0];
    return row ? row[1] : '';
  }

  // An entry's licence badge {badge, short, label}: 'unknown' when no licence was recorded
  // (Clip Grabber clips), else licence.js classify (core/library.js badgeOf).
  function libraryBadge(entry) {
    var lic = entry && entry.licence;
    if (lic == null) return { badge: 'unknown', short: BADGE_SHORT.unknown, label: 'Licence unknown' };
    var c = Lic.classify(lic);
    return { badge: c.badge, short: BADGE_SHORT[c.badge], label: c.label };
  }

  // The duration filter options, shared by Search and the Library toolbar.
  var LENGTHS = [['any', 'Any length'], ['short', 'Under 4 min'], ['medium', '4–20 min'], ['long', 'Over 20 min']];

  function musicKeyOf(e) {
    var k = e && e.music && e.music.key;
    return k && typeof k.name === 'string' ? k : null;
  }

  // "A minor 82% · 120 BPM" for a piece of music ('' when neither was heard): the percentage
  // is how likely the key is right. musicDetail says it in full, for the drawer and the player's tooltip.
  function musicLabel(e) {
    var k = musicKeyOf(e);
    var bpm = e && e.music && e.music.bpm;
    return [k ? k.name + percentText(k, ' ') : '', bpm ? bpm + ' BPM' : ''].filter(Boolean).join(' · ');
  }
  function percentText(k, before, after) {
    return k.percent ? before + k.percent + '%' + (after || '') : '';
  }
  function musicDetail(e) {
    if (!e || !e.music) return '';
    var k = musicKeyOf(e);
    var text = k ? 'Key: ' + k.name + ' (Camelot ' + k.camelot + ')' : 'No clear key';
    if (k && k.percent) text += ', ' + k.percent + '% sure';
    if (k && k.alt && k.alt.percent >= 5) text += ', could also be ' + k.alt.name + percentText(k.alt, ' (', ')');
    return text + ' · ' + (e.music.bpm ? 'about ' + e.music.bpm + ' BPM' : 'no steady beat');
  }

  // Project Music: files at least this long are taken for music, not sound effects.
  var MUSIC_MIN_SEC = 20;
  // The files "Find key and BPM" still has to do (an unknown length counts as music).
  function musicToFind(items) {
    return items.filter(function (i) { return i.status === 'none' && !(i.durationSec < MUSIC_MIN_SEC && i.durationSec !== null); });
  }
  // Every word must be found in the name, the bin or the key and tempo.
  function filterProjectMusic(items, query) {
    var words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter(function (i) {
      var k = musicKeyOf(i);
      var text = [i.name, i.bin, musicLabel(i), k ? k.camelot : ''].join(' ').toLowerCase();
      return words.every(function (w) { return text.indexOf(w) !== -1; });
    });
  }

  // The Library's duration and key filters run here, on the listed entries, so the length
  // buckets are exactly Search's (filterByDuration); library:list has no limit,
  // so nothing is cut off before it. Unknown durations show only under Any.
  function filterLibrary(entries, v) {
    var bucket = v && typeof v.duration === 'string' ? v.duration : '';
    var key = v && typeof v.key === 'string' ? v.key : '';
    var list = (Array.isArray(entries) ? entries : []).filter(function (e) {
      return !key || (musicKeyOf(e) || {}).name === key;
    });
    return filterByDuration(list, bucket || 'any');
  }

  function hasLibraryFilters(v) {
    var d = v && v.duration;
    return Object.keys(libraryFilters(v)).length > 0 || !!(v && v.key) || (typeof d === 'string' && d !== '' && d !== 'any');
  }

  // "8 clips across 3 projects" (projects with a name).
  function librarySummary(entries) {
    var list = Array.isArray(entries) ? entries : [];
    if (!list.length) return 'No clips yet';
    var names = {};
    list.forEach(function (e) { if (e && typeof e.project === 'string' && e.project) names[e.project] = true; });
    var n = Object.keys(names).length;
    var clips = list.length + (list.length === 1 ? ' clip' : ' clips');
    return n ? clips + ' across ' + n + (n === 1 ? ' project' : ' projects') : clips;
  }

  // A card's second line: "1:00 · Editing Suite".
  function libraryMeta(e) {
    var o = e || {};
    return [formatDuration(o.duration), o.project || NO_PROJECT].filter(Boolean).join(' · ');
  }

  // "12 Nov", or "3 Jan 2025" when not this year (local time).
  function addedDate(iso, nowMs) {
    if (typeof iso !== 'string' || !iso) return null;
    var d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    var now = new Date(typeof nowMs === 'number' ? nowMs : Date.now());
    var s = d.getDate() + ' ' + MONTHS[d.getMonth()];
    return d.getFullYear() === now.getFullYear() ? s : s + ' ' + d.getFullYear();
  }

  // Arrow keys in a grid of `count` cards, `cols` per row: the new index, or null
  // for a key that does not move.
  function gridMove(index, key, count, cols) {
    if (!(count > 0)) return null;
    var c = Math.max(1, Math.floor(cols) || 1);
    var i = Math.min(Math.max(0, index | 0), count - 1);
    var last = count - 1;
    switch (key) {
      case 'ArrowRight': return Math.min(last, i + 1);
      case 'ArrowLeft': return Math.max(0, i - 1);
      case 'ArrowDown': return i + c <= last ? i + c : (Math.floor(i / c) < Math.floor(last / c) ? last : i);
      case 'ArrowUp': return i - c >= 0 ? i - c : i;
      case 'Home': return 0;
      case 'End': return last;
      default: return null;
    }
  }

  // Resolve's clip and marker colours: the lists settings:update accepts (ipc.js).
  var CLIP_COLORS = ['Orange', 'Apricot', 'Yellow', 'Lime', 'Olive', 'Green', 'Teal', 'Navy', 'Blue', 'Purple', 'Violet', 'Pink', 'Tan', 'Beige', 'Brown', 'Chocolate'];
  var MARKER_COLORS = ['Blue', 'Cyan', 'Green', 'Yellow', 'Red', 'Pink', 'Purple', 'Fuchsia', 'Rose', 'Lavender', 'Sky', 'Mint', 'Lemon', 'Sand', 'Cocoa', 'Cream'];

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
    parseTagInput: parseTagInput,
    mergeTags: mergeTags,
    tagsProblem: tagsProblem,
    isTextField: isTextField,
    libraryOptions: libraryOptions,
    libraryFilters: libraryFilters,
    hasLibraryFilters: hasLibraryFilters,
    filterLibrary: filterLibrary,
    LENGTHS: LENGTHS,
    LIBRARY_TYPES: LIBRARY_TYPES,
    LIBRARY_LICENCES: LIBRARY_LICENCES,
    libraryTypeLabel: libraryTypeLabel,
    libraryBadge: libraryBadge,
    librarySummary: librarySummary,
    libraryMeta: libraryMeta,
    musicLabel: musicLabel,
    musicDetail: musicDetail,
    musicToFind: musicToFind,
    filterProjectMusic: filterProjectMusic,
    addedDate: addedDate,
    gridMove: gridMove,
    CLIP_COLORS: CLIP_COLORS,
    MARKER_COLORS: MARKER_COLORS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ClipGrabberFormat = api;
})();
