'use strict';

// Clip Grabber settings sheet content (also opened from the Library app).
// mountSettings(el, suite, store) -> cleanup. Every control saves on change.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var SENSITIVITIES = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];
  var QUALITIES = [['best', 'Best available'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p']];
  var BIN_ILLEGAL = /[\\/:*?"<>|]/;

  // Same rules as the main process's binName validator.
  function binNameError(v) {
    if (!v.trim()) return 'Enter a bin name.';
    if (v.length > 60) return 'Keep it to 60 characters or fewer.';
    if (BIN_ILLEGAL.test(v)) return 'A bin name can’t contain \\ / : * ? " < > |';
    return null;
  }

  function mountSettings(el, suite, store) {
    var disposed = false;
    function fail(what) {
      return function (err) { Shell.toast("Couldn't save " + what + ': ' + Shell.errorText(err), { kind: 'error' }); };
    }

    // Default quality
    var quality = h('select', { id: 'set-quality', class: 'field' },
      QUALITIES.map(function (q) { return h('option', { value: String(q[0]), text: q[1] }); }));
    quality.addEventListener('change', function () {
      var v = quality.value === 'best' ? 'best' : Number(quality.value);
      store.updateSettings({ quality: v }).catch(fail('the quality'));
    });

    // Global downloads folder
    var rootText = h('span', { class: 'set-folder-path' });
    var rootChange = h('button', { class: 'btn btn--sm', type: 'button', text: 'Change' });
    rootChange.addEventListener('click', function () {
      suite.settings.pickFolder().then(function (folder) {
        if (folder) return store.updateSettings({ globalRoot: folder });
        return null;
      }).catch(fail('the folder'));
    });

    // Bin name: saved on blur or Enter, validated inline.
    var bin = h('input', { id: 'set-bin', class: 'field', type: 'text', autocomplete: 'off', spellcheck: 'false',
      maxlength: '60', 'aria-describedby': 'set-bin-err' });
    var binErr = h('span', { id: 'set-bin-err', class: 'field-error', 'aria-live': 'polite' });
    function saveBin() {
      var v = bin.value;
      var s = store.state.settings;
      var problem = binNameError(v);
      bin.setAttribute('aria-invalid', problem ? 'true' : 'false');
      binErr.textContent = problem || '';
      if (problem || (s && s.binName === v)) return;
      store.updateSettings({ binName: v }).catch(function (err) {
        bin.setAttribute('aria-invalid', 'true');
        binErr.textContent = Shell.errorText(err);
      });
    }
    bin.addEventListener('blur', saveBin);
    bin.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); saveBin(); } });
    bin.addEventListener('input', function () {
      if (bin.getAttribute('aria-invalid') === 'true' && !binNameError(bin.value)) {
        bin.setAttribute('aria-invalid', 'false');
        binErr.textContent = '';
      }
    });

    // A save that fails puts the controls back from the stored settings.
    function save(patch, what) {
      return store.updateSettings(patch).catch(function (err) {
        fail(what)(err);
        fill(store.state.settings);
      });
    }

    // A labelled checkbox row, with an optional control (a colour select) before the box.
    function toggleRow(id, title, desc, extra) {
      var box = h('input', { id: id, type: 'checkbox', class: 'check' });
      var row = h('div', { class: 'toggle-row' },
        h('label', { class: 'toggle-text', for: id },
          h('span', { class: 'toggle-title', text: title }), desc ? h('span', { class: 'toggle-desc', text: desc }) : null),
        extra || null, box);
      return { row: row, box: box };
    }
    function select(id, label, options) {
      return h('select', { id: id, class: 'field set-mini', 'aria-label': label },
        options.map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
    }
    var pairs = function (list) { return list.map(function (c) { return [c, c]; }); };

    var clip = toggleRow('set-clip', 'Watch the clipboard', 'Offer a link you copied when the window gets focus');
    clip.box.addEventListener('change', function () { save({ watchClipboard: clip.box.checked }, 'the setting'); });

    // Default import and scaling: segmented controls, like the player's.
    function segmented(id, label, options, onPick) {
      var btns = options.map(function (o) {
        var b = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: o[1] });
        b._value = o[0];
        b.addEventListener('click', function () { onPick(o[0]); });
        return b;
      });
      var group = h('div', { class: 'seg', role: 'radiogroup', 'aria-labelledby': id }, btns);
      group.addEventListener('keydown', function (e) {
        var d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        var i = btns.findIndex(function (b) { return b.getAttribute('aria-checked') === 'true'; });
        var next = btns[(Math.max(0, i) + d + btns.length) % btns.length];
        next.focus();
        onPick(next._value);
      });
      return {
        el: h('div', { class: 'stack' }, h('span', { id: id, class: 'field-label', text: label }), group),
        set: function (v) {
          btns.forEach(function (b) {
            var on = b._value === v;
            b.setAttribute('aria-checked', on ? 'true' : 'false');
            b.tabIndex = on ? 0 : -1;
          });
        },
      };
    }
    var importSeg = segmented('set-import-l', 'Default import', [[false, 'Video'], [true, 'Video + Audio']], function (v) {
      var s = store.state.settings;
      if (s && !!s.importAudio === v) return;
      importSeg.set(v);
      save({ importAudio: v }, 'the import setting');
    });
    var scaleSeg = segmented('set-scale-l', 'Scaling (when the clip’s shape differs from the timeline)',
      [['fill', 'Fill'], ['fit', 'Fit'], ['off', 'Off']], function (v) {
        var s = store.state.settings;
        if (s && s.scaling === v) return;
        scaleSeg.set(v);
        save({ scaling: v }, 'the scaling');
      });

    // Toggle + colour (or sensitivity) rows: one setting object each.
    var clipColorSel = select('set-clipcolor-c', 'Clip colour', pairs(F.CLIP_COLORS));
    var clipColor = toggleRow('set-clipcolor', 'Clip colour', 'Colours the placed clip on the timeline', clipColorSel);
    var markerSel = select('set-marker-c', 'Credit marker colour', pairs(F.MARKER_COLORS));
    var marker = toggleRow('set-marker', 'Credit marker', 'A marker with the title, channel and link', markerSel);
    var sensSel = select('set-scenes-s', 'Scene detection sensitivity', SENSITIVITIES);
    var scenes = toggleRow('set-scenes', 'Scene detection', 'Shows the cuts in the player’s filmstrip', sensSel);
    function saveColor(key, row, sel, what) {
      var v = { enabled: row.box.checked, color: sel.value };
      sel.disabled = !v.enabled;
      var patch = {};
      patch[key] = v;
      save(patch, what);
    }
    [[clipColor, clipColorSel, 'clipColor', 'the clip colour'], [marker, markerSel, 'creditMarker', 'the credit marker']].forEach(function (x) {
      x[0].box.addEventListener('change', function () { saveColor(x[2], x[0], x[1], x[3]); });
      x[1].addEventListener('change', function () { saveColor(x[2], x[0], x[1], x[3]); });
    });
    function saveScenes() {
      sensSel.disabled = !scenes.box.checked;
      save({ sceneDetection: { enabled: scenes.box.checked, sensitivity: sensSel.value } }, 'scene detection');
    }
    scenes.box.addEventListener('change', saveScenes);
    sensSel.addEventListener('change', saveScenes);

    // Default tags: added to every new download.
    var defaultTags = CG.createTagEditor({
      id: 'set-tags',
      label: 'Default tags (added to every download)',
      placeholder: 'Add tag…',
      save: function (tags) {
        return store.updateSettings({ defaultTags: tags }).then(function (s) { return s && s.defaultTags; });
      },
    });

    // yt-dlp
    var ytTitle = h('span', { class: 'toggle-title', text: 'yt-dlp' });
    var ytDesc = h('span', { class: 'toggle-desc', text: 'YouTube changes often — update if downloads start failing.' });
    var ytBtn = h('button', { class: 'btn btn--md', type: 'button', text: 'Update yt-dlp' });
    var ytOut = h('pre', { class: 'tool-output', hidden: true, tabindex: '0', 'aria-label': 'yt-dlp update output' });
    // tools:status gives the path and `yt-dlp --version` (R20).
    function setYtTitle(t) {
      var path = t && t.ytdlp;
      ytTitle.textContent = path ? 'yt-dlp' + (t.ytdlpVersion ? ' ' + t.ytdlpVersion : '') : 'yt-dlp — not installed';
      ytTitle.title = path || '';
      ytBtn.disabled = !path;
    }
    function loadStatus() {
      return suite.tools.status().then(function (t) { if (!disposed) setYtTitle(t); }, function () {});
    }
    ytBtn.addEventListener('click', function () {
      ytBtn.disabled = true;
      ytBtn.textContent = 'Updating…';
      ytOut.hidden = false;
      ytOut.textContent = 'Running yt-dlp -U…';
      suite.tools.updateYtDlp().then(function (out) {
        if (disposed) return;
        ytOut.textContent = String(out || '').trim() || 'Done.';
      }, function (err) {
        if (disposed) return;
        ytOut.textContent = 'Update failed: ' + Shell.errorText(err);
      }).then(function () {
        if (disposed) return;
        ytBtn.disabled = false;
        ytBtn.textContent = 'Update yt-dlp';
        ytBtn.focus();
        return loadStatus();
      });
    });
    loadStatus();

    el.appendChild(h('div', { class: 'stack' }, h('label', { for: 'set-quality', class: 'field-label', text: 'Default quality' }), quality));
    el.appendChild(h('div', { class: 'stack' },
      h('span', { id: 'set-root-l', class: 'field-label', text: 'Downloads folder (used when Resolve reports no media location)' }),
      h('div', { class: 'set-folder', role: 'group', 'aria-labelledby': 'set-root-l' }, rootText, rootChange),
      h('span', { class: 'hint', text: 'A subfolder per project is added automatically. Normally files go to the project’s media location, in a folder named after the project.' })));
    el.appendChild(h('div', { class: 'stack' }, h('label', { for: 'set-bin', class: 'field-label', text: 'Media Pool bin' }), bin, binErr));
    el.appendChild(importSeg.el);
    el.appendChild(scaleSeg.el);
    el.appendChild(h('div', { class: 'toggles' }, clipColor.row, marker.row, scenes.row, clip.row));
    el.appendChild(defaultTags.el);
    el.appendChild(h('div', { class: 'grow' }));
    el.appendChild(h('div', { class: 'tool-box' },
      h('div', { class: 'tool-head' }, h('span', { class: 'toggle-text' }, ytTitle, ytDesc), ytBtn),
      ytOut));

    function fill(s) {
      if (!s) return;
      var q = String(s.quality);
      if (QUALITIES.some(function (x) { return String(x[0]) === q; })) quality.value = q;
      rootText.textContent = s.globalRoot || '';
      rootText.title = s.globalRoot || '';
      if (document.activeElement !== bin) bin.value = s.binName || '';
      clip.box.checked = !!s.watchClipboard;
      importSeg.set(!!s.importAudio);
      scaleSeg.set(s.scaling || 'fill');
      var cc = s.clipColor || { enabled: true, color: 'Orange' };
      clipColor.box.checked = !!cc.enabled;
      clipColorSel.value = cc.color;
      clipColorSel.disabled = !cc.enabled;
      var cm = s.creditMarker || { enabled: true, color: 'Blue' };
      marker.box.checked = !!cm.enabled;
      markerSel.value = cm.color;
      markerSel.disabled = !cm.enabled;
      var sd = s.sceneDetection || { enabled: true, sensitivity: 'medium' };
      scenes.box.checked = !!sd.enabled;
      sensSel.value = sd.sensitivity;
      sensSel.disabled = !sd.enabled;
      defaultTags.set(s.defaultTags || []);
    }

    var unsub = store.subscribe(function (state, patch) { if ('settings' in patch) fill(state.settings); });
    if (store.state.settings) fill(store.state.settings);
    else store.refreshSettings().catch(function (err) { console.error(err); });

    return function () {
      // Save a pending valid bin name edit when the sheet closes.
      if (document.activeElement === bin) saveBin();
      disposed = true;
      defaultTags.dispose();
      unsub();
    };
  }

  CG.mountSettings = mountSettings;
})();
