'use strict';

// In-app updates, renderer side: the shell-wide update bar (in Shell.barSlot(), above every
// app), the What's new dialog and the install progress. Classic script; exposes
// globalThis.Updates:
//
//   Updates.checkNow() -> Promise<Result>   a manual check (suite.updates.check(true))
//   Updates.show(result)                    shows the bar for an 'available' result, skipped or not
//   Updates.install(result)                 shows the bar and starts the update there (Settings)
//
// On start it asks suite.updates.info() and, unless this is a developer install, runs the
// startup check (check(false)); an available, not skipped version shows the bar. Errors,
// up-to-date and skipped checks show nothing. Release notes and URLs come from GitHub and
// are untrusted: notes go in as textContent, and main opens only https://github.com/ pages.
(function () {
  var Shell = globalThis.Shell;
  var h = Shell.h;

  var release = null; // the 'available' result the bar is for
  var dismissed = false; // × hides the bar for this session (a manual check shows it again)
  var installing = false;
  var installed = null; // the version installed this session
  var note = null; // {text, kind} shown in the bar after a failed or cancelled install
  var phase = null; // the install's progress: {phase, received, total}
  var cancelling = false;
  var listening = false; // subscribed to suite.updates.onProgress (once, for the session)

  var bar = null;
  function slot() { return Shell.barSlot(); }

  function percent(p) {
    if (!p || !(p.total > 0) || !(p.received >= 0)) return null;
    return Math.max(0, Math.min(100, Math.floor((p.received / p.total) * 100)));
  }

  function button(cls, text, onClick, extra) {
    var props = { class: cls, type: 'button', text: text, on: { click: onClick } };
    Object.keys(extra || {}).forEach(function (k) { props[k] = extra[k]; });
    return h('button', props);
  }

  function closeButton() {
    return h('button', {
      class: 'icon-btn update-bar-close',
      type: 'button',
      'aria-label': 'Hide until next time',
      title: 'Hide until next time',
      on: { click: function () { dismissed = true; render(); } },
    }, Shell.icon('x', 14, 2));
  }

  // The download's percentage line and track, updated in place as progress comes in.
  var progressText = null;
  var progressTrack = null;
  var progressFill = null;
  function setProgress(p) {
    var pct = percent(p);
    progressText.textContent = 'Downloading update…' + (pct === null ? '' : ' ' + pct + '%');
    progressFill.style.setProperty('--update-progress', (pct || 0) + '%');
    if (pct === null) progressTrack.removeAttribute('aria-valuenow');
    else progressTrack.setAttribute('aria-valuenow', String(pct));
  }

  // The bar's contents for the current state; null hides it.
  function content() {
    progressText = progressTrack = progressFill = null;
    if (installed) {
      if (dismissed) return null;
      return [h('span', { class: 'update-bar-text', text: 'Updated to ' + installed + '. Close and reopen Editing Suite to use it.' }),
        closeButton()];
    }
    if (!release) return null;
    if (installing) {
      var p = phase || { phase: 'download' };
      if (p.phase === 'install') {
        return [h('span', { class: 'update-bar-text', text: 'Installing… keep this window open. Windows will ask for permission.' })];
      }
      var parts = [];
      if (p.phase === 'verify') {
        parts.push(h('span', { class: 'update-bar-text', text: 'Checking the download…' }));
      } else {
        // The percentage is for the eye; screen readers get the progressbar's value.
        progressText = h('span', { class: 'update-bar-text', 'aria-hidden': 'true' });
        progressFill = h('span', { class: 'update-bar-fill' });
        progressTrack = h('span', { class: 'update-bar-track', role: 'progressbar', 'aria-label': 'Downloading update',
          'aria-valuemin': '0', 'aria-valuemax': '100' }, progressFill);
        setProgress(p);
        parts.push(progressText, progressTrack);
      }
      parts.push(button('btn btn--sm', cancelling ? 'Cancelling…' : 'Cancel', cancel, { disabled: cancelling }));
      return parts;
    }
    if (dismissed) return null;
    return [
      h('span', { class: 'update-bar-text', text: 'Editing Suite ' + release.latest + ' is available.' }),
      note ? h('span', { class: 'update-bar-note' + (note.kind === 'error' ? ' is-error' : ''), text: note.text }) : null,
      button('link-btn', "What's new", whatsNew),
      button('btn btn--sm btn--primary', 'Update now', install),
      button('link-btn', 'Skip this version', skip),
      closeButton(),
    ];
  }

  // The bar element is kept while it shows, so its polite live region announces each change.
  function render() {
    var host = slot();
    if (!host) return;
    var parts = content();
    if (!parts) {
      if (!bar) return;
      // × or Skip had focus: give it to the active app rather than dropping it to <body>.
      var focused = bar.contains(document.activeElement);
      if (bar.parentNode) bar.parentNode.removeChild(bar);
      bar = null;
      if (focused) Shell.focusApp();
      return;
    }
    // Keep focus on the bar when it is rebuilt (e.g. Update now -> Cancel).
    var hadFocus = bar && bar.contains(document.activeElement);
    if (!bar) bar = h('div', { class: 'update-bar', role: 'region', 'aria-label': 'Editing Suite update', 'aria-live': 'polite' });
    Shell.clear(bar);
    bar.appendChild(h('span', { class: 'update-bar-icon' }, Shell.icon('download', 15, 2)));
    parts.forEach(function (p) { if (p) bar.appendChild(p); });
    if (!bar.parentNode) host.appendChild(bar);
    if (hadFocus) {
      var target = bar.querySelector('button:not(:disabled)');
      if (target) target.focus();
    }
  }

  function onProgress(p) {
    if (!installing || !p) return;
    var wasDownload = phase && phase.phase === 'download' && progressText;
    phase = p;
    if (wasDownload && p.phase === 'download') setProgress(p);
    else render();
  }

  // ---- Actions ------------------------------------------------------------

  function install() {
    if (installing || !release) return;
    var suite = window.suite;
    installing = true;
    cancelling = false;
    note = null;
    phase = { phase: 'download', received: 0, total: release.asset && release.asset.size };
    if (!listening) {
      suite.updates.onProgress(onProgress);
      listening = true;
    }
    render();
    Promise.resolve().then(function () { return suite.updates.install(); }).then(function (res) {
      if (res && res.ok) {
        installed = res.version || release.latest;
        return;
      }
      var code = res && res.code;
      note = {
        text: (res && res.message) || (code === 'BUSY' ? 'An update is already running.' : "The update didn't finish. If Editing Suite doesn't open, download the installer from the Releases page."),
        kind: code === 'CANCELLED' ? 'info' : 'error',
      };
    }, function (err) {
      note = { text: Shell.errorText(err), kind: 'error' };
    }).then(function () {
      installing = false;
      cancelling = false;
      phase = null;
      dismissed = false;
      render();
    });
  }

  function cancel() {
    if (!installing || cancelling) return;
    cancelling = true;
    render();
    window.suite.updates.cancel().then(function (res) {
      // TOO_LATE: the installer is already launched; the 'install' phase hides Cancel.
      if (res && res.code === 'TOO_LATE' && installing) {
        phase = { phase: 'install' };
        render();
      }
    }, function (err) {
      cancelling = false;
      render();
      Shell.toast("Couldn't cancel the update: " + Shell.errorText(err), { kind: 'error' });
    });
  }

  function skip() {
    if (!release || installing) return;
    var version = release.latest;
    window.suite.settings.update({ updateSkippedVersion: version }).then(function (saved) {
      if (saved) Shell.emit('settings:changed', saved);
      if (release && release.latest === version) release = null;
      note = null;
      render();
    }, function (err) {
      Shell.toast("Couldn't skip this version: " + Shell.errorText(err), { kind: 'error' });
    });
  }

  // ---- What's new ---------------------------------------------------------

  // A modal with the release notes as plain text, View on GitHub and Close. Esc or the
  // scrim closes it; Tab stays inside; focus goes back where it was.
  function whatsNew() {
    if (!release) return;
    var r = release;
    var back = document.activeElement;
    var titleId = 'update-notes-title-' + Date.now();
    var date = r.publishedAt ? new Date(r.publishedAt) : null;
    var notes = h('pre', { class: 'update-notes', tabindex: '0', 'aria-label': 'Release notes' });
    notes.textContent = String(r.notes || '').trim() || 'No release notes.';
    var close = h('button', { class: 'btn btn--md', type: 'button', text: 'Close' });
    var github = r.pageUrl ? h('button', { class: 'btn btn--md btn--primary', type: 'button' },
      Shell.icon('external', 14), 'View on GitHub') : null;
    var box = h('div', { class: 'confirm update-notes-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('h2', { id: titleId, class: 'confirm-title', text: "What's new in Editing Suite " + r.latest }),
      date && !isNaN(date.getTime()) ? h('p', { class: 'update-notes-date', text: 'Released ' + date.toLocaleDateString() }) : null,
      notes,
      h('div', { class: 'confirm-actions' }, close, github));
    var layer = h('div', { class: 'confirm-layer' }, h('div', { class: 'confirm-scrim' }), box);
    var focusables = [notes, close, github].filter(Boolean);
    function done() {
      document.removeEventListener('keydown', onKey, true);
      if (layer.parentNode) layer.parentNode.removeChild(layer);
      if (back && back.isConnected && back.focus) back.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        var i = focusables.indexOf(document.activeElement);
        var d = e.shiftKey ? -1 : 1;
        focusables[(i + d + focusables.length) % focusables.length].focus();
        return;
      }
      // Enter, Space and the arrows still work on the focused element (scrolling the notes).
      e.stopPropagation();
      if (!box.contains(e.target)) e.preventDefault();
    }
    close.addEventListener('click', done);
    if (github) {
      github.addEventListener('click', function () {
        window.suite.updates.openPage(r.pageUrl).then(function (res) {
          if (res && res.ok === false) Shell.toast("Couldn't open the release page.", { kind: 'error' });
        }, function (err) {
          Shell.toast("Couldn't open the release page: " + Shell.errorText(err), { kind: 'error' });
        });
      });
    }
    layer.firstChild.addEventListener('click', done);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(layer);
    close.focus();
  }

  // ---- API and start --------------------------------------------------------

  // Shows the bar for an available result (even a skipped one: the caller asked).
  function show(result) {
    if (!result || result.status !== 'available' || installing) return;
    if (installed && installed === result.latest) return;
    release = result;
    installed = null;
    dismissed = false;
    note = null;
    render();
  }

  function checkNow() {
    return window.suite.updates.check(true);
  }

  function start() {
    var suite = window.suite;
    if (!suite || !suite.updates) return;
    Promise.resolve().then(function () { return suite.updates.info(); }).then(function (info) {
      if (info && info.dev) return null;
      return suite.updates.check(false);
    }).then(function (result) {
      if (result && result.status === 'available' && !result.skipped) show(result);
    }, function () { /* a failed startup check is silent */ });
  }

  // After the shell has built (its start was queued first, by shell.js).
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else setTimeout(start, 0);

  // Shows the bar for an available result and starts the install there (Settings' Update now).
  function installNow(result) {
    show(result);
    if (release && result && release.latest === result.latest) install();
  }

  globalThis.Updates = { checkNow: checkNow, show: show, install: installNow };
})();
