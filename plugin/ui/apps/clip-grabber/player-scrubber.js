'use strict';

// The player's scrubber: filmstrip sprite, scene-cut ticks, the slot window
// (slot mode) or the In/Out handles (free mode), and the playhead.
// CG.createScrubber(opts) -> {el, strip, set(state), slider(), focus(which), dispose()}
//   opts.onWindow(startSec, {final})        the window was dragged (snapped, clamped)
//   opts.onHandles({inSec, outSec}, which, {final})  a handle was dragged
//   opts.onSeek(sec, {final})                the bare strip was clicked / scrubbed (free mode)
// state: {mode, duration, clipFps, windowStart, windowLen, inSec, outSec,
//   playhead, cuts, filmstripUrl, analysis: 'analysing'|'ready'|'failed'}
// Positions are set through CSSOM (el.style.*), which the CSP allows.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;

  var pct = function (v, dur) { return (dur > 0 ? Math.max(0, Math.min(100, (v / dur) * 100)) : 0) + '%'; };

  function createScrubber(opts) {
    var o = opts || {};
    var st = { mode: 'free', duration: 0, clipFps: 30, windowStart: 0, windowLen: 0, inSec: 0, outSec: 0,
      playhead: 0, cuts: [], filmstripUrl: null, analysis: 'analysing' };
    var drag = null; // {kind: 'window'|'in'|'out'|'seek', pointerId, grab}

    var film = h('div', { class: 'pl-film', 'aria-hidden': 'true' });
    var dim = h('div', { class: 'pl-dim', 'aria-hidden': 'true' });
    var clear = h('div', { class: 'pl-window-clear', 'aria-hidden': 'true' });
    var range = h('div', { class: 'pl-range', 'aria-hidden': 'true' });
    var cutsEl = h('div', { class: 'pl-cuts', 'aria-hidden': 'true' });
    var win = h('div', { class: 'pl-window', role: 'slider', tabindex: '0', 'aria-label': 'Slot window position',
      'aria-valuemin': '0' });
    var hIn = h('div', { class: 'pl-handle pl-handle--in', role: 'slider', tabindex: '0', 'aria-label': 'In point',
      'aria-valuemin': '0' });
    var hOut = h('div', { class: 'pl-handle pl-handle--out', role: 'slider', tabindex: '0', 'aria-label': 'Out point',
      'aria-valuemin': '0' });
    var playhead = h('div', { class: 'pl-playhead', 'aria-hidden': 'true' });
    var note = h('span', { class: 'pl-strip-note', 'aria-hidden': 'true' });
    var strip = h('div', { class: 'pl-strip' }, film, dim, clear, range, cutsEl, win, hIn, hOut, playhead, note);

    var startLabel = h('span', { text: '0:00' });
    var midLabel = h('span', { class: 'pl-scale-mid' });
    var endLabel = h('span');
    var el = h('div', { class: 'pl-scrub' }, strip, h('div', { class: 'pl-scale' }, startLabel, midLabel, endLabel));

    // ---- Geometry ---------------------------------------------------------
    function pxPerSec() {
      var w = strip.clientWidth;
      return st.duration > 0 && w > 0 ? w / st.duration : 0;
    }
    function timeAt(clientX) {
      var r = strip.getBoundingClientRect();
      if (!(r.width > 0) || !(st.duration > 0)) return 0;
      return Math.max(0, Math.min(st.duration, ((clientX - r.left) / r.width) * st.duration));
    }
    function proposeWindow(e, final) {
      var raw = timeAt(e.clientX) - drag.grab;
      var s = e.altKey ? raw : P.snapWindow(raw, st.windowLen, st.cuts, pxPerSec());
      o.onWindow(P.frameWindow(s, st.windowLen, st.duration, st.clipFps), { final: final });
    }
    function proposeHandle(e, final) {
      var raw = timeAt(e.clientX);
      var t = P.snapFrame(e.altKey ? raw : P.snapTo(raw, st.cuts, pxPerSec()), st.clipFps);
      var next = drag.kind === 'in' ? { inSec: t, outSec: st.outSec } : { inSec: st.inSec, outSec: t };
      o.onHandles(P.clampHandles(next, st.duration, 1 / st.clipFps, drag.kind), drag.kind, { final: final });
    }
    function proposeSeek(e, final) {
      o.onSeek(P.snapFrame(timeAt(e.clientX), st.clipFps), { final: final });
    }

    // ---- Pointer ------------------------------------------------------------
    function onDown(e) {
      if (e.button !== 0 || !(st.duration > 0) || drag) return;
      var target = e.target;
      var kind;
      if (target === hIn) kind = 'in';
      else if (target === hOut) kind = 'out';
      else if (st.mode === 'slot') kind = 'window';
      else kind = 'seek';
      e.preventDefault();
      var grab = 0;
      if (kind === 'window') {
        // On the window: keep the grab point. On the bare strip: centre the window there.
        grab = target === win ? timeAt(e.clientX) - st.windowStart : st.windowLen / 2;
      }
      drag = { kind: kind, pointerId: e.pointerId, grab: grab };
      try { strip.setPointerCapture(e.pointerId); } catch (err) { /* capture is best effort */ }
      strip.classList.add('is-dragging');
      (kind === 'in' ? hIn : kind === 'out' ? hOut : kind === 'window' ? win : strip).focus({ preventScroll: true });
      move(e, false);
    }
    function move(e, final) {
      if (kind() === 'window') proposeWindow(e, final);
      else if (kind() === 'seek') proposeSeek(e, final);
      else proposeHandle(e, final);
    }
    function kind() { return drag && drag.kind; }
    function onMove(e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      move(e, false);
    }
    function onUp(e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      move(e, true);
      end();
    }
    function end() {
      if (!drag) return;
      try { strip.releasePointerCapture(drag.pointerId); } catch (err) { /* already released */ }
      drag = null;
      strip.classList.remove('is-dragging');
    }
    function onCancel(e) { if (drag && e.pointerId === drag.pointerId) end(); }
    strip.addEventListener('pointerdown', onDown);
    strip.addEventListener('pointermove', onMove);
    strip.addEventListener('pointerup', onUp);
    strip.addEventListener('pointercancel', onCancel);
    strip.addEventListener('lostpointercapture', onCancel);
    strip.tabIndex = -1;

    // ---- Render -------------------------------------------------------------
    var cutsKey = null;
    function renderCuts() {
      var key = st.duration + '|' + st.cuts.join(',');
      if (key === cutsKey) return;
      cutsKey = key;
      Shell.clear(cutsEl);
      st.cuts.forEach(function (c) {
        if (!(c > 0 && c < st.duration)) return;
        var tick = h('div', { class: 'pl-cut' });
        tick.style.left = pct(c, st.duration);
        cutsEl.appendChild(tick);
      });
    }

    var filmUrl = null;
    function render() {
      var d = st.duration;
      var slot = st.mode === 'slot';
      el.classList.toggle('is-slot', slot);
      el.classList.toggle('is-free', !slot);

      if (st.filmstripUrl !== filmUrl) {
        filmUrl = st.filmstripUrl;
        // CSS.escape is for identifiers; a quoted url() only needs quotes and backslashes escaped.
        film.style.backgroundImage = filmUrl ? 'url("' + String(filmUrl).replace(/["\\]/g, '\\$&') + '")' : '';
      }
      film.hidden = !filmUrl || st.analysis !== 'ready';
      renderCuts();
      cutsEl.hidden = st.analysis !== 'ready';
      note.textContent = st.analysis === 'analysing' ? 'Analysing…' : '';
      note.hidden = st.analysis !== 'analysing';

      clear.hidden = !slot;
      win.hidden = !slot;
      range.hidden = slot;
      hIn.hidden = slot;
      hOut.hidden = slot;
      if (slot) {
        clear.style.left = win.style.left = pct(st.windowStart, d);
        clear.style.width = win.style.width = pct(st.windowLen, d);
        var label = P.fmtSec(st.windowStart) + ' – ' + P.fmtSec(st.windowStart + st.windowLen) + ' (' + st.windowLen.toFixed(1) + 's)';
        win.setAttribute('aria-valuemax', String(Math.max(0, d - st.windowLen).toFixed(3)));
        win.setAttribute('aria-valuenow', st.windowStart.toFixed(3));
        win.setAttribute('aria-valuetext', label);
        midLabel.textContent = label;
      } else {
        range.style.left = hIn.style.left = pct(st.inSec, d);
        range.style.width = pct(st.outSec - st.inSec, d);
        hOut.style.left = pct(st.outSec, d);
        [[hIn, st.inSec], [hOut, st.outSec]].forEach(function (p) {
          p[0].setAttribute('aria-valuemax', d.toFixed(3));
          p[0].setAttribute('aria-valuenow', p[1].toFixed(3));
          p[0].setAttribute('aria-valuetext', P.fmtSec(p[1]));
        });
        midLabel.textContent = 'In ' + P.fmtSec(st.inSec) + ' – Out ' + P.fmtSec(st.outSec) + ' (' + Math.max(0, st.outSec - st.inSec).toFixed(1) + 's)';
      }
      playhead.style.left = pct(st.playhead, d);
      endLabel.textContent = F.clock(d) || '0:00';
    }

    return {
      el: el,
      // The strip itself, for overlays (Open Shelf's audio fades).
      strip: strip,
      set: function (patch) {
        Object.keys(patch || {}).forEach(function (k) { st[k] = patch[k]; });
        if (!Array.isArray(st.cuts)) st.cuts = [];
        render();
      },
      // Moves only the playhead (called every frame while playing).
      setPlayhead: function (sec) {
        st.playhead = sec;
        playhead.style.left = pct(sec, st.duration);
      },
      // Which slider has focus: 'window' | 'in' | 'out' | null.
      slider: function () {
        var a = document.activeElement;
        return a === win ? 'window' : a === hIn ? 'in' : a === hOut ? 'out' : null;
      },
      focus: function (which) {
        var t = which === 'in' ? hIn : which === 'out' ? hOut : win;
        if (!t.hidden) t.focus({ preventScroll: true });
      },
      dispose: function () {
        end();
        strip.removeEventListener('pointerdown', onDown);
        strip.removeEventListener('pointermove', onMove);
        strip.removeEventListener('pointerup', onUp);
        strip.removeEventListener('pointercancel', onCancel);
        strip.removeEventListener('lostpointercapture', onCancel);
      },
    };
  }

  CG.createScrubber = createScrubber;
})();
