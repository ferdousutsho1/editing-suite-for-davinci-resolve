'use strict';

// Open Shelf placement: the pieces every player shares (the licence block, the place
// buttons, placing and its toasts), the still-image player, and the router that opens
// the right player for a library entry.
//
// OS.mountShelfPlayer(host, suite, store, entry, opts) -> {entryId, unmount()}
//   music / sfx: OS.mountAudioPlayer (audio-player.js); image: the still player here;
//   video / gif / sticker: Clip Grabber's player with openshelf:place.
//   store: a ClipGrabber store (state.ctx: the polled Resolve context, state.settings).
//   opts: {onClose(), refreshContext(), focusSearch(), pasteLink(), sourceName(id), focus (default true)}
// OS.playerLicence(suite, entry) -> element: the licence box with "Read the licence".
// OS.licenceLink(suite, req) -> element: "Read the licence" (openshelf:openLink 'licence').
// OS.placeEntry(suite, req, media, inflight, hooks) -> Promise|null: openshelf:place and its toasts.
// OS.createPlaceButtons({onPlace(kind), ctx()}) -> {el, setMode(mode), render(busy), primary()}
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var A = globalThis.OpenShelfAudioLogic;
  var L = globalThis.OpenShelfLogic;
  var CG = globalThis.ClipGrabber;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var CLICK_HOLD_MS = 700;
  var FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

  // ---- Licence ---------------------------------------------------------------------------

  var MARKER_TEXT = {
    credit: 'A yellow licence marker and a credits line will be added when you place it.',
    nc: 'A red licence marker will be added when you place it. Swap it out before using the video commercially.',
    free: 'Free to use — nothing to credit.',
  };

  function licenceLink(suite, req) {
    return h('button', { class: 'link-btn os-link os-licence-read', type: 'button', text: 'Read the licence',
      title: 'Open the licence in your browser',
      on: { click: function () {
        suite.shelf.openLink(Object.assign({ link: 'licence' }, req)).catch(function (err) {
          Shell.toast("Couldn't open the licence: " + Shell.errorText(err), { kind: 'error' });
        });
      } } });
  }

  function hasHttpsUrl(licence) {
    return !!(licence && typeof licence.url === 'string' && /^https:\/\//.test(licence.url));
  }

  function playerLicence(suite, entry) {
    var lic = entry.licence || null;
    var badge = L.badgeFor(lic);
    return h('div', { class: 'os-licence os-pl-licence os-licence--' + badge.badge },
      h('span', { class: 'os-pl-licence-head', text: badge.label + ' · ' + ((lic && lic.name) || 'Licence unclear') }),
      h('span', { class: 'os-licence-text', text: MARKER_TEXT[badge.badge] }),
      hasHttpsUrl(lic) ? licenceLink(suite, { entryId: entry.id }) : null);
  }

  // ---- Placing -----------------------------------------------------------------------------

  // Sends the request; the outcome becomes toasts (warnings included). hooks:
  // {refreshContext(), onDone(outcome)}. Null when a placement is already running.
  function placeEntry(suite, req, media, inflight, hooks) {
    var hk = hooks || {};
    var p = inflight.run('place', function () { return suite.shelf.place(req); });
    if (!p) { Shell.toast(P.REASON_MESSAGES.BUSY, { kind: 'warn' }); return null; }
    return p.then(function (outcome) {
      A.placeMessages(outcome, media).forEach(function (m) { Shell.toast(m.text, { kind: m.kind }); });
      if (P.refreshesContext(outcome) && hk.refreshContext) hk.refreshContext();
      if (outcome && outcome.copied) Shell.emit('library:changed', { reason: 'copy', entryId: outcome.entryId });
      if (outcome && outcome.ok) Shell.emit('openshelf:placed', outcome);
      if (hk.onDone) hk.onDone(outcome);
      return outcome;
    }, function (err) {
      Shell.toast(Shell.errorText(err), { kind: 'error' });
    });
  }

  // Place in slot / Place at playhead / Add to Media Pool. The primary one (Enter) is
  // the slot in slot mode and the playhead in free mode.
  function createPlaceButtons(opts) {
    var o = opts || {};
    var mode = 'free';
    var defs = {
      slot: ['Place in slot', 'Place into the timeline In/Out'],
      playhead: ['Place at playhead', 'Place at the timeline playhead'],
      pool: ['Add to Media Pool', 'Import into the Media Pool only'],
    };
    var buttons = {};
    var el = h('div', { class: 'os-place-row' });
    Object.keys(defs).forEach(function (kind) {
      var label = h('span', { text: defs[kind][0] });
      var enter = h('span', { class: 'pl-enter', 'aria-hidden': 'true', text: '↵' });
      var b = h('button', { class: 'btn os-place', type: 'button' }, label, enter);
      b.addEventListener('click', function () { o.onPlace(kind); });
      buttons[kind] = { el: b, enter: enter, title: defs[kind][1] };
    });

    function setMode(m) {
      mode = m;
      Shell.clear(el);
      var order = mode === 'slot' ? ['slot', 'playhead', 'pool'] : ['playhead', 'pool'];
      order.forEach(function (kind, i) {
        var b = buttons[kind];
        b.el.className = 'btn os-place' + (i === 0 ? ' btn--primary os-place--primary' : '');
        b.enter.hidden = i !== 0;
        el.appendChild(b.el);
      });
      render(false);
    }
    function render(busy) {
      Object.keys(buttons).forEach(function (kind) {
        var b = buttons[kind];
        var reason = P.disabledReason(o.ctx(), kind);
        if (reason || busy) b.el.setAttribute('aria-disabled', 'true'); else b.el.removeAttribute('aria-disabled');
        if (busy) b.el.setAttribute('aria-busy', 'true'); else b.el.removeAttribute('aria-busy');
        b.el.title = busy ? 'Placing…' : reason || b.title + (kind === primary() ? ' (Enter)' : '');
      });
    }
    function primary() { return mode === 'slot' ? 'slot' : 'playhead'; }
    return { el: el, setMode: setMode, render: render, primary: primary };
  }

  // ---- The still-image player ---------------------------------------------------------------

  var STEP_SEC = 0.5;
  var MAX_STILL_SEC = 3600;

  function mountImagePlayer(host, suite, store, entry, opts) {
    var o = opts || {};
    var entryId = entry.id;
    var disposed = false;
    var disposers = [];
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var mode = null;
    var durationSec = P.stillDurationSec(store.state.settings, null, 0);

    var img = h('img', { class: 'pl-video os-still-img', alt: entry.title || 'Image', draggable: 'false' });
    var missing = h('div', { class: 'pl-missing', hidden: true, role: 'status' },
      Shell.icon('alert', 18, 2.2), h('strong', { text: 'File missing' }), h('span', { text: 'The file was moved or deleted.' }));
    var box = h('div', { class: 'pl-video-box os-still-box' }, img, missing);
    var closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close player', title: 'Close player (Esc)' },
      Shell.icon('x', 15, 2));
    var meta = [entry.creator ? 'by ' + entry.creator : '', o.sourceName ? o.sourceName(entry.source) : entry.source,
      entry.width && entry.height ? entry.width + '×' + entry.height : ''].filter(Boolean).join(' · ');
    var titles = h('div', { class: 'pl-titles' },
      h('div', { class: 'pl-title-row' }, h('h2', { class: 'pl-title', text: entry.title || 'Untitled image' }), closeBtn),
      meta ? h('p', { class: 'pl-meta', text: meta }) : null);

    var roLabel = h('span', { class: 'pl-ro-label' });
    var roRange = h('span', { class: 'pl-ro-range' });
    var roDetail = h('span', { class: 'pl-ro-detail' });
    var readout = h('div', { class: 'pl-readout', role: 'group' }, roLabel, roRange, roDetail);

    var durInput = h('input', { id: 'os-still-dur', class: 'field os-num', type: 'number', min: '0.1', max: String(MAX_STILL_SEC), step: '0.1', inputmode: 'decimal' });
    var down = h('button', { class: 'btn btn--md os-step', type: 'button', text: '−', 'aria-label': 'Shorter' });
    var up = h('button', { class: 'btn btn--md os-step', type: 'button', text: '+', 'aria-label': 'Longer' });
    var durHint = h('span', { class: 'os-field-hint' });
    var durBox = h('div', { class: 'os-fade os-still-dur' },
      h('label', { class: 'os-fade-label', for: 'os-still-dur', text: 'Duration (seconds)' }),
      h('div', { class: 'os-fade-ctl' }, down, durInput, up), durHint);

    var buttons = createPlaceButtons({ ctx: ctx, onPlace: place });
    var side = h('div', { class: 'pl-side' }, titles, readout, durBox, playerLicence(suite, entry), h('div', { class: 'grow' }), buttons.el);
    var root = h('section', { class: 'pl os-still', 'aria-label': 'Image player', tabindex: '-1' }, h('div', { class: 'pl-top' }, box, side));
    host.appendChild(root);

    function ctx() { return store.state.ctx; }

    function setDuration(v) {
      if (!(typeof v === 'number' && isFinite(v))) v = durationSec;
      durationSec = Math.min(MAX_STILL_SEC, Math.max(0.1, Math.round(v * 10) / 10));
      durInput.value = String(durationSec);
    }

    function render() {
      var c = ctx();
      var tl = c && c.timeline;
      var next = P.modeFor(c);
      if (next !== mode) { mode = next; buttons.setMode(mode); }
      readout.classList.toggle('pl-readout--slot', mode === 'slot');
      var slot = mode === 'slot';
      durInput.disabled = slot;
      down.disabled = slot;
      up.disabled = slot;
      if (slot) {
        var r = P.slotReadout(tl);
        roLabel.textContent = 'Timeline slot';
        roRange.textContent = r.range;
        roDetail.textContent = r.detail;
        readout.setAttribute('aria-label', r.text);
        durInput.value = P.stillDurationSec(store.state.settings, tl.marks, tl.fps).toFixed(1);
        durHint.textContent = 'Fills the slot exactly.';
      } else {
        roLabel.textContent = tl ? 'At the playhead — no In/Out on the timeline' : 'No timeline open';
        roRange.textContent = tl ? 'Places at the playhead' : 'Add to Media Pool still works';
        roDetail.textContent = 'for ' + durationSec.toFixed(1) + 's';
        readout.setAttribute('aria-label', roLabel.textContent + ' · ' + roDetail.textContent);
        durInput.value = String(durationSec);
        durHint.textContent = 'How long it stays on the timeline at the playhead.';
      }
      buttons.render(inflight.busy('place'));
    }

    function place(kind) {
      var reason = P.disabledReason(ctx(), kind);
      if (reason) { Shell.toast(reason, { kind: 'warn' }); return; }
      var req = { entryId: entryId, mode: kind, startSec: 0 };
      if (kind !== 'pool') req.expect = P.placeExpect(ctx());
      if (kind === 'playhead') req.durationSec = durationSec;
      var p = placeEntry(suite, req, 'still', inflight, { refreshContext: o.refreshContext });
      if (!p) return;
      render();
      p.then(function () { setTimeout(function () { if (!disposed) render(); }, CLICK_HOLD_MS + 20); });
    }

    function on(target, type, fn) {
      target.addEventListener(type, fn);
      disposers.push(function () { target.removeEventListener(type, fn); });
    }
    on(durInput, 'change', function () { setDuration(parseFloat(durInput.value)); render(); });
    on(down, 'click', function () { setDuration(durationSec - STEP_SEC); render(); });
    on(up, 'click', function () { setDuration(durationSec + STEP_SEC); render(); });
    on(closeBtn, 'click', function () { if (o.onClose) o.onClose(); });
    on(img, 'error', function () { missing.hidden = false; });
    on(root, 'keydown', function (e) {
      if (e.defaultPrevented) return;
      var t = e.target;
      if (e.key === 'Escape') { e.preventDefault(); if (o.onClose) o.onClose(); return; }
      if (e.key !== 'Enter' || e.repeat || e.ctrlKey || e.altKey) return;
      if (t && t.closest && (t.closest('button') || t.closest(FIELD))) return;
      e.preventDefault();
      place(buttons.primary());
    });
    disposers.push(store.subscribe(function (_s, patch) { if ('ctx' in patch || 'settings' in patch) render(); }));

    setDuration(durationSec);
    render();
    if (entry.missing) missing.hidden = false;
    else img.src = CG.mediaUrl(entry.mediaId);
    if (o.focus !== false) root.focus({ preventScroll: true });

    return {
      entryId: entryId,
      unmount: function () {
        if (disposed) return;
        disposed = true;
        disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
        img.removeAttribute('src');
        root.remove();
      },
    };
  }

  // ---- Router --------------------------------------------------------------------------------

  function mountShelfPlayer(host, suite, store, entry, opts) {
    var o = opts || {};
    var kind = entry.kind;
    if (L.isAudio(kind)) return OS.mountAudioPlayer(host, suite, store, entry, o);
    if (kind === 'image') return mountImagePlayer(host, suite, store, entry, o);
    return CG.mountPlayer(host, suite, store, entry, {
      onClose: o.onClose, focusSearch: o.focusSearch, pasteLink: o.pasteLink, refreshContext: o.refreshContext, focus: o.focus,
      place: function (req) { return suite.shelf.place(req); },
      kind: kind, showAudioToggle: false, loopNote: true,
      sideEl: playerLicence(suite, entry),
      onPlaced: function (outcome) { Shell.emit('openshelf:placed', outcome); },
    });
  }

  OS.playerLicence = playerLicence;
  OS.licenceLink = licenceLink;
  OS.placeEntry = placeEntry;
  OS.createPlaceButtons = createPlaceButtons;
  OS.mountShelfPlayer = mountShelfPlayer;
})();
