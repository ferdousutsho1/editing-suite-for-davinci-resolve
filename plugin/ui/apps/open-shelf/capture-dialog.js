'use strict';

// "Add to Open Shelf": the dialog for a file caught in the browser panel
// (openshelf:captured) or a pasted file link, from the approved OpenShelf-Capture mockup.
// Category, title, creator, licence and Save to, filled in from what the site or the
// link suggested; Add sends openshelf:ingest (a capture) or openshelf:pasteLink (a link)
// and the file joins the shelf queue.
//
// OS.openCaptureDialog(suite, source, opts) -> close()
//   source: {kind: 'capture', captureId, suggested: {category, title, creator, licenceCode, siteId}}
//         | {kind: 'paste', url, guess: shelf-logic linkGuess(url)}
//   opts: {settings, onClose()}
//   Discard lets main delete the captured file (openshelf:discard).
//
// OS.captureInbox: what waits for the dialog, for the whole session. openshelf:captured
// is heard from the moment the UI loads, so a file caught while another app is on screen
// waits here (a toast offers to open Open Shelf). The mounted Open Shelf attach()es its
// drain(), which opens one dialog at a time: {add(source), next(), putBack(source), attach(drain) -> detach}.
// main's openshelf:toast messages always go through Shell.toast.
(function () {
  var Shell = globalThis.Shell;
  var L = globalThis.OpenShelfLogic;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  var seq = 0;
  var MAX_CREDIT_LINE = 300;

  function siteTitle(siteId) {
    var row = L.BROWSE_SITES.filter(function (s) { return s[0] === siteId; })[0];
    return row ? row[1] : '';
  }
  function categoryLabel(id) {
    var row = L.CATEGORIES.filter(function (c) { return c[0] === id; })[0];
    return row ? row[1] : id;
  }
  function hostOf(url) {
    try { return new URL(url).hostname; } catch (err) { return ''; }
  }

  function openCaptureDialog(suite, source, opts) {
    var o = opts || {};
    var settings = o.settings || {};
    var paste = source.kind === 'paste';
    var sug = paste ? {} : source.suggested || {};
    var guess = paste ? source.guess || {} : {};
    var id = 'os-cap-' + (++seq);
    var back = document.activeElement;
    var closed = false;
    var busy = false;

    var category = sug.category || guess.category || 'music';
    if (!L.CATEGORIES.some(function (c) { return c[0] === category; })) category = 'music';
    var location = settings.saveTo === 'global' ? 'global' : 'project';

    // ---- Fields
    var sub = paste
      ? ['From ' + (hostOf(source.url) || 'a link'), guess.fileName].filter(Boolean).join(' · ')
      : ['Caught from ' + (siteTitle(sug.siteId) || 'the browser panel'), sug.title].filter(Boolean).join(' · ');

    var pills = L.CATEGORIES.map(function (c) {
      var b = h('button', { class: 'os-cap-pill', type: 'button', role: 'radio', text: c[1] });
      b.addEventListener('click', function () { setCategory(c[0]); });
      b._id = c[0];
      return b;
    });
    var pillGroup = h('div', { class: 'os-cap-pills', role: 'radiogroup', 'aria-labelledby': id + '-cat' }, pills);

    var titleIn = h('input', { id: id + '-title', class: 'field', type: 'text', maxlength: '200', autocomplete: 'off', spellcheck: 'false',
      value: (paste ? guess.title : sug.title) || '' });
    var creatorIn = h('input', { id: id + '-creator', class: 'field', type: 'text', maxlength: '200', autocomplete: 'off', spellcheck: 'false',
      value: sug.creator || '' });
    var creditIn = h('input', { id: id + '-credit', class: 'field', type: 'text', maxlength: String(MAX_CREDIT_LINE), autocomplete: 'off',
      spellcheck: 'false', placeholder: 'Optional — made for you when the licence asks for credit' });
    var licence = h('select', { id: id + '-licence', class: 'field' });
    var suggestedCode = paste ? 'unknown' : sug.licenceCode;
    L.licenceChoices(suggestedCode).forEach(function (c) { licence.appendChild(h('option', { value: c.value, text: c.label })); });
    licence.value = L.licenceChoices(suggestedCode).some(function (c) { return c.value === suggestedCode; }) ? suggestedCode : 'unknown';

    var segProject = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: 'This project' });
    var segGlobal = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: 'Global library' });
    var seg = h('div', { class: 'seg os-seg', role: 'radiogroup', 'aria-label': 'Save to' }, segProject, segGlobal);

    var error = h('p', { class: 'os-cap-error', role: 'alert', hidden: true });
    var discard = h('button', { class: 'btn btn--md', type: 'button', text: paste ? 'Cancel' : 'Discard' });
    var addLabel = h('span');
    var add = h('button', { class: 'btn btn--md btn--primary', type: 'button' }, addLabel);

    function row(labelFor, label, control, hint) {
      return h('div', { class: 'os-cap-row' }, h('label', { class: 'os-cap-label', for: labelFor, text: label }), control,
        hint ? h('span', { class: 'os-cap-hint', text: hint }) : null);
    }
    var box = h('section', { class: 'os-cap', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id + '-h' },
      h('div', { class: 'os-cap-titles' },
        h('h2', { id: id + '-h', class: 'os-cap-title', text: 'Add to Open Shelf' }),
        h('span', { class: 'os-cap-sub', text: sub })),
      h('div', { class: 'os-cap-row' }, h('span', { id: id + '-cat', class: 'os-cap-label', text: 'Category' }), pillGroup),
      row(id + '-title', 'Title', titleIn),
      row(id + '-creator', 'Creator', creatorIn),
      row(id + '-licence', 'Licence', licence, paste
        ? 'Pick the licence the site gives. A credit line is made for licences that ask for one.'
        : 'Filled in from the site. Credit line is only needed for CC BY licences.'),
      row(id + '-credit', 'Credit line', creditIn),
      h('div', { class: 'os-save-row' }, h('span', { class: 'os-save-label', 'aria-hidden': 'true', text: 'Save to' }), seg),
      error,
      h('div', { class: 'os-cap-actions' }, discard, add));
    var layer = h('div', { class: 'os-cap-layer' }, h('div', { class: 'os-cap-scrim' }), box);

    // ---- State
    function setCategory(cat) {
      category = cat;
      pills.forEach(function (b) {
        var on = b._id === cat;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      addLabel.textContent = 'Add as ' + categoryLabel(cat);
    }
    function setLocation(loc) {
      location = loc;
      segProject.setAttribute('aria-checked', loc === 'project' ? 'true' : 'false');
      segGlobal.setAttribute('aria-checked', loc === 'global' ? 'true' : 'false');
      segProject.tabIndex = loc === 'project' ? 0 : -1;
      segGlobal.tabIndex = loc === 'global' ? 0 : -1;
    }
    segProject.addEventListener('click', function () { setLocation('project'); });
    segGlobal.addEventListener('click', function () { setLocation('global'); });

    function close() {
      if (closed) return;
      closed = true;
      layer.remove();
      if (back && back.isConnected && back.focus) back.focus();
      if (o.onClose) o.onClose();
    }

    function submit() {
      if (busy) return;
      busy = true;
      add.setAttribute('aria-busy', 'true');
      error.hidden = true;
      var req = {
        category: category, title: titleIn.value.trim(), creator: creatorIn.value.trim(), licenceCode: licence.value, location: location,
      };
      var credit = creditIn.value.trim();
      if (credit) req.creditLine = credit;
      var call = paste
        ? suite.shelf.pasteLink(Object.assign({ url: source.url }, req))
        : suite.shelf.ingest(Object.assign({ captureId: source.captureId }, req));
      call.then(function () {
        var tags = settings.categoryTags && settings.categoryTags[category];
        Shell.toast('Added to the queue as ' + categoryLabel(category) + (tags && tags.length ? ' · tagged ' + tags.join(', ') : ''), { kind: 'success' });
        close();
      }, function (err) {
        busy = false;
        add.removeAttribute('aria-busy');
        error.textContent = Shell.errorText(err);
        error.hidden = false;
      });
    }
    add.addEventListener('click', submit);
    // Discard (and Esc or the scrim, which mean the same) deletes a captured file.
    function dismiss() {
      if (closed) return;
      if (!paste) {
        suite.shelf.discard(source.captureId).then(function (r) {
          Shell.toast(r && r.discarded ? 'Discarded — the file was deleted' : 'Discarded', { kind: 'info' });
        }, function (err) { Shell.toast("Couldn't delete the captured file: " + Shell.errorText(err), { kind: 'error' }); });
      }
      close();
    }
    discard.addEventListener('click', dismiss);
    layer.firstChild.addEventListener('click', dismiss);

    // The dialog keeps the keyboard: nothing reaches the app's shortcuts or the player.
    box.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); dismiss(); return; }
      if (e.key === 'Tab') {
        var list = Array.prototype.filter.call(box.querySelectorAll(FOCUSABLE), function (n) { return n.offsetParent !== null || n === document.activeElement; });
        if (!list.length) return;
        var first = list[0];
        var last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        return;
      }
      var arrow = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key) !== -1;
      var i = pills.indexOf(document.activeElement);
      if (arrow && i !== -1) {
        e.preventDefault();
        var step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
        var next = pills[(i + step + pills.length) % pills.length];
        setCategory(next._id);
        next.focus();
        return;
      }
      if (arrow && (document.activeElement === segProject || document.activeElement === segGlobal)) {
        e.preventDefault();
        setLocation(location === 'project' ? 'global' : 'project');
        (location === 'project' ? segProject : segGlobal).focus();
        return;
      }
      if (e.key === 'Enter' && !e.repeat && document.activeElement && document.activeElement.tagName === 'INPUT') {
        e.preventDefault();
        submit();
      }
    });

    setCategory(category);
    setLocation(location);
    document.body.appendChild(layer);
    titleIn.focus();
    titleIn.select();
    return close;
  }

  // ---- The inbox ------------------------------------------------------------------------

  var inbox = [];
  var drain = null;
  OS.captureInbox = {
    add: function (source) {
      inbox.push(source);
      if (drain) { drain(); return; }
      if (source.kind !== 'capture') return;
      var sug = source.suggested || {};
      var from = siteTitle(sug.siteId);
      Shell.toast('Caught ' + (sug.title ? '“' + sug.title + '”' : 'a file') + (from ? ' from ' + from : '') + ' — add it in Open Shelf', {
        kind: 'info', timeoutMs: 15000, action: { label: 'Open Shelf', onClick: function () { Shell.activate('open-shelf'); } },
      });
    },
    next: function () { return inbox.shift() || null; },
    putBack: function (source) { inbox.unshift(source); },
    attach: function (fn) {
      drain = fn;
      fn();
      return function () { if (drain === fn) drain = null; };
    },
  };

  var suite = globalThis.suite;
  if (suite && suite.shelf) {
    suite.shelf.onCaptured(function (p) {
      if (!p || typeof p.captureId !== 'string') return;
      OS.captureInbox.add({ kind: 'capture', captureId: p.captureId, suggested: p.suggested || {} });
    });
    suite.shelf.onToast(function (p) {
      if (p && p.message) Shell.toast(String(p.message), { kind: 'info' });
    });
  }

  OS.openCaptureDialog = openCaptureDialog;
})();
