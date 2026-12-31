'use strict';

// Open Shelf's audio player (music and SFX), from the approved OpenShelf-Audio mockup:
// play, the waveform (waveform.png from the analysis, through es-media; a plain strip
// until it exists) with the slot window (slot mode) or the In/Out handles (free mode, I
// and O), the fade fields, Loop (off by default) and Place in slot / Place at playhead /
// Add to Media Pool. The scrubber is Clip Grabber's, without cuts, so nothing snaps.
//
// OS.mountAudioPlayer(host, suite, store, entry, opts) -> {entryId, unmount()}
//   store: a ClipGrabber store (state.ctx, state.settings).
//   opts: {onClose(), refreshContext(), focusSearch(), pasteLink(), sourceName(id), focus (default true)}
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var A = globalThis.OpenShelfAudioLogic;
  var CG = globalThis.ClipGrabber;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var CLICK_HOLD_MS = 700;
  var GRID_FPS = 100; // window and handles move in 10 ms steps
  var NUDGE_FPS = 10; // arrows: 0.1 s, Shift: 1 s
  var FADE_STEP = 0.5;
  var FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
  var seq = 0;

  function mountAudioPlayer(host, suite, store, entry, opts) {
    var o = opts || {};
    var entryId = entry.id;
    var uid = 'os-ap-' + (++seq);
    var disposed = false;
    var disposers = [];
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var dur = typeof entry.duration === 'number' && entry.duration > 0 ? entry.duration : 0;
    var mode = null;
    var slotSec = 0;
    var win = { start: 0, len: 0 };
    var handles = { inSec: 0, outSec: dur };
    var handlesTouched = false;
    var loop = false;
    var fades = A.defaultFades(entry.kind, store.state.settings);
    var waveUrl = null;
    var waveState = 'analysing';
    var playing = false;
    var loopTimer = null;

    function on(target, type, fn, options) {
      target.addEventListener(type, fn, options);
      disposers.push(function () { target.removeEventListener(type, fn, options); });
    }

    // ---- DOM ----------------------------------------------------------------------------
    var audio = h('audio', { preload: 'metadata' });
    disposers.push(Shell.previewMedia(audio));
    var playBtn = h('button', { class: 'os-ap-play', type: 'button', 'aria-label': 'Play (Space)' }, Shell.icon('play', 18));
    var closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close player', title: 'Close player (Esc)' },
      Shell.icon('x', 15, 2));
    var source = o.sourceName ? o.sourceName(entry.source) : entry.source;
    var meta = h('p', { class: 'pl-meta' });
    function renderMeta() {
      meta.textContent = [entry.creator ? 'by ' + entry.creator : '', source || '', F.clock(dur) || '', F.musicLabel(entry)].filter(Boolean).join(' · ');
      meta.title = F.musicDetail(entry);
    }
    var vol = Shell.volumeControl();
    disposers.push(vol.dispose);
    var head = h('div', { class: 'os-ap-head' }, playBtn,
      h('div', { class: 'pl-titles os-ap-titles' }, h('h2', { class: 'pl-title', text: entry.title || 'Untitled sound' }), meta),
      OS.playerLicence(suite, entry), vol.el, closeBtn);

    var scrub = CG.createScrubber({ onWindow: onWindow, onHandles: onHandles, onSeek: function (t) { seek(t); } });
    disposers.push(scrub.dispose);
    scrub.el.classList.add('os-ap-scrub');
    var fadeIn = h('div', { class: 'os-ap-fade os-ap-fade--in', 'aria-hidden': 'true' });
    var fadeOut = h('div', { class: 'os-ap-fade os-ap-fade--out', 'aria-hidden': 'true' });
    scrub.strip.appendChild(fadeIn);
    scrub.strip.appendChild(fadeOut);

    function fadeField(which, label) {
      var id = uid + '-' + which;
      var input = h('input', { id: id, class: 'field os-num', type: 'number', min: '0', max: String(A.MAX_FADE_SEC), step: '0.1', inputmode: 'decimal' });
      var down = h('button', { class: 'btn btn--md os-step', type: 'button', text: '−', 'aria-label': 'Shorter ' + label.toLowerCase() });
      var up = h('button', { class: 'btn btn--md os-step', type: 'button', text: '+', 'aria-label': 'Longer ' + label.toLowerCase() });
      var key = which === 'in' ? 'fadeInSec' : 'fadeOutSec';
      function set(v) {
        if (!(typeof v === 'number' && isFinite(v))) v = fades[key];
        fades[key] = Math.min(A.MAX_FADE_SEC, Math.max(0, Math.round(v * 10) / 10));
        renderFades();
      }
      on(input, 'change', function () { set(parseFloat(input.value)); });
      on(down, 'click', function () { set(fades[key] - FADE_STEP); });
      on(up, 'click', function () { set(fades[key] + FADE_STEP); });
      return { input: input, el: h('div', { class: 'os-fade' },
        h('label', { class: 'os-fade-label', for: id, text: label + ' (s)' }), h('div', { class: 'os-fade-ctl' }, down, input, up)) };
    }
    var fin = fadeField('in', 'Fade in');
    var fout = fadeField('out', 'Fade out');
    var loopBox = h('input', { type: 'checkbox', class: 'os-loop-box', id: uid + '-loop' });
    var loopHint = h('span', { class: 'os-loop-hint', text: 'Repeat to fill the slot' });
    var loopEl = h('label', { class: 'os-fade os-loop', for: uid + '-loop' },
      h('span', { class: 'os-loop-text' }, h('span', { class: 'os-loop-title', text: 'Loop' }), loopHint), loopBox);
    var controls = h('div', { class: 'os-ap-controls' }, fin.el, fout.el, loopEl);

    var roLabel = h('span', { class: 'pl-ro-label' });
    var roRange = h('span', { class: 'pl-ro-range' });
    var roNote = h('span', { class: 'os-ap-note' });
    var readout = h('div', { class: 'pl-readout os-ap-readout', role: 'group' }, roLabel, roRange, roNote);

    var buttons = OS.createPlaceButtons({ ctx: ctx, onPlace: place });
    var root = h('section', { class: 'pl os-ap', 'aria-label': 'Audio player', tabindex: '-1' },
      head, scrub.el, controls, readout, buttons.el, audio);
    host.appendChild(root);

    // ---- State -----------------------------------------------------------------------------
    function ctx() { return store.state.ctx; }

    // The part of the clip that is placed: the window in slot mode, In → Out otherwise.
    function range() {
      return mode === 'slot' ? { inSec: win.start, outSec: win.start + win.len } : { inSec: handles.inSec, outSec: handles.outSec };
    }
    function placedLength(kind) {
      var r = range();
      if (kind === 'slot') return A.placedSec({ mode: 'slot', clipSec: dur, startSec: win.start, slotSec: slotSec, loop: loop });
      return A.placedSec({ mode: 'playhead', inSec: r.inSec, outSec: r.outSec });
    }
    function shownFades() {
      return A.clampFades({ fadeInSec: fades.fadeInSec, fadeOutSec: fades.fadeOutSec, lengthSec: placedLength(mode === 'slot' ? 'slot' : 'playhead') });
    }

    function applyCtx() {
      if (disposed) return;
      var c = ctx();
      var next = P.modeFor(c);
      slotSec = next === 'slot' ? c.timeline.marks.durationFrames / c.timeline.fps : 0;
      if (next !== mode) {
        var was = mode;
        mode = next;
        if (was === 'slot' && win.len > 0) { handles = P.clampHandles({ inSec: win.start, outSec: win.start + win.len }, dur, 1 / GRID_FPS); handlesTouched = true; }
        if (was === 'free') win.start = audio.currentTime || 0;
        buttons.setMode(mode);
      }
      win.len = mode === 'slot' ? Math.min(dur, slotSec) : 0;
      win.start = P.frameWindow(win.start, win.len, dur, GRID_FPS);
      renderAll();
    }

    // ---- Rendering ---------------------------------------------------------------------------
    var pct = function (v) { return (dur > 0 ? Math.max(0, Math.min(100, (v / dur) * 100)) : 0) + '%'; };

    function renderScrub() {
      scrub.set({ mode: mode, duration: dur, clipFps: GRID_FPS, windowStart: win.start, windowLen: win.len,
        inSec: handles.inSec, outSec: handles.outSec, playhead: audio.currentTime || 0, cuts: [],
        filmstripUrl: waveUrl, analysis: waveUrl ? 'ready' : waveState });
      renderFadeShades();
    }
    function renderFadeShades() {
      var r = range();
      var f = shownFades();
      fadeIn.style.left = pct(r.inSec);
      fadeIn.style.width = pct(Math.min(f.fadeInSec, r.outSec - r.inSec));
      fadeOut.style.left = pct(Math.max(r.inSec, r.outSec - f.fadeOutSec));
      fadeOut.style.width = pct(Math.min(f.fadeOutSec, r.outSec - r.inSec));
    }
    function renderFades() {
      fin.input.value = fades.fadeInSec.toFixed(1);
      fout.input.value = fades.fadeOutSec.toFixed(1);
      renderFadeShades();
    }
    function renderReadout() {
      var c = ctx();
      var slot = mode === 'slot';
      readout.classList.toggle('pl-readout--slot', slot);
      loopBox.disabled = !slot;
      loopEl.classList.toggle('is-off', !slot);
      loopHint.textContent = slot ? 'Repeat to fill the slot' : 'Only when the timeline has In/Out';
      if (slot) {
        var r = P.slotReadout(c.timeline, { track: 'audio' });
        roLabel.textContent = 'Timeline slot';
        roRange.textContent = r.range + ' · ' + r.detail;
        roNote.textContent = A.slotNote({ clipSec: dur, startSec: win.start, slotSec: slotSec, loop: loop }) || (dur > 0 ? 'Fits — no loop needed' : '');
        readout.setAttribute('aria-label', r.text + (roNote.textContent ? ' · ' + roNote.textContent : ''));
      } else {
        var f = P.freeReadout(handles.inSec, handles.outSec);
        roLabel.textContent = c && c.timeline ? 'Free range — no In/Out on the timeline' : 'Free range — no timeline open';
        roRange.textContent = f.range + ' · ' + f.lengthText;
        roNote.textContent = 'press I / O to set';
        readout.setAttribute('aria-label', f.text);
      }
    }
    function renderPlay() {
      Shell.clear(playBtn);
      playBtn.appendChild(Shell.icon(playing ? 'pause' : 'play', 18));
      playBtn.setAttribute('aria-label', playing ? 'Pause (Space)' : 'Play (Space)');
    }
    function renderAll() {
      renderMeta();
      renderScrub();
      renderFades();
      renderReadout();
      buttons.render(inflight.busy('place'));
    }

    // ---- Window, handles, playback ---------------------------------------------------------------
    function onWindow(start, info) {
      win.start = start;
      renderScrub();
      renderReadout();
      if (info.final || !audio.seeking) seek(start);
    }
    function onHandles(next, which, info) {
      handles = next;
      handlesTouched = true;
      renderScrub();
      renderReadout();
      if (info.final || !audio.seeking) seek(which === 'in' ? next.inSec : next.outSec);
    }
    function seek(t) {
      var target = Math.max(0, Math.min(dur || t, t));
      try { audio.currentTime = target; } catch (err) { /* not seekable yet */ }
      scrub.setPlayhead(target);
      armLoop();
    }
    function mark(which) {
      if (mode !== 'free') return;
      var next = { inSec: handles.inSec, outSec: handles.outSec };
      next[which === 'in' ? 'inSec' : 'outSec'] = P.snapFrame(audio.currentTime || 0, GRID_FPS);
      handles = P.clampHandles(next, dur, 1 / GRID_FPS, which);
      handlesTouched = true;
      renderScrub();
      renderReadout();
    }
    function nudgeBy(frames) {
      if (mode === 'slot') {
        win.start = P.frameWindow(P.nudge(win.start, { frames: frames, fps: NUDGE_FPS }), win.len, dur, GRID_FPS);
        renderScrub();
        renderReadout();
        seek(win.start);
        return;
      }
      var which = scrub.slider();
      if (which === 'in' || which === 'out') {
        var key = which === 'in' ? 'inSec' : 'outSec';
        var moved = { inSec: handles.inSec, outSec: handles.outSec };
        moved[key] = Math.min(dur, P.nudge(handles[key], { frames: frames, fps: NUDGE_FPS }));
        onHandles(P.clampHandles(moved, dur, 1 / GRID_FPS, which), which, { final: true });
        return;
      }
      seek(Math.min(dur, P.nudge(audio.currentTime || 0, { frames: frames, fps: NUDGE_FPS })));
    }

    // In slot mode playback loops over the window, as the clip will sound in the slot.
    function armLoop() {
      clearTimeout(loopTimer);
      loopTimer = null;
      if (disposed || !playing || mode !== 'slot' || !(win.len > 0)) return;
      var left = win.start + win.len - (audio.currentTime || 0);
      loopTimer = setTimeout(function () { loopTimer = null; onTime(); }, Math.max(10, left * 1000));
    }
    function onTime() {
      if (disposed) return;
      var t = audio.currentTime || 0;
      if (playing && mode === 'slot' && win.len > 0 && (t >= win.start + win.len - 0.01 || t < win.start - 0.01)) seek(win.start);
      scrub.setPlayhead(audio.currentTime || 0);
      armLoop();
    }
    function play() {
      var t = audio.currentTime || 0;
      if (mode === 'slot' && win.len > 0 && (t < win.start || t >= win.start + win.len - 0.01)) seek(win.start);
      else if (mode === 'free' && dur && t >= dur - 0.01) seek(0);
      OS.stopPreview();
      playing = true;
      var p = audio.play();
      if (p && p.catch) p.catch(function () { playing = false; renderPlay(); });
      armLoop();
      renderPlay();
    }
    function pause() {
      playing = false;
      audio.pause();
      armLoop();
      renderPlay();
    }
    function togglePlay() { if (playing) pause(); else play(); }

    on(audio, 'loadedmetadata', function () {
      if (isFinite(audio.duration) && audio.duration > 0) dur = audio.duration;
      if (!handlesTouched) handles = { inSec: 0, outSec: dur };
      handles = P.clampHandles(handles, dur, 1 / GRID_FPS);
      applyCtx();
    });
    on(audio, 'timeupdate', onTime);
    on(audio, 'ended', function () {
      if (playing && mode === 'slot') { seek(win.start); audio.play().catch(function () {}); return; }
      pause();
    });
    on(audio, 'error', function () {
      if (!disposed) Shell.toast("This sound can't be previewed. You can still place it.", { kind: 'warn' });
    });
    on(playBtn, 'click', togglePlay);
    on(closeBtn, 'click', function () { if (o.onClose) o.onClose(); });
    on(loopBox, 'change', function () { loop = loopBox.checked; renderFades(); renderReadout(); });

    // ---- Placing ------------------------------------------------------------------------------
    function place(kind) {
      var reason = P.disabledReason(ctx(), kind);
      if (reason) { Shell.toast(reason, { kind: 'warn' }); return; }
      var r = range();
      var inSec = P.snapFrame(r.inSec, GRID_FPS);
      var outSec = P.snapFrame(r.outSec, GRID_FPS);
      if (kind !== 'slot' && !(outSec > inSec)) { Shell.toast(P.REASON_MESSAGES.EMPTY_RANGE, { kind: 'warn' }); return; }
      var f = A.clampFades({ fadeInSec: fades.fadeInSec, fadeOutSec: fades.fadeOutSec, lengthSec: placedLength(kind) });
      var req = A.placeRequest({
        entryId: entryId, mode: kind, startSec: inSec, inSec: inSec, outSec: outSec, loop: loop,
        fadeInSec: f.fadeInSec, fadeOutSec: f.fadeOutSec, expect: kind === 'pool' ? null : P.placeExpect(ctx()),
      });
      var p = OS.placeEntry(suite, req, 'audio', inflight, { refreshContext: o.refreshContext });
      if (!p) return;
      buttons.render(true);
      p.then(function () { setTimeout(function () { if (!disposed) buttons.render(inflight.busy('place')); }, CLICK_HOLD_MS + 20); });
    }

    // ---- Keys ---------------------------------------------------------------------------------
    on(root, 'keydown', function (e) {
      if (e.defaultPrevented) return;
      var t = e.target;
      if (t && t.closest && t.closest('button') && e.key === 'Enter') return;
      var action = P.keyAction({
        key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey || e.metaKey, altKey: e.altKey, repeat: e.repeat,
        targetIsField: !!(t && t.closest && t.closest(FIELD)),
      }, mode);
      if (!action) return;
      // Arrows on the Loop box and Space on it keep their own meaning.
      if (t === loopBox && (action === 'playPause' || /^nudge/.test(action))) return;
      if (action !== 'pasteLink') e.preventDefault();
      switch (action) {
        case 'playPause': togglePlay(); break;
        case 'stop': pause(); break;
        case 'markIn': mark('in'); break;
        case 'markOut': mark('out'); break;
        case 'nudgeBack': nudgeBy(-1); break;
        case 'nudgeFwd': nudgeBy(1); break;
        case 'nudgeBackBig': nudgeBy(-NUDGE_FPS); break;
        case 'nudgeFwdBig': nudgeBy(NUDGE_FPS); break;
        case 'place': place(buttons.primary()); break;
        case 'close': if (o.onClose) o.onClose(); break;
        case 'focusSearch': if (o.focusSearch) o.focusSearch(); break;
        case 'pasteLink': if (o.pasteLink) o.pasteLink(); break;
        default: break;
      }
    });

    // ---- Context, settings and the waveform -------------------------------------------------------
    disposers.push(store.subscribe(function (_s, patch) { if ('ctx' in patch) applyCtx(); }));

    function applyAnalysis(a) {
      if (!a || disposed) return;
      if (a.music) { entry.music = a.music; renderMeta(); }
      if (a.status === 'ready' && a.waveformId) { waveUrl = CG.mediaUrl(a.waveformId); waveState = 'ready'; }
      else waveState = a.status === 'failed' || a.status === 'ready' ? 'failed' : 'analysing';
      renderScrub();
    }
    if (entry.cache && entry.cache.waveform) applyAnalysis({ status: 'ready', waveformId: entry.cache.waveform });
    var unsubReady = suite.analysis.onReady(function (p) { if (p && p.entryId === entryId) applyAnalysis(p); });
    if (typeof unsubReady === 'function') disposers.push(unsubReady);
    if (!waveUrl || (entry.kind === 'music' && !entry.music)) {
      suite.analysis.get(entryId).then(applyAnalysis, function (err) {
        console.error('analysis.get failed', err);
        applyAnalysis({ status: 'failed' });
      });
    }

    // ---- Start ---------------------------------------------------------------------------------------
    renderPlay();
    applyCtx();
    if (entry.missing) Shell.toast('The file was moved or deleted.', { kind: 'error' });
    else audio.src = CG.mediaUrl(entry.mediaId);
    if (o.focus !== false) root.focus({ preventScroll: true });

    return {
      entryId: entryId,
      unmount: function () {
        if (disposed) return;
        disposed = true;
        playing = false;
        clearTimeout(loopTimer);
        audio.pause();
        disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
        disposers = [];
        // Release the file (Windows keeps it locked while an <audio> holds it).
        audio.removeAttribute('src');
        try { audio.load(); } catch (err) { /* detached */ }
        root.remove();
      },
    };
  }

  OS.mountAudioPlayer = mountAudioPlayer;
})();
