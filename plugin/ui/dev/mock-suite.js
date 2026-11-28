'use strict';

// DEV ONLY. A fake window.suite for previewing the UI in a plain browser
// (plugin/ui/preview.html). main.js never loads this file.
// Query params: ?setup=1 (yt-dlp missing), ?setup=ffmpeg (yt-dlp, ffmpeg and node missing), ?ctx=nomarks|off|hang|slow,
// ?marks=0 (same as ?ctx=nomarks; __mock.setMarks(true|false) switches it live),
// ?hdr=1 (2160p/Best are HDR-only), ?library=unavailable (library:status not ok),
// ?place=<reason> (grabber.place answers {ok: false, reason}; ?place=throw rejects),
// ?short=<sec> (a slot placement reports shortBySec), ?analysis=queued|failed,
// ?media=broken (the video fails to load, so the player asks for the proxy),
// ?filmstrip=canvas (a drawn sprite instead of dev/filmstrip.jpg).
// ?ctx=slow answers context() with stale: true (the main-side timeout path).
//
// The player plays a local sample instead of es-media:// (which a browser does not
// have): ClipGrabber.mediaUrl is pre-seeded here, so every video id plays
// dev/sample.mp4 and the filmstrip id shows dev/filmstrip.jpg. Both are gitignored;
// make them with ffmpeg from plugin/ui/dev:
//   ffmpeg -f lavfi -i testsrc=size=1280x720:rate=30:duration=6 -f lavfi -i smptebars=size=1280x720:rate=30:duration=6
//     -f lavfi -i sine=frequency=440:sample_rate=48000:duration=12
//     -filter_complex "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]" -map "[v]" -map 2:a
//     -c:v libx264 -crf 28 -g 30 -c:a aac -movflags +faststart sample.mp4
//   ffmpeg -i sample.mp4 -vf "fps=20/12,scale=160:90,tile=20x1" -frames:v 1 filmstrip.jpg
// (12 s, 1280x720 30 fps, testsrc then smptebars with a cut at 6 s, a 440 Hz tone.)
(function () {
  var q = new URLSearchParams(location.search);
  var wait = function (ms, v) { return new Promise(function (r) { setTimeout(function () { r(v); }, ms); }); };
  var clone = function (v) { return JSON.parse(JSON.stringify(v)); };
  var ID = 'aqz-KE-bpKQ';
  var THUMB = 'https://i.ytimg.com/vi/' + ID + '/hqdefault.jpg';
  // 32-hex ids, the shape main hands out.
  var hexId = function (n) { var s = ''; while (s.length < 32) s += (n * 2654435761 + s.length * 40503).toString(16); return s.slice(0, 32); };

  var tools = { ytdlp: q.get('setup') ? null : 'C:\\Users\\USER\\AppData\\Local\\EditingSuite\\bin\\yt-dlp.exe',
    ffmpeg: q.get('setup') === 'ffmpeg' ? null : 'C:\\ffmpeg\\bin\\ffmpeg.exe',
    node: q.get('setup') === 'ffmpeg' ? null : 'C:\\Program Files\\nodejs\\node.exe' };
  var media = 'C:\\Users\\USER\\DaVinci Resolve Media';
  var folder = media + '\\Editing Suite\\YouTube B-Roll\\';

  // ---- Library: 4 entries (v2 shape: media ids, no paths) ---------------------
  // Every entry plays the 12 s 30 fps sample, so duration and fps match it.
  var LIB = [
    { title: 'Big Buck Bunny 60fps 4K', height: 1080, fps: 30, duration: 12, at: '2026-11-14T10:00:00Z', tags: ['animation'] },
    { title: 'Rainy window close-up', height: 2160, fps: 30, duration: 12, at: '2026-11-13T10:00:00Z', tags: ['rain', 'mood'] },
    { title: 'City timelapse dusk', height: 1440, fps: 30, duration: 12, at: '2026-11-12T10:00:00Z', tags: ['city'] },
    { title: 'Coffee pour slow motion', height: 720, fps: 30, duration: 12, at: '2026-11-11T10:00:00Z', tags: [] },
  ];
  var FILMSTRIP_ID = hexId(99);
  var library = LIB.map(function (l, i) {
    return {
      id: 'mock-entry-' + (i + 1), videoId: ID, url: 'https://www.youtube.com/watch?v=' + ID, title: l.title, channel: 'Blender',
      thumbnail: THUMB, duration: l.duration, height: l.height, fps: l.fps, codec: i === 2 ? 'hevc' : 'avc1',
      project: 'Editing Suite', tags: l.tags, addedAt: l.at, lastUsedAt: null, missing: false,
      mediaId: hexId(i + 1), cache: { filmstrip: FILMSTRIP_ID },
    };
  });
  var libraryUnavailable = q.get('library') === 'unavailable';

  // The v1 Recent strip still reads settings.history (with paths) until Task 11.
  var hist = function (e) {
    return { videoId: e.videoId, url: e.url, title: e.title, channel: e.channel, thumbnail: e.thumbnail,
      height: e.height, path: folder + e.title + ' [' + ID + '] ' + e.height + 'p.mp4', project: e.project, at: e.addedAt };
  };
  var settings = {
    quality: 1080, globalRoot: 'C:\\Users\\USER\\Documents\\Editing Suite\\Downloads', projectFolders: {},
    bringAudio: false, importAudio: false, binName: 'YouTube B-Roll', watchClipboard: true,
    scaling: 'fill', clipColor: { enabled: true, color: 'Orange' }, creditMarker: { enabled: true, color: 'Blue' },
    sceneDetection: { enabled: true, sensitivity: 'medium' }, defaultTags: [],
    history: library.map(hist),
  };

  // ---- Analysis: a 20-frame filmstrip sprite (drawn once) and scene cuts -----
  var FRAMES = 20;
  var SCENES = [6.0]; // the sample's testsrc -> smptebars cut
  var filmstripUrl = null;
  function filmstrip() {
    if (filmstripUrl) return filmstripUrl;
    try {
      var c = document.createElement('canvas');
      c.width = 160 * FRAMES;
      c.height = 90;
      var g = c.getContext('2d');
      for (var i = 0; i < FRAMES; i++) {
        g.fillStyle = 'hsl(' + ((i * 37) % 360) + ', 45%, ' + (25 + (i % 4) * 8) + '%)';
        g.fillRect(i * 160, 0, 160, 90);
        g.fillStyle = 'rgba(255,255,255,0.8)';
        g.font = '20px sans-serif';
        g.fillText(String(i + 1), i * 160 + 10, 30);
      }
      filmstripUrl = c.toDataURL('image/jpeg', 0.7);
    } catch (err) {
      filmstripUrl = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
    }
    return filmstripUrl;
  }
  var analysisMode = q.get('analysis');
  var pendingAnalysis = new Set(); // fresh downloads: queued until __mock.emitAnalysisReady
  function analysisFor(entryId) {
    if (analysisMode === 'queued' || pendingAnalysis.has(entryId)) return { status: 'queued', filmstripId: null, frames: null, scenes: null };
    if (analysisMode === 'failed') return { status: 'failed', filmstripId: null, frames: null, scenes: null, error: 'ANALYSIS_FAILED: filmstrip' };
    return { status: 'ready', filmstripId: FILMSTRIP_ID, frames: FRAMES, scenes: SCENES.slice() };
  }
  var readyListeners = [];

  // ---- Resolve context -------------------------------------------------------
  var ctxMode = q.get('ctx') || (q.get('marks') === '0' ? 'nomarks' : null);
  var projectName = 'Editing Suite';
  var version = '2026.11.02';
  var context = function () {
    if (ctxMode === 'off') return { connected: false, projectName: null, projectMediaLocation: null, timeline: null };
    return { connected: true, projectName: projectName, projectMediaLocation: media, stale: ctxMode === 'slow' ? true : undefined, timeline: {
      id: 'tl-1', name: 'Timeline 1', fps: 24, startFrame: 86400,
      marks: ctxMode === 'nomarks' ? null : { in: 100, out: 219, durationFrames: 120 },
      plannedTrack: ctxMode === 'nomarks' ? null : { trackIndex: 2, needsNewTrack: false },
      playheadFrame: 86520, dropFrame: false, width: 1920, height: 1080 } };
  };

  // ---- Search: 6 canned results ---------------------------------------------
  var SEARCH = [
    ['dQw4w9WgXcQ', 'Drone over city at night 4K', 'Skyline Films', 212],
    ['aqz-KE-bpKQ', 'Big Buck Bunny 60fps 4K', 'Blender', 596],
    ['YE7VzlLtp-4', 'Ocean waves slow motion', 'Calm Footage', 95],
    ['eRsGyueVLvQ', 'Coffee shop ambience b-roll', 'Cafe Clips', 1520],
    ['LXb3EKWsInQ', 'Forest path walking POV', 'Nature Stock', 180],
    ['jNQXAC9IVRw', 'Neon street rain reflections', 'Urban CC', 64],
  ].map(function (r) {
    return { id: r[0], url: 'https://www.youtube.com/watch?v=' + r[0], title: r[1], channel: r[2], duration: r[3],
      thumbnail: 'https://i.ytimg.com/vi/' + r[0] + '/hqdefault.jpg' };
  });

  // ---- Downloads -------------------------------------------------------------
  var hdr = q.get('hdr') === '1';
  var probes = [];
  var places = [];
  var jobs = [];
  var listeners = [];
  var emit = function () { var j = clone(jobs); listeners.forEach(function (fn) { fn(j); }); };

  // Two download passes (video, then audio: percent restarts), an optional
  // convert, then done: the file is in the library (downloads never import).
  function run(job, steps) {
    var i = 0;
    var timer = setInterval(function () {
      if (job.status === 'cancelled') { clearInterval(timer); return; }
      var s = steps[i++];
      if (!s) {
        clearInterval(timer);
        job.status = 'done';
        job.percent = job.speedBps = job.etaSec = null;
        job.entryId = 'mock-entry-new-' + job.id;
        job.result = { path: settings.history[0].path, entryId: job.entryId };
        // The finished file is a new library entry; its analysis finishes 2.5 s later.
        library.unshift(Object.assign(clone(library[0] || {}), {
          id: job.entryId, title: job.title, height: job.height, addedAt: new Date().toISOString(),
          tags: [], mediaId: hexId(jobs.length + 10),
        }));
        pendingAnalysis.add(job.entryId);
        setTimeout(function () { window.__mock.emitAnalysisReady(job.entryId); }, 2500);
      } else {
        Object.assign(job, s);
      }
      emit();
    }, 250);
  }

  function addJob(title, steps, height) {
    var job = { id: 'job-' + Date.now() + '-' + jobs.length, title: title, thumbnail: THUMB, status: 'queued', percent: null,
      speedBps: null, etaSec: null, message: null, code: null, result: null, entryId: null,
      url: 'https://www.youtube.com/watch?v=' + ID, videoId: ID, height: null };
    steps.unshift({ status: 'downloading', height: height });
    jobs.push(job);
    emit();
    setTimeout(function () { run(job, steps); }, 300);
    return job.id;
  }

  function downloadSteps(converts) {
    var s = [];
    [0, 1].forEach(function () {
      for (var p = 0; p <= 100; p += 12.5) s.push({ status: 'downloading', percent: p, speedBps: 8.4 * 1048576, etaSec: Math.round((100 - p) / 8) });
    });
    if (converts) for (var c = 0; c <= 100; c += 25) s.push({ status: 'converting', percent: c, speedBps: null, etaSec: null });
    return s;
  }

  var QUALITIES = [
    { height: 2160, label: '2160p60', fps: 60, codec: 'av01', codecLabel: 'AV1', hdr: hdr, converts: false, sizeBytes: 912e6, sizeApprox: true },
    { height: 1440, label: '1440p60', fps: 60, codec: 'vp9', codecLabel: 'VP9 → H.265', hdr: false, converts: true, sizeBytes: 420e6, sizeApprox: true },
    { height: 1080, label: '1080p60', fps: 60, codec: 'avc1', codecLabel: 'H.264', hdr: false, converts: false, sizeBytes: 210e6, sizeApprox: false },
    { height: 720, label: '720p60', fps: 60, codec: 'avc1', codecLabel: 'H.264', hdr: false, converts: false, sizeBytes: 96e6, sizeApprox: false },
  ];

  var PROXY_ID = hexId(77);
  var proxyCalls = 0;
  var findEntry = function (id) { return library.find(function (e) { return e.id === id; }) || null; };

  window.suite = {
    // ?ctx=hang: context() never answers (the UI times out after 5 s).
    resolve: { context: function () { return ctxMode === 'hang' ? new Promise(function () {}) : wait(30, context()); } },
    grabber: {
      probe: function (url, opts) {
        probes.push({ url: url, force: !!(opts && opts.force) });
        if (/fail/.test(url)) return wait(600).then(function () { throw new Error("Error invoking remote method 'grabber:probe': Error: ERROR: [youtube] " + ID + ': Unable to extract nsig function code'); });
        return wait(900, {
          meta: { id: ID, title: 'Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film', channel: 'Blender', thumbnail: THUMB, duration: 596 },
          qualities: clone(QUALITIES),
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
      search: function (a) {
        var query = a && typeof a.query === 'string' ? a.query.trim() : '';
        if (!query) return wait(50).then(function () { throw new Error("Error invoking remote method 'grabber:search': Error: Type something to search."); });
        return wait(700, { results: clone(SEARCH), hasMore: false });
      },
      download: function (a) {
        if (!a || typeof a.height !== 'number') return Promise.reject(new Error('Invalid download request'));
        return wait(50, addJob('Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film', downloadSteps(a.height === 1440), a.height));
      },
      cancel: function (id) {
        jobs.forEach(function (j) { if (j.id === id && j.status !== 'done') { j.status = 'cancelled'; j.percent = null; } });
        emit();
        return wait(10);
      },
      list: function () { return wait(10, clone(jobs)); },
      place: function (req) {
        var reason = q.get('place');
        var r = req || {};
        places.push(clone(r));
        console.log('[mock] place', JSON.stringify(r));
        if (reason === 'throw') return wait(400).then(function () { throw new Error("Error invoking remote method 'grabber:place': Error: Could not copy the file: EPERM"); });
        if (reason) return wait(400, { ok: false, reason: reason, mode: r.mode, warnings: [], entryId: r.entryId });
        var out = { ok: true, mode: r.mode, warnings: [], entryId: r.entryId };
        if (r.mode !== 'pool') { out.trackIndex = 2; out.shortBySec = r.mode === 'slot' ? Number(q.get('short')) || 0 : 0; }
        return wait(400, out);
      },
      destination: function () {
        var c = context();
        var over = settings.projectFolders[c.projectName];
        // Same rule as core/paths.js resolveDestination (names roughly sanitized).
        var name = function (n) { return String(n).replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim() || 'clip'; };
        var project = c.projectName == null ? 'No Project' : name(c.projectName);
        var path = over || (c.projectMediaLocation ? c.projectMediaLocation + '\\' + project + '\\' + name(settings.binName)
          : settings.globalRoot + '\\' + project);
        return wait(10, { path: path, overridden: !!over });
      },
      onJobs: function (cb) { listeners.push(cb); return function () { listeners = listeners.filter(function (f) { return f !== cb; }); }; },
    },
    library: {
      list: function (f) {
        var fq = f && typeof f.query === 'string' ? f.query.trim().toLowerCase() : '';
        var tag = f && typeof f.tag === 'string' ? f.tag.toLowerCase() : '';
        return wait(20, clone(library.filter(function (e) {
          if (fq && (e.title + '\n' + e.channel).toLowerCase().indexOf(fq) === -1) return false;
          if (f && typeof f.height === 'number' && e.height !== f.height) return false;
          if (tag && !e.tags.some(function (t) { return t.toLowerCase() === tag; })) return false;
          return true;
        })));
      },
      get: function (id) { var e = findEntry(id); return wait(10, e ? clone(e) : null); },
      setTags: function (id, tags) {
        if (!Array.isArray(tags)) return Promise.reject(new Error('Invalid tags'));
        var e = findEntry(id);
        if (!e) return wait(10, null);
        e.tags = tags.map(function (t) { return String(t).trim(); }).filter(Boolean);
        return wait(10, clone(e));
      },
      delete: function (id) {
        var before = library.length;
        library = library.filter(function (e) { return e.id !== id; });
        return wait(50, library.length !== before);
      },
      status: function () {
        return wait(10, libraryUnavailable ? { ok: false, error: 'Library could not be read: EACCES' } : { ok: true, error: null });
      },
    },
    analysis: {
      get: function (entryId) {
        if (!findEntry(entryId) && String(entryId).indexOf('mock-entry-new-') !== 0) {
          return Promise.reject(new Error('Unknown library entry'));
        }
        return wait(30, analysisFor(entryId));
      },
      proxy: function () { proxyCalls++; return wait(1500, PROXY_ID); },
      onReady: function (cb) { readyListeners.push(cb); return function () { readyListeners = readyListeners.filter(function (f) { return f !== cb; }); }; },
    },
    settings: {
      get: function () { return wait(10, clone(settings)); },
      update: function (p) {
        if ('binName' in p && /[\\/:*?"<>|]/.test(p.binName)) return Promise.reject(new Error('Invalid setting: binName'));
        Object.assign(settings, p);
        if ('bringAudio' in p) settings.importAudio = p.bringAudio;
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

  // The URL behind a mock media id (es-media:// does not exist in a browser).
  var brokenMedia = q.get('media') === 'broken';
  function mediaUrl(id) {
    if (id === FILMSTRIP_ID) return q.get('filmstrip') === 'canvas' ? filmstrip() : 'dev/filmstrip.jpg';
    if (id === PROXY_ID) return 'dev/sample.mp4';
    if (library.some(function (e) { return e.mediaId === id; })) return brokenMedia ? 'dev/missing.mp4' : 'dev/sample.mp4';
    return null;
  }
  window.ClipGrabber = window.ClipGrabber || {};
  window.ClipGrabber.mediaUrl = function (id) { return mediaUrl(id) || 'es-media://file/' + encodeURIComponent(id); };

  // Console helpers for checking the UI by hand.
  window.__mock = {
    setProject: function (name) { projectName = name; },
    // Marks on (true) or off (false), as if set or cleared in Resolve.
    setMarks: function (on) { ctxMode = on ? null : 'nomarks'; },
    probes: probes,
    places: places,
    proxyCalls: function () { return proxyCalls; },
    mediaUrl: mediaUrl,
    // Fires analysis:ready as main would once an entry's analysis finishes.
    emitAnalysisReady: function (entryId) {
      pendingAnalysis.delete(entryId);
      var payload = Object.assign({ entryId: entryId }, analysisFor(entryId));
      readyListeners.forEach(function (fn) { fn(payload); });
    },
  };
})();
