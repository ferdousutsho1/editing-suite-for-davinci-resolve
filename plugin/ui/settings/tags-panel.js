'use strict';

// Settings › Tags & folders (approved Settings-Tags mockup): the shared tag list (add,
// remove, double-click to rename everywhere through settings:renameTag), each category's
// default tags and clip colour, the Save-to default and the global library folder, the
// image length, the audio fades and Hide non-commercial results.
// SuiteSettings.panels.tags(el, suite, ctx) -> cleanup; ctx from settings-sheet.js.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var S = globalThis.SuiteSettingsLogic;
  var CG = globalThis.ClipGrabber;
  var SS = (globalThis.SuiteSettings = globalThis.SuiteSettings || { panels: {} });
  var h = Shell.h;
  var MAX_FADE_SEC = 30;
  var MIN_IMAGE_SEC = 0.1;
  var MAX_IMAGE_SEC = 3600;

  function section(title, children) {
    return h('section', { class: 'set-section' }, h('h2', { class: 'set-section-title', text: title }), children);
  }

  // A small seconds field, saved on change (blur or Enter); a bad value is flagged and
  // the stored one comes back when the field is left.
  function secondsField(id, label, min, max, onSave) {
    var input = h('input', { id: id, class: 'field set-sec', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': label });
    var value = null;
    function commit() {
      var n = S.parseSeconds(input.value, min, max);
      if (n === null) {
        input.setAttribute('aria-invalid', 'true');
        input.title = 'Between ' + min + ' and ' + max + ' seconds';
        return;
      }
      input.setAttribute('aria-invalid', 'false');
      input.title = '';
      if (n !== value) onSave(n);
    }
    input.addEventListener('change', commit);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
    input.addEventListener('blur', function () {
      if (input.getAttribute('aria-invalid') === 'true') { input.setAttribute('aria-invalid', 'false'); set(value); }
    });
    function set(v) {
      value = v;
      if (document.activeElement !== input) input.value = v == null ? '' : String(v);
    }
    return { el: h('span', { class: 'set-sec-wrap' }, input, h('span', { 'aria-hidden': 'true', text: 's' })), set: set };
  }

  SS.panels.tags = function (el, suite, ctx) {
    var store = ctx.store;
    var editors = [];
    function fill(s) { render(s); }

    // ---- Tags ------------------------------------------------------------------------
    var tags = CG.createTagEditor({
      id: 'set-shared-tags', label: 'Tags', labelHidden: true, placeholder: 'Add tag…',
      save: function (next) {
        return ctx.update({ tags: next }, 'the tags').then(function (s) { return s.tags; });
      },
      rename: function (from, to) {
        return suite.settings.renameTag(from, to).then(function (s) {
          store.set({ settings: s });
          Shell.emit('library:changed', { reason: 'tags' });
          return s.tags;
        });
      },
      describeError: function (err, next) {
        return /invalid (tags|setting)/i.test(Shell.errorText(err)) ? (S.sharedTagsProblem(next) || 'That tag can’t be saved.') : null;
      },
    });
    editors.push(tags);

    // ---- Per category: default tags and clip colour -------------------------------------
    var rows = S.CATEGORIES.map(function (c) {
      var id = c[0];
      var editor = CG.createTagEditor({
        id: 'set-cat-tags-' + id, label: c[1] + ' default tags', labelHidden: true, placeholder: 'Add…',
        save: function (next) {
          return ctx.update(function (s) { return { categoryTags: S.withCategory(s.categoryTags, id, next) }; }, 'the default tags')
            .then(function (s) { return s.categoryTags[id]; });
        },
      });
      editors.push(editor);
      var swatch = h('span', { class: 'swatch', 'aria-hidden': 'true' });
      var color = h('select', { class: 'field set-color', 'aria-label': c[1] + ' clip colour' },
        F.CLIP_COLORS.map(function (n) { return h('option', { value: n, text: n }); }));
      color.addEventListener('change', function () {
        var v = color.value;
        swatch.className = 'swatch swatch--' + v.toLowerCase();
        // B-roll's colour is the clipColor setting; the others are categoryColors.
        ctx.save(function (s) {
          return id === 'broll' ? { clipColor: { enabled: !!(s.clipColor || {}).enabled, color: v } }
            : { categoryColors: S.withCategory(s.categoryColors, id, v) };
        }, 'the clip colour', fill);
      });
      return { id: id, editor: editor, color: color, swatch: swatch,
        els: [h('span', { class: 'set-cat-name', text: c[1] }), editor.el, h('span', { class: 'set-cat-color' }, swatch, color)] };
    });
    var colorOffNote = h('p', { class: 'hint', hidden: true, text: 'Clip colours are off (Settings › General).' });

    // ---- Folders ---------------------------------------------------------------------
    var saveTo = h('select', { id: 'set-save-to', class: 'field set-save-to' },
      h('option', { value: 'project', text: 'This project' }), h('option', { value: 'global', text: 'Global library' }));
    saveTo.addEventListener('change', function () { ctx.save({ saveTo: saveTo.value }, 'where files go', fill); });
    var sharedText = h('span', { class: 'set-folder-path' });
    var sharedChange = h('button', { class: 'btn btn--sm', type: 'button', text: 'Change' });
    sharedChange.addEventListener('click', function () {
      suite.settings.pickFolder().then(function (folder) {
        if (folder) ctx.save({ sharedRoot: folder }, 'the global library folder', fill);
      }, ctx.fail('the folder'));
    });

    // ---- Images, audio fades, licences -----------------------------------------------
    var image = secondsField('set-image-sec', 'Image length in seconds', MIN_IMAGE_SEC, MAX_IMAGE_SEC, function (n) {
      ctx.save({ imageDurationSec: n }, 'the image length', fill);
    });
    function fade(kind, edge, label) {
      return secondsField('set-fade-' + kind + '-' + edge, label, 0, MAX_FADE_SEC, function (n) {
        ctx.save(function (s) {
          var f = JSON.parse(JSON.stringify(s.audioFades || { music: { in: 0, out: 1 }, sfx: { in: 0, out: 0 } }));
          f[kind][edge] = n;
          return { audioFades: f };
        }, 'the fades', fill);
      });
    }
    var fades = { music: { in: fade('music', 'in', 'Music fade in, seconds'), out: fade('music', 'out', 'Music fade out, seconds') },
      sfx: { in: fade('sfx', 'in', 'SFX fade in, seconds'), out: fade('sfx', 'out', 'SFX fade out, seconds') } };
    var hideNc = SS.toggleRow('set-hide-nc', 'Hide non-commercial results', 'GIPHY, Tenor, CC BY-NC, no-derivatives and unclear licences');
    hideNc.row.classList.add('set-card');
    hideNc.box.addEventListener('change', function () { ctx.save({ hideNonCommercial: hideNc.box.checked }, 'the setting', fill); });

    el.appendChild(section('Tags', [tags.el,
      h('span', { class: 'hint', text: 'Double-click a tag to rename it everywhere. Tags are also written to each clip’s Keywords in Resolve.' })]));
    el.appendChild(section('Per category', [
      h('div', { class: 'set-cat-grid' },
        h('span', { class: 'set-cat-head', text: 'Category' }), h('span', { class: 'set-cat-head', text: 'Default tags' }),
        h('span', { class: 'set-cat-head', text: 'Clip colour' }),
        rows.map(function (r) { return r.els; })),
      colorOffNote]));
    el.appendChild(section('Folders', [
      h('div', { class: 'set-line' }, h('label', { for: 'set-save-to', class: 'set-line-label', text: 'Save new files to' }), saveTo),
      h('div', { class: 'set-folder', role: 'group', 'aria-label': 'Global library folder' },
        h('span', { class: 'set-folder-label', text: 'Global library' }), sharedText, sharedChange)]));
    el.appendChild(h('div', { class: 'set-pair' },
      h('div', { class: 'set-card' }, h('span', { class: 'toggle-title', text: 'Images' }),
        h('span', { class: 'toggle-desc', text: 'Default length without In/Out' }), image.el),
      h('div', { class: 'set-card' }, h('span', { class: 'toggle-title', text: 'Audio fades' }),
        h('span', { class: 'toggle-desc', text: 'In / out, when placed' }),
        h('span', { class: 'set-fades' },
          h('span', { class: 'set-fade-name', text: 'Music' }), fades.music.in.el, h('span', { class: 'set-dot', 'aria-hidden': 'true', text: '/' }), fades.music.out.el,
          h('span', { class: 'set-fade-name', text: 'SFX' }), fades.sfx.in.el, h('span', { class: 'set-dot', 'aria-hidden': 'true', text: '/' }), fades.sfx.out.el))));
    el.appendChild(hideNc.row);

    function render(s) {
      if (!s) return;
      tags.set(s.tags || []);
      var on = !!(s.clipColor || { enabled: true }).enabled;
      rows.forEach(function (r) {
        r.editor.set((s.categoryTags || {})[r.id] || []);
        var c = r.id === 'broll' ? (s.clipColor || {}).color : (s.categoryColors || {})[r.id];
        if (c) r.color.value = c;
        r.swatch.className = 'swatch swatch--' + String(r.color.value).toLowerCase();
        r.color.disabled = !on;
      });
      colorOffNote.hidden = on;
      saveTo.value = s.saveTo === 'global' ? 'global' : 'project';
      sharedText.textContent = s.sharedRoot || '';
      sharedText.title = s.sharedRoot || '';
      image.set(s.imageDurationSec);
      var f = s.audioFades || {};
      ['music', 'sfx'].forEach(function (k) {
        fades[k].in.set(f[k] ? f[k].in : null);
        fades[k].out.set(f[k] ? f[k].out : null);
      });
      hideNc.box.checked = !!s.hideNonCommercial;
    }

    var unsub = store.subscribe(function (state, patch) { if ('settings' in patch) render(state.settings); });
    render(store.state.settings);
    return function () {
      unsub();
      editors.forEach(function (e) { e.dispose(); });
    };
  };
})();
