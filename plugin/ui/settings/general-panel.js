'use strict';

// Settings › General: Clip Grabber's download and placing defaults, the clip colour and
// credit marker switches, scene detection, the clipboard, yt-dlp and updates. Every control saves
// on change. (The clip colour of each category is under Tags & folders.)
// SuiteSettings.panels.general(el, suite, ctx) -> cleanup; ctx from settings-sheet.js.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var SS = (globalThis.SuiteSettings = globalThis.SuiteSettings || { panels: {} });
  var h = Shell.h;
  var SENSITIVITIES = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];
  var QUALITIES = [['best', 'Best available'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p']];

  // A labelled checkbox row, with an optional control (a colour select) before the box.
  function toggleRow(id, title, desc, extra) {
    var box = h('input', { id: id, type: 'checkbox', class: 'check' });
    var row = h('div', { class: 'toggle-row' },
      h('label', { class: 'toggle-text', for: id },
        h('span', { class: 'toggle-title', text: title }), desc ? h('span', { class: 'toggle-desc', text: desc }) : null),
      extra || null, box);
    return { row: row, box: box };
  }
  SS.toggleRow = toggleRow;

  function select(id, label, options) {
    return h('select', { id: id, class: 'field set-mini', 'aria-label': label },
      options.map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
  }
  var pairs = function (list) { return list.map(function (c) { return [c, c]; }); };

  // Segmented control (a radio group), like the player's.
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

  SS.panels.general = function (el, suite, ctx) {
    var store = ctx.store;
    var disposed = false;
    function save(patch, what) { return ctx.save(patch, what, fill); }

    var quality = h('select', { id: 'set-quality', class: 'field' },
      QUALITIES.map(function (q) { return h('option', { value: String(q[0]), text: q[1] }); }));
    quality.addEventListener('change', function () {
      save({ quality: quality.value === 'best' ? 'best' : Number(quality.value) }, 'the quality');
    });

    // The folder for projects Resolve reports no media location for.
    var rootText = h('span', { class: 'set-folder-path' });
    var rootChange = h('button', { class: 'btn btn--sm', type: 'button', text: 'Change' });
    rootChange.addEventListener('click', function () {
      suite.settings.pickFolder().then(function (folder) {
        if (folder) save({ globalRoot: folder }, 'the folder');
      }, ctx.fail('the folder'));
    });

    var clip = toggleRow('set-clip', 'Watch the clipboard', 'Offer a link you copied when the window gets focus');
    clip.box.addEventListener('change', function () { save({ watchClipboard: clip.box.checked }, 'the setting'); });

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

    // The clip colour switch covers every category; the colours are per category.
    var clipColor = toggleRow('set-clipcolor', 'Clip colour', 'Colours placed clips by category (set under Tags & folders)');
    clipColor.box.addEventListener('change', function () {
      var cc = (store.state.settings && store.state.settings.clipColor) || { color: 'Orange' };
      save({ clipColor: { enabled: clipColor.box.checked, color: cc.color } }, 'the clip colour');
    });
    var markerSel = select('set-marker-c', 'Credit marker colour', pairs(F.MARKER_COLORS));
    var marker = toggleRow('set-marker', 'Credit marker', 'For clips that need no credit. Credit-required and non-commercial items always get one.', markerSel);
    function saveMarker() {
      markerSel.disabled = !marker.box.checked;
      save({ creditMarker: { enabled: marker.box.checked, color: markerSel.value } }, 'the credit marker');
    }
    marker.box.addEventListener('change', saveMarker);
    markerSel.addEventListener('change', saveMarker);
    var sensSel = select('set-scenes-s', 'Scene detection sensitivity', SENSITIVITIES);
    var scenes = toggleRow('set-scenes', 'Scene detection', 'Shows the cuts in the player’s filmstrip', sensSel);
    function saveScenes() {
      sensSel.disabled = !scenes.box.checked;
      save({ sceneDetection: { enabled: scenes.box.checked, sensitivity: sensSel.value } }, 'scene detection');
    }
    scenes.box.addEventListener('change', saveScenes);
    sensSel.addEventListener('change', saveScenes);

    // yt-dlp: tools:status gives the path and `yt-dlp --version`.
    var ytTitle = h('span', { class: 'toggle-title', text: 'yt-dlp' });
    var ytDesc = h('span', { class: 'toggle-desc', text: 'YouTube changes often — update if downloads start failing.' });
    var ytBtn = h('button', { class: 'btn btn--md', type: 'button', text: 'Update yt-dlp' });
    var ytOut = h('pre', { class: 'tool-output', hidden: true, tabindex: '0', 'aria-label': 'yt-dlp update output' });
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
      ytOut.textContent = 'Checking for a new version…';
      suite.tools.updateYtDlp().then(function (out) {
        if (!disposed) ytOut.textContent = String(out || '').trim() || 'Done.';
      }, function (err) {
        if (!disposed) ytOut.textContent = 'Update failed: ' + Shell.errorText(err);
      }).then(function () {
        if (disposed) return;
        ytBtn.disabled = false;
        ytBtn.textContent = 'Update yt-dlp';
        ytBtn.focus();
        return loadStatus();
      });
    });
    loadStatus();

    // Updates: the installed version, a manual check (updates/update-bar.js shows what it
    // finds) and the startup check switch. A developer install never checks.
    var updTitle = h('span', { class: 'toggle-title', text: 'Version' });
    var updStatus = h('span', { class: 'toggle-desc update-status', role: 'status' });
    var updBtn = h('button', { class: 'btn btn--md', type: 'button', text: 'Check for updates', disabled: true });
    var updStartup = toggleRow('set-update-startup', 'Check for updates on startup');
    updStartup.box.addEventListener('change', function () { save({ updateCheckOnStartup: updStartup.box.checked }, 'the setting'); });
    var isDev = true;
    var available = null; // the last 'available' result from Check for updates
    // Update now: runs in the update bar (progress and the result show there), so the sheet closes.
    var updNow = h('button', { class: 'btn btn--md btn--primary', type: 'button', text: 'Update now', hidden: true });
    updNow.addEventListener('click', function () {
      var r = available;
      if (!r) return;
      Shell.closeSettings();
      globalThis.Updates.install(r);
    });
    function setUpdStatus(text, error) {
      updStatus.textContent = text;
      updStatus.classList.toggle('is-error', !!error);
    }
    suite.updates.info().then(function (info) {
      if (disposed || !info) return;
      isDev = !!info.dev;
      updTitle.textContent = isDev ? 'Developer install (updates are off)' : 'Version ' + info.version;
      updBtn.disabled = isDev;
    }, function () {});
    updBtn.addEventListener('click', function () {
      updBtn.disabled = true;
      updBtn.textContent = 'Checking…';
      setUpdStatus('');
      available = null;
      updNow.hidden = true;
      globalThis.Updates.checkNow().then(function (r) {
        if (r && r.status === 'available') globalThis.Updates.show(r);
        if (disposed || !r) return;
        if (r.status === 'available') {
          available = r;
          updNow.hidden = false;
        }
        if (r.status === 'up-to-date') setUpdStatus("You're up to date.");
        else if (r.status === 'available') setUpdStatus('Version ' + r.latest + ' is available.');
        else if (r.status === 'error') setUpdStatus(r.message || "Couldn't check for updates.", true);
      }, function (err) {
        if (!disposed) setUpdStatus(Shell.errorText(err), true);
      }).then(function () {
        if (disposed) return;
        updBtn.disabled = isDev;
        updBtn.textContent = 'Check for updates';
        if (!isDev) updBtn.focus();
      });
    });

    el.appendChild(h('div', { class: 'stack' }, h('label', { for: 'set-quality', class: 'field-label', text: 'Default quality' }), quality));
    el.appendChild(h('div', { class: 'stack' },
      h('span', { id: 'set-root-l', class: 'field-label', text: 'Downloads folder (used when Resolve reports no media location)' }),
      h('div', { class: 'set-folder', role: 'group', 'aria-labelledby': 'set-root-l' }, rootText, rootChange),
      h('span', { class: 'hint', text: 'A subfolder per project is added automatically. Normally files go to the project’s media location, in a folder named after the project.' })));
    el.appendChild(importSeg.el);
    el.appendChild(scaleSeg.el);
    el.appendChild(h('div', { class: 'toggles' }, clipColor.row, marker.row, scenes.row, clip.row));
    el.appendChild(h('div', { class: 'grow' }));
    el.appendChild(h('div', { class: 'tool-box' },
      h('div', { class: 'tool-head' }, h('span', { class: 'toggle-text' }, ytTitle, ytDesc), ytBtn),
      ytOut));
    el.appendChild(h('div', { class: 'tool-box' },
      h('div', { class: 'tool-head' }, h('span', { class: 'toggle-text' }, updTitle, updStatus),
        h('span', { class: 'set-update-actions' }, updNow, updBtn)),
      updStartup.row));

    function fill(s) {
      if (!s) return;
      var q = String(s.quality);
      if (QUALITIES.some(function (x) { return String(x[0]) === q; })) quality.value = q;
      rootText.textContent = s.globalRoot || '';
      rootText.title = s.globalRoot || '';
      clip.box.checked = !!s.watchClipboard;
      importSeg.set(!!s.importAudio);
      scaleSeg.set(s.scaling || 'fill');
      clipColor.box.checked = !!(s.clipColor || { enabled: true }).enabled;
      var cm = s.creditMarker || { enabled: true, color: 'Blue' };
      marker.box.checked = !!cm.enabled;
      markerSel.value = cm.color;
      markerSel.disabled = !cm.enabled;
      var sd = s.sceneDetection || { enabled: true, sensitivity: 'medium' };
      scenes.box.checked = !!sd.enabled;
      sensSel.value = sd.sensitivity;
      sensSel.disabled = !sd.enabled;
      updStartup.box.checked = s.updateCheckOnStartup !== false;
    }

    var unsub = store.subscribe(function (state, patch) { if ('settings' in patch) fill(state.settings); });
    fill(store.state.settings);
    return function () { disposed = true; unsub(); };
  };
})();
