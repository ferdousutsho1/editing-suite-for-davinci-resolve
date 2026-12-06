'use strict';

// Clip Grabber link field and video card: the URL field with its paste chip and
// link drops, the probe, and the card with the quality list (only the qualities
// the video really has), Save to, the Project/Global toggle (where this download goes;
// it starts at the saveTo setting) and the Download button. view.js places it and
// decides what happens around it (player, search results, auto-open).
//
// CG.createLinkView(suite, store, hooks) -> {fieldEl, el, probe, openLink, focus,
//   pasteLink, currentVideoId, checkClipboard, dispose}
//   hooks.onProbe({cleared}|{normalized})  before a probe (normalized: null for a bad link)
//   hooks.onDownloadStarted(jobId, videoId)
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var U = globalThis.ClipGrabberUrl;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var BAD_LINK = "That doesn't look like a video link.";
  var CLICK_HOLD_MS = 700; // swallow the second click of a double-click

  function createLinkView(suite, store, hooks) {
    var hk = hooks || {};
    var disposers = [];
    var disposed = false;
    var current = null; // last successful probe {meta, qualities, normalized}
    var hint = null; // {videoId, views, cc} from the search result that was opened
    var selected = null; // chosen height
    var probeSeq = 0;
    var destSeq = 0;
    var clipboard = null; // {url, startSec} offered by the paste chip
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var location = null; // 'project' | 'global': the card's toggle (null: the saveTo setting)

    // ---- URL field ------------------------------------------------------
    var urlInput = h('input', {
      id: 'cg-url',
      class: 'url-input',
      type: 'text',
      placeholder: 'Paste a YouTube link',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    var pasteChip = h('button', { class: 'paste-chip', type: 'button', hidden: true },
      Shell.icon('clipboard', 13, 2), h('span', { text: 'Paste link from clipboard' }));
    var urlRow = h('div', { class: 'url-field' },
      h('label', { for: 'cg-url', class: 'visually-hidden', text: 'Video link' }),
      Shell.icon('link', 16), urlInput, pasteChip);

    // ---- Card -----------------------------------------------------------
    var card = h('section', { class: 'card', 'aria-label': 'Video', 'aria-busy': 'false' });
    var note = h('p', { class: 'pick-note', hidden: true,
      text: 'When the download finishes, the player opens here so you can pick the part you want.' });
    var wrap = h('div', { class: 'pick' }, card, note);

    // Card parts, rebuilt for each probe.
    var destText = null;
    var destReset = null;
    var btnDownload = null;
    var btnLabel = null;
    var radios = [];
    var destChange = null;
    var locBtns = [];

    function setCard(kind, data) {
      Shell.clear(card);
      card.className = 'card card--' + kind;
      card.setAttribute('aria-busy', kind === 'loading' ? 'true' : 'false');
      destText = destReset = btnDownload = btnLabel = destChange = null;
      radios = [];
      locBtns = [];
      selected = null;
      note.hidden = kind !== 'ready';
      if (kind === 'empty') {
        card.appendChild(h('div', { class: 'card-empty' },
          h('span', { class: 'card-empty-icon' }, Shell.icon('film', 22, 1.5)),
          h('span', { text: 'Search above or paste a video link to see the qualities it has and where it will be saved.' })));
      } else if (kind === 'loading') {
        card.appendChild(h('div', { class: 'pick-info' },
          h('div', { class: 'thumb thumb--lg skeleton' }),
          h('span', { class: 'sk-line sk-line--title skeleton' }),
          h('span', { class: 'sk-line sk-line--meta skeleton' })));
        card.appendChild(h('div', { class: 'pick-main' },
          h('span', { class: 'sk-line sk-line--meta skeleton' }),
          h('span', { class: 'sk-block skeleton' }),
          h('span', { class: 'visually-hidden', text: 'Loading video details…' })));
      } else if (kind === 'error') {
        renderError(data.message);
      } else if (kind === 'ready') {
        renderReady(data);
      }
      updateButton();
    }

    function renderError(message) {
      var children = [
        h('span', { class: 'card-error-icon' }, Shell.icon('alert', 16, 2.2)),
        h('div', { class: 'card-error-text' },
          h('strong', { text: "Couldn't read that link" }),
          h('span', { text: message })),
      ];
      if (F.suggestsUpdate(message)) {
        var upd = h('button', { class: 'btn btn--md', type: 'button', text: 'Update yt-dlp' });
        upd.addEventListener('click', function () {
          upd.disabled = true;
          upd.textContent = 'Updating…';
          suite.tools.updateYtDlp().then(function () {
            Shell.toast('yt-dlp updated — trying again', { kind: 'success' });
            probe(urlInput.value, true);
          }, function (err) {
            upd.disabled = false;
            upd.textContent = 'Update yt-dlp';
            Shell.toast('Update failed: ' + Shell.errorText(err), { kind: 'error' });
          });
        });
        children.push(upd);
      }
      card.appendChild(h('div', { class: 'card-error', role: 'alert' }, children));
    }

    function thumbFor(meta) {
      var box = h('div', { class: 'thumb thumb--lg' }, h('span', { class: 'thumb-icon' }, Shell.icon('film', 34, 1.5)));
      if (meta.thumbnail && /^https:\/\//.test(meta.thumbnail)) {
        var img = h('img', { alt: '', referrerpolicy: 'no-referrer', draggable: 'false' });
        img.addEventListener('error', function () { img.remove(); });
        img.src = meta.thumbnail;
        box.appendChild(img);
      }
      var d = F.formatDuration(meta.duration);
      if (d) box.appendChild(h('span', { class: 'thumb-badge', text: d }));
      return box;
    }

    function renderReady(res) {
      var meta = res.meta || {};
      var settings = store.state.settings || {};
      var extra = hint && res.normalized && hint.videoId === res.normalized.videoId ? hint : null;
      var sub = [meta.channel, F.formatDuration(meta.duration), extra ? F.formatViews(extra.views) : '']
        .filter(Boolean).join(' · ');
      var qualities = Array.isArray(res.qualities) ? res.qualities : [];
      // The stored default, else the nearest lower height, else the highest.
      // Picking a row does not change the stored default (only Settings does).
      selected = F.preselectQuality(qualities, settings.quality);

      var group = h('div', { class: 'ql', role: 'radiogroup', 'aria-labelledby': 'cg-qlabel' });
      qualities.forEach(function (q) {
        var parts = F.qualityParts(q);
        var tags = [];
        if (q.converts) tags.push(h('span', { class: 'q-tag', text: 'converts', title: F.CONVERTS_TIP }));
        if (q.hdr) tags.push(h('span', { class: 'q-tag q-tag--hdr', text: 'HDR', title: F.HDR_TIP }));
        var spoken = F.qualityLine(q) + (q.converts ? ', converts' : '') + (q.hdr ? ', HDR' : '');
        var btn = h('button', { class: 'ql-row', type: 'button', role: 'radio', 'aria-checked': 'false', 'aria-label': spoken },
          h('span', { class: 'ql-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'ql-label', text: parts[0] || '' }),
          h('span', { class: 'ql-codec', text: q.codecLabel || '' }),
          h('span', { class: 'ql-size', text: F.formatBytes(q.sizeBytes, q.sizeApprox) }),
          tags);
        btn.addEventListener('click', function () { pick(q.height, false); });
        btn.addEventListener('keydown', onRadioKey);
        btn._height = q.height;
        btn._label = q.label || q.height + 'p';
        radios.push(btn);
        group.appendChild(btn);
      });

      destText = h('span', { class: 'dest-path' });
      var change = destChange = h('button', { class: 'btn btn--sm', type: 'button', text: 'Change',
        title: 'Choose a folder for this project' });
      change.addEventListener('click', changeFolder);
      location = defaultLocation();
      var toggle = locationToggle();
      var reveal = h('button', { class: 'icon-btn icon-btn--sm', type: 'button', 'aria-label': 'Reveal folder',
        title: 'Open in File Explorer' }, Shell.icon('external', 14));
      reveal.addEventListener('click', revealFolder);
      destReset = h('button', { class: 'link-btn', type: 'button', text: 'Reset', hidden: true,
        title: "Use this project's default folder again" });
      destReset.addEventListener('click', resetFolder);

      btnLabel = h('span');
      btnDownload = h('button', { class: 'btn btn--primary', type: 'button', disabled: true,
        title: 'Save the file to your library' }, Shell.icon('download', 15, 2.2), btnLabel);
      btnDownload.addEventListener('click', grab);

      card.appendChild(h('div', { class: 'pick-info' },
        thumbFor(meta),
        h('h2', { class: 'card-title', text: meta.title || res.normalized.url }),
        sub ? h('p', { class: 'card-meta', text: sub }) : null,
        extra && extra.cc ? h('p', { class: 'cc-note' }, h('span', { class: 'cc-dot', 'aria-hidden': 'true' }), 'Creative Commons') : null));
      card.appendChild(h('div', { class: 'pick-main' },
        h('span', { id: 'cg-qlabel', class: 'section-label', text: 'Available for this video' }),
        qualities.length ? group : h('p', { class: 'hint', text: 'No downloadable quality found for this video.' }),
        qualities.length ? h('p', { class: 'pick-hint', text: 'Only qualities this video really has are listed. Sizes marked ~ are estimates.' }) : null,
        h('div', { class: 'grow' }),
        h('div', { class: 'pick-foot' },
          h('div', { class: 'pick-dest', role: 'group', 'aria-label': 'Save to' },
            Shell.icon('folder', 14), h('span', { class: 'pick-dest-label', text: 'Saves to' }), destText, change, reveal, destReset),
          h('div', { class: 'pick-go' }, toggle, btnDownload))));
      syncRadios();
      renderDest();
    }

    // ---- Project / Global ------------------------------------------------------
    function defaultLocation() {
      var s = store.state.settings || {};
      return s.saveTo === 'global' ? 'global' : 'project';
    }
    function locationToggle() {
      locBtns = [['project', 'Project', 'Save into this project’s folder'], ['global', 'Global', 'Save into the global library, shared by every project']]
        .map(function (o) {
          var b = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: o[1], title: o[2] });
          b._value = o[0];
          b.addEventListener('click', function () { setLocation(o[0]); });
          return b;
        });
      var group = h('div', { class: 'seg pick-loc', role: 'radiogroup', 'aria-label': 'Save to' }, locBtns);
      group.addEventListener('keydown', function (e) {
        var d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        var next = locBtns[(locBtns.findIndex(function (b) { return b._value === location; }) + d + locBtns.length) % locBtns.length];
        setLocation(next._value);
        next.focus();
      });
      syncLocation();
      return group;
    }
    function syncLocation() {
      locBtns.forEach(function (b) {
        var on = b._value === location;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
    }
    function setLocation(v) {
      if (v === location) return;
      location = v;
      syncLocation();
      refreshDest();
    }

    // ---- Quality list (radio group, roving tabindex) --------------------------
    function syncRadios() {
      radios.forEach(function (b) {
        var on = b._height === selected;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      if (radios.length && !radios.some(function (b) { return b.tabIndex === 0; })) radios[0].tabIndex = 0;
    }

    function pick(height, focus) {
      if (height !== selected) {
        selected = height;
        syncRadios();
        updateButton();
      }
      if (focus) radios.forEach(function (b) { if (b._height === height) b.focus(); });
    }

    function onRadioKey(e) {
      var dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!dir && e.key !== 'Home' && e.key !== 'End') return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      if (!radios.length) return;
      var i = radios.indexOf(e.currentTarget);
      var next = e.key === 'Home' ? radios[0] : e.key === 'End' ? radios[radios.length - 1]
        : radios[(i + dir + radios.length) % radios.length];
      pick(next._height, true);
    }

    // After a search result opens: its tile is hidden now, so focus fell to <body>
    // (or sits on the hidden tile); the keyboard continues on the quality list.
    // Focus the user moved elsewhere meanwhile is left alone.
    function focusChoice() {
      var a = document.activeElement;
      if (a && a !== document.body && a.offsetParent !== null) return;
      var b = radios.find(function (r) { return r.tabIndex === 0; });
      if (b) b.focus();
    }

    function selectedLabel() {
      var b = radios.find(function (r) { return r._height === selected; });
      return b ? b._label : null;
    }

    function updateButton() {
      if (!btnDownload) return;
      var label = selectedLabel();
      btnLabel.textContent = label ? 'Download ' + label : 'Download';
      btnDownload.disabled = !current || selected == null || inflight.busy('grab');
    }

    // ---- Download -------------------------------------------------------
    function grab() {
      if (!current || selected == null) return;
      var res = current;
      var height = selected;
      var label = selectedLabel();
      var p = inflight.run('grab', function () {
        return suite.grabber.download({ url: res.normalized.url, height: height, location: location || defaultLocation() });
      });
      if (!p) return;
      updateButton();
      p.then(function (id) {
        if (disposed) return;
        // Only for the row label until the job reports its height.
        store.state.jobExtras.set(id, { qualityLabel: label || height + 'p' });
        if (hk.onDownloadStarted) hk.onDownloadStarted(id, res.normalized.videoId || null);
      }, function (err) {
        Shell.toast("Couldn't start the download: " + Shell.errorText(err), { kind: 'error' });
      });
      // Re-enable once the guard lets go (after the hold window).
      setTimeout(updateButton, CLICK_HOLD_MS + 20);
      p.then(updateButton, updateButton);
    }

    // ---- Save to ----------------------------------------------------------
    // The main process resolves the folder (grabber:destination); this only shows it.
    function refreshDest() {
      var seq = ++destSeq;
      return suite.grabber.destination(location || defaultLocation()).then(function (d) {
        if (seq === destSeq && !disposed) store.set({ dest: d });
      }, function (err) {
        console.error('grabber.destination failed', err);
      });
    }

    function renderDest() {
      if (!destText) return;
      var d = store.state.dest;
      destText.textContent = d ? d.path : '…';
      destText.title = d ? d.path : '';
      var global = (location || defaultLocation()) === 'global';
      destReset.hidden = global || !(d && d.overridden);
      // The per-project folder (Change, Reset) is for Project only.
      destChange.hidden = global;
    }

    function changeFolder() {
      suite.settings.pickFolder().then(function (folder) {
        if (!folder) return null;
        return suite.settings.setProjectFolder(folder).then(function (dir) {
          store.set({ dest: { path: dir, overridden: true } });
          return refreshDest();
        });
      }).catch(function (err) {
        var m = Shell.errorText(err);
        Shell.toast(/no project/i.test(m) ? 'Open a project in Resolve to choose its folder.' : "Couldn't change the folder: " + m, { kind: 'error' });
      });
    }

    function resetFolder() {
      suite.settings.setProjectFolder(null).then(refreshDest).catch(function (err) {
        Shell.toast("Couldn't reset the folder: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    function revealFolder() {
      suite.shell.revealFolder(location || defaultLocation()).catch(function (err) {
        Shell.toast("Couldn't open the folder: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    var destKey = null;
    var settingsKey = null;
    var lastSaveTo = (store.state.settings || {}).saveTo;
    disposers.push(store.subscribe(function (state, patch) {
      if ('ctx' in patch) {
        // A project switch (or a new media location) changes where files go.
        var c = state.ctx || {};
        var key = JSON.stringify([c.connected, c.projectName, c.projectMediaLocation]);
        if (key !== destKey) { destKey = key; refreshDest(); }
      }
      if ('settings' in patch) {
        var s = state.settings || {};
        var skey = JSON.stringify([s.globalRoot, s.sharedRoot, s.saveTo, s.projectFolders]);
        if (s.saveTo !== lastSaveTo) {
          // A new default in Settings: the card's toggle follows it.
          lastSaveTo = s.saveTo;
          if (locBtns.length) { location = defaultLocation(); syncLocation(); }
        }
        if (skey !== settingsKey) { settingsKey = skey; refreshDest(); }
      }
      if ('dest' in patch) renderDest();
    }));

    // ---- Probe ----------------------------------------------------------
    // fromSearch (optional): what the search result knew ({videoId, views, cc}), shown on the card.
    function probe(raw, force, fromSearch) {
      var text = String(raw || '').trim();
      hint = fromSearch || null;
      if (!text) {
        probeSeq++;
        current = null;
        if (hk.onProbe) hk.onProbe({ cleared: true });
        setCard('empty');
        return;
      }
      var n = U.normalizeUrl(text);
      if (hk.onProbe) hk.onProbe({ normalized: n || null });
      if (!n) {
        probeSeq++;
        current = null;
        setCard('error', { message: BAD_LINK });
        return;
      }
      if (!force && current && current.normalized.url === n.url && card.classList.contains('card--ready')) {
        if (hint) { setCard('ready', current); focusChoice(); } // shows what the search result knew
        return;
      }
      var seq = ++probeSeq;
      current = null;
      setCard('loading');
      // force (Enter, or retry after an update) reads the video again instead of the main-side cache.
      suite.grabber.probe(text, force ? { force: true } : undefined).then(function (res) {
        if (seq !== probeSeq || disposed) return;
        current = res;
        setCard('ready', res);
        if (fromSearch) focusChoice();
      }, function (err) {
        if (seq !== probeSeq || disposed) return;
        setCard('error', { message: Shell.errorText(err) });
      });
      if (clipboard && clipboard.url === n.url) hideChip();
    }

    // A search result: the link goes into the field, then the usual probe.
    function openLink(url, fromSearch) {
      urlInput.value = url;
      probe(url, false, fromSearch);
    }

    urlInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); probe(urlInput.value, true); }
    });
    urlInput.addEventListener('paste', function () {
      setTimeout(function () { probe(urlInput.value, false); }, 0);
    });
    urlInput.addEventListener('input', function () {
      if (!urlInput.value.trim() && current) probe('', false);
    });

    // Ctrl+V outside text fields (the page, a button, the player): focus moves to
    // the link field during the keydown, so the native paste of that same key
    // press lands there (the paste listener probes it). If no paste arrives
    // (nothing readable on the clipboard), suite.clipboard.read({explicit: true})'s
    // link is used instead, when there is one (whatever the watchClipboard setting). A second call while one is pending is ignored
    // (the player and the main view both see the same key press).
    var pastePending = false;
    function pasteLink() {
      if (pastePending) return;
      pastePending = true;
      var pasted = false;
      function onPaste() { pasted = true; }
      urlInput.addEventListener('paste', onPaste, { once: true });
      urlInput.focus();
      urlInput.select();
      setTimeout(function () {
        pastePending = false;
        urlInput.removeEventListener('paste', onPaste);
        if (pasted || disposed) return;
        // The user pressed Ctrl+V: read the link even when the clipboard chip is off.
        suite.clipboard.read({ explicit: true }).then(function (clip) {
          if (!clip || !clip.url || disposed) return;
          urlInput.value = clip.url;
          probe(clip.url, false);
        }).catch(function () {});
      }, 150);
    }

    // ---- Drag and drop a link -------------------------------------------
    // The shell already cancels navigation for every drop; here a dropped
    // link (from a browser tab or address bar) fills the field and is probed.
    function carriesText(dt) {
      var types = dt && dt.types ? Array.prototype.slice.call(dt.types) : [];
      return types.indexOf('text/uri-list') !== -1 || types.indexOf('text/plain') !== -1;
    }
    // Drops on the settings sheet (or anything layered over the main view) are ignored.
    function overSheet(e) {
      return !!(e.target && e.target.closest && e.target.closest('.sheet-layer'));
    }
    function onDragOver(e) {
      e.preventDefault();
      if (overSheet(e) || !carriesText(e.dataTransfer)) return;
      e.dataTransfer.dropEffect = 'copy';
      urlRow.classList.add('is-drop');
    }
    function onDragLeave(e) {
      if (!e.relatedTarget) urlRow.classList.remove('is-drop');
    }
    function onDrop(e) {
      e.preventDefault();
      urlRow.classList.remove('is-drop');
      var dt = e.dataTransfer;
      if (!dt || overSheet(e)) return;
      var text = F.droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'));
      if (!text) return;
      urlInput.value = text;
      urlInput.focus();
      probe(text, false);
    }
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    disposers.push(function () {
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
    });

    // ---- Clipboard chip -------------------------------------------------
    function hideChip() {
      pasteChip.hidden = true;
      clipboard = null;
    }

    function checkClipboard() {
      var s = store.state.settings;
      if (!s || !s.watchClipboard) { hideChip(); return; }
      suite.clipboard.read().then(function (clip) {
        if (disposed) return;
        var typed = U.normalizeUrl(urlInput.value);
        var currentUrl = current ? current.normalized.url : typed ? typed.url : null;
        if (clip && clip.url && clip.url !== currentUrl) {
          clipboard = clip;
          pasteChip.hidden = false;
          pasteChip.title = clip.url;
        } else {
          hideChip();
        }
      }).catch(function () { hideChip(); });
    }

    pasteChip.addEventListener('click', function () {
      var clip = clipboard;
      hideChip();
      if (!clip) return;
      urlInput.value = clip.url;
      urlInput.focus();
      probe(clip.url, false);
    });

    setCard('empty');
    refreshDest();

    return {
      fieldEl: urlRow,
      el: wrap,
      probe: probe,
      openLink: openLink,
      focus: function () { urlInput.focus(); },
      pasteLink: pasteLink,
      currentVideoId: function () { return current && current.normalized ? current.normalized.videoId || null : null; },
      checkClipboard: checkClipboard,
      dispose: function () {
        disposed = true;
        probeSeq++;
        disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
      },
    };
  }

  CG.createLinkView = createLinkView;
})();
