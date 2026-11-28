'use strict';

// The player's footer buttons and its keyboard-shortcuts overlay (split out of
// player-view.js). Every key action also has a button here (spec: frame step,
// shuttle, In/Out, nudge by a second).
//
// CG.fillPlayerFoot(foot, mode, act) fills the footer for 'slot' or 'free' mode.
//   act: {run(action), openHelp()}; run takes player-logic keyAction names
//   ('nudgeBack', 'nudgeFwd', 'nudgeBackBig', 'nudgeFwdBig', 'markIn', 'markOut',
//   'shuttleBack', 'stop', 'shuttleFwd'). Returns {setShuttle(speed)}, which marks
//   the J / L button of the running direction as pressed.
// CG.createShortcutsHelp(root) -> {el, open(), close(), isOpen(), onKey(e) -> handled}
(function () {
  var Shell = globalThis.Shell;
  var P = globalThis.ClipGrabberPlayerLogic;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;

  function smallBtn(text, label, onClick, extraClass) {
    var b = h('button', {
      class: 'btn btn--md pl-small' + (extraClass ? ' ' + extraClass : ''), type: 'button', text: text,
      'aria-label': label || null, title: label || null,
    });
    b.addEventListener('click', onClick);
    return b;
  }

  function group(label, buttons, extraClass) {
    var g = h('div', { class: 'pl-group' + (extraClass ? ' ' + extraClass : ''), role: 'group', 'aria-label': label });
    buttons.forEach(function (b) { g.appendChild(b); });
    return g;
  }

  function fillPlayerFoot(foot, mode, act) {
    Shell.clear(foot);
    var run = function (action) { return function () { act.run(action); }; };
    if (mode === 'slot') {
      foot.appendChild(group('Move the window', [
        smallBtn('◀ 1s', 'Nudge window back 1 second (Shift ←)', run('nudgeBackBig')),
        smallBtn('1s ▶', 'Nudge window forward 1 second (Shift →)', run('nudgeFwdBig')),
      ]));
    } else {
      foot.appendChild(group('Set the range', [
        smallBtn('Set In (I)', 'Set In at the playhead (I)', run('markIn')),
        smallBtn('Set Out (O)', 'Set Out at the playhead (O)', run('markOut')),
      ]));
    }
    var step = mode === 'slot' ? 'Nudge window' : 'Step';
    foot.appendChild(group('Frame step', [
      smallBtn('◀ 1f', step + ' back 1 frame (←)', run('nudgeBack')),
      smallBtn('1f ▶', step + ' forward 1 frame (→)', run('nudgeFwd')),
    ]));
    var back = smallBtn('J ◀◀', 'Shuttle back (J) — again for faster', run('shuttleBack'), 'pl-shuttle-btn');
    var stopBtn = smallBtn('K ■', 'Stop (K)', run('stop'), 'pl-shuttle-btn');
    var fwd = smallBtn('L ▶▶', 'Shuttle forward (L) — again for faster', run('shuttleFwd'), 'pl-shuttle-btn');
    foot.appendChild(group('Shuttle', [back, stopBtn, fwd], 'pl-shuttle'));

    foot.appendChild(h('span', {
      class: 'pl-hint',
      text: mode === 'slot' ? 'Drag the window · snaps to cuts (│) · hold Alt to drag freely'
        : 'Drag the handles · they snap to cuts too · hold Alt to drag freely',
    }));
    var k = h('button', { class: 'kbd kbd--btn', type: 'button', text: '?', 'aria-label': 'Keyboard shortcuts' });
    k.addEventListener('click', act.openHelp);
    foot.appendChild(h('span', { class: 'pl-help' }, 'Press ', k, ' for shortcuts'));

    return {
      setShuttle: function (speed) {
        back.setAttribute('aria-pressed', speed < 0 ? 'true' : 'false');
        fwd.setAttribute('aria-pressed', speed > 0 ? 'true' : 'false');
      },
    };
  }

  function createShortcutsHelp(root) {
    var helpClose = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, Shell.icon('x', 15, 2));
    var helpGrid = h('div', { class: 'ks-grid' });
    P.SHORTCUTS.forEach(function (k) {
      helpGrid.appendChild(h('div', { class: 'ks-row' }, h('span', { class: 'ks-label', text: k[0] }), h('kbd', { class: 'kbd', text: k[1] })));
    });
    var helpScrim = h('div', { class: 'ks-scrim' });
    var el = h('div', { class: 'ks-layer', hidden: true }, helpScrim,
      h('section', { class: 'ks-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ks-title' },
        h('div', { class: 'ks-head' }, h('h1', { id: 'ks-title', class: 'ks-title', text: 'Keyboard shortcuts' }), helpClose),
        helpGrid,
        h('p', { class: 'ks-note', text: "Keys are ignored while you're typing in a field, except Esc. Every action also has a button." })));

    var helpReturn = null;
    function open() {
      if (!el.hidden) return;
      helpReturn = document.activeElement;
      el.hidden = false;
      helpClose.focus();
    }
    function close() {
      if (el.hidden) return;
      el.hidden = true;
      if (helpReturn && helpReturn.isConnected && root.contains(helpReturn)) helpReturn.focus();
      else root.focus();
      helpReturn = null;
    }
    helpClose.addEventListener('click', close);
    helpScrim.addEventListener('click', close);

    return {
      el: el,
      open: open,
      close: close,
      isOpen: function () { return !el.hidden; },
      // While open the overlay takes every key: Esc / ? close it, Tab stays on Close.
      onKey: function (e) {
        if (el.hidden) return false;
        if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); close(); } else if (e.key === 'Tab') { e.preventDefault(); helpClose.focus(); }
        return true;
      },
    };
  }

  CG.fillPlayerFoot = fillPlayerFoot;
  CG.createShortcutsHelp = createShortcutsHelp;
})();
