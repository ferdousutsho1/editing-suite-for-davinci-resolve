'use strict';

// A chip editor for tags, shared by the Library drawer and the settings sheet
// (default tags). Enter adds what was typed (commas split it into several
// tags), a chip's × or Backspace in the empty field removes one; every change
// is saved at once through opts.save(tags) -> Promise<tags>. A refused save
// keeps the previous chips and shows the reason under the editor.
//
// CG.createTagEditor({id, label, placeholder, save, describeError(err, tags)?})
//   -> {el, set(tags), focus(), setDisabled(bool), dispose()}
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;

  function createTagEditor(opts) {
    var o = opts || {};
    var id = o.id || 'tags-' + Date.now();
    var tags = [];
    var seq = 0;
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
      o.label ? h('label', { for: id, class: 'field-label', text: o.label }) : null, box, err);
    box.addEventListener('click', function (e) { if (e.target === box) input.focus(); });

    function setError(text) {
      err.textContent = text || '';
      input.setAttribute('aria-invalid', text ? 'true' : 'false');
      box.classList.toggle('is-invalid', !!text);
    }

    function render() {
      Shell.clear(chips);
      tags.forEach(function (t, i) {
        var x = h('button', { class: 'tag-chip-x', type: 'button', 'aria-label': 'Remove tag ' + t, title: 'Remove' }, Shell.icon('x', 11, 2.4));
        x.addEventListener('click', function () { remove(i, true); });
        chips.appendChild(h('span', { class: 'tag-chip' }, h('span', { class: 'tag-chip-text', text: t }), x));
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

    // Saves `next`; on success the chips show what was stored.
    function commit(next, clearInput) {
      var mine = ++seq;
      var before = tags;
      tags = next;
      render();
      return Promise.resolve().then(function () { return o.save(next.slice()); }).then(function (stored) {
        if (disposed || mine !== seq) return;
        tags = Array.isArray(stored) ? stored.slice() : next;
        render();
        setError('');
        if (clearInput) input.value = '';
      }, function (e) {
        if (disposed || mine !== seq) return;
        tags = before;
        render();
        setError(describe(e, next));
      });
    }

    function add() {
      var more = F.parseTagInput(input.value);
      if (!more.length) { input.value = ''; return; }
      var next = F.mergeTags(tags, more);
      if (next.length === tags.length) { input.value = ''; setError(''); return; }
      commit(next, true);
    }

    function remove(i, refocus) {
      var next = tags.slice(0, i).concat(tags.slice(i + 1));
      commit(next, false);
      if (refocus) input.focus();
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); add(); return; }
      if (e.key === 'Backspace' && !input.value && tags.length && !e.repeat) { e.preventDefault(); remove(tags.length - 1, false); }
    });
    input.addEventListener('input', function () { if (err.textContent && !input.value) setError(''); });

    return {
      el: el,
      set: function (next) {
        seq++;
        tags = Array.isArray(next) ? next.slice() : [];
        render();
        setError('');
      },
      focus: function () { input.focus(); },
      setDisabled: function (v) { input.disabled = !!v; box.classList.toggle('is-disabled', !!v); },
      dispose: function () { disposed = true; },
    };
  }

  CG.createTagEditor = createTagEditor;
})();
