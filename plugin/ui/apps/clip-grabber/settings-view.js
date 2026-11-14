'use strict';

// Clip Grabber settings sheet content. mountSettings(el, suite, store) -> cleanup
(function () {
  var Shell = globalThis.Shell;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var QUALITIES = [['best', 'Best available'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p']];
  var BIN_ILLEGAL = /[\\/:*?"<>|]/;

  // Same rules as the main process's binName validator.
  function binNameError(v) {
    if (!v.trim()) return 'Enter a bin name.';
    if (v.length > 60) return 'Keep it to 60 characters or fewer.';
    if (BIN_ILLEGAL.test(v)) return 'A bin name can’t contain \\ / : * ? " < > |';
    return null;
  }

  function versionFrom(text) {
    var m = /(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)/.exec(String(text || ''));
    return m ? m[1] : null;
  }

  var lastVersion = null; // remembered from the last update output this session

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
    var rootText = h('span', { class: 'dest-path' });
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

    function toggle(id, title, desc, key) {
      var box = h('input', { id: id, type: 'checkbox', class: 'check' });
      box.addEventListener('change', function () {
        var patch = {};
        patch[key] = box.checked;
        store.updateSettings(patch).catch(function (err) {
          box.checked = !box.checked;
          fail('the setting')(err);
        });
      });
      var row = h('label', { class: 'toggle-row', for: id },
        h('span', { class: 'toggle-text' }, h('span', { class: 'toggle-title', text: title }), h('span', { class: 'toggle-desc', text: desc })),
        box);
      return { row: row, box: box };
    }
    var audio = toggle('set-audio', 'Bring audio to the timeline', 'Off: only the picture is placed — usual for B-roll', 'bringAudio');
    var clip = toggle('set-clip', 'Watch the clipboard', 'Offer a link you copied when the window gets focus', 'watchClipboard');

    // yt-dlp
    var ytTitle = h('span', { class: 'toggle-title', text: 'yt-dlp' });
    var ytDesc = h('span', { class: 'toggle-desc', text: 'YouTube changes often — update if downloads start failing.' });
    var ytBtn = h('button', { class: 'btn btn--md', type: 'button', text: 'Update yt-dlp' });
    var ytOut = h('pre', { class: 'tool-output', hidden: true, tabindex: '0', 'aria-label': 'yt-dlp update output' });
    function setYtTitle(path) {
      ytTitle.textContent = path ? 'yt-dlp' + (lastVersion ? ' ' + lastVersion : '') : 'yt-dlp — not installed';
      ytTitle.title = path || '';
      ytBtn.disabled = !path;
    }
    ytBtn.addEventListener('click', function () {
      ytBtn.disabled = true;
      ytBtn.textContent = 'Updating…';
      ytOut.hidden = false;
      ytOut.textContent = 'Running yt-dlp -U…';
      suite.tools.updateYtDlp().then(function (out) {
        if (disposed) return;
        ytOut.textContent = String(out || '').trim() || 'Done.';
        lastVersion = versionFrom(out) || lastVersion;
        setYtTitle(true);
      }, function (err) {
        if (disposed) return;
        ytOut.textContent = 'Update failed: ' + Shell.errorText(err);
      }).then(function () {
        if (disposed) return;
        ytBtn.disabled = false;
        ytBtn.textContent = 'Update yt-dlp';
      });
    });
    suite.tools.status().then(function (t) { if (!disposed) setYtTitle(t && t.ytdlp); }, function () {});

    el.appendChild(h('div', { class: 'stack' }, h('label', { for: 'set-quality', class: 'field-label', text: 'Default quality' }), quality));
    el.appendChild(h('div', { class: 'stack' },
      h('span', { id: 'set-root-l', class: 'field-label', text: 'Downloads folder (when a project has no media location)' }),
      h('div', { class: 'dest-box dest-box--lg', role: 'group', 'aria-labelledby': 'set-root-l' }, rootText, rootChange),
      h('span', { class: 'hint', text: 'A subfolder per project is added automatically.' })));
    el.appendChild(h('div', { class: 'stack' }, h('label', { for: 'set-bin', class: 'field-label', text: 'Media Pool bin' }), bin, binErr));
    el.appendChild(h('div', { class: 'toggles' }, audio.row, clip.row));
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
      audio.box.checked = !!s.bringAudio;
      clip.box.checked = !!s.watchClipboard;
    }

    var unsub = store.subscribe(function (state, patch) { if ('settings' in patch) fill(state.settings); });
    if (store.state.settings) fill(store.state.settings);
    else store.refreshSettings().catch(function (err) { console.error(err); });

    return function () {
      // Save a pending valid bin name edit when the sheet closes.
      if (document.activeElement === bin) saveBin();
      disposed = true;
      unsub();
    };
  }

  CG.mountSettings = mountSettings;
})();
