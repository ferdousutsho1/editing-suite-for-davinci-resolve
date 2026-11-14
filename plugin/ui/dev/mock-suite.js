'use strict';

// DEV ONLY. A fake window.suite for previewing the UI in a plain browser
// (plugin/ui/preview.html). main.js never loads this file.
// Query params: ?setup=1 (yt-dlp missing), ?setup=ffmpeg (yt-dlp, ffmpeg and node missing), ?ctx=nomarks|off|hang|slow,
// ?result=changed|short|nomarks|project|missing, ?hdr=1 (2160p/Best are HDR-only).
// ?result=changed snapshots a timeline other than the current one, so
// "Place on Edit B" answers SWITCH_TIMELINE.
// ?result=project finishes Download & Import jobs with PROJECT_CHANGED for
// "Client Edit"; switch projects from the console with __mock.setProject('Client Edit').
// ?result=missing makes Recent re-imports fail with FILE_MISSING ("Download again").
// ?ctx=slow answers context() with stale: true (the main-side timeout path).
(function () {
  var q = new URLSearchParams(location.search);
  var wait = function (ms, v) { return new Promise(function (r) { setTimeout(function () { r(v); }, ms); }); };
  var clone = function (v) { return JSON.parse(JSON.stringify(v)); };
  var ID = 'aqz-KE-bpKQ';
  var THUMB = 'https://i.ytimg.com/vi/' + ID + '/hqdefault.jpg';

  var tools = { ytdlp: q.get('setup') ? null : 'C:\\Users\\USER\\AppData\\Local\\EditingSuite\\bin\\yt-dlp.exe',
    ffmpeg: q.get('setup') === 'ffmpeg' ? null : 'C:\\ffmpeg\\bin\\ffmpeg.exe',
    node: q.get('setup') === 'ffmpeg' ? null : 'C:\\Program Files\\nodejs\\node.exe' };
  var media = 'C:\\Users\\USER\\DaVinci Resolve Media';
  var hist = function (title, h, at) {
    return { videoId: ID, url: 'https://www.youtube.com/watch?v=' + ID, title: title, channel: 'Blender', thumbnail: THUMB,
      height: h, path: media + '\\Editing Suite\\YouTube B-Roll\\' + title + ' [' + ID + '] ' + h + 'p.mp4', project: 'Editing Suite', at: at };
  };
  var settings = {
    quality: 1080, globalRoot: 'C:\\Users\\USER\\Documents\\Editing Suite\\Downloads', projectFolders: {},
    bringAudio: false, binName: 'YouTube B-Roll', watchClipboard: true,
    history: [hist('Big Buck Bunny 60fps 4K', 1080, '2026-11-14T10:00:00Z'), hist('Rainy window close-up', 2160, '2026-11-13T10:00:00Z'),
      hist('City timelapse dusk', 1440, '2026-11-12T10:00:00Z'), hist('Coffee pour slow motion', 720, '2026-11-11T10:00:00Z')],
  };
  var ctxMode = q.get('ctx');
  var projectName = 'Editing Suite';
  var version = '2026.11.02';
  var context = function () {
    if (ctxMode === 'off') return { connected: false, projectName: null, projectMediaLocation: null, timeline: null };
    return { connected: true, projectName: projectName, projectMediaLocation: media, stale: ctxMode === 'slow' ? true : undefined, timeline: {
      id: 'tl-1', name: 'Timeline 1', fps: 24, startFrame: 86400,
      marks: ctxMode === 'nomarks' ? null : { in: 100, out: 219, durationFrames: 120 },
      plannedTrack: ctxMode === 'nomarks' ? null : { trackIndex: 2, needsNewTrack: false } } };
  };

  var hdr = q.get('hdr') === '1';
  var probes = [];
  var jobs = [];
  var listeners = [];
  var emit = function () { var j = clone(jobs); listeners.forEach(function (fn) { fn(j); }); };

  // Two download passes (video, then audio: percent restarts), optional
  // convert, import, then a result picked by ?result=.
  function run(job, steps) {
    var i = 0;
    var timer = setInterval(function () {
      if (job.status === 'cancelled') { clearInterval(timer); return; }
      var s = steps[i++];
      if (s && s.status === 'error') {
        clearInterval(timer);
        Object.assign(job, s, { percent: null });
        emit();
        return;
      }
      if (!s) {
        clearInterval(timer);
        job.status = 'done';
        job.percent = job.speedBps = job.etaSec = null;
        var r = q.get('result');
        var placed = !job.importToResolve ? null
          : r === 'project' && !job.reimport ? { placed: false, reason: 'PROJECT_CHANGED', projectName: 'Client Edit' }
          : r === 'changed' ? { placed: false, reason: 'TIMELINE_CHANGED' }
          : r === 'nomarks' ? { placed: false, reason: 'NO_MARKS' }
          : { placed: true, timelineName: 'Timeline 1', trackIndex: 2, shortBySec: r === 'short' ? 1.2 : 0 };
        job.result = { path: settings.history[0].path, placed: placed };
        delete job.importToResolve;
        delete job.reimport;
      } else {
        Object.assign(job, s);
      }
      emit();
    }, 250);
  }

  function addJob(title, importToResolve, steps, height, offsetSec, reimport) {
    var changed = q.get('result') === 'changed';
    var job = { id: 'job-' + Date.now() + '-' + jobs.length, title: title, thumbnail: THUMB, status: 'queued', percent: null,
      speedBps: null, etaSec: null, message: null, code: null, result: null, importToResolve: importToResolve, offsetSec: offsetSec || 0,
      url: 'https://www.youtube.com/watch?v=' + ID, reimport: !!reimport,
      videoId: ID, height: null, timelineId: changed ? 'tl-0' : 'tl-1', timelineName: changed ? 'Edit B' : 'Timeline 1' };
    steps.unshift({ status: 'downloading', height: height });
    if (reimport && q.get('result') === 'missing') {
      steps.length = 1;
      steps.push({ status: 'error', code: 'FILE_MISSING', message: 'The saved file was moved or deleted. Download it again?' });
    }
    jobs.push(job);
    emit();
    setTimeout(function () { run(job, steps); }, 300);
    return job.id;
  }

  function downloadSteps(converts, importing) {
    var s = [];
    [0, 1].forEach(function () {
      for (var p = 0; p <= 100; p += 12.5) s.push({ status: 'downloading', percent: p, speedBps: 8.4 * 1048576, etaSec: Math.round((100 - p) / 8) });
    });
    if (converts) for (var c = 0; c <= 100; c += 25) s.push({ status: 'converting', percent: c, speedBps: null, etaSec: null });
    if (importing) s.push({ status: 'importing', percent: null }, { status: 'importing', percent: null });
    return s;
  }

  window.suite = {
    // ?ctx=hang: context() never answers (the UI times out after 5 s).
    resolve: { context: function () { return ctxMode === 'hang' ? new Promise(function () {}) : wait(30, context()); } },
    grabber: {
      probe: function (url, opts) {
        probes.push({ url: url, force: !!(opts && opts.force) });
        if (/fail/.test(url)) return wait(600).then(function () { throw new Error("Error invoking remote method 'grabber:probe': Error: ERROR: [youtube] " + ID + ': Unable to extract nsig function code'); });
        return wait(900, {
          meta: { id: ID, title: 'Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film', channel: 'Blender', thumbnail: THUMB, duration: 596 },
          options: [
            { key: 'best', label: 'Best (2160p)', available: true, converts: false, hdr: hdr },
            { key: 2160, label: '2160p', available: true, converts: false, hdr: hdr },
            { key: 1440, label: '1440p', available: true, converts: true, hdr: false },
            { key: 1080, label: '1080p', available: true, converts: false, hdr: false },
            { key: 720, label: '720p', available: true, converts: false, hdr: false },
            { key: 480, label: '480p', available: false, converts: false, hdr: false },
          ],
          normalized: { url: 'https://www.youtube.com/watch?v=' + ID, videoId: ID, startSec: /t=45/.test(url) ? 45 : null },
        });
      },
      enqueue: function (a) {
        var height = a.quality === 'best' ? 2160 : a.quality;
        return wait(50, addJob('Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film', a.importToResolve, downloadSteps(a.quality === 1440, a.importToResolve), height, a.offsetSec));
      },
      cancel: function (id) {
        jobs.forEach(function (j) { if (j.id === id && j.status !== 'done') { j.status = 'cancelled'; j.percent = null; } });
        emit();
        return wait(10);
      },
      list: function () { return wait(10, clone(jobs)); },
      placeAgain: function (a) {
        var e = settings.history.find(function (x) { return x.videoId === a.videoId && x.height === a.height; });
        if (!e) return Promise.reject(new Error('That download is no longer in your history.'));
        var current = context().timeline;
        if (a.expectTimelineId != null && (!current || current.id !== a.expectTimelineId)) {
          return wait(50).then(function () { throw new Error("Error invoking remote method 'grabber:placeAgain': Error: SWITCH_TIMELINE"); });
        }
        return wait(50, addJob(e.title, true, [{ status: 'importing' }], e.height, a.offsetSec, true));
      },
      destination: function () {
        var c = context();
        var over = settings.projectFolders[c.projectName];
        // Same rule as core/paths.js resolveDestination (names roughly sanitized).
        var folder = function (n) { return String(n).replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim() || 'clip'; };
        var project = c.projectName == null ? 'No Project' : folder(c.projectName);
        var path = over || (c.projectMediaLocation ? c.projectMediaLocation + '\\' + project + '\\' + folder(settings.binName)
          : settings.globalRoot + '\\' + project);
        return wait(10, { path: path, overridden: !!over });
      },
      onJobs: function (cb) { listeners.push(cb); return function () { listeners = listeners.filter(function (f) { return f !== cb; }); }; },
    },
    settings: {
      get: function () { return wait(10, clone(settings)); },
      update: function (p) {
        if ('binName' in p && /[\\/:*?"<>|]/.test(p.binName)) return Promise.reject(new Error('Invalid setting: binName'));
        Object.assign(settings, p);
        return wait(10, clone(settings));
      },
      pickFolder: function () { return wait(200, 'D:\\Footage\\B-Roll'); },
      setProjectFolder: function (f) {
        if (f) settings.projectFolders[projectName] = f; else delete settings.projectFolders[projectName];
        return window.suite.grabber.destination().then(function (d) { return d.path; });
      },
    },
    tools: {
      status: function () { return wait(10, Object.assign(clone(tools), { ytdlpVersion: tools.ytdlp ? version : null })); },
      installYtDlp: function () { return wait(1500).then(function () { tools.ytdlp = 'C:\\Users\\USER\\AppData\\Local\\EditingSuite\\bin\\yt-dlp.exe'; return Object.assign(clone(tools), { ytdlpVersion: version }); }); },
      updateYtDlp: function () { version = '2026.11.10'; return wait(1200, 'Updating to 2026.11.10 from yt-dlp/yt-dlp\nUpdated yt-dlp to 2026.11.10\n'); },
    },
    shell: {
      reveal: function (p) { console.log('[mock] reveal', p); return wait(10); },
      revealFolder: function () { return window.suite.grabber.destination().then(function (d) { console.log('[mock] open folder', d.path); }); },
    },
    clipboard: { read: function () { return wait(10, settings.watchClipboard ? { url: 'https://www.youtube.com/watch?v=' + ID, startSec: 45 } : null); } },
  };

  // Console helpers for checking the UI by hand.
  window.__mock = {
    setProject: function (name) { projectName = name; },
    probes: probes,
  };
})();
