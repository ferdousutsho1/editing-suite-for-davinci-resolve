'use strict';

// Open Shelf result cards and the media bits they share with the detail view:
// - OS.createCard(item, ctx) -> {el, item, focus, dispose}: one search result. The
//   title button opens the detail (it covers the card); the source name opens the
//   result's page in the user's browser (the link back Pexels asks for, for every
//   source); hovering or focusing a video/GIF card plays its muted preview.
// - OS.createWaveform(item, suite) -> {el, dispose}: an `image` waveform as an <img>,
//   `peaks` drawn as bars, `lazy` fetched (openshelf:waveform) once it scrolls into view,
//   at most WAVEFORM_CONCURRENCY at a time (the IPC's own limit).
// - OS.createPlayButton(item, opts) -> {el, dispose}: plays the audio preview; one
//   preview plays at a time across the app. OS.stopPreview() stops it.
// - OS.previewUrl(url) -> url|null: the gate for every URL put in src (main hands out
//   https preview-host URLs only; the CSP lists those hosts). The dev mock replaces it.
// ctx: {suite, sourceName(id), onOpen(item)}.
(function () {
  var Shell = globalThis.Shell;
  var L = globalThis.OpenShelfLogic;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var HOVER_DELAY_MS = 150;
  var WAVE_BARS = 64;
  var WAVEFORM_CONCURRENCY = 2;

  OS.previewUrl = OS.previewUrl || function (url) {
    return typeof url === 'string' && /^https:\/\//.test(url) ? url : null;
  };

  // ---- One audio preview at a time -------------------------------------------------

  var audio = null;
  var owner = null; // {set(playing)} of the button playing now

  function stopPreview() {
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    var o = owner;
    owner = null;
    if (o) o.set(false);
  }
  OS.stopPreview = stopPreview;

  function playPreview(url, who) {
    if (owner === who) { stopPreview(); return; }
    stopPreview();
    if (!audio) {
      audio = new Audio();
      audio.preload = 'none';
      Shell.previewMedia(audio);
      audio.addEventListener('ended', stopPreview);
    }
    owner = who;
    who.set(true);
    audio.src = url;
    audio.play().catch(function (err) {
      if (owner !== who || (err && err.name === 'AbortError')) return; // stopped or replaced meanwhile
      stopPreview();
      Shell.toast("Couldn't play the preview.", { kind: 'warn' });
    });
  }

  function createPlayButton(item, opts) {
    var o = opts || {};
    var p = item.preview;
    var url = p && p.kind === 'audio' ? OS.previewUrl(p.url) : null;
    var name = item.title || 'this sound';
    var btn = h('button', {
      class: 'os-play' + (o.large ? ' os-play--lg' : ''), type: 'button', 'aria-pressed': 'false',
      'aria-label': 'Play preview: ' + name, title: url ? 'Play the preview' : 'No preview for this one',
    }, Shell.icon('play', o.large ? 16 : 12));
    if (!url) btn.disabled = true;
    var me = {
      set: function (playing) {
        btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
        btn.setAttribute('aria-label', (playing ? 'Stop preview: ' : 'Play preview: ') + name);
        Shell.clear(btn);
        btn.appendChild(Shell.icon(playing ? 'pause' : 'play', o.large ? 16 : 12));
      },
    };
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (url) playPreview(url, me);
    });
    return { el: btn, dispose: function () { if (owner === me) stopPreview(); } };
  }

  // ---- Waveforms -------------------------------------------------------------------

  var peaksCache = new Map(); // resultId -> Promise<peaks>
  var waiting = [];
  var active = 0;

  function pump() {
    while (active < WAVEFORM_CONCURRENCY && waiting.length) {
      var job = waiting.shift();
      // The card went away before its turn: settle, so the cache lets a later card retry.
      if (job.cancelled()) { job.reject(new Error('SKIPPED')); continue; }
      active++;
      job.run().then(job.resolve, job.reject).then(function () { active--; pump(); });
    }
  }

  // Fetches a lazy waveform once per result; queued so at most WAVEFORM_CONCURRENCY run.
  function lazyPeaks(suite, resultId, cancelled) {
    if (peaksCache.has(resultId)) return peaksCache.get(resultId);
    var p = new Promise(function (resolve, reject) {
      waiting.push({
        run: function () { return suite.shelf.waveform(resultId).then(function (r) { return (r && r.peaks) || []; }); },
        cancelled: cancelled,
        resolve: resolve,
        reject: reject,
      });
      pump();
    });
    peaksCache.set(resultId, p);
    // A failure or a skipped fetch may be retried by a later card.
    p.catch(function () { peaksCache.delete(resultId); });
    return p;
  }

  var drawn = new WeakMap(); // canvas -> bars
  var resizer = typeof ResizeObserver === 'function'
    ? new ResizeObserver(function (entries) { entries.forEach(function (e) { draw(e.target); }); })
    : null;

  function draw(canvas) {
    var b = drawn.get(canvas);
    var w = canvas.clientWidth;
    var hgt = canvas.clientHeight;
    if (!w || !hgt) return;
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    var g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hgt);
    g.fillStyle = getComputedStyle(canvas).color;
    if (!b || !b.length) { // no peaks yet: a faint middle line
      g.globalAlpha = 0.25;
      g.fillRect(0, Math.floor(hgt / 2), w, 1);
      return;
    }
    var gap = 2;
    var bw = Math.max(1, (w - gap * (b.length - 1)) / b.length);
    g.globalAlpha = 0.85;
    b.forEach(function (v, i) {
      var bh = Math.max(2, v * hgt);
      g.fillRect(i * (bw + gap), (hgt - bh) / 2, bw, bh);
    });
  }

  function setBars(canvas, peaks) {
    drawn.set(canvas, L.bars(peaks, WAVE_BARS));
    draw(canvas);
  }

  var watcher = null; // IntersectionObserver for lazy waveforms
  var onVisible = new WeakMap(); // element -> fn

  function whenVisible(el, fn) {
    if (typeof IntersectionObserver !== 'function') { fn(); return function () {}; }
    if (!watcher) {
      watcher = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (!e.isIntersecting) return;
          var f = onVisible.get(e.target);
          watcher.unobserve(e.target);
          onVisible.delete(e.target);
          if (f) f();
        });
      }, { rootMargin: '200px 0px' });
    }
    onVisible.set(el, fn);
    watcher.observe(el);
    return function () { if (watcher) watcher.unobserve(el); onVisible.delete(el); };
  }

  function createWaveform(item, suite) {
    var w = item.waveform;
    var el = h('div', { class: 'os-wave', 'aria-hidden': 'true' });
    var disposed = false;
    var stopWatching = function () {};
    if (w && w.kind === 'image' && OS.previewUrl(w.url)) {
      var img = h('img', { class: 'os-wave-img', alt: '', draggable: 'false', referrerpolicy: 'no-referrer', loading: 'lazy' });
      img.addEventListener('error', function () { img.remove(); el.classList.add('is-empty'); });
      img.src = OS.previewUrl(w.url);
      el.appendChild(img);
      return { el: el, dispose: function () {} };
    }
    var canvas = h('canvas', { class: 'os-wave-bars' });
    el.appendChild(canvas);
    drawn.set(canvas, []);
    if (resizer) resizer.observe(canvas);
    if (w && w.kind === 'peaks') {
      setBars(canvas, w.peaks);
    } else if (w && w.kind === 'lazy') {
      stopWatching = whenVisible(el, function () {
        lazyPeaks(suite, item.resultId, function () { return disposed; }).then(function (peaks) {
          if (!disposed) setBars(canvas, peaks);
        }, function () {
          if (!disposed) el.title = "Couldn't load the waveform";
        });
      });
    } else {
      el.classList.add('is-empty');
    }
    return {
      el: el,
      dispose: function () {
        disposed = true;
        stopWatching();
        if (resizer) resizer.unobserve(canvas);
      },
    };
  }

  // ---- Cards -----------------------------------------------------------------------

  function badgeEl(licence, cls) {
    var b = L.badgeFor(licence);
    return h('span', { class: (cls || 'os-badge') + ' os-badge--' + b.badge, title: b.label, text: L.BADGE_SHORT[b.badge] });
  }

  function thumbImg(url, cls) {
    var u = OS.previewUrl(url);
    if (!u) return null;
    var img = h('img', { class: cls, alt: '', draggable: 'false', referrerpolicy: 'no-referrer', loading: 'lazy' });
    img.addEventListener('error', function () { img.remove(); });
    img.src = u;
    return img;
  }

  // A muted preview over the thumbnail while the card is hovered or focused.
  function hoverPreview(card, box, item) {
    var p = item.preview;
    var url = p && (p.kind === 'video' || p.kind === 'image') ? OS.previewUrl(p.url) : null;
    if (!url) return function () {};
    var timer = null;
    var shown = null;
    function start() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (shown) return;
        if (p.kind === 'video') {
          shown = h('video', { class: 'os-card-hover', 'aria-hidden': 'true' });
          shown.muted = true;
          shown.loop = true;
          shown.playsInline = true;
          shown.preload = 'auto';
          shown.src = url;
          shown.play().catch(function () {});
        } else {
          shown = h('img', { class: 'os-card-hover', alt: '', draggable: 'false', referrerpolicy: 'no-referrer' });
          shown.src = url;
        }
        shown.addEventListener('error', stop);
        box.appendChild(shown);
      }, HOVER_DELAY_MS);
    }
    function stop() {
      clearTimeout(timer);
      if (!shown) return;
      if (shown.tagName === 'VIDEO') { shown.pause(); shown.removeAttribute('src'); shown.load(); }
      shown.remove();
      shown = null;
    }
    card.addEventListener('mouseenter', start);
    card.addEventListener('mouseleave', stop);
    card.addEventListener('focusin', start);
    card.addEventListener('focusout', function (e) { if (!card.contains(e.relatedTarget)) stop(); });
    return stop;
  }

  function openSource(suite, item, name) {
    suite.shelf.openLink({ link: 'source', resultId: item.resultId }).catch(function (err) {
      Shell.toast("Couldn't open " + name + ': ' + Shell.errorText(err), { kind: 'error' });
    });
  }

  function createCard(item, ctx) {
    var suite = ctx.suite;
    var audioCard = L.isAudio(item.category);
    var disposers = [];
    var title = item.title || 'Untitled';
    var sourceName = ctx.sourceName(item.source);
    var box = h('div', { class: 'os-card-media' + (audioCard ? ' os-card-media--audio' : '') + (item.category === 'sticker' ? ' os-card-media--sticker' : '') });
    if (audioCard) {
      var play = createPlayButton(item);
      var wave = createWaveform(item, suite);
      disposers.push(play.dispose, wave.dispose);
      box.appendChild(play.el);
      box.appendChild(wave.el);
    } else {
      box.appendChild(h('span', { class: 'thumb-icon', 'aria-hidden': 'true' }, Shell.icon(item.category === 'video' ? 'film' : 'image', 24, 1.5)));
      var img = thumbImg(item.thumbnail, 'os-card-thumb');
      if (img) box.appendChild(img);
    }
    var dur = L.durationBadge(item);
    if (dur) box.appendChild(h('span', { class: 'thumb-badge', 'aria-hidden': 'true', text: dur }));

    var open = h('button', { class: 'os-card-open', type: 'button', title: title, text: title });
    open.addEventListener('click', function () { ctx.onOpen(item); });

    var lic = item.licence && item.licence.name ? item.licence.name : 'Licence unclear';
    var source = item.links && item.links.source
      ? h('button', { class: 'os-card-source', type: 'button', title: 'Open on ' + sourceName, text: sourceName,
        on: { click: function (e) { e.stopPropagation(); openSource(suite, item, sourceName); } } })
      : h('span', { class: 'os-card-source is-plain', text: sourceName });
    var foot = h('div', { class: 'os-card-foot' },
      h('span', { class: 'os-card-meta' }, source, h('span', { class: 'os-card-lic', text: ' · ' + lic, title: lic })),
      badgeEl(item.licence));

    var el = h('article', { class: 'os-card', 'data-result-id': item.resultId }, box, open, foot);
    if (!audioCard) disposers.push(hoverPreview(el, box, item));
    return {
      el: el,
      item: item,
      focus: function (o) { open.focus(o); },
      dispose: function () { disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } }); },
    };
  }

  OS.createCard = createCard;
  OS.createWaveform = createWaveform;
  OS.createPlayButton = createPlayButton;
  OS.badgeEl = badgeEl;
  OS.thumbImg = thumbImg;
  OS.openSource = openSource;
})();
