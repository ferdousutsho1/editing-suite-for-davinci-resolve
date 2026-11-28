'use strict';

// The Clip Grabber preview player: pick which part of a downloaded clip goes
// into the timeline and place it. Slot mode (the timeline has In/Out marks)
// drags a fixed-length window that loops; free mode sets In/Out handles.
// The scrubber lives in player-scrubber.js, the pure logic in player-logic.js.
//
// CG.mountPlayer(host, suite, store, entry, opts) -> {entryId, unmount()}
//   entry: a library:get view ({id, mediaId, title, channel, duration, fps, ...})
//   opts: {onClose(), focusSearch(), pasteLink(), onDownloadAgain(entry), refreshContext(),
//          focus (default true)}
// CG.mediaUrl(id): the URL for a media id (es-media://file/<id>); the dev mock
// pre-seeds ClipGrabber.mediaUrl so the browser preview can play a local file.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var CLICK_HOLD_MS = 700; // swallow the second click of a double-click
  var FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

  if (typeof CG.mediaUrl !== 'function') {
    CG.mediaUrl = function (id) { return 'es-media://file/' + encodeURIComponent(id); };
  }

  var PLAY_PATH = 'M8 5v14l11-7z';
  function glyph(paused) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    var shapes = paused ? [['path', { d: PLAY_PATH }]]
      : [['rect', { x: 6, y: 5, width: 4, height: 14, rx: 1 }], ['rect', { x: 14, y: 5, width: 4, height: 14, rx: 1 }]];
    shapes.forEach(function (s) {
      var n = document.createElementNS('http://www.w3.org/2000/svg', s[0]);
      Object.keys(s[1]).forEach(function (k) { n.setAttribute(k, String(s[1][k])); });
      svg.appendChild(n);
    });
    return svg;
  }

  function mountPlayer(host, suite, store, entry, opts) {
    var o = opts || {};
    var entryId = entry.id;
    var disposers = [];
    var disposed = false;
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    function on(target, type, fn, options) {
      target.addEventListener(type, fn, options);
      disposers.push(function () { target.removeEventListener(type, fn, options); });
    }

    // The clip's rate and length: Resolve's (after a first import), else the
    // analysed stream, else yt-dlp's fps and the container (P.clipTiming).
    var videoInfo = null; // analysis {fps, frames}
    var containerSec = NaN; // video.duration once loaded
    var timing = P.clipTiming(entry, null, NaN);
    var fps = timing.fps;
    var dur = timing.durationSec;
    var mode = null; // 'slot' | 'free', set by applyCtx
    var win = { start: 0, len: 0, note: '' };
    var handles = { inSec: 0, outSec: dur };
    var handlesTouched = false;
    var shuttle = 0; // playback speed: -4..4, 0 = stopped
    var revRaf = null;
    var revLast = 0;
    var vfc = null;
    var loopTimer = null;
    var triedProxy = false;
    var pendingSeek = null;
    var analysis = { state: 'analysing', cuts: [], filmstripUrl: null };

    // ---- DOM --------------------------------------------------------------
    var video = h('video', { class: 'pl-video', preload: 'metadata', playsinline: true, 'aria-label': 'Clip preview' });
    var playBtn = h('button', { class: 'pl-play', type: 'button', 'aria-label': 'Play (Space)' }, glyph(true));
    var timeLabel = h('span', { class: 'pl-time', 'aria-hidden': 'true' });
    var loopBadge = h('span', { class: 'pl-badge', text: 'Looping slot' });
    var missingText = h('strong');
    var missingSub = h('span');
    var againBtn = h('button', { class: 'btn btn--md btn--primary', type: 'button', text: 'Download again', hidden: true });
    var missing = h('div', { class: 'pl-missing', hidden: true, role: 'status' },
      Shell.icon('alert', 18, 2.2), missingText, missingSub, againBtn);
    var videoBox = h('div', { class: 'pl-video-box' }, video, playBtn, timeLabel, loopBadge, missing);

    var closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close player', title: 'Close player (Esc)' },
      Shell.icon('x', 15, 2));
    var titles = h('div', { class: 'pl-titles' },
      h('div', { class: 'pl-title-row' }, h('h2', { class: 'pl-title', text: entry.title || 'Untitled video' }), closeBtn),
      h('p', { class: 'pl-meta', text: P.metaLine(entry) }));

    var roLabel = h('span', { class: 'pl-ro-label' });
    var roRange = h('span', { class: 'pl-ro-range' });
    var roDetail = h('span', { class: 'pl-ro-detail' });
    var roShort = h('span', { class: 'pl-ro-short', hidden: true });
    var readout = h('div', { class: 'pl-readout', role: 'group' }, roLabel, roRange, roDetail, roShort);

    var segVideo = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: 'Video' });
    var segAudio = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: 'Video + Audio' });
    var seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Import' }, segVideo, segAudio);

    var actions = h('div', { class: 'pl-actions' });
    var side = h('div', { class: 'pl-side' }, titles, readout, seg, h('div', { class: 'grow' }), actions);

    var scrub = CG.createScrubber({ onWindow: onWindow, onHandles: onHandles, onSeek: onScrubSeek });
    disposers.push(scrub.dispose);
    var foot = h('div', { class: 'pl-foot' });

    var helpClose = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, Shell.icon('x', 15, 2));
    var helpGrid = h('div', { class: 'ks-grid' });
    P.SHORTCUTS.forEach(function (k) {
      helpGrid.appendChild(h('div', { class: 'ks-row' }, h('span', { class: 'ks-label', text: k[0] }), h('kbd', { class: 'kbd', text: k[1] })));
    });
    var helpScrim = h('div', { class: 'ks-scrim' });
    var helpLayer = h('div', { class: 'ks-layer', hidden: true }, helpScrim,
      h('section', { class: 'ks-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ks-title' },
        h('div', { class: 'ks-head' }, h('h1', { id: 'ks-title', class: 'ks-title', text: 'Keyboard shortcuts' }), helpClose),
        helpGrid,
        h('p', { class: 'ks-note', text: "Keys are ignored while you're typing in a field, except Esc and Enter. Every action also has a button." })));

    var root = h('section', { class: 'pl', 'aria-label': 'Preview player', tabindex: '-1' },
      h('div', { class: 'pl-top' }, videoBox, side), scrub.el, foot, helpLayer);
    host.appendChild(root);

    // ---- Rendering ----------------------------------------------------------
    function ctx() { return store.state.ctx; }
    function withAudio() { var s = store.state.settings; return !!(s && s.importAudio); }

    function renderTime(t) {
      timeLabel.textContent = P.fmtSec(t) + ' / ' + (F.clock(dur) || '0:00');
      scrub.setPlayhead(t);
    }
    function renderPlay() {
      var playing = shuttle !== 0;
      Shell.clear(playBtn);
      playBtn.appendChild(glyph(!playing));
      playBtn.setAttribute('aria-label', playing ? 'Pause (Space)' : 'Play (Space)');
      videoBox.classList.toggle('is-playing', playing);
    }
    function renderSeg() {
      var a = withAudio();
      segVideo.setAttribute('aria-checked', a ? 'false' : 'true');
      segAudio.setAttribute('aria-checked', a ? 'true' : 'false');
      segVideo.tabIndex = a ? -1 : 0;
      segAudio.tabIndex = a ? 0 : -1;
    }
    function renderScrub() {
      scrub.set({ mode: mode, duration: dur, clipFps: fps, windowStart: win.start, windowLen: win.len,
        inSec: handles.inSec, outSec: handles.outSec, playhead: video.currentTime || 0,
        cuts: analysis.cuts, filmstripUrl: analysis.filmstripUrl, analysis: analysis.state });
    }
    function renderReadout() {
      var c = ctx();
      readout.classList.toggle('pl-readout--slot', mode === 'slot');
      if (mode === 'slot') {
        var r = P.slotReadout(c.timeline);
        roLabel.textContent = 'Timeline slot';
        roRange.textContent = r.range;
        roDetail.textContent = r.detail;
        readout.setAttribute('aria-label', r.text);
        roShort.hidden = !win.note;
        roShort.textContent = win.note;
      } else {
        var f = P.freeReadout(handles.inSec, handles.outSec);
        roLabel.textContent = c && c.timeline ? 'Free range — no In/Out on the timeline' : 'Free range — no timeline open';
        roRange.textContent = f.range;
        roDetail.textContent = f.lengthText + ' · press I / O to set';
        readout.setAttribute('aria-label', f.text);
        roShort.hidden = true;
      }
    }
    // [button, kind, normal title]
    var placeButtons = [];
    function renderButtons() {
      var busy = inflight.busy('place');
      placeButtons.forEach(function (b) {
        var reason = P.disabledReason(ctx(), b[1]);
        if (reason || busy) b[0].setAttribute('aria-disabled', 'true'); else b[0].removeAttribute('aria-disabled');
        if (busy) b[0].setAttribute('aria-busy', 'true'); else b[0].removeAttribute('aria-busy');
        b[0].title = busy ? 'Placing…' : reason || b[2];
      });
    }

    function placeButton(kind, label, primary, title) {
      var btn = h('button', { class: 'btn pl-place' + (primary ? ' btn--primary' : ''), type: 'button' },
        primary ? Shell.icon('place', 15, 2.2) : null, h('span', { text: label }),
        primary ? h('span', { class: 'pl-enter', 'aria-hidden': 'true', text: '↵' }) : null);
      btn.addEventListener('click', function () { place(kind); });
      placeButtons.push([btn, kind, title]);
      return btn;
    }
    function smallBtn(text, label, fn) {
      var b = h('button', { class: 'btn btn--md pl-small', type: 'button', text: text, 'aria-label': label || null });
      b.addEventListener('click', fn);
      return b;
    }
    function helpHint() {
      var k = h('button', { class: 'kbd kbd--btn', type: 'button', text: '?', 'aria-label': 'Keyboard shortcuts' });
      k.addEventListener('click', openHelp);
      return h('span', { class: 'pl-help' }, 'Press ', k, ' for shortcuts');
    }

    // Parts that differ between slot and free mode.
    function buildModeParts() {
      Shell.clear(actions);
      Shell.clear(foot);
      placeButtons = [];
      var second = Math.max(1, Math.round(fps));
      if (mode === 'slot') {
        actions.appendChild(placeButton('slot', 'Place in slot', true, 'Place the window into the timeline In/Out (Enter)'));
        foot.appendChild(smallBtn('◀ 1s', 'Nudge window back 1 second', function () { nudgeBy(-second); }));
        foot.appendChild(smallBtn('1s ▶', 'Nudge window forward 1 second', function () { nudgeBy(second); }));
        foot.appendChild(h('span', { class: 'pl-hint', text: 'Drag the window · snaps to cuts (│) · hold Alt to drag freely' }));
      } else {
        actions.appendChild(placeButton('playhead', 'Place at playhead', true, 'Place In → Out at the timeline playhead (Enter)'));
        actions.appendChild(placeButton('pool', 'Add to Media Pool (with In/Out)', false, 'Import into the Media Pool with In/Out marks set'));
        foot.appendChild(smallBtn('Set In (I)', null, function () { mark('in'); }));
        foot.appendChild(smallBtn('Set Out (O)', null, function () { mark('out'); }));
        foot.appendChild(h('span', { class: 'pl-hint', text: 'Drag the handles · they snap to cuts too · hold Alt to drag freely' }));
      }
      foot.appendChild(helpHint());
      loopBadge.hidden = mode !== 'slot';
    }

    function renderAll() {
      renderReadout();
      renderButtons();
      renderSeg();
      renderScrub();
      renderTime(video.currentTime || 0);
    }

    // ---- Mode, window and handles -------------------------------------------
    // Follows the context poll (view.js): marks set -> slot, cleared -> free.
    function applyCtx() {
      if (disposed) return;
      var c = ctx();
      var next = P.modeFor(c);
      var len = 0;
      var note = '';
      if (next === 'slot') {
        var tl = c.timeline;
        var w = P.slotWindow({ slotTlFrames: tl.marks.durationFrames, tlFps: tl.fps, clipFps: fps, clipDurationSec: dur, clipFrames: timing.frames });
        len = w ? w.lengthSec : Math.min(dur, tl.marks.durationFrames / tl.fps);
        note = P.slotNote(w, tl.marks.durationFrames, tl.fps);
      }
      if (next !== mode) {
        var was = mode;
        mode = next;
        if (was === 'free' && next === 'slot') win.start = handles.inSec;
        if (was === 'slot' && next === 'free' && win.len > 0) {
          handles = P.clampHandles({ inSec: win.start, outSec: win.start + win.len }, dur, 1 / fps);
          handlesTouched = true;
        }
        buildModeParts();
      }
      win.len = len;
      win.note = note;
      win.start = P.frameWindow(win.start, len, dur, fps);
      renderAll();
    }

    function onWindow(start, info) {
      win.start = start;
      renderScrub();
      if (!video.seeking || info.final) seek(start);
    }
    function onHandles(next, which, info) {
      handles = next;
      handlesTouched = true;
      renderScrub();
      renderReadout();
      var t = which === 'in' ? next.inSec : next.outSec;
      if (!video.seeking || info.final) seek(t);
    }
    function onScrubSeek(t, info) {
      if (!video.seeking || info.final) seek(t);
    }

    function nudgeBy(frames) {
      if (mode === 'slot') {
        win.start = P.frameWindow(P.nudge(win.start, { frames: frames, fps: fps }), win.len, dur, fps);
        renderScrub();
        seek(win.start);
        return;
      }
      var which = scrub.slider();
      if (which === 'in' || which === 'out') {
        var key = which === 'in' ? 'inSec' : 'outSec';
        var moved = {};
        moved.inSec = handles.inSec;
        moved.outSec = handles.outSec;
        moved[key] = Math.min(dur, P.nudge(handles[key], { frames: frames, fps: fps }));
        onHandles(P.clampHandles(moved, dur, 1 / fps, which), which, { final: true });
        return;
      }
      stop();
      seek(Math.min(dur, P.nudge(video.currentTime || 0, { frames: frames, fps: fps })));
    }

    function mark(which) {
      if (mode !== 'free') return;
      var t = P.snapFrame(video.currentTime || 0, fps);
      var next = { inSec: handles.inSec, outSec: handles.outSec };
      next[which === 'in' ? 'inSec' : 'outSec'] = t;
      handles = P.clampHandles(next, dur, 1 / fps, which);
      handlesTouched = true;
      renderScrub();
      renderReadout();
    }

    // ---- Playback -------------------------------------------------------------
    function seek(t) {
      var target = Math.max(0, Math.min(dur || t, t));
      try { video.currentTime = target; } catch (err) { /* not seekable yet */ }
      renderTime(target);
      armVfc();
      armLoopTimer();
    }

    // Keeps forward playback inside the slot window: at its end, back to its start.
    function onTime(t) {
      if (disposed) return;
      if (mode === 'slot' && shuttle > 0 && win.len > 0) {
        var half = 0.5 / fps;
        if (t >= win.start + win.len - half || t < win.start - half) {
          seek(win.start);
          armLoopTimer();
          return;
        }
      }
      renderTime(t);
      armLoopTimer();
    }

    // A timer at the window's end backs up requestVideoFrameCallback (which a
    // hidden or throttled page may not run) and the 4 Hz timeupdate.
    function armLoopTimer() {
      clearTimeout(loopTimer);
      loopTimer = null;
      if (disposed || mode !== 'slot' || shuttle <= 0 || !(win.len > 0)) return;
      var left = (win.start + win.len - (video.currentTime || 0)) / shuttle;
      loopTimer = setTimeout(function () { loopTimer = null; onTime(video.currentTime); }, Math.max(10, left * 1000));
    }

    // requestVideoFrameCallback when available (frame-accurate loop), else timeupdate.
    function armVfc() {
      if (disposed || vfc != null || typeof video.requestVideoFrameCallback !== 'function') return;
      vfc = video.requestVideoFrameCallback(function (_now, meta) {
        vfc = null;
        onTime(meta && typeof meta.mediaTime === 'number' ? meta.mediaTime : video.currentTime);
        if (shuttle > 0) armVfc();
      });
    }

    function stopReverse() {
      if (revRaf != null) cancelAnimationFrame(revRaf);
      revRaf = null;
    }
    // Chromium can't play backwards: reverse shuttle steps the playhead each animation frame.
    function reverseTick(ts) {
      revRaf = null;
      if (disposed || shuttle >= 0) return;
      // Time since the last step that was applied: a step waits for the previous seek.
      var dt = revLast ? Math.min(1, (ts - revLast) / 1000) : 0;
      if (!revLast) revLast = ts;
      if (!video.seeking && dt > 0) {
        revLast = ts;
        var t = (video.currentTime || 0) + shuttle * dt;
        if (mode === 'slot' && win.len > 0 && t < win.start) t = win.start + win.len - 1 / fps;
        if (t <= 0) { t = 0; stop(); }
        seek(t);
      }
      if (shuttle < 0) revRaf = requestAnimationFrame(reverseTick);
    }

    function playAt(speed) {
      shuttle = speed;
      stopReverse();
      if (speed > 0) {
        video.playbackRate = speed;
        var t = video.currentTime || 0;
        if (mode === 'slot' && win.len > 0 && (t < win.start || t >= win.start + win.len - 0.5 / fps)) seek(win.start);
        else if (mode === 'free' && dur && t >= dur - 0.5 / fps) seek(0);
        var p = video.play();
        if (p && p.catch) p.catch(function () { if (shuttle > 0) { shuttle = 0; renderPlay(); } });
        armVfc();
        armLoopTimer();
      } else {
        video.pause();
        revLast = 0;
        revRaf = requestAnimationFrame(reverseTick);
      }
      renderPlay();
    }
    function stop() {
      shuttle = 0;
      stopReverse();
      armLoopTimer();
      video.pause();
      renderPlay();
    }
    function togglePlay() { if (shuttle !== 0) stop(); else playAt(1); }

    // ---- Video events -----------------------------------------------------------
    // Re-reads the rate and length after any of their sources changed.
    function retime() {
      timing = P.clipTiming(entry, videoInfo, containerSec);
      fps = timing.fps;
      if (timing.durationSec > 0) dur = timing.durationSec;
      if (!handlesTouched) handles = { inSec: 0, outSec: dur };
      handles = P.clampHandles(handles, dur, 1 / fps);
    }

    on(video, 'loadedmetadata', function () {
      if (isFinite(video.duration) && video.duration > 0) containerSec = video.duration;
      retime();
      missing.hidden = true;
      applyCtx();
      if (pendingSeek != null) { seek(pendingSeek); pendingSeek = null; } else seek(mode === 'slot' ? win.start : 0);
    });
    on(video, 'timeupdate', function () { onTime(video.currentTime); });
    on(video, 'seeked', function () { renderTime(video.currentTime); });
    on(video, 'ended', function () {
      if (mode === 'slot' && shuttle > 0) { seek(win.start); video.play().catch(function () {}); return; }
      stop();
    });
    on(video, 'error', onVideoError);
    on(video, 'click', togglePlay);
    on(playBtn, 'click', function (e) { e.stopPropagation(); togglePlay(); });
    on(closeBtn, 'click', function () { if (o.onClose) o.onClose(); });

    // A file Chromium can't decode (or a missing one): try the 540p proxy once.
    function onVideoError() {
      if (disposed) return;
      if (!triedProxy) {
        triedProxy = true;
        showMissing('Preparing a preview…', 'This clip needs a preview copy; it takes a moment.', false);
        pendingSeek = video.currentTime || null;
        suite.analysis.proxy(entryId).then(function (id) {
          if (disposed) return;
          video.src = CG.mediaUrl(id);
        }, function () { if (!disposed) unplayable(); });
        return;
      }
      unplayable();
    }
    function unplayable() {
      suite.library.get(entryId).then(function (e) { return !e || e.missing; }, function () { return false; }).then(function (gone) {
        if (disposed) return;
        if (gone) showMissing('File missing', 'The file was moved or deleted.', true);
        else showMissing("This clip can't be previewed", 'You can still place it.', false);
      });
    }
    function showMissing(title, sub, offerAgain) {
      missingText.textContent = title;
      missingSub.textContent = sub;
      againBtn.hidden = !(offerAgain && entry.url && o.onDownloadAgain);
      missing.hidden = false;
    }
    on(againBtn, 'click', function () {
      if (o.onDownloadAgain) o.onDownloadAgain(entry);
    });

    // ---- Placing ------------------------------------------------------------------
    function place(kind) {
      var reason = P.disabledReason(ctx(), kind);
      if (reason) { Shell.toast(reason, { kind: 'warn' }); return; }
      var audio = withAudio();
      // What the player shows: the placer refuses if Resolve has moved on since.
      var req = { entryId: entryId, mode: kind, withAudio: audio, expect: P.placeExpect(ctx()) };
      if (kind === 'slot') {
        // Slot: only the start; the length comes from the marks at the click.
        req.startSec = P.snapFrame(win.start, fps);
      } else {
        req.startSec = P.snapFrame(handles.inSec, fps);
        req.endSec = P.snapFrame(handles.outSec, fps);
        if (!(req.endSec > req.startSec)) { Shell.toast(P.REASON_MESSAGES.EMPTY_RANGE, { kind: 'warn' }); return; }
      }
      var p = inflight.run('place', function () { return suite.grabber.place(req); });
      if (!p) { Shell.toast(P.REASON_MESSAGES.BUSY, { kind: 'warn' }); return; }
      renderButtons();
      p.then(function (outcome) {
        P.placeMessages(outcome, audio).forEach(function (m) { Shell.toast(m.text, { kind: m.kind }); });
        // The player was a poll behind: show Resolve's marks and mode now.
        if (P.refreshesContext(outcome) && o.refreshContext) o.refreshContext();
        if (outcome && outcome.reason === 'FILE_MISSING' && !disposed) showMissing('File missing', 'The file was moved or deleted.', true);
        if (outcome && outcome.ok && outcome.entryId === entryId) refreshTiming();
      }, function (err) {
        Shell.toast(Shell.errorText(err), { kind: 'error' });
      }).then(function () {
        setTimeout(function () { if (!disposed) renderButtons(); }, CLICK_HOLD_MS + 20);
      });
    }
    // The placer stores Resolve's FPS and Frames on the entry after the import:
    // from then on the window is counted exactly as Resolve will place it.
    function refreshTiming() {
      suite.library.get(entryId).then(function (e) {
        if (disposed || !e || (e.fps === entry.fps && e.frames === entry.frames)) return;
        entry.fps = e.fps;
        entry.frames = e.frames;
        retime();
        applyCtx();
      }, function () {});
    }
    function placePrimary() { place(mode === 'slot' ? 'slot' : 'playhead'); }

    // ---- Video / Video + Audio ---------------------------------------------------------
    function setAudio(v) {
      if (v === withAudio()) return;
      store.updateSettings({ importAudio: v }).catch(function (err) {
        Shell.toast("Couldn't save the audio setting: " + Shell.errorText(err), { kind: 'error' });
      });
    }
    on(segVideo, 'click', function () { setAudio(false); });
    on(segAudio, 'click', function () { setAudio(true); });
    on(seg, 'keydown', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key) === -1) return;
      e.preventDefault();
      e.stopPropagation();
      var next = !withAudio();
      setAudio(next);
      (next ? segAudio : segVideo).focus();
    });

    // ---- Shortcuts overlay ---------------------------------------------------------------
    var helpReturn = null;
    function openHelp() {
      if (!helpLayer.hidden) return;
      helpReturn = document.activeElement;
      helpLayer.hidden = false;
      helpClose.focus();
    }
    function closeHelp() {
      if (helpLayer.hidden) return;
      helpLayer.hidden = true;
      if (helpReturn && helpReturn.isConnected && root.contains(helpReturn)) helpReturn.focus();
      else root.focus();
      helpReturn = null;
    }
    on(helpClose, 'click', closeHelp);
    on(helpScrim, 'click', closeHelp);

    // ---- Keyboard: one listener on the player root -----------------------------------------
    function run(action) {
      switch (action) {
        case 'playPause': togglePlay(); break;
        case 'shuttleBack': playAt(shuttle >= 0 ? -1 : Math.max(-4, shuttle * 2)); break;
        case 'stop': stop(); break;
        case 'shuttleFwd': playAt(shuttle <= 0 ? 1 : Math.min(4, shuttle * 2)); break;
        case 'markIn': mark('in'); break;
        case 'markOut': mark('out'); break;
        case 'nudgeBack': nudgeBy(-1); break;
        case 'nudgeFwd': nudgeBy(1); break;
        case 'nudgeBackBig': nudgeBy(-Math.max(1, Math.round(fps))); break;
        case 'nudgeFwdBig': nudgeBy(Math.max(1, Math.round(fps))); break;
        case 'place': placePrimary(); break;
        case 'close': if (o.onClose) o.onClose(); break;
        case 'focusSearch': if (o.focusSearch) o.focusSearch(); break;
        case 'pasteLink': if (o.pasteLink) o.pasteLink(); break;
        case 'help': openHelp(); break;
        default: break;
      }
    }
    on(root, 'keydown', function (e) {
      if (e.defaultPrevented) return;
      if (!helpLayer.hidden) {
        if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); closeHelp(); } else if (e.key === 'Tab') { e.preventDefault(); helpClose.focus(); }
        return;
      }
      var t = e.target;
      var onButton = !!(t && t.closest && t.closest('button'));
      // Enter on a button presses it; Space always plays/pauses (it never re-presses a clicked button).
      if (onButton && e.key === 'Enter') return;
      var action = P.keyAction({
        key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey || e.metaKey, altKey: e.altKey, repeat: e.repeat,
        targetIsField: !!(t && t.closest && t.closest(FIELD)),
      }, mode);
      if (!action) return;
      // pasteLink moves focus to the link field and lets the native paste land there.
      if (action !== 'pasteLink') e.preventDefault();
      run(action);
    });
    // Outside the player (the link or search field, the page) only Esc reaches it:
    // it closes the player. Enter there stays with that field's own submit.
    on(document, 'keydown', function (e) {
      if (e.defaultPrevented || e.key !== 'Escape' || !helpLayer.hidden) return;
      var t = e.target;
      if (t && t.nodeType === 1 && (root.contains(t) || (t.closest && t.closest('.sheet-layer')))) return;
      var sheet = document.querySelector('.sheet-layer');
      if (sheet && !sheet.hidden) return;
      e.preventDefault();
      run('close');
    });

    // ---- Context, settings and analysis ------------------------------------------------------
    disposers.push(store.subscribe(function (_state, patch) {
      if ('ctx' in patch) applyCtx();
      if ('settings' in patch) renderSeg();
    }));

    function applyAnalysis(a) {
      if (!a || disposed) return;
      if (a.status === 'ready') {
        if (a.video && !videoInfo) { videoInfo = a.video; retime(); applyCtx(); }
        analysis.state = 'ready';
        analysis.filmstripUrl = a.filmstripId ? CG.mediaUrl(a.filmstripId) : null;
        analysis.cuts = (Array.isArray(a.scenes) ? a.scenes : []).filter(function (s) { return typeof s === 'number' && isFinite(s); });
      } else {
        analysis.state = a.status === 'failed' ? 'failed' : 'analysing';
        analysis.cuts = [];
      }
      renderScrub();
    }
    var unsubReady = suite.analysis.onReady(function (p) { if (p && p.entryId === entryId) applyAnalysis(p); });
    if (typeof unsubReady === 'function') disposers.push(unsubReady);
    suite.analysis.get(entryId).then(applyAnalysis, function (err) {
      console.error('analysis.get failed', err);
      applyAnalysis({ status: 'failed' });
    });

    // ---- Start ----------------------------------------------------------------------------------
    applyCtx();
    if (entry.missing) showMissing('File missing', 'The file was moved or deleted.', true);
    else video.src = CG.mediaUrl(entry.mediaId);
    // Opened by the user: keys go to the player. Opened by itself (a download
    // finished): focus stays where it was.
    if (o.focus !== false) root.focus({ preventScroll: true });

    return {
      entryId: entryId,
      unmount: function () {
        if (disposed) return;
        disposed = true;
        shuttle = 0;
        stopReverse();
        clearTimeout(loopTimer);
        if (vfc != null && typeof video.cancelVideoFrameCallback === 'function') video.cancelVideoFrameCallback(vfc);
        vfc = null;
        video.pause();
        disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
        disposers = [];
        // Release the file (Windows keeps it locked while a <video> holds it).
        video.removeAttribute('src');
        try { video.load(); } catch (err) { /* detached */ }
        root.remove();
      },
    };
  }

  CG.mountPlayer = mountPlayer;
})();
