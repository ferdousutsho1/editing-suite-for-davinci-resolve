'use strict';

// Pure logic for the Open Shelf screens: the search page state (pages merged,
// de-duplicated, when to load more), the source chips, licence badges and
// wording, the filters, renditions and a few card labels. No DOM.
//
// Loads as CommonJS (node tests) or as a plain <script>, where it attaches
// globalThis.OpenShelfLogic. Same pattern as apps/clip-grabber/player-logic.js.
// Needs apps/open-shelf/licence.js (globalThis.OpenShelfLicence) and
// apps/clip-grabber/format.js (globalThis.ClipGrabberFormat) loaded first.
(function () {
  var isNode = typeof module !== 'undefined' && module.exports;
  var Lic = isNode ? require('../../../apps/open-shelf/licence.js') : globalThis.OpenShelfLicence;
  var F = isNode ? require('../clip-grabber/format.js') : globalThis.ClipGrabberFormat;

  var LOAD_MORE_PX = 600;
  // [id, tab label, folder]: the Open Shelf categories (core/categories.js), in order.
  var CATEGORIES = [
    ['music', 'Music', 'Music'],
    ['sfx', 'SFX', 'SFX'],
    ['video', 'Videos', 'Videos'],
    ['image', 'Images', 'Images'],
    ['gif', 'GIFs', 'GIFs'],
    ['sticker', 'Stickers', 'Stickers'],
  ];
  var AUDIO = { music: true, sfx: true };
  var RATE_LIMITED = 'Rate limited — try again in a minute';
  var WARN_ERRORS = { RATE_LIMITED: true, TIMEOUT: true };
  var BADGE_SHORT = { free: 'No credit', credit: 'Credit', nc: 'Non-commercial' };

  var isNum = function (v) { return typeof v === 'number' && isFinite(v); };
  var isError = function (st) { return !!st && typeof st === 'object' && typeof st.error === 'string'; };
  var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };

  function isAudio(category) { return !!AUDIO[category]; }

  function categoryRow(id) {
    for (var i = 0; i < CATEGORIES.length; i++) if (CATEGORIES[i][0] === id) return CATEGORIES[i];
    return null;
  }

  // ---- Search page state ---------------------------------------------------------------

  // items: the cards in order; ids: resultId -> true; status: per source, the last answer;
  // counts: items per source; cursor: what to hand back for the next page (null: nothing
  // more); added: new items in the last page; done: every source finished or failing.
  function emptyState() {
    return { items: [], ids: {}, status: {}, counts: {}, cursor: null, done: false, added: 0, pages: 0 };
  }

  // A source is finished when its cursor says done, or it is exhausted, off or failing.
  function isDone(status, cursor) {
    if (!cursor || typeof cursor !== 'object') return true;
    var ids = Object.keys(cursor);
    Object.keys(status).forEach(function (id) { if (ids.indexOf(id) === -1) ids.push(id); });
    return ids.every(function (id) {
      var c = cursor[id];
      var st = status[id];
      return (c && c.done === true) || st === 'exhausted' || st === 'off' || isError(st);
    });
  }

  // One openshelf:search answer added to the state; returns a new state.
  function mergePage(state, response) {
    var s = state || emptyState();
    var r = response || {};
    var ids = Object.assign({}, s.ids);
    var counts = Object.assign({}, s.counts);
    var items = s.items.slice();
    var added = 0;
    (Array.isArray(r.items) ? r.items : []).forEach(function (it) {
      if (!it || typeof it.resultId !== 'string' || has(ids, it.resultId)) return;
      ids[it.resultId] = true;
      items.push(it);
      added++;
      counts[it.source] = (counts[it.source] || 0) + 1;
    });
    var status = Object.assign({}, s.status, r.status && typeof r.status === 'object' ? r.status : {});
    var cursor = r.cursor && typeof r.cursor === 'object' ? r.cursor : null;
    return {
      items: items, ids: ids, status: status, counts: counts, cursor: cursor,
      done: isDone(status, cursor), added: added, pages: s.pages + 1,
    };
  }

  // How the next page comes: 'auto' (scrolling near the bottom loads it), 'button' (Load
  // more: the last page brought nothing new, or every source is failing but may answer
  // again; R11) or 'none' (nothing more).
  function loadMode(state) {
    if (!state || !state.cursor) return 'none';
    return !state.done && state.added > 0 ? 'auto' : 'button';
  }

  // scrollBottomPx: where the bottom of the results is, from the top of the viewport;
  // viewportPx: the viewport's height. True within LOAD_MORE_PX of the bottom.
  function shouldLoadMore(scrollBottomPx, viewportPx, loading, done) {
    if (loading || done || !isNum(scrollBottomPx) || !isNum(viewportPx)) return false;
    return scrollBottomPx - viewportPx <= LOAD_MORE_PX;
  }

  // ---- Source chips --------------------------------------------------------------------

  // source: {id, name, enabled}; status: the source's last answer ('ok', 'exhausted', 'off',
  // {error, message}) or undefined before a search; extra: {count, total} items found by
  // this source and by all (R12: "No results" when others found something).
  // -> {label (the words after the name, '' when fine), tone, title, inactive (can't search)}
  function chipFor(source, status, extra) {
    var name = (source && (source.name || source.id)) || 'This source';
    if ((source && source.enabled === false) || status === 'off') {
      return { label: 'Off in Settings', tone: 'off', title: name + ' is switched off in Settings', inactive: true };
    }
    if (isError(status)) {
      if (status.error === 'NO_KEY') {
        var msg = status.message || 'Add a key in Settings';
        return { label: msg, tone: 'off', title: name + ': ' + msg, inactive: true };
      }
      var text = status.error === 'RATE_LIMITED' ? status.message || RATE_LIMITED : status.message || "Couldn't reach " + name;
      return { label: text, tone: WARN_ERRORS[status.error] ? 'warn' : 'error', title: name + ': ' + text, inactive: false };
    }
    var e = extra || {};
    if ((status === 'ok' || status === 'exhausted') && e.count === 0 && e.total > 0) {
      return { label: 'No results', tone: 'off', title: name + ' found nothing for this search', inactive: false };
    }
    return { label: '', tone: 'ok', title: name, inactive: false };
  }

  // ---- Licences ------------------------------------------------------------------------

  // licence.js classify: {badge: 'free'|'credit'|'nc', label}. A result without a licence
  // is treated as unknown.
  function badgeFor(licence) {
    return Lic.classify(licence || { code: 'unknown' });
  }

  // One or two sentences for the detail view's licence block.
  function licenceText(licence) {
    var l = licence || { code: 'unknown' };
    if (l.code === 'unknown') return "The licence couldn't be confirmed. Treat it as non-commercial and check the source page before using it.";
    if (!l.commercialOk) return 'Only for non-commercial work.' + (l.creditRequired ? ' Credit the creator.' : '');
    if (!l.derivativesOk) return 'Use it unchanged only: no edits, crops or remixes.' + (l.creditRequired ? ' Credit the creator.' : '');
    if (l.creditRequired) return 'Free to use, including commercially, when you credit the creator. The credit line goes into credits.txt when you place it.';
    return 'Free to use, including commercially. No credit needed.';
  }

  // ---- Filters -------------------------------------------------------------------------

  var LICENCES = [['any', 'Any licence'], ['free', 'No credit needed'], ['credit', 'Credit required'], ['nc', 'Non-commercial']];
  // [id, label, minSec, maxSec]
  var LENGTHS = {
    sfx: [['any', 'Any'], ['short', 'Under 3 s', null, 3], ['mid', '3–30 s', 3, 30], ['long', 'Over 30 s', 30, null]],
    music: [['any', 'Any'], ['short', 'Under 1 min', null, 60], ['mid', '1–3 min', 60, 180], ['long', 'Over 3 min', 180, null]],
    video: [['any', 'Any'], ['short', 'Under 10 s', null, 10], ['mid', '10–30 s', 10, 30], ['long', 'Over 30 s', 30, null]],
  };
  var ORIENTATIONS = [['any', 'Any'], ['landscape', 'Landscape'], ['portrait', 'Portrait'], ['square', 'Square']];
  var HAS_ORIENTATION = { video: true, image: true, gif: true };

  // What the filter row shows for a category: lengths (null: no length filter) and
  // whether there is an orientation filter.
  function filterOptions(category) {
    return { licences: LICENCES, lengths: LENGTHS[category] || null, orientation: !!HAS_ORIENTATION[category], orientations: ORIENTATIONS };
  }

  // {licence, length, orientation} (select values) -> the request's filters.
  function buildFilters(category, v) {
    var o = v || {};
    var out = {};
    if (o.licence && o.licence !== 'any' && BADGE_SHORT[o.licence]) out.badge = o.licence;
    var lengths = LENGTHS[category];
    var len = lengths && o.length && o.length !== 'any' ? lengths.filter(function (l) { return l[0] === o.length; })[0] : null;
    if (len) {
      if (len[2] != null) out.minSec = len[2];
      if (len[3] != null) out.maxSec = len[3];
    }
    if (HAS_ORIENTATION[category] && o.orientation && o.orientation !== 'any') out.orientation = o.orientation;
    return out;
  }

  // The same search, whatever order the sources were picked in.
  function searchKey(req) {
    var r = req || {};
    var ids = Array.isArray(r.sourceIds) ? r.sourceIds.slice().sort() : null;
    var f = r.filters || {};
    var filters = Object.keys(f).sort().map(function (k) { return [k, f[k]]; });
    return JSON.stringify([r.query, r.category, ids, filters]);
  }

  // ---- Renditions ----------------------------------------------------------------------

  function fpsText(fps) {
    return isNum(fps) && fps > 0 ? Math.round(fps * 100) / 100 + ' fps' : '';
  }

  function dims(r) {
    return isNum(r.width) && isNum(r.height) && r.width > 0 && r.height > 0 ? r.width + '×' + r.height : '';
  }

  // The rendition list's columns: main (size, or the source's label), meta (rate, file
  // type), size (file size, approximate).
  function renditionParts(r) {
    var x = r || {};
    var d = dims(x);
    return {
      main: d || x.label || '',
      meta: [fpsText(x.fps), d && x.ext ? String(x.ext).toUpperCase() : ''].filter(Boolean).join(' · '),
      size: F.formatBytes(x.sizeBytes, true),
    };
  }

  // '3840×2160 · 25 fps · ~120 MB', unknown parts left out.
  function renditionLabel(r) {
    var x = r || {};
    return [dims(x) || x.label || '', fpsText(x.fps), F.formatBytes(x.sizeBytes, true)].filter(Boolean).join(' · ');
  }

  // GIFs and stickers: the gif first and webp last (R18: ffmpeg can't read animated WebP).
  function orderRenditions(category, list) {
    var all = Array.isArray(list) ? list.slice() : [];
    if (category !== 'gif' && category !== 'sticker') return all;
    var ext = function (r) { return String((r && r.ext) || '').toLowerCase(); };
    return all.filter(function (r) { return ext(r) === 'gif'; })
      .concat(all.filter(function (r) { return ext(r) !== 'gif' && ext(r) !== 'webp'; }))
      .concat(all.filter(function (r) { return ext(r) === 'webp'; }));
  }

  // A rendition that can be downloaded now (the Freesound original needs a login).
  function usable(r, opts) {
    return !!r && (r.auth !== 'freesound' || !!(opts && opts.loggedIn));
  }

  // The id preselected in the detail view: for video the biggest up to 1080p (short side),
  // else the first usable one. null when there is none.
  function defaultRendition(category, list, opts) {
    var ok = (Array.isArray(list) ? list : []).filter(function (r) { return usable(r, opts); });
    if (!ok.length) return null;
    if (category === 'video') {
      var best = null;
      ok.forEach(function (r) {
        if (!isNum(r.width) || !isNum(r.height)) return;
        var side = Math.min(r.width, r.height);
        if (side <= 1080 && (!best || side > Math.min(best.width, best.height))) best = r;
      });
      if (best) return best.id;
    }
    return ok[0].id;
  }

  function downloadLabel(category, r) {
    if (!r) return 'Download';
    if (category === 'video' && isNum(r.width) && isNum(r.height)) return 'Download ' + Math.min(r.width, r.height) + 'p';
    if (category === 'image' && dims(r)) return 'Download ' + dims(r);
    if (r.ext) return 'Download ' + String(r.ext).toUpperCase();
    return 'Download';
  }

  // ---- Cards and places ----------------------------------------------------------------

  function durationBadge(item) {
    var it = item || {};
    var d = F.formatDuration(it.duration);
    if (d) return d;
    if (it.category === 'gif') return 'GIF';
    if (it.category === 'sticker') return 'Sticker';
    return '';
  }

  // Peaks (any sign) -> n bar heights between 0 and 1, the loudest bar at 1.
  function bars(peaks, n) {
    var p = (Array.isArray(peaks) ? peaks : []).filter(isNum).map(Math.abs);
    if (!p.length || !(n > 0)) return [];
    var count = Math.min(Math.floor(n), p.length);
    var out = [];
    for (var i = 0; i < count; i++) {
      var from = Math.floor((i * p.length) / count);
      var to = Math.max(from + 1, Math.floor(((i + 1) * p.length) / count));
      var m = 0;
      for (var j = from; j < to; j++) if (p[j] > m) m = p[j];
      out.push(m);
    }
    var top = Math.max.apply(null, out);
    return out.map(function (v) { return top > 0 ? v / top : 0; });
  }

  // Under the Project/Global toggle: where the download goes.
  function whereText(location, category, sharedRoot) {
    var row = categoryRow(category);
    var folder = 'Open Shelf\\' + (row ? row[2] : '');
    if (location === 'global') {
      var root = String(sharedRoot || '').replace(/[\\/]+$/, '');
      return (root ? root + '\\' : 'The shared folder\\') + folder + ' — reusable in every project';
    }
    return folder + " in this project's folder — this project only";
  }

  // ---- Browse sites, paste a link, the capture dialog -------------------------------------

  // [id, title]: the sites the browser panel opens (apps/open-shelf/browse.js BROWSE_SITES).
  var BROWSE_SITES = [
    ['pixabay-music', 'Pixabay Music'],
    ['pixabay-sfx', 'Pixabay Sound effects'],
    ['pixabay-gifs', 'Pixabay GIFs'],
    ['tenor', 'Tenor'],
    ['lottiefiles', 'LottieFiles'],
  ];
  // The Browse menu's rows: the sites whose ids main says are available (openshelf:browseSites),
  // in menu order. Without an answer, every site but LottieFiles (which needs the vendored
  // Lottie renderer, and main refuses it while that is missing).
  function browseMenuSites(availableIds) {
    if (!Array.isArray(availableIds)) return BROWSE_SITES.filter(function (s) { return s[0] !== 'lottiefiles'; });
    return BROWSE_SITES.filter(function (s) { return availableIds.indexOf(s[0]) !== -1; });
  }

  // What closing the capture dialog does, by how it was closed ('scrim' | 'escape' | 'discard')
  // and what it holds ('capture' | 'paste'): 'none' (stay open), 'close' (just close),
  // 'keep' (close, the capture stays held and is offered again later) or 'discard' (close
  // and delete the captured file). Only the Discard button deletes.
  function captureDismissal(how, kind) {
    if (how === 'scrim') return 'none';
    if (kind !== 'capture') return 'close';
    return how === 'discard' ? 'discard' : 'keep';
  }

  // A pasted file's category, by extension (capture.js MEDIA_EXTS).
  var EXT_CATEGORY = {
    mp3: 'music', wav: 'music', ogg: 'music', flac: 'music', m4a: 'music',
    mp4: 'video', mov: 'video', webm: 'video',
    gif: 'gif', webp: 'gif', png: 'image', jpg: 'image', jpeg: 'image', json: 'sticker', lottie: 'sticker',
  };

  // What a pasted link suggests: {https, ext, category, title, fileName}, or null when it
  // isn't a link. Main checks it again (and refuses anything but https media).
  function linkGuess(text) {
    var u;
    try { u = new URL(String(text == null ? '' : text).trim()); } catch (err) { return null; }
    var base = u.pathname.split('/').pop() || '';
    try { base = decodeURIComponent(base); } catch (err) { /* keep it encoded */ }
    var m = /\.([A-Za-z0-9]{1,8})$/.exec(base);
    var ext = m ? m[1].toLowerCase() : '';
    if (!EXT_CATEGORY[ext]) ext = '';
    return {
      https: u.protocol === 'https:', ext: ext, category: ext ? EXT_CATEGORY[ext] : null,
      title: base.replace(/\.[A-Za-z0-9]{1,8}$/, '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200),
      fileName: base,
    };
  }

  // A capture's licence code as service.js licenceFor reads it: a named licence, else a
  // Creative Commons code. Unknown codes are 'unknown'.
  function licenceFor(code) {
    var l = Lic.named(code);
    return l.code === code ? l : Lic.fromCc(code);
  }
  var LICENCE_VALUES = ['pixabay', 'pexels', 'cc0', 'by', 'by-sa', 'by-nc', 'tenor'];
  var BADGE_WORDS = { free: 'no credit needed', credit: 'credit required', nc: 'non-commercial' };

  // The capture dialog's licence list: [{value (what openshelf:ingest takes), code, label}],
  // the usual ones, then the site's own (when it isn't one of them), then Other / unclear.
  function licenceChoices(suggested) {
    var values = LICENCE_VALUES.slice();
    if (typeof suggested === 'string' && values.indexOf(suggested) === -1 && suggested !== 'unknown'
      && licenceFor(suggested).code !== 'unknown') values.push(suggested);
    var out = values.map(function (v) {
      var l = licenceFor(v);
      var name = l.name;
      return { value: v, code: l.code, label: /non-commercial/i.test(name) ? name : name + ' — ' + BADGE_WORDS[Lic.classify(l).badge] };
    });
    out.push({ value: 'unknown', code: 'unknown', label: 'Other / unclear' });
    return out;
  }

  // ---- Credits ------------------------------------------------------------------------------

  // openshelf:credits' lines as the panel lists them and the Credits button counts them:
  // [{text, category, label}], blank lines left out.
  function creditItems(reply) {
    var lines = reply && Array.isArray(reply.lines) ? reply.lines : [];
    var out = [];
    lines.forEach(function (l) {
      var o = typeof l === 'string' ? { text: l } : l;
      if (!o || typeof o.text !== 'string' || !o.text.trim()) return;
      var row = categoryRow(o.category);
      out.push({ text: o.text, category: row ? row[0] : null, label: row ? row[1] : '' });
    });
    return out;
  }

  // The red note under the credits: the non-commercial items placed in this project.
  function ncWarning(items) {
    var list = Array.isArray(items) ? items.filter(function (i) { return i && i.title; }) : [];
    if (!list.length) return '';
    var one = list.length === 1;
    var names = list.map(function (i) { return '“' + i.title + '”' + (i.source ? ' from ' + i.source : ''); }).join(', ');
    return list.length + (one ? ' non-commercial item is' : ' non-commercial items are') + ' also on the timeline ('
      + (one ? 'red marker' : 'red markers') + '): ' + names + '. Swap ' + (one ? 'it' : 'them') + ' out before using this video commercially.';
  }

  var api = {
    CATEGORIES: CATEGORIES,
    creditItems: creditItems,
    ncWarning: ncWarning,
    BROWSE_SITES: BROWSE_SITES,
    browseMenuSites: browseMenuSites,
    captureDismissal: captureDismissal,
    linkGuess: linkGuess,
    licenceChoices: licenceChoices,
    BADGE_SHORT: BADGE_SHORT,
    LOAD_MORE_PX: LOAD_MORE_PX,
    isAudio: isAudio,
    emptyState: emptyState,
    mergePage: mergePage,
    loadMode: loadMode,
    shouldLoadMore: shouldLoadMore,
    chipFor: chipFor,
    badgeFor: badgeFor,
    licenceText: licenceText,
    filterOptions: filterOptions,
    buildFilters: buildFilters,
    searchKey: searchKey,
    renditionParts: renditionParts,
    renditionLabel: renditionLabel,
    orderRenditions: orderRenditions,
    usable: usable,
    defaultRendition: defaultRendition,
    downloadLabel: downloadLabel,
    durationBadge: durationBadge,
    bars: bars,
    whereText: whereText,
  };
  if (isNode) module.exports = api;
  else globalThis.OpenShelfLogic = api;
})();
