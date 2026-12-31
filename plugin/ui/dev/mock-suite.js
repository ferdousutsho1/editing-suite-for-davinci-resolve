'use strict';

// DEV ONLY. A fake window.suite for previewing the UI in a plain browser
// (plugin/ui/preview.html). main.js never loads this file.
// Query params: ?setup=1 (yt-dlp missing), ?setup=ffmpeg (yt-dlp, ffmpeg and node missing), ?ctx=nomarks|off|hang|slow,
// ?marks=0 (same as ?ctx=nomarks; __mock.setMarks(true|false) switches it live,
// __mock.moveMarks(in, out) moves them; a Place made before the next poll gets
// MODE_CHANGED / MARKS_CHANGED, as the real placer answers),
// ?hdr=0 (2160p is not HDR-only; by default it is, as in the mockup),
// ?lib=down or ?library=unavailable (library:status not ok), ?delete=busy (library.delete fails: file in use),
// ?reset=1 (forget the settings saved in localStorage; they survive reloads otherwise),
// ?legacy=1 (the old "YouTube B-Roll" bin has 7 clips: Clip Grabber asks to move them once;
// ?legacy=fail makes the move fail), ?keytest=fail (secrets.test refuses the key),
// ?place=<reason> (grabber.place answers {ok: false, reason}; ?place=throw rejects),
// ?copy=1 (a placement reports copied: true, so Recent reloads),
// ?short=<sec> (the clip is that much shorter for a slot placement: "Clip ran out"),
// ?tlfps=<fps> (the timeline rate, default 24; ?tlfps=60 with __mock.moveMarks(100, 204)
// gives a 105-frame slot the 30 fps sample can't fill exactly), ?analysis=queued|failed,
// ?media=broken (the video fails to load, so the player asks for the proxy),
// ?filmstrip=canvas (a drawn sprite instead of dev/filmstrip.jpg).
// ?update=1 (the update check finds 1.2.0, with notes; Update now steps through download,
// verify and install, then succeeds), ?update=fail (the same, but the install fails),
// ?update=dev (a developer install: updates are off).
// ?ctx=slow answers context() with stale: true (the main-side timeout path).
// Search: any query gives 26 results over 2 pages (page 2 repeats 2 of page 1, as
// YouTube's shifting order does); Creative Commons only gives the 8 CC ones on one
// page; a query containing "fail" fails, "nothing" finds nothing.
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

  // ---- Library: 8 entries over 3 projects, one missing (v2 shape: media ids, no paths) ----
  // Every entry plays the 12 s 30 fps sample (the analysis reports its real 360
  // frames, which the player uses); the listed durations vary, one is unknown,
  // so the Library's length filter has something to filter.
  var DURATIONS = [12, 3600, 60, 12, 134, 260, 1500, null];
  var LIB = [
    // [videoId, title, channel, height, project, addedAt, tags, missing]
    [ID, 'Big Buck Bunny 60fps 4K', 'Blender', 1080, 'Editing Suite', '2026-11-14T10:00:00Z', ['animation']],
    ['cgMockVid08', 'Rainy window close-up', 'Calm Loops', 2160, 'Brand Film', '2026-11-13T10:00:00Z', ['rain', 'mood']],
    ['aqz-KE-bpKQ', 'City timelapse dusk', 'Urban Frames', 1440, 'Editing Suite', '2026-11-12T10:00:00Z', ['city', 'night']],
    ['cgMockVid05', 'Coffee pour slow motion', 'Slow Kitchen', 720, 'Editing Suite', '2026-11-11T10:00:00Z', []],
    ['dQw4w9WgXcQ', 'Night drone hyperlapse', 'mynbalaofficial', 2160, 'CTI Lawyers', '2026-11-09T10:00:00Z', ['drone', 'night', 'city']],
    ['cgMockVid14', 'Fog over the skyline, aerial', 'MistyAir', 1080, 'Brand Film', '2026-11-05T10:00:00Z', ['drone', 'mood'], true],
    ['jNQXAC9IVRw', 'Highway traffic at night from above', 'DroneDiaries', 1080, 'CTI Lawyers', '2026-10-28T10:00:00Z', ['drone', 'traffic']],
    ['cgMockVid13', 'Typing on laptop, office', 'Office Stock', 720, 'CTI Lawyers', '2025-12-02T10:00:00Z', ['office', 'hands']],
  ];
  var FILMSTRIP_ID = hexId(99);
  var library = LIB.map(function (l, i) {
    return {
      id: 'mock-entry-' + (i + 1), videoId: l[0], url: 'https://www.youtube.com/watch?v=' + l[0], title: l[1], channel: l[2],
      thumbnail: 'https://i.ytimg.com/vi/' + l[0] + '/hqdefault.jpg', duration: DURATIONS[i], height: l[3], fps: 30, codec: i === 2 ? 'hevc' : 'avc1',
      project: l[4], tags: l[6], addedAt: l[5], lastUsedAt: null, missing: !!l[7],
      mediaId: hexId(i + 1), cache: { filmstrip: l[7] ? null : FILMSTRIP_ID },
      app: 'clip-grabber', kind: 'broll', licence: null, location: 'project',
    };
  });
  var libraryUnavailable = q.get('library') === 'unavailable' || q.get('lib') === 'down';
  var remoteError = function (channel, msg) { return new Error("Error invoking remote method '" + channel + "': Error: " + msg); };
  // core/library.js normalizeTags: trimmed, de-duplicated, at most 20 tags of 40 characters.
  function normalizeTags(tags) {
    if (!Array.isArray(tags)) return null;
    var out = [];
    var seen = {};
    for (var i = 0; i < tags.length; i++) {
      if (typeof tags[i] !== 'string') return null;
      var t = tags[i].trim();
      if (!t) continue;
      if (t.length > 40) return null;
      if (seen[t.toLowerCase()]) continue;
      seen[t.toLowerCase()] = true;
      out.push(t);
    }
    return out.length > 20 ? null : out;
  }

  // Settings survive reloads (localStorage), so the settings sheet can be checked.
  var SETTINGS_KEY = 'editing-suite-mock-settings';
  var settings = {
    quality: 1080, globalRoot: 'C:\\Users\\USER\\Documents\\Editing Suite\\Downloads', projectFolders: {},
    importAudio: false, watchClipboard: true,
    scaling: 'fill', clipColor: { enabled: true, color: 'Orange' }, creditMarker: { enabled: true, color: 'Blue' },
    sceneDetection: { enabled: true, sensitivity: 'medium' },
    // core/settings.js defaults for the suite.
    saveTo: 'project', sharedRoot: 'C:\\Users\\USER\\Documents\\Editing Suite\\Shared', imageDurationSec: 5,
    audioFades: { music: { in: 0, out: 1 }, sfx: { in: 0, out: 0 } }, hideNonCommercial: false, previewVolume: 1,
    updateCheckOnStartup: true, updateSkippedVersion: '', updateLastCheckedAt: 0,
    tags: ['B-roll', 'BGM', 'SFX', 'Stock Video', 'Stock Image', 'GIF', 'Sticker'],
    categoryTags: { broll: ['B-roll'], music: ['BGM'], sfx: ['SFX'], video: ['Stock Video'], image: ['Stock Image'], gif: ['GIF'], sticker: ['Sticker'] },
    categoryColors: { music: 'Teal', sfx: 'Blue', video: 'Purple', image: 'Lime', gif: 'Pink', sticker: 'Pink' },
    sources: {}, legacyBin: { name: 'YouTube B-Roll', declined: [], done: [] },
  };
  try {
    if (q.get('reset')) localStorage.removeItem(SETTINGS_KEY);
    var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (saved && typeof saved === 'object') Object.assign(settings, saved);
    // Retired settings (core/settings.js migrates them away).
    delete settings.binName;
    delete settings.defaultTags;
  } catch (err) { /* private mode: defaults */ }
  function persistSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (err) { /* ignore */ }
  }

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
    var shelf = findEntry(entryId);
    if (shelf && shelf.app === 'open-shelf') return shelfAnalysisFor(shelf);
    if (analysisMode === 'queued' || pendingAnalysis.has(entryId)) return { status: 'queued', filmstripId: null, frames: null, scenes: null, video: null };
    if (analysisMode === 'failed') return { status: 'failed', filmstripId: null, frames: null, scenes: null, video: null, error: 'ANALYSIS_FAILED: filmstrip' };
    // video: the sample's own stream (12 s at 30 fps), as the analyzer reads it from ffmpeg.
    return { status: 'ready', filmstripId: FILMSTRIP_ID, frames: FRAMES, scenes: SCENES.slice(), video: { fps: 30, frames: 360 } };
  }
  var readyListeners = [];

  // ---- Resolve context -------------------------------------------------------
  var ctxMode = q.get('ctx') || (q.get('marks') === '0' ? 'nomarks' : null);
  var marksIn = 100;
  var marksOut = 219;
  var projectName = 'Editing Suite';
  var version = '2026.11.02';
  var context = function () {
    if (ctxMode === 'off') return { connected: false, projectName: null, projectMediaLocation: null, timeline: null };
    return { connected: true, projectName: projectName, projectMediaLocation: media, stale: ctxMode === 'slow' ? true : undefined, timeline: {
      id: 'tl-1', name: 'Timeline 1', fps: Number(q.get('tlfps')) || 24, startFrame: 86400,
      marks: ctxMode === 'nomarks' ? null : { in: marksIn, out: marksOut, durationFrames: marksOut - marksIn + 1 },
      plannedTrack: ctxMode === 'nomarks' ? null : { trackIndex: 2, needsNewTrack: false },
      plannedAudioTrack: ctxMode === 'nomarks' ? null : { trackIndex: 3, needsNewTrack: false },
      playheadFrame: 86520, dropFrame: false, width: 1920, height: 1080 } };
  };

  // The placer's slot warnings (placer.js) for the 12 s, 30 fps sample; ?short=<sec> shortens it.
  function slotWarnings(out, r, tl) {
    var TM = globalThis.ClipGrabberTimelineMath;
    var clipFrames = Math.max(1, 360 - Math.round((Number(q.get('short')) || 0) * 30));
    var range;
    try {
      range = TM.sourceRange({ offsetSec: r.startSec, durationTlFrames: tl.marks.durationFrames, tlFps: tl.fps, clipFps: 30, clipFrames: clipFrames });
    } catch (err) { return; }
    out.shortBySec = range.shortBySec;
    out.shortByFrames = range.shortByFrames;
    if (range.shortByFrames > 0) {
      var sec = range.shortByFrames / tl.fps;
      out.warnings.push(sec >= 1 ? 'Clip ran out ' + sec.toFixed(1) + 's early'
        : 'Clip ran out ' + range.shortByFrames + (range.shortByFrames === 1 ? ' frame' : ' frames') + ' early');
    } else if (range.placedTlFrames < tl.marks.durationFrames) {
      out.warnings.push('Placed ' + range.placedTlFrames + ' of ' + tl.marks.durationFrames + " frames — these frame rates can't fill this slot exactly");
    }
  }

  function changedSince(expect, tl) {
    if (!tl) return null;
    if (expect.timelineId !== tl.id) return 'TIMELINE_CHANGED';
    var mode = tl.marks ? 'slot' : 'free';
    if (expect.mode !== mode) return 'MODE_CHANGED';
    if (mode === 'slot' && (expect.marks.in !== tl.marks.in || expect.marks.out !== tl.marks.out)) return 'MARKS_CHANGED';
    return null;
  }

  // ---- Search: 26 results over 2 pages ------------------------------------
  // [id, title, channel, duration (s), views, Creative Commons]
  var SEARCH = [
    ['dQw4w9WgXcQ', 'FREE Night Drone Hyperlapse: City Lights (Royalty-Free Stock Footage)', 'mynbalaofficial', 134, 1100000, true],
    ['aqz-KE-bpKQ', 'City timelapse at dusk — 4K stock footage', 'Urban Frames', 60, 312000, true],
    ['YE7VzlLtp-4', 'Aerial night city 4K | free b-roll', 'Free Footage Co', 221, 88000, false],
    ['eRsGyueVLvQ', 'Downtown lights, drone flyover (CC BY)', 'SkyLens', 58, 41000, true],
    ['LXb3EKWsInQ', 'Neon streets at night — cinematic 4K', 'Nightwalk', 726, 1900000, false],
    ['jNQXAC9IVRw', 'Highway traffic at night from above', 'DroneDiaries', 107, 205000, false],
    ['cgMockVid07', 'Harbour bridge at blue hour, slow pan', 'Coastline Media', 312, 15400, true],
    ['cgMockVid08', 'Rain on a city window — 1 hour ambience', 'Calm Loops', 3600, 2400000, false],
    ['cgMockVid09', 'Skyscraper rooftops sunset drone 4K', 'Altitude', 189, 67000, false],
    ['cgMockVid10', 'Night market crowd walking POV', 'Street Stock', 945, 9800, true],
    ['cgMockVid11', 'Cyberpunk city ambience, 20 minutes', 'Synth Spaces', 1260, 530000, false],
    ['cgMockVid12', 'Bridge traffic timelapse (no copyright)', 'Open B-Roll', 45, 1, true],
    ['cgMockVid13', 'Subway train arriving at night', 'Transit Clips', 75, 742, false],
    ['cgMockVid14', 'Fog over the skyline, aerial', 'MistyAir', 260, 120000, false],
    ['cgMockVid15', 'City lights bokeh background loop', 'Loop Lab', 30, 48000, true],
    ['cgMockVid16', 'Drone flight through downtown — full flight', 'FPV Nights', 1830, 76000, false],
    ['cgMockVid17', 'Taxi ride at night, dashcam', 'Ride Along', 1140, 3300, false],
    ['cgMockVid18', 'Evening rush hour crosswalk overhead', 'Overhead Co', 98, 21000, false],
    ['cgMockVid19', 'Lightning over the city — storm timelapse', 'StormChasers', 154, 880000, true],
    ['cgMockVid20', 'Quiet streets at 4am, walking tour', 'Slow Walks', 2400, 61000, false],
    ['cgMockVid21', 'Ferris wheel lights at night', 'Fairground Films', 66, 5100, false],
    ['cgMockVid22', 'Parking garage drone reveal', 'RevealShots', 41, 900, false],
    ['cgMockVid23', 'Snowfall in the city at night', 'Winter Stock', 488, 140000, false],
    ['cgMockVid24', 'Harbor container port aerial 4K', 'Port Views', 203, 33000, false],
    ['cgMockVid25', 'Live stream replay: city cam', 'CityCam', null, 12000, false],
    ['cgMockVid26', 'Neon signs close-up macro', 'Macro Night', 119, 7700, false],
  ].map(function (r) {
    return { videoId: r[0], url: 'https://www.youtube.com/watch?v=' + r[0], title: r[1], channel: r[2], duration: r[3],
      views: r[4], thumbnail: 'https://i.ytimg.com/vi/' + r[0] + '/hqdefault.jpg', cc: r[5] };
  });
  var searches = [];
  // The page as main returns it (20 per page). Page 2 starts 2 early: the order shifted.
  function searchPage(query, cc, page) {
    if (/nothing/i.test(query)) return { results: [], hasMore: false };
    if (cc) return { results: page === 1 ? SEARCH.filter(function (r) { return r.cc; }) : [], hasMore: false };
    if (page === 1) return { results: SEARCH.slice(0, 20), hasMore: true };
    if (page === 2) return { results: SEARCH.slice(18), hasMore: false };
    return { results: [], hasMore: false };
  }
  var strip = function (r) { var o = clone(r); delete o.cc; return o; };
  var findVideo = function (url) {
    var m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(String(url)) || /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(String(url));
    var id = m ? m[1] : ID;
    return SEARCH.find(function (r) { return r.videoId === id; }) || null;
  };
  var probedTitles = {};

  // ---- Downloads -------------------------------------------------------------
  var hdr = q.get('hdr') !== '0';
  var probes = [];
  var places = [];
  var downloads = [];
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
        job.result = { path: folder + job.title + '.mp4', entryId: job.entryId };
        // The finished file is a new library entry; its analysis finishes 2.5 s later.
        var like = library.find(function (e) { return e.url === job.url; }) || library[0] || {};
        library.unshift(Object.assign(clone(like), {
          id: job.entryId, title: job.title, height: job.height, addedAt: new Date().toISOString(),
          project: projectName, missing: false, cache: { filmstrip: FILMSTRIP_ID },
          app: 'clip-grabber', kind: 'broll', licence: null,
          tags: (settings.categoryTags.broll || []).slice(), mediaId: hexId(jobs.length + 10),
        }));
        // Download again (service.js replaceMissing): the new entry takes the missing one's tags and replaces it.
        var replaced = job.replacesEntryId ? findEntry(job.replacesEntryId) : null;
        if (replaced && replaced.missing) {
          library[0].tags = normalizeTags(replaced.tags.concat(library[0].tags)) || replaced.tags.slice();
          library = library.filter(function (e) { return e.id !== replaced.id; });
        }
        pendingAnalysis.add(job.entryId);
        setTimeout(function () { window.__mock.emitAnalysisReady(job.entryId); }, 2500);
      } else {
        Object.assign(job, s);
      }
      emit();
    }, 250);
  }

  function addJob(title, steps, height, url) {
    var v = findVideo(url);
    var vid = v ? v.videoId : ID;
    var job = { id: 'job-' + Date.now() + '-' + jobs.length, title: title, thumbnail: 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg',
      status: 'queued', percent: null, speedBps: null, etaSec: null, message: null, code: null, result: null, entryId: null,
      url: url || 'https://www.youtube.com/watch?v=' + ID, videoId: vid, height: null };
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

  // The probe's quality list, as in the approved Pick mockup.
  var QUALITIES = [
    { height: 2160, label: '2160p60', fps: 60, codec: 'av01', codecLabel: 'AV1', hdr: hdr, converts: false, sizeBytes: 1.21e9, sizeApprox: true },
    { height: 1440, label: '1440p60', fps: 60, codec: 'vp9', codecLabel: 'VP9 → H.265', hdr: false, converts: true, sizeBytes: 640e6, sizeApprox: true },
    { height: 1080, label: '1080p60', fps: 60, codec: 'avc1', codecLabel: 'H.264', hdr: false, converts: false, sizeBytes: 182e6, sizeApprox: false },
    { height: 720, label: '720p60', fps: 60, codec: 'avc1', codecLabel: 'H.264', hdr: false, converts: false, sizeBytes: 96e6, sizeApprox: false },
    { height: 480, label: '480p', fps: 30, codec: 'avc1', codecLabel: 'H.264', hdr: false, converts: false, sizeBytes: 41e6, sizeApprox: false },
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
        var v = findVideo(url);
        var meta = v ? { id: v.videoId, title: v.title, channel: v.channel, thumbnail: v.thumbnail, duration: v.duration }
          : { id: ID, title: 'Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film', channel: 'Blender', thumbnail: THUMB, duration: 596 };
        var normUrl = 'https://www.youtube.com/watch?v=' + meta.id;
        probedTitles[normUrl] = meta.title;
        return wait(900, {
          meta: meta,
          qualities: clone(QUALITIES),
          normalized: { url: normUrl, videoId: meta.id, startSec: /t=45/.test(url) ? 45 : null },
        });
      },
      search: function (a) {
        var query = a && typeof a.query === 'string' ? a.query.trim() : '';
        var page = a && a.page != null ? a.page : 1;
        searches.push({ query: query, cc: !!(a && a.cc), page: page });
        if (!query) return wait(50).then(function () { throw new Error("Error invoking remote method 'grabber:search': Error: Type something to search."); });
        if (/fail/i.test(query)) return wait(500).then(function () { throw new Error("Error invoking remote method 'grabber:search': Error: Search took too long. Try again."); });
        var res = searchPage(query, !!(a && a.cc), page);
        return wait(700, { results: res.results.map(strip), hasMore: res.hasMore });
      },
      download: function (a) {
        if (!a || typeof a.height !== 'number') return Promise.reject(new Error('Invalid download request'));
        console.log('[mock] grabber.download', JSON.stringify(a));
        downloads.push(clone(a));
        var known = library.find(function (e) { return e.url === a.url; });
        var title = probedTitles[a.url] || (known && known.title) || 'Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film';
        var jobId = addJob(title, downloadSteps(a.height === 1440), a.height, a.url);
        if (a.replacesEntryId) jobs[jobs.length - 1].replacesEntryId = a.replacesEntryId;
        return wait(50, jobId);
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
        // The placer's place-time check (placer.js changedSince): Resolve moved on since the player's last poll.
        var stale = r.mode !== 'pool' && r.expect ? changedSince(r.expect, context().timeline) : null;
        if (stale) return wait(400, { ok: false, reason: stale, mode: r.mode, warnings: [], entryId: r.entryId });
        var out = { ok: true, mode: r.mode, warnings: [], entryId: r.entryId };
        if (r.mode !== 'pool') {
          out.trackIndex = 2;
          out.shortBySec = 0;
          out.shortByFrames = 0;
          if (r.withAudio) out.audioTrackIndex = 2;
          var tl = context().timeline;
          if (r.mode === 'slot' && tl && tl.marks) slotWarnings(out, r, tl);
        }
        // As the placer does after an import: Resolve's FPS and Frames go on the entry.
        if (q.get('copy')) out.copied = true; // ?copy=1: as if copied in from another project's folder
        var placedEntry = findEntry(r.entryId);
        if (placedEntry) { placedEntry.fps = 30; placedEntry.frames = 360; }
        return wait(400, out);
      },
      // location: 'project' | 'global' (the card's toggle); else the saveTo setting.
      destination: function (location) {
        var where = location === 'global' || location === 'project' ? location : settings.saveTo;
        if (where === 'global') return wait(10, { path: settings.sharedRoot + '\\Clip Grabber', overridden: false });
        var c = context();
        var over = settings.projectFolders[c.projectName];
        // Same rule as core/paths.js projectBase (names roughly sanitized).
        var name = function (n) { return String(n).replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim() || 'clip'; };
        var project = c.projectName == null ? 'No Project' : name(c.projectName);
        var base = over || (c.projectMediaLocation ? c.projectMediaLocation + '\\' + project : settings.globalRoot + '\\' + project);
        return wait(10, { path: base + '\\Clip Grabber', overridden: !!over });
      },
      onJobs: function (cb) { listeners.push(cb); return function () { listeners = listeners.filter(function (f) { return f !== cb; }); }; },
    },
    library: {
      list: function (f) {
        var fq = f && typeof f.query === 'string' ? f.query.trim().toLowerCase() : '';
        var tag = f && typeof f.tag === 'string' ? f.tag.toLowerCase() : '';
        var found = library.filter(function (e) {
          if (fq && (e.title + '\n' + e.channel).toLowerCase().indexOf(fq) === -1) return false;
          if (f && 'project' in f && e.project !== f.project) return false;
          if (f && typeof f.height === 'number' && e.height !== f.height) return false;
          if (tag && !e.tags.some(function (t) { return t.toLowerCase() === tag; })) return false;
          if (f && f.kind && (e.kind || 'broll') !== f.kind) return false;
          if (f && f.badge && window.ClipGrabberFormat.libraryBadge(e).badge !== f.badge) return false;
          return true;
        });
        if (f && typeof f.limit === 'number') found = found.slice(0, Math.max(0, Math.min(1000, Math.floor(f.limit))));
        return wait(20, clone(found));
      },
      get: function (id) { var e = findEntry(id); return wait(10, e ? clone(e) : null); },
      setTags: function (id, tags) {
        var clean = normalizeTags(tags);
        if (!clean) return wait(10).then(function () { throw remoteError('library:setTags', 'Invalid tags'); });
        var e = findEntry(id);
        if (!e) return wait(10, null);
        e.tags = clean;
        return wait(10, clone(e));
      },
      delete: function (id) {
        if (q.get('delete') === 'busy') {
          return wait(50).then(function () { throw remoteError('library:delete', 'The file could not be deleted. It may be open in Resolve or another app.'); });
        }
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
        // settings:update's rules for the shared tag list (40 characters each, 200 tags).
        if ('tags' in p && (!Array.isArray(p.tags) || p.tags.length > 200 || p.tags.some(function (t) { return String(t).trim().length > 40; }))) {
          return Promise.reject(remoteError('settings:update', 'Invalid setting: tags'));
        }
        Object.assign(settings, clone(p));
        persistSettings();
        return wait(10, clone(settings));
      },
      // core/tags.js renameTag: the shared list, the category defaults and every library entry.
      renameTag: function (from, to) {
        var name = typeof to === 'string' ? to.trim() : '';
        if (!name || name.length > 40) return wait(10).then(function () { throw remoteError('settings:renameTag', 'Invalid tags'); });
        var key = String(from).trim().toLowerCase();
        var rewrite = function (tags) { return normalizeTags(tags.map(function (t) { return t.toLowerCase() === key ? name : t; })) || tags; };
        settings.tags = rewrite(settings.tags);
        Object.keys(settings.categoryTags).forEach(function (k) { settings.categoryTags[k] = rewrite(settings.categoryTags[k]); });
        library.forEach(function (e) { e.tags = rewrite(e.tags || []); });
        persistSettings();
        return wait(30, clone(settings));
      },
      pickFolder: function () { return wait(200, 'D:\\Footage\\B-Roll'); },
      setProjectFolder: function (f) {
        if (f) settings.projectFolders[projectName] = f; else delete settings.projectFolders[projectName];
        persistSettings();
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
      revealFolder: function (location) { return window.suite.grabber.destination(location).then(function (d) { console.log('[mock] open folder', d.path); }); },
    },
    // {explicit: true} (Ctrl+V) reads whatever the watchClipboard setting says, as main does.
    clipboard: { read: function (o) {
      var explicit = !!(o && o.explicit === true);
      return wait(10, explicit || settings.watchClipboard ? { url: 'https://www.youtube.com/watch?v=' + ID, startSec: 45 } : null);
    } },
  };

  // ---- Open Shelf ----------------------------------------------------------------------
  // Sources as openshelf:sources answers. Searches: Pixabay has no key (NO_KEY), Openverse
  // is rate limited for SFX, NASA finds no SFX ("No results" while others have some), each
  // other source has 20 results over pages. A query containing "fail" fails, "nothing"
  // finds nothing, "stuck" brings the same results again from page 2 on (Load more, R11).
  // Downloads run through the queue; renditionId 'webp' fails as ffmpeg would (R18).
  // __mock.shelf: {searches, links, downloads, waveformMax()}.
  settings.saveTo = settings.saveTo || 'project';
  settings.sharedRoot = settings.sharedRoot || 'C:\\Users\\USER\\Documents\\Editing Suite\\Shared';
  var SHELF_SOURCES = [
    ['pexels', 'Pexels', ['video', 'image'], ['apiKey'], { apiKey: true }, null],
    ['pixabay', 'Pixabay', ['image', 'video'], ['apiKey'], { apiKey: false }, null],
    ['openverse', 'Openverse', ['image', 'gif', 'music', 'sfx'], ['clientId', 'clientSecret'], { clientId: false, clientSecret: false }, null],
    ['wikimedia', 'Wikimedia Commons', ['video', 'image', 'gif', 'music', 'sfx'], [], {}, null],
    ['freesound', 'Freesound', ['sfx', 'music'], ['clientId', 'clientSecret'], { clientId: true, clientSecret: true }, null],
    ['nasa', 'NASA Images', ['video', 'image', 'sfx'], [], {}, null],
    ['archive', 'Internet Archive', ['video', 'music'], [], {}, null],
    ['ccmixter', 'ccMixter', ['music'], [], {}, null],
    ['jamendo', 'Jamendo', ['music'], ['clientId'], { clientId: true }, 'Music provided by Jamendo'],
    ['giphy', 'GIPHY', ['gif', 'sticker'], ['apiKey'], { apiKey: true }, 'Powered by GIPHY'],
  ].map(function (s) {
    return { id: s[0], name: s[1], categories: s[2], keyFields: s[3], hasKey: s[4], enabled: true, keyUrl: '', browseOnly: false, attribution: s[5] };
  });
  SHELF_SOURCES[4].loggedIn = false;
  // Which keys a search needs (openshelf:sources requiredKeys) and the key pages.
  var REQUIRED = { pexels: ['apiKey'], pixabay: ['apiKey'], openverse: [], freesound: ['clientSecret'], jamendo: ['clientId'], giphy: ['apiKey'] };
  SHELF_SOURCES.forEach(function (s) {
    s.requiredKeys = REQUIRED[s.id] || s.keyFields.slice();
    if (s.keyFields.length) s.keyUrl = 'https://example.invalid/' + s.id + '/key';
    if (settings.sources[s.id]) s.enabled = settings.sources[s.id].enabled !== false;
  });
  SHELF_SOURCES.push({ id: 'lottiefiles', name: 'LottieFiles', categories: ['sticker'], keyFields: [], hasKey: {}, enabled: true, keyUrl: '', browseOnly: true, attribution: null });

  var LICENCES = {
    pexels: { code: 'pexels', name: 'Pexels License', creditRequired: false, commercialOk: true, derivativesOk: true, creditLine: '' },
    giphy: { code: 'giphy', name: 'GIPHY (non-commercial only)', creditRequired: false, commercialOk: false, derivativesOk: false, creditLine: '' },
    cc0: { code: 'cc0', name: 'CC0 1.0 Universal', creditRequired: false, commercialOk: true, derivativesOk: true, creditLine: '' },
    by: { code: 'cc-by', name: 'CC BY 4.0', creditRequired: true, commercialOk: true, derivativesOk: true, creditLine: '' },
    nc: { code: 'cc-by-nc', name: 'CC BY-NC 4.0', creditRequired: true, commercialOk: false, derivativesOk: true, creditLine: '' },
    unknown: { code: 'unknown', name: 'Licence unclear', creditRequired: false, commercialOk: false, derivativesOk: false, creditLine: '' },
  };
  var CYCLE = ['cc0', 'by', 'cc0', 'nc', 'by', 'unknown'];
  var COLORS = ['#1b2b33', '#202833', '#2b2420', '#22282e', '#2f2533', '#2c2a24', '#2a2a2e', '#1d2a2a'];
  var WORDS = ['wide shot', 'close-up', 'slow motion', 'loop', 'at dusk', 'from above', 'take 2', 'soft', 'hard hit', 'long'];
  var svgUrl = function (svg) { return 'data:image/svg+xml,' + encodeURIComponent(svg); };
  function thumbFor(n, sticker) {
    var c = COLORS[n % COLORS.length];
    if (sticker) return svgUrl('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="100" cy="100" r="70" fill="#f0a24a"/><circle cx="75" cy="85" r="10" fill="#1a1206"/><circle cx="125" cy="85" r="10" fill="#1a1206"/></svg>');
    return svgUrl('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="' + c + '"/><rect y="' + (90 + (n % 5) * 12) + '" width="320" height="90" fill="#12303a" opacity="0.7"/></svg>');
  }
  function wavePng(n) {
    var bars = '';
    for (var i = 0; i < 60; i++) {
      var hgt = Math.max(4, Math.round(Math.abs(Math.sin((i + n) / 4)) * 50 * Math.sin(Math.PI * (i + 1) / 61)));
      bars += '<rect x="' + i * 5 + '" y="' + (30 - hgt / 2) + '" width="3" height="' + hgt + '" fill="#f0a24a"/>';
    }
    return svgUrl('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="60">' + bars + '</svg>');
  }
  function peaksFor(n, count) {
    var out = [];
    for (var i = 0; i < count; i++) out.push(Math.sin(Math.PI * (i + 1) / (count + 1)) * (0.3 + 0.7 * Math.abs(Math.sin((i * 7 + n) / 5))));
    return out;
  }
  var PER_SOURCE = 20;
  function shelfItem(source, category, query, n) {
    var audio = category === 'music' || category === 'sfx';
    var lic = source.id === 'pexels' ? 'pexels' : source.id === 'giphy' ? 'giphy' : CYCLE[n % CYCLE.length];
    var licence = Object.assign({}, LICENCES[lic]);
    var title = query.charAt(0).toUpperCase() + query.slice(1) + ', ' + WORDS[n % WORDS.length] + (n > 9 ? ' ' + n : '');
    if (licence.creditRequired) licence.creditLine = '"' + title + '" by Creator ' + (n + 1) + ' (' + source.name + ') — ' + licence.name;
    var item = {
      resultId: source.id + ':' + category + '-' + n, source: source.id, sourceId: category + '-' + n, category: category,
      title: title, creator: 'Creator ' + (n + 1),
      thumbnail: audio ? null : thumbFor(n, category === 'sticker'),
      preview: null, waveform: null, duration: null, width: null, height: null, licence: licence,
      links: { source: true, creator: n % 3 !== 2, licence: lic !== 'unknown' },
    };
    if (audio) {
      item.duration = category === 'sfx' ? 1 + (n % 6) : 60 + n * 13;
      item.preview = { kind: 'audio', url: 'dev/sample.mp4' };
      item.waveform = source.id === 'freesound' ? { kind: 'image', url: wavePng(n) }
        : source.id === 'wikimedia' ? { kind: 'peaks', peaks: peaksFor(n, 400) } : { kind: 'lazy' };
    } else if (category === 'video') {
      item.duration = 5 + n * 4;
      item.width = n % 4 === 3 ? 1080 : 1920;
      item.height = n % 4 === 3 ? 1920 : 1080;
      item.preview = { kind: 'video', url: 'dev/sample.mp4' };
    } else {
      item.width = 1600;
      item.height = n % 3 === 0 ? 1600 : 900;
      if (category !== 'image') item.preview = { kind: 'image', url: thumbFor(n + 3, category === 'sticker') };
    }
    return item;
  }
  function renditionsFor(item) {
    if (item.category === 'video') {
      return [[3840, 2160, 142e6], [1920, 1080, 38e6], [1280, 720, 17e6], [640, 360, 5e6]].map(function (r, i) {
        return { id: 'v' + i, label: r[0] + '×' + r[1], ext: 'mp4', width: r[0], height: r[1], fps: 25, sizeBytes: r[2], auth: null };
      });
    }
    if (item.category === 'image') {
      return [['original', 4000, 3000, 6.1e6], ['large', 1880, 1410, 0.9e6], ['medium', 940, 705, 0.2e6]].map(function (r) {
        return { id: r[0], label: r[0], ext: 'jpg', width: r[1], height: r[2], fps: null, sizeBytes: r[3], auth: null };
      });
    }
    if (item.category === 'gif' || item.category === 'sticker') {
      var list = [{ id: 'webp', label: 'WebP', ext: 'webp', width: 480, height: 270, fps: null, sizeBytes: 0.8e6, auth: null }];
      if (item.category === 'gif') list.push({ id: 'mp4', label: 'MP4', ext: 'mp4', width: 480, height: 270, fps: null, sizeBytes: 0.3e6, auth: null });
      list.push({ id: 'gif', label: 'GIF', ext: 'gif', width: 480, height: 270, fps: null, sizeBytes: 2.4e6, auth: null });
      return list;
    }
    if (item.source === 'freesound') {
      return [{ id: 'preview-hq', label: 'Preview quality (MP3)', ext: 'mp3', width: null, height: null, fps: null, sizeBytes: 0.4e6, auth: null },
        { id: 'original', label: 'Original file', ext: 'wav', width: null, height: null, fps: null, sizeBytes: 2.2e6, auth: 'freesound' }];
    }
    return [{ id: 'mp3', label: 'MP3', ext: 'mp3', width: null, height: null, fps: null, sizeBytes: 4.2e6, auth: null }];
  }

  var shelfResults = {};
  var shelfJobs = [];
  var shelfListeners = [];
  var shelfLog = { searches: [], links: [], downloads: [], places: [], ingests: [], pastes: [], browsed: [], discards: [], reveals: 0, waveformActive: 0, waveformMax: 0 };
  var emitShelf = function () { var j = clone(shelfJobs); shelfListeners.forEach(function (fn) { fn(j); }); };
  var shelfError = function (channel, msg) { return wait(300).then(function () { throw remoteError(channel, msg); }); };

  function shelfSearch(req) {
    var r = req || {};
    var query = typeof r.query === 'string' ? r.query.trim() : '';
    shelfLog.searches.push(clone(r));
    if (!query) return shelfError('openshelf:search', 'Type something to search.');
    if (/fail/i.test(query)) return shelfError('openshelf:search', 'Took too long');
    var cursor = r.cursor || {};
    var candidates = SHELF_SOURCES.filter(function (s) {
      return !s.browseOnly && s.categories.indexOf(r.category) !== -1 && (!r.sourceIds || r.sourceIds.indexOf(s.id) !== -1);
    });
    var status = {};
    var next = {};
    var items = [];
    var more = false;
    var take = Math.max(1, Math.ceil(30 / Math.max(1, candidates.length)));
    candidates.forEach(function (s) {
      var at = cursor[s.id] || { page: 1, skip: 0 };
      if (at.done) { status[s.id] = 'exhausted'; next[s.id] = { done: true }; return; }
      if (s.id === 'pixabay') { status[s.id] = { error: 'NO_KEY', message: 'Add a key in Settings' }; next[s.id] = at; return; }
      if (s.id === 'openverse' && r.category === 'sfx') {
        status[s.id] = { error: 'RATE_LIMITED', message: 'Rate limited — try again in a minute', retryAfterSec: 60 };
        next[s.id] = at;
        more = true;
        return;
      }
      var total = /nothing/i.test(query) || (s.id === 'nasa' && r.category === 'sfx') ? 0 : PER_SOURCE;
      // "stuck": page 2 on gives page 1 again, and the cursor never ends.
      var from = /stuck/i.test(query) ? 0 : (at.page - 1) * take;
      for (var n = from; n < Math.min(total, from + take); n++) {
        var it = shelfItem(s, r.category, query, n);
        if (r.filters && r.filters.badge && [].concat(r.filters.badge).indexOf(window.OpenShelfLogic.badgeFor(it.licence).badge) === -1) continue;
        shelfResults[it.resultId] = it;
        items.push(it);
      }
      status[s.id] = 'ok';
      if (/stuck/i.test(query) || from + take < total) { next[s.id] = { page: at.page + 1, skip: 0 }; more = true; } else next[s.id] = { done: true };
    });
    return wait(500, { items: clone(items), cursor: more ? next : null, status: status });
  }

  // ---- Open Shelf library entries, players, captures, credits --------------------------
  // A finished shelf job becomes a library entry (app 'open-shelf') the players open.
  // Audio entries draw their waveform 1.5 s after the player first asks (a placeholder
  // until then); images show a drawn still; video, GIFs and stickers play the sample.
  // ?shelfplace=<reason> makes openshelf:place answer {ok: false, reason}; ?credits=1 starts
  // with one credit line.
  var LICENCE_URLS = {
    pexels: 'https://www.pexels.com/license/', giphy: 'https://support.giphy.com/hc/en-us/articles/360020027752',
    cc0: 'https://creativecommons.org/publicdomain/zero/1.0/', 'cc-by': 'https://creativecommons.org/licenses/by/4.0/',
    'cc-by-nc': 'https://creativecommons.org/licenses/by-nc/4.0/', pixabay: 'https://pixabay.com/service/license-summary/',
    tenor: 'https://tenor.com/legal-terms', 'lottie-simple': 'https://lottiefiles.com/page/license',
  };
  var CAPTURE_LICENCES = {
    pixabay: { code: 'pixabay', name: 'Pixabay Content License', creditRequired: false, commercialOk: true, derivativesOk: true },
    tenor: { code: 'tenor', name: 'Tenor (non-commercial only)', creditRequired: false, commercialOk: false, derivativesOk: false },
    by: LICENCES.by, cc0: LICENCES.cc0, 'by-nc': LICENCES.nc, unknown: LICENCES.unknown,
  };
  var jobItems = {}; // shelf job id -> what its entry will be
  var shelfEntryCount = 0;
  // Credit lines as openshelf:credits answers them: {text, category}.
  var shelfCredits = q.get('credits') ? [{ text: '"Morning Light" by Lena Orsa (Jamendo) — CC BY 4.0 https://creativecommons.org/licenses/by/4.0/', category: 'music' }] : [];
  var creditsFileExists = !!q.get('credits');
  var waveDrawn = {};
  function shelfEntryFor(job) {
    var it = jobItems[job.id] || {};
    var n = ++shelfEntryCount;
    var kind = it.category || 'video';
    var audio = kind === 'music' || kind === 'sfx';
    var licence = Object.assign({}, it.licence || LICENCES.unknown);
    licence.url = LICENCE_URLS[licence.code] || '';
    var entry = {
      id: 'mock-shelf-entry-' + job.id, app: 'open-shelf', kind: kind, title: it.title || job.title, creator: it.creator || '',
      source: it.source || 'link', sourceId: String(n), licence: licence,
      duration: audio ? it.duration || 9 : kind === 'image' ? null : 12, width: audio ? null : it.width || 1920, height: audio ? null : it.height || 1080,
      fps: audio || kind === 'image' ? null : 30, project: projectName, location: it.location || 'project', tags: [],
      addedAt: new Date().toISOString(), lastUsedAt: null, missing: false,
      mediaId: 'shelf-media-' + kind + '-' + n, cache: { filmstrip: null, waveform: null },
    };
    library.unshift(entry);
    return entry.id;
  }
  function shelfAnalysisFor(e) {
    var none = { filmstripId: null, waveformId: null, frames: null, scenes: null, video: null };
    if (e.kind === 'music' || e.kind === 'sfx') {
      var n = e.mediaId.split('-').pop();
      if (!waveDrawn[e.id]) {
        waveDrawn[e.id] = true;
        setTimeout(function () { window.__mock.emitAnalysisReady(e.id); }, 1500);
        return Object.assign({ status: 'queued' }, none);
      }
      return Object.assign({}, none, { status: 'ready', waveformId: 'shelf-wave-' + n, frames: 0, scenes: [] });
    }
    if (e.kind === 'image') return Object.assign({}, none, { status: 'ready', frames: 0, scenes: [] });
    return { status: 'ready', filmstripId: FILMSTRIP_ID, waveformId: null, frames: FRAMES, scenes: SCENES.slice(), video: { fps: 30, frames: 360 } };
  }
  function shelfMediaUrl(id) {
    var m = /^shelf-(media|wave)-(?:([a-z]+)-)?(\d+)$/.exec(String(id));
    if (!m) return null;
    if (m[1] === 'wave') return wavePng(Number(m[3]));
    if (m[2] === 'image') return thumbFor(Number(m[3]) + 2, false);
    return brokenMedia ? 'dev/missing.mp4' : 'dev/sample.mp4';
  }
  var captureListeners = [];
  var toastListeners = [];
  var captureSeq = 0;
  // A capture as the browser panel reports it (openshelf:captured).
  function emitCapture(siteId) {
    var site = { 'pixabay-music': ['music', 'pixabay'], 'pixabay-sfx': ['sfx', 'pixabay'], 'pixabay-gifs': ['gif', 'pixabay'], tenor: ['gif', 'tenor'],
      lottiefiles: ['sticker', 'lottie-simple'] }[siteId] || ['music', 'pixabay'];
    var id = '0b5d1b6e-7c3e-4c0a-9a43-' + ('000000000000' + (++captureSeq)).slice(-12);
    var payload = { captureId: id, suggested: { category: site[0], title: 'Summer Vibes', creator: 'Coma-Media', licenceCode: site[1],
      pageUrl: 'https://pixabay.com/music/search/upbeat/', siteId: siteId || 'pixabay-music' } };
    captureListeners.forEach(function (fn) { fn(clone(payload)); });
    return id;
  }
  // A capture or pasted link joins the queue like a download.
  function addShelfJob(title, item) {
    var job = { id: 'shelf-job-' + Date.now() + '-' + shelfJobs.length, title: title, thumbnail: null,
      status: 'queued', percent: null, speedBps: null, etaSec: null, message: null, code: null, entryId: null, url: null, videoId: null, height: null };
    jobItems[job.id] = item;
    shelfJobs.push(job);
    emitShelf();
    setTimeout(function () { runShelfJob(job, null); }, 300);
    return job.id;
  }
  function shelfPlace(req) {
    var r = req || {};
    var e = findEntry(r.entryId);
    var c = context();
    console.log('[mock] shelf place', JSON.stringify(r));
    shelfLog.places.push(clone(r));
    var fail = function (reason) { return wait(300, { ok: false, reason: reason, mode: r.mode, warnings: [], entryId: r.entryId }); };
    if (q.get('shelfplace')) return fail(q.get('shelfplace'));
    if (!e) return fail('FILE_MISSING');
    if (r.mode !== 'pool' && !c.timeline) return fail('NO_TIMELINE');
    if (r.mode === 'slot' && !c.timeline.marks) return fail('NO_MARKS');
    if (r.mode !== 'pool' && r.expect && r.expect.mode !== (c.timeline.marks ? 'slot' : 'free')) return fail('MODE_CHANGED');
    var audio = e.kind === 'music' || e.kind === 'sfx';
    var out = { ok: true, mode: r.mode, warnings: [], entryId: e.id, pieces: 1, shortByFrames: 0 };
    if (r.mode !== 'pool') {
      var tl = c.timeline;
      out.trackIndex = audio ? 3 : e.kind === 'gif' || e.kind === 'sticker' ? 4 : 2;
      var slotSec = tl.marks ? tl.marks.durationFrames / tl.fps : 0;
      var left = (e.duration || 0) - (r.startSec || 0);
      if (r.mode === 'slot' && e.duration && left < slotSec) {
        if (!audio || r.loop) { out.pieces = 1 + Math.ceil((slotSec - left) / e.duration - 1e-9); out.warnings.push('Repeated ' + out.pieces + '× to fill the slot'); }
        else out.warnings.push('Sound ends ' + (slotSec - left).toFixed(1) + 's before Out');
      }
    }
    if (e.licence && e.licence.creditRequired) {
      var line = ('"' + e.title + '" by ' + (e.creator || 'Unknown') + ' — ' + e.licence.name + ' ' + (e.licence.url || '')).trim();
      if (!shelfCredits.some(function (l) { return l.text === line; })) shelfCredits.push({ text: line, category: e.kind });
      creditsFileExists = true;
    }
    e.lastUsedAt = new Date().toISOString();
    return wait(300, out);
  }

  function runShelfJob(job, failMessage) {
    var steps = [];
    for (var p = 0; p <= 100; p += 10) steps.push({ status: 'downloading', percent: p, speedBps: 6.2 * 1048576, etaSec: Math.round((100 - p) / 10) });
    if (failMessage) steps.push({ status: 'converting', percent: null, speedBps: null, etaSec: null });
    var i = 0;
    var timer = setInterval(function () {
      if (job.status === 'cancelled') { clearInterval(timer); return; }
      var s = steps[i++];
      if (s) Object.assign(job, s);
      else {
        clearInterval(timer);
        Object.assign(job, { percent: null, speedBps: null, etaSec: null });
        if (failMessage) Object.assign(job, { status: 'error', message: failMessage, code: 'WEBP_CONVERT_FAILED' });
        else Object.assign(job, { status: 'done', entryId: shelfEntryFor(job) });
      }
      emitShelf();
    }, 250);
  }

  window.suite.shelf = {
    sources: function () { return wait(20, clone(SHELF_SOURCES)); },
    search: shelfSearch,
    detail: function (resultId) {
      var it = shelfResults[resultId];
      if (!it) return shelfError('openshelf:detail', 'That result has expired — search again.');
      return wait(250, { result: clone(it), renditions: renditionsFor(it) });
    },
    waveform: function (resultId) {
      var it = shelfResults[resultId];
      if (!it || !it.waveform || it.waveform.kind !== 'lazy') return shelfError('openshelf:waveform', 'No waveform for this result.');
      shelfLog.waveformActive++;
      shelfLog.waveformMax = Math.max(shelfLog.waveformMax, shelfLog.waveformActive);
      return wait(400, { peaks: peaksFor(resultId.length * 3, 300) }).then(function (v) { shelfLog.waveformActive--; return v; });
    },
    download: function (req) {
      var r = req || {};
      var it = shelfResults[r.resultId];
      shelfLog.downloads.push(clone(r));
      if (!it) return shelfError('openshelf:download', 'That result has expired — search again.');
      var job = { id: 'shelf-job-' + Date.now() + '-' + shelfJobs.length, title: it.title, thumbnail: it.thumbnail,
        status: 'queued', percent: null, speedBps: null, etaSec: null, message: null, code: null, entryId: null, url: null, videoId: null, height: null };
      jobItems[job.id] = Object.assign(clone(it), { location: r.location });
      shelfJobs.push(job);
      emitShelf();
      setTimeout(function () { runShelfJob(job, r.renditionId === 'webp' ? "This WebP couldn't be converted. Try the GIF version." : null); }, 300);
      return wait(60, job.id);
    },
    cancel: function (id) {
      shelfJobs.forEach(function (j) { if (j.id === id && j.status !== 'done' && j.status !== 'error') { j.status = 'cancelled'; j.percent = null; } });
      emitShelf();
      return wait(10);
    },
    list: function () { return wait(10, clone(shelfJobs)); },
    // LottieFiles is left out, as main does while the Lottie renderer isn't vendored.
    browseSites: function () { return wait(10, ['pixabay-music', 'pixabay-sfx', 'pixabay-gifs', 'tenor']); },
    // The browser panel isn't there: a toast, then (as if a download finished in it) a capture.
    browse: function (siteId) {
      console.log('[mock] browse', siteId);
      shelfLog.browsed.push(siteId);
      setTimeout(function () { toastListeners.forEach(function (fn) { fn({ message: 'Mock: the browser panel would open here' }); }); }, 200);
      setTimeout(function () { emitCapture(siteId); }, 1200);
      return wait(10);
    },
    ingest: function (req) {
      console.log('[mock] ingest', JSON.stringify(req));
      shelfLog.ingests.push(clone(req));
      if (!req || !/^[0-9a-f-]{36}$/.test(req.captureId)) return shelfError('openshelf:ingest', 'Invalid capture request');
      var lic = CAPTURE_LICENCES[req.licenceCode] || LICENCES.unknown;
      return wait(50, addShelfJob(req.title || 'Captured file', { category: req.category, title: req.title, creator: req.creator, source: 'pixabay-music',
        licence: Object.assign({ creditLine: '' }, lic), duration: 31, location: req.location }));
    },
    pasteLink: function (req) {
      console.log('[mock] pasteLink', JSON.stringify(req));
      shelfLog.pastes.push(clone(req));
      if (!req || !/^https:\/\//.test(req.url)) return shelfError('openshelf:pasteLink', 'Only https links can be added.');
      if (!/\.(mp3|wav|ogg|flac|m4a|mp4|mov|webm|gif|webp|png|jpe?g|json|lottie)$/i.test(req.url.split('?')[0])) {
        return shelfError('openshelf:pasteLink', "That link isn't a media file Open Shelf can add.");
      }
      var lic = CAPTURE_LICENCES[req.licenceCode] || LICENCES.unknown;
      return wait(50, addShelfJob(req.title || 'Pasted file', { category: req.category, title: req.title, creator: req.creator, source: 'link',
        licence: Object.assign({ creditLine: '' }, lic), duration: 31, location: req.location }));
    },
    place: shelfPlace,
    credits: function () {
      if (ctxMode === 'off') return wait(20, { baseDir: null, lines: [], nonCommercial: [] });
      var nc = library.filter(function (e) {
        return e.app === 'open-shelf' && e.project === projectName && e.lastUsedAt && e.licence && window.OpenShelfLogic.badgeFor(e.licence).badge === 'nc';
      }).map(function (e) { return { title: e.title, source: e.source === 'giphy' ? 'GIPHY' : e.source }; });
      return wait(20, { baseDir: media + '\\' + projectName, lines: clone(shelfCredits), nonCommercial: nc });
    },
    revealCredits: function () {
      if (ctxMode === 'off') return shelfError('openshelf:revealCredits', 'Open a project in Resolve first.');
      if (!creditsFileExists) return shelfError('openshelf:revealCredits', "There's no credits.txt for this project yet.");
      console.log('[mock] reveal', media + '\\' + projectName + '\\credits.txt');
      shelfLog.reveals++;
      return wait(10);
    },
    discard: function (captureId) {
      shelfLog.discards.push(captureId);
      if (!/^[0-9a-f-]{36}$/.test(String(captureId))) return shelfError('openshelf:discard', 'Invalid capture request');
      return wait(20, { discarded: true });
    },
    openLink: function (req) { shelfLog.links.push(clone(req)); console.log('[mock] openLink', JSON.stringify(req)); return wait(10); },
    onJobs: function (cb) { shelfListeners.push(cb); return function () { shelfListeners = shelfListeners.filter(function (f) { return f !== cb; }); }; },
    onCaptured: function (cb) { captureListeners.push(cb); return function () { captureListeners = captureListeners.filter(function (f) { return f !== cb; }); }; },
    onToast: function (cb) { toastListeners.push(cb); return function () { toastListeners = toastListeners.filter(function (f) { return f !== cb; }); }; },
  };
  var shelfSource = function (id) { return SHELF_SOURCES.filter(function (s) { return s.id === id; })[0] || null; };
  window.suite.secrets = {
    set: function (req) {
      var s = shelfSource(req && req.sourceId);
      if (!s || s.keyFields.indexOf(req.field) === -1 || !req.value) return shelfError('secrets:set', 'That key can’t be saved.');
      s.hasKey[req.field] = true;
      return wait(20, { hasKey: true });
    },
    clear: function (id) { var s = shelfSource(id); if (s) Object.keys(s.hasKey).forEach(function (k) { s.hasKey[k] = false; }); return wait(20); },
    test: function (id) {
      var s = shelfSource(id);
      if (!s || !s.requiredKeys.every(function (f) { return s.hasKey[f]; })) return wait(300, { ok: false, message: 'Add a key first.' });
      return wait(400, q.get('keytest') === 'fail' ? { ok: false, message: 'That key was refused' } : { ok: true, message: 'Works.' });
    },
  };
  // The settings sheet's source switches change what openshelf:sources says.
  var updateSettings = window.suite.settings.update;
  window.suite.settings.update = function (p) {
    return updateSettings(p).then(function (out) {
      if (p && p.sources) SHELF_SOURCES.forEach(function (s) { s.enabled = !(p.sources[s.id] && p.sources[s.id].enabled === false); });
      return out;
    });
  };

  // In-app updates (?update=1|fail|dev). The installed version is 1.0.0.
  var updateMode = q.get('update');
  var progressListeners = [];
  var updateRun = null; // {cancelled, phase} while an install runs
  var lastUpdate = null;
  var UPDATE_SIZE = 84 * 1024 * 1024;
  var emitProgress = function (p) { progressListeners.forEach(function (fn) { fn(p); }); };
  window.suite.updates = {
    info: function () { return wait(10, { version: '1.0.0', dev: updateMode === 'dev' }); },
    // check(false) is the startup check: skipped when switched off (the 24 h limit isn't mocked).
    check: function (manual) {
      if (updateMode === 'dev') return wait(10, { status: 'dev', current: '1.0.0' });
      if (manual !== true && !settings.updateCheckOnStartup) return wait(10, { status: 'skipped-check' });
      if (!updateMode) return wait(manual ? 700 : 50, (lastUpdate = { status: 'up-to-date', current: '1.0.0', latest: '1.0.0' }));
      return wait(manual ? 700 : 300, (lastUpdate = {
        status: 'available', current: '1.0.0', latest: '1.2.0', publishedAt: '2026-12-01T09:30:00Z',
        notes: "## What's new\n\n- Open Shelf: browse sites keep real file names\n- Preview volume slider next to every player\n" +
          '- <b>Not HTML</b>: release notes are shown as text\n\n## Fixes\n\n- Clip Grabber no longer forgets the quality\n',
        pageUrl: 'https://github.com/ferdousutsho1/editing-suite-for-davinci-resolve/releases/tag/v1.2.0',
        asset: { name: 'EditingSuite-Setup-1.2.0.exe', size: UPDATE_SIZE, url: 'https://github.com/mock/EditingSuite-Setup-1.2.0.exe' },
        sha256Url: 'https://github.com/mock/EditingSuite-Setup-1.2.0.exe.sha256',
        skipped: settings.updateSkippedVersion === '1.2.0',
      }));
    },
    // download in 10 steps, verify, install (the UAC wait), then ok (?update=fail: FAILED).
    install: function () {
      if (updateRun) return wait(10, { ok: false, code: 'BUSY' });
      if (!lastUpdate || lastUpdate.status !== 'available') return wait(10, { ok: false, code: 'NOT_CHECKED', message: 'Check for updates first.' });
      var run = (updateRun = { cancelled: false, phase: 'download' });
      var cancelled = function () { return { ok: false, code: 'CANCELLED', message: 'Update cancelled.' }; };
      var step = function (i) {
        if (run.cancelled) return Promise.resolve(cancelled());
        if (i <= 10) {
          emitProgress({ phase: 'download', received: Math.round(UPDATE_SIZE * i / 10), total: UPDATE_SIZE });
          return wait(400).then(function () { return step(i + 1); });
        }
        run.phase = 'verify';
        emitProgress({ phase: 'verify' });
        return wait(1200).then(function () {
          if (run.cancelled) return cancelled();
          run.phase = 'install';
          emitProgress({ phase: 'install' });
          return wait(3000, updateMode === 'fail'
            ? { ok: false, code: 'FAILED', message: "The update didn't finish. If Editing Suite doesn't open, download the installer from the Releases page." }
            : { ok: true, version: '1.2.0' });
        });
      };
      return step(0).then(function (res) { updateRun = null; return res; });
    },
    cancel: function () {
      if (updateRun && updateRun.phase === 'install') return wait(10, { ok: false, code: 'TOO_LATE' });
      if (updateRun) updateRun.cancelled = true;
      return wait(10, { ok: true });
    },
    openPage: function (url) {
      var ok = typeof url === 'string' && url.indexOf('https://github.com/') === 0;
      console.log('[mock] open in the browser', url, ok);
      return wait(10, { ok: ok });
    },
    onProgress: function (cb) { progressListeners.push(cb); return function () { progressListeners = progressListeners.filter(function (f) { return f !== cb; }); }; },
  };

  // The old "YouTube B-Roll" bin (?legacy=1|fail): asked once per project.
  var legacyClips = q.get('legacy') ? 7 : 0;
  window.suite.bins = {
    legacyState: function () {
      var lb = settings.legacyBin;
      var asked = lb.declined.indexOf(projectName) !== -1 || lb.done.indexOf(projectName) !== -1;
      return wait(80, { name: lb.name, exists: legacyClips > 0, clipCount: legacyClips, asked: asked });
    },
    moveLegacy: function () {
      if (q.get('legacy') === 'fail') return shelfError('bins:moveLegacy', 'Resolve could not move the clips.');
      var moved = legacyClips;
      legacyClips = 0;
      settings.legacyBin.done.push(projectName);
      persistSettings();
      return wait(600, { moved: moved });
    },
    declineLegacy: function () {
      settings.legacyBin.declined.push(projectName);
      persistSettings();
      return wait(50);
    },
  };

  // Two Open Shelf items already in the library (a credit-required track and a GIPHY GIF).
  [['music', 'Morning Light', 'Lena Orsa', 'jamendo', 'by', 134], ['gif', 'Dancing cat', 'catclub', 'giphy', 'giphy', 4]].forEach(function (d, i) {
    var lic = Object.assign({}, LICENCES[d[4]]);
    lic.url = LICENCE_URLS[lic.code] || '';
    if (lic.creditRequired) lic.creditLine = '"' + d[1] + '" by ' + d[2] + ' (Jamendo) — ' + lic.name + ' ' + lic.url;
    library.push({
      id: 'mock-shelf-seed-' + i, app: 'open-shelf', kind: d[0], title: d[1], creator: d[2], source: d[3], sourceId: String(900 + i),
      licence: lic, duration: d[5], width: d[0] === 'gif' ? 480 : null, height: d[0] === 'gif' ? 270 : null, fps: null,
      project: 'Editing Suite', location: 'project', tags: [d[0] === 'gif' ? 'GIF' : 'BGM'], addedAt: '2026-11-20T10:00:00Z', lastUsedAt: null,
      music: d[0] === 'music' ? { key: { name: 'A minor', camelot: '8A', percent: 72, confidence: 'medium', alt: { name: 'C major', camelot: '8B', percent: 14 } }, bpm: 96 } : null,
      missing: false, mediaId: 'shelf-media-' + d[0] + '-' + (900 + i), cache: { filmstrip: null, waveform: null },
    });
  });
  library.sort(function (a, b) { return a.addedAt < b.addedAt ? 1 : a.addedAt > b.addedAt ? -1 : 0; });

  // Project Music: ?ctx=off has no project; every file takes 0.6 s.
  var pmKey = function (name, camelot, percent, alt) { return { name: name, camelot: camelot, percent: percent, alt: { name: alt, camelot: '', percent: Math.round((100 - percent) / 2) } }; };
  var pmItems = [
    ['Opening theme.mp3', 'Music', 161, 'ready', { key: pmKey('A minor', '8A', 91, 'C major'), bpm: 120 }], ['Interview bed.wav', 'Music / Beds', 214, 'none'],
    ['Whoosh 04.wav', 'SFX', 1.6, 'none'], ['Old client track.mp3', 'Music', 95, 'missing'], ['Closing credits.flac', '', 188, 'none'],
  ].map(function (d, i) { return { id: String(i), name: d[0], bin: d[1], durationSec: d[2], status: d[3], music: d[4] || null, error: null }; });
  var pmListeners = [];
  var pmTimers = [];
  var pmSet = function (i, patch) { Object.assign(i, patch); pmListeners.forEach(function (fn) { fn(clone(i)); }); };
  window.suite.projectMusic = {
    list: function () { return wait(100, ctxMode === 'off' ? { project: null, items: [] } : { project: projectName, items: clone(pmItems) }); },
    detect: function (ids) {
      ids.forEach(function (id, n) {
        var i = pmItems[Number(id)];
        pmSet(i, { status: 'queued' });
        pmTimers.push(setTimeout(function () { pmSet(i, { status: 'ready', music: { key: pmKey('E♭ major', '5B', n ? 41 : 84, 'C minor'), bpm: n ? null : 92 } }); }, 600 * (n + 1)));
      });
      return wait(10, ids.length);
    },
    stop: function () {
      pmTimers.forEach(clearTimeout);
      pmItems.forEach(function (i) { if (i.status === 'queued') pmSet(i, { status: 'none' }); });
      return wait(10);
    },
    onChanged: function (fn) { pmListeners.push(fn); return function () { pmListeners.splice(pmListeners.indexOf(fn), 1); }; },
  };

  window.suite.freesound = {
    login: function () { SHELF_SOURCES[4].loggedIn = true; return wait(600, { loggedIn: true }); },
    logout: function () { SHELF_SOURCES[4].loggedIn = false; return wait(100, { loggedIn: false }); },
  };
  // The renderer only puts https preview-host URLs in src; the mock's are local or data: URLs.
  window.OpenShelf = window.OpenShelf || {};
  window.OpenShelf.previewUrl = function (u) {
    return typeof u === 'string' && (/^https:\/\//.test(u) || /^data:image\/svg\+xml,/.test(u) || /^dev\/[\w.-]+$/.test(u)) ? u : null;
  };

  // The URL behind a mock media id (es-media:// does not exist in a browser).
  var brokenMedia = q.get('media') === 'broken';
  function mediaUrl(id) {
    if (id === FILMSTRIP_ID) return q.get('filmstrip') === 'canvas' ? filmstrip() : 'dev/filmstrip.jpg';
    if (id === PROXY_ID) return 'dev/sample.mp4';
    var shelf = shelfMediaUrl(id);
    if (shelf) return shelf;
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
    // Moves the timeline In/Out (inclusive frames), as if changed in Resolve.
    moveMarks: function (inF, outF) { ctxMode = null; marksIn = inF; marksOut = outF; },
    probes: probes,
    places: places,
    downloads: downloads,
    searches: searches,
    // Open Shelf: the log, a capture from the browser panel (__mock.shelf.capture('tenor')).
    shelf: { log: shelfLog, waveformMax: function () { return shelfLog.waveformMax; }, capture: function (siteId) { return emitCapture(siteId); },
      credits: shelfCredits },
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
