'use strict';

// A chip editor for tags, shared by the Library drawer and the settings sheet
// (default tags). Enter adds what was typed (commas split it into several
// tags), a chip's × or Backspace in the empty field removes one; every change
// is saved at once through opts.save(tags) -> Promise<tags>. A refused save
// shows the last stored chips again, puts the typed text back and shows the
// reason under the editor.
//
// CG.createTagEditor({id, label, labelHidden?, placeholder, save, describeError(err, tags)?,
//   rename(from, to)? -> Promise<tags>}) -> {el, set(tags, {force}), focus(), setDisabled(bool), dispose()}
// With `rename`, double-clicking a chip (or F2 on its ×) edits it in place: Enter renames,
// Esc or leaving the field cancels.
//
// The chips' state is a small pure model (createTagModel, also loaded by the
// node tests): what is shown, what was last stored, and which save is the latest.
(function () {
  var isNode = typeof module !== 'undefined' && module.exports;

  var same = function (a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  var list = function (v) { return Array.isArray(v) ? v.slice() : []; };

  // shown: the chips on screen (optimistic while a save runs); stored: the last
  // list the store confirmed. Each save gets a token; only the latest one (or the
  // last to settle, when the later ones already settled) decides what is shown.
  function createTagModel(initial) {
    var stored = list(initial);
    var shown = stored.slice();
    var seq = 0;
    var pending = 0;
    var resetAt = 0; // seq of the last external set(): older saves must not show over it
    return {
      shown: function () { return shown.slice(); },
      stored: function () { return stored.slice(); },
      // An update from outside (the settings store, the library list). The same
      // list as on screen changes nothing (a save in flight keeps its token);
      // force (another clip in the drawer) always replaces it.
      set: function (next, opts) {
        var n = list(next);
        stored = n;
        if (!(opts && opts.force) && same(n, shown)) return false;
        shown = n.slice();
        resetAt = ++seq;
        return true;
      },
      begin: function (next) {
        shown = list(next);
        pending++;
        return ++seq;
      },
      // -> {render, latest}: render means `shown` changed and the chips must be redrawn.
      succeed: function (token, result) {
        pending = Math.max(0, pending - 1);
        if (token <= resetAt) return { render: false, latest: false };
        stored = list(result);
        var latest = token === seq;
        if (latest || pending === 0) { shown = stored.slice(); return { render: true, latest: latest }; }
        return { render: false, latest: false };
      },
      fail: function (token) {
        pending = Math.max(0, pending - 1);
        if (token !== seq || token <= resetAt) return { render: false, latest: false };
        shown = stored.slice();
        return { render: true, latest: true };
      },
    };
  }

  if (isNode) { module.exports = { createTagModel: createTagModel }; return; }

  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;

  function createTagEditor(opts) {
    var o = opts || {};
    var id = o.id || 'tags-' + Date.now();
    var model = createTagModel([]);
    var disposed = false;

    var chips = h('span', { class: 'tags-chips' });
    var input = h('input', {
      id: id,
      class: 'tags-input',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: o.placeholder || 'Add tag…',
      maxlength: '200',
      'aria-describedby': id + '-err',
    });
    var box = h('div', { class: 'tags-box' }, chips, input);
    var err = h('span', { id: id + '-err', class: 'field-error', 'aria-live': 'polite' });
    var el = h('div', { class: 'tags-editor' },
      o.label ? h('label', { for: id, class: o.labelHidden ? 'visually-hidden' : 'field-label', text: o.label }) : null, box, err);
    box.addEventListener('click', function (e) { if (e.target === box) input.focus(); });

    function setError(text) {
      err.textContent = text || '';
      input.setAttribute('aria-invalid', text ? 'true' : 'false');
      box.classList.toggle('is-invalid', !!text);
    }

    function render() {
      Shell.clear(chips);
      model.shown().forEach(function (t, i) {
        var x = h('button', { class: 'tag-chip-x', type: 'button', 'aria-label': 'Remove tag ' + t, title: 'Remove' }, Shell.icon('x', 11, 2.4));
        x.addEventListener('click', function () { remove(i, true); });
        var chip = h('span', { class: 'tag-chip' }, h('span', { class: 'tag-chip-text', text: t }), x);
        if (typeof o.rename === 'function') {
          chip.title = 'Double-click to rename';
          chip.addEventListener('dblclick', function () { startRename(chip, t); });
          x.addEventListener('keydown', function (e) { if (e.key === 'F2') { e.preventDefault(); startRename(chip, t); } });
        }
        chips.appendChild(chip);
      });
    }

    function describe(e, next) {
      if (typeof o.describeError === 'function') {
        var d = o.describeError(e, next);
        if (d) return d;
      }
      var text = Shell.errorText(e);
      return /invalid (tags|setting)/i.test(text) ? (F.tagsProblem(next) || 'Those tags can’t be saved.') : text;
    }

    // Saves `next`. typed: the text that was in the field (already cleared), put
    // back when this save is refused and the field is still empty.
    function commit(next, typed) {
      var token = model.begin(next);
      render();
      return Promise.resolve().then(function () { return o.save(next.slice()); }).then(function (stored) {
        if (disposed) return;
        var r = model.succeed(token, Array.isArray(stored) ? stored : next);
        if (r.render) render();
        if (r.latest) setError('');
      }, function (e) {
        if (disposed) return;
        var r = model.fail(token);
        if (!r.latest) return;
        render();
        setError(describe(e, next));
        if (typed && !input.value) input.value = typed;
      });
    }

    // In-place rename of one chip: the chip becomes a small field.
    function startRename(chip, from) {
      var field = h('input', { class: 'tags-input tag-rename', type: 'text', value: from, maxlength: '200',
        autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Rename tag ' + from });
      var done = false;
      function finish(commit) {
        if (done) return;
        done = true;
        var to = field.value.trim();
        if (!commit || !to || to === from) { render(); input.focus(); return; }
        field.disabled = true;
        Promise.resolve().then(function () { return o.rename(from, to); }).then(function (stored) {
          if (disposed) return;
          model.set(Array.isArray(stored) ? stored : model.shown(), { force: true });
          render();
          setError('');
          input.focus();
        }, function (e) {
          if (disposed) return;
          render();
          setError(describe(e, [to]));
          input.focus();
        });
      }
      field.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      });
      field.addEventListener('blur', function () { finish(false); });
      chips.replaceChild(field, chip);
      field.focus();
      field.select();
    }

    function add() {
      var typed = input.value;
      var more = F.parseTagInput(typed);
      input.value = '';
      if (!more.length) return;
      var shown = model.shown();
      var next = F.mergeTags(shown, more);
      if (next.length === shown.length) { setError(''); return; }
      commit(next, typed);
    }

    function remove(i, refocus) {
      var shown = model.shown();
      commit(shown.slice(0, i).concat(shown.slice(i + 1)), null);
      if (refocus) input.focus();
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); add(); return; }
      if (e.key === 'Backspace' && !input.value && model.shown().length && !e.repeat) {
        e.preventDefault();
        remove(model.shown().length - 1, false);
      }
    });
    input.addEventListener('input', function () { if (err.textContent && !input.value) setError(''); });

    return {
      el: el,
      // From outside (stored settings, the library). The same list changes nothing;
      // opts.force (another clip) also clears the field and the error.
      set: function (next, setOpts) {
        var force = !!(setOpts && setOpts.force);
        if (model.set(next, setOpts)) render();
        if (force) { input.value = ''; setError(''); }
      },
      focus: function () { input.focus(); },
      setDisabled: function (v) { input.disabled = !!v; box.classList.toggle('is-disabled', !!v); },
      dispose: function () { disposed = true; },
    };
  }

  CG.createTagEditor = createTagEditor;
})();
