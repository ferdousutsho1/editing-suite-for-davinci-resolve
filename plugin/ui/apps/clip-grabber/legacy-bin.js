'use strict';

// The one-time question per project (approved LegacyBin mockup): move the clips of the
// pre-suite bin ("YouTube B-Roll", settings.legacyBin.name) into Editing Suite › Clip
// Grabber. Asked when bins:legacyState says exists && clipCount > 0 && !asked. Move clips
// calls bins:moveLegacy (a failure is a toast; the dialog stays, so it can be tried
// again); Not now calls bins:declineLegacy (main records it: not asked again). Esc
// closes it without recording anything (asked again next session).
//
// CG.checkLegacyBin(suite, projectName) -> checks once per project per session; a failed
// bins:legacyState is tried once more on a later context read, then given up with one toast.
// A failed Not now keeps the dialog open (with an error toast), like a failed move.
// The pure part (legacyPrompt, legacyMoved) also loads in the node tests.
(function () {
  var isNode = typeof module !== 'undefined' && module.exports;
  var TARGET = 'Editing Suite › Clip Grabber';
  var DEFAULT_NAME = 'YouTube B-Roll';

  var clips = function (n) { return n + (n === 1 ? ' clip' : ' clips'); };

  // What to ask, from bins:legacyState, or null when there is nothing to ask.
  function legacyPrompt(state) {
    var s = state || {};
    var count = Number(s.clipCount) || 0;
    if (!s.exists || count <= 0 || s.asked) return null;
    var name = typeof s.name === 'string' && s.name ? s.name : DEFAULT_NAME;
    return { name: name, count: count, message: 'Move the ' + clips(count) + ' in “' + name + '” into ' + TARGET + '?' };
  }

  function legacyMoved(moved) {
    var n = Number(moved) || 0;
    return n > 0 ? 'Moved ' + clips(n) + ' into ' + TARGET + '.' : 'Nothing to move: the bin is already empty.';
  }

  var MAX_TRIES = 2;
  var GAVE_UP = 'Couldn’t check the old YouTube B-Roll bin.';

  // Which projects were checked this session. check(projectName) asks deps.legacyState()
  // once per project; a failure frees the project for one more try, and after the second
  // failure deps.onGiveUp(projectName) runs once and the project is left alone.
  // deps: {legacyState() -> Promise<state>, onState(state, projectName), onGiveUp(projectName, err), isBusy()?}
  function createLegacyChecker(deps) {
    var done = new Set();
    var inFlight = new Set();
    var failures = {};
    return function check(projectName) {
      if (projectName == null || done.has(projectName) || inFlight.has(projectName)) return;
      if (deps.isBusy && deps.isBusy()) return;
      inFlight.add(projectName);
      return Promise.resolve().then(function () { return deps.legacyState(); }).then(function (state) {
        inFlight.delete(projectName);
        done.add(projectName);
        deps.onState(state, projectName);
      }, function (err) {
        inFlight.delete(projectName);
        failures[projectName] = (failures[projectName] || 0) + 1;
        if (failures[projectName] >= MAX_TRIES) {
          done.add(projectName);
          deps.onGiveUp(projectName, err);
        }
      });
    };
  }

  if (isNode) {
    module.exports = { legacyPrompt: legacyPrompt, legacyMoved: legacyMoved, createLegacyChecker: createLegacyChecker, GAVE_UP: GAVE_UP };
    return;
  }

  var Shell = globalThis.Shell;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var open = false;
  var checker = null; // createLegacyChecker over the suite it was first called with

  function showDialog(suite, prompt) {
    open = true;
    var back = document.activeElement;
    var notNow = h('button', { class: 'btn btn--md', type: 'button', text: 'Not now' });
    var move = h('button', { class: 'btn btn--md btn--primary', type: 'button', text: 'Move clips' });
    var tree = function (label, rows) {
      return h('div', { class: 'lb-tree' }, h('span', { class: 'lb-tree-label', text: label }), rows);
    };
    var box = h('section', { class: 'confirm lb', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'lb-title', 'aria-describedby': 'lb-msg' },
      h('h2', { id: 'lb-title', class: 'confirm-title', text: 'Tidy up the Media Pool?' }),
      h('p', { id: 'lb-msg', class: 'confirm-message', text: prompt.message + ' New downloads now go there.' }),
      h('div', { class: 'lb-trees', 'aria-hidden': 'true' },
        tree('Now', [h('span', null, '▸ ' + prompt.name + ' ', h('span', { class: 'lb-faint', text: '(' + prompt.count + ')' })),
          h('span', { class: 'lb-faint', text: '▸ Timeline 1, Timeline 2…' })]),
        tree('After', [h('span', { text: '▾ Editing Suite' }),
          h('span', { class: 'lb-in' }, '▸ Clip Grabber ', h('span', { class: 'lb-faint', text: '(' + prompt.count + ')' })),
          h('span', { class: 'lb-in lb-faint', text: '▸ Open Shelf' }),
          h('span', { class: 'lb-faint', text: '▸ ' + prompt.name + ' (empty, left in place)' })])),
      h('p', { class: 'lb-note', text: 'Clips keep their place on every timeline and their files don’t move. Asked once per project.' }),
      h('div', { class: 'confirm-actions' }, notNow, move));
    var layer = h('div', { class: 'confirm-layer' }, h('div', { class: 'confirm-scrim' }), box);
    var busy = false;

    function close() {
      open = false;
      document.removeEventListener('keydown', onKey, true);
      if (layer.parentNode) layer.parentNode.removeChild(layer);
      if (back && back.isConnected && back.focus) back.focus();
    }
    function setBusy(on, label) {
      busy = on;
      move.disabled = on;
      notNow.disabled = on;
      move.textContent = on && label ? label : 'Move clips';
    }
    // Capture phase: the dialog owns the keyboard while it is open (as Shell.confirm).
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) close(); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) (document.activeElement === move ? notNow : move).focus();
        return;
      }
      e.stopPropagation();
      if (!box.contains(e.target)) e.preventDefault();
    }

    move.addEventListener('click', function () {
      if (busy) return;
      setBusy(true, 'Moving…');
      suite.bins.moveLegacy().then(function (r) {
        close();
        Shell.toast(legacyMoved(r && r.moved), { kind: 'success' });
      }, function (err) {
        setBusy(false);
        move.focus();
        Shell.toast("Couldn't move the clips: " + Shell.errorText(err), { kind: 'error' });
      });
    });
    notNow.addEventListener('click', function () {
      if (busy) return;
      setBusy(true);
      suite.bins.declineLegacy().then(function () {
        close();
        Shell.toast('OK — this project won’t be asked again.', { kind: 'info' });
      }, function (err) {
        setBusy(false);
        notNow.focus();
        Shell.toast("Couldn't save your answer: " + Shell.errorText(err), { kind: 'error' });
      });
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(layer);
    move.focus();
  }

  CG.checkLegacyBin = function (suite, projectName) {
    if (!suite.bins) return;
    if (!checker) {
      checker = createLegacyChecker({
        legacyState: function () { return suite.bins.legacyState(); },
        isBusy: function () { return open; },
        onState: function (state) {
          var prompt = legacyPrompt(state);
          if (prompt && !open) showDialog(suite, prompt);
        },
        onGiveUp: function (name, err) {
          console.error('bins.legacyState failed', err);
          Shell.toast(GAVE_UP, { kind: 'error' });
        },
      });
    }
    checker(projectName);
  };
})();
