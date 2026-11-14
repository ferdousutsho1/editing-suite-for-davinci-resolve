'use strict';

// URL and time parsing for Clip Grabber.
//
// Works both as a CommonJS module and as a plain browser <script> (no bundler):
// when `module` is undefined it attaches globalThis.ClipGrabberUrl instead.
// Everything lives inside an IIFE so nothing leaks into the page's global scope,
// and it uses no Node-only APIs (only the WHATWG URL global).
(function () {
  var YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];
  var VIDEO_ID_RE = /^[\w-]{11}$/;
  var SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

  // Parse a time string into whole seconds. Accepts "45", "0:45", "1:02:03",
  // "1h2m3s", "1m30s", "90s". Returns null for anything else.
  function parseTimeInput(text) {
    if (typeof text !== 'string') return null;
    var s = text.trim().toLowerCase();
    if (!s) return null;

    if (/^\d+$/.test(s)) return Number(s);

    if (s.indexOf(':') !== -1) {
      var parts = s.split(':');
      if (parts.length > 3 || !parts.every(function (p) { return /^\d+$/.test(p); })) return null;
      var nums = parts.map(Number);
      // Every field below the leading one must be a valid sexagesimal digit.
      for (var i = 1; i < nums.length; i++) if (nums[i] > 59) return null;
      return nums.reduce(function (acc, n) { return acc * 60 + n; }, 0);
    }

    var m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
    if (m && (m[1] || m[2] || m[3])) {
      return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
    }
    return null;
  }

  function youtubeVideoId(u) {
    var id = null;
    if (u.hostname === 'youtu.be') {
      id = u.pathname.split('/')[1];
    } else {
      var segs = u.pathname.split('/').filter(Boolean);
      if (segs[0] === 'watch') id = u.searchParams.get('v');
      else if (['shorts', 'embed', 'live', 'v'].indexOf(segs[0]) !== -1) id = segs[1];
    }
    return id && VIDEO_ID_RE.test(id) ? id : null;
  }

  // Turn pasted text into one canonical single-video URL plus an optional start
  // time. YouTube links are reduced to https://www.youtube.com/watch?v=ID; other
  // http(s) links pass through unchanged. Returns null if the input is not a
  // usable URL, or is a YouTube link with no single video (playlist, channel).
  function normalizeUrl(input) {
    if (typeof input !== 'string') return null;
    var text = input.trim();
    if (!text || /\s/.test(text)) return null;

    var u;
    try {
      u = new URL(SCHEME_RE.test(text) ? text : 'https://' + text);
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.hostname.indexOf('.') === -1) return null;

    if (YOUTUBE_HOSTS.indexOf(u.hostname) === -1) {
      return { url: u.href, videoId: null, startSec: null };
    }

    var videoId = youtubeVideoId(u);
    if (!videoId) return null;
    var t = u.searchParams.get('t');
    if (t === null) t = u.searchParams.get('start');
    return {
      url: 'https://www.youtube.com/watch?v=' + videoId,
      videoId: videoId,
      startSec: t === null ? null : parseTimeInput(t),
    };
  }

  var api = { normalizeUrl: normalizeUrl, parseTimeInput: parseTimeInput };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ClipGrabberUrl = api;
})();
