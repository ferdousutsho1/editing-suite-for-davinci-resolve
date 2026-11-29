'use strict';

// Pure logic for Open Shelf's players: the audio fades, the slot note, the place
// request (the fields placer.js and ipc.js cleanShelfPlaceRequest accept) and the
// toasts a place outcome gives. No DOM.
//
// Loads as CommonJS (node tests) or as a plain <script>, where it attaches
// globalThis.OpenShelfAudioLogic. Needs apps/clip-grabber/player-logic.js
// (globalThis.ClipGrabberPlayerLogic) loaded first.
(function () {
  var isNode = typeof module !== 'undefined' && module.exports;
  var P = isNode ? require('../clip-grabber/player-logic.js') : globalThis.ClipGrabberPlayerLogic;

  var MAX_FADE_SEC = 30;
  // The audioFades setting's defaults, in seconds.
  var DEFAULT_FADES = { music: { in: 0, out: 1 }, sfx: { in: 0, out: 0 } };

  var finite = function (n) { return typeof n === 'number' && isFinite(n); };
  var fadeSec = function (v) { return finite(v) ? Math.min(MAX_FADE_SEC, Math.max(0, v)) : 0; };

  // Each fade 0–30 s, and the two together at most lengthSec (shared in proportion).
  // An unknown length caps nothing but the 30 s.
  function clampFades(o) {
    var a = o || {};
    var fin = fadeSec(a.fadeInSec);
    var fout = fadeSec(a.fadeOutSec);
    if (finite(a.lengthSec)) {
      var len = Math.max(0, a.lengthSec);
      var total = fin + fout;
      if (total > len) {
        fin = total > 0 ? (fin / total) * len : 0;
        fout = len - fin;
      }
    }
    return { fadeInSec: fin, fadeOutSec: fout };
  }

  // The slot box's note: "Repeats 3× to fill" (Loop on, the clip is shorter), "Ends
  // 1.2s before Out" (Loop off, the clip runs out first), or null when it fits.
  function slotNote(o) {
    var a = o || {};
    if (!(finite(a.clipSec) && a.clipSec > 0) || !finite(a.slotSec)) return null;
    if (a.loop) return P.videoLoopNote({ clipSec: a.clipSec, startSec: a.startSec, slotSec: a.slotSec });
    var short = a.slotSec - (a.clipSec - (finite(a.startSec) ? a.startSec : 0));
    return short > 1e-6 ? 'Ends ' + Math.max(0.1, short).toFixed(1) + 's before Out' : null;
  }

  // The fades a fresh player starts with: the audioFades setting for this kind.
  function defaultFades(kind, settings) {
    var d = DEFAULT_FADES[kind] || { in: 0, out: 0 };
    var s = settings && settings.audioFades && settings.audioFades[kind];
    return {
      fadeInSec: fadeSec(s && finite(s.in) ? s.in : d.in),
      fadeOutSec: fadeSec(s && finite(s.out) ? s.out : d.out),
    };
  }

  // How long the sound will be on the timeline: the slot when it loops or the clip is
  // long enough, else what is left of the clip; In → Out at the playhead.
  function placedSec(o) {
    var a = o || {};
    if (a.mode === 'slot') {
      if (a.loop) return a.slotSec;
      return Math.max(0, Math.min(a.slotSec, a.clipSec - (finite(a.startSec) ? a.startSec : 0)));
    }
    return Math.max(0, a.outSec - a.inSec);
  }

  // openshelf:place's request. Slot: only the start (the length is the marks at the
  // click), the loop and the fades. Playhead: In → Out and the fades (never a loop).
  // Media Pool: In/Out marks only. Never withAudio (Clip Grabber's).
  function placeRequest(o) {
    var a = o || {};
    var req = { entryId: a.entryId, mode: a.mode };
    if (a.mode === 'pool') {
      req.startSec = a.inSec;
      req.endSec = a.outSec;
      return req;
    }
    if (a.mode === 'slot') {
      req.startSec = a.startSec;
      req.loop = !!a.loop;
    } else {
      req.startSec = a.inSec;
      req.endSec = a.outSec;
      req.loop = false;
    }
    req.fadeInSec = a.fadeInSec;
    req.fadeOutSec = a.fadeOutSec;
    if (a.expect) req.expect = a.expect;
    return req;
  }

  var REASONS = Object.assign({}, P.REASON_MESSAGES, { BAD_CATEGORY: "This file can't be placed." });
  var ERROR_REASONS = { FILE_MISSING: 1, APPEND_FAILED: 1, BAD_CATEGORY: 1 };

  // A place outcome as toasts, [{kind, text}]. media: 'audio' | 'video' | 'still'.
  function placeMessages(outcome, media) {
    var o = outcome || { ok: false, reason: 'APPEND_FAILED' };
    var out = [];
    if (!o.ok) {
      out.push({ kind: ERROR_REASONS[o.reason] ? 'error' : 'warn', text: REASONS[o.reason] || String(o.reason || 'Placement failed.') });
    } else if (o.mode === 'pool') {
      out.push({ kind: 'success', text: media === 'still' ? 'Added to Media Pool' : 'Added to Media Pool with In/Out set' });
    } else {
      out.push({ kind: 'success', text: finite(o.trackIndex) ? 'Placed on ' + (media === 'audio' ? 'A' : 'V') + o.trackIndex : 'Placed' });
    }
    (Array.isArray(o.warnings) ? o.warnings : []).forEach(function (w) { out.push({ kind: 'warn', text: String(w) }); });
    return out;
  }

  var api = {
    MAX_FADE_SEC: MAX_FADE_SEC,
    clampFades: clampFades,
    slotNote: slotNote,
    defaultFades: defaultFades,
    placedSec: placedSec,
    placeRequest: placeRequest,
    placeMessages: placeMessages,
  };
  if (isNode) module.exports = api;
  else globalThis.OpenShelfAudioLogic = api;
})();
