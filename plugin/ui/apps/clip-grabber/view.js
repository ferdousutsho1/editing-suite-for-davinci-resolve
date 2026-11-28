'use strict';

// Clip Grabber main screen: URL field + paste chip, preview card (quality,
// Save to), the live timeline status line and the Download button. The player
// (player-view.js) replaces the card and the button row while it is open. The
// queue/recent lists, settings sheet and setup card live in queue-view.js,
// settings-view.js and setup-view.js. Registers the app.
// ClipGrabber.openPlayer(entryId) opens a library clip in the player (for the
// library rail); it does nothing while the main screen is not mounted.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var U = globalThis.ClipGrabberUrl;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var POLL_MS = 1500;
  var BAD_LINK = "That doesn't look like a video link.";
  var CTX_TIMEOUT_MS = 5000; // a hung Resolve call must not freeze the status line
  var CLICK_HOLD_MS = 700; // swallow the second click of a double-click
  var openPlayerHook = null; // the mounted main screen's openPlayer

  CG.openPlayer = function (entryId) {
    return openPlayerHook ? openPlayerHook(entryId) : Promise.resolve(false);
  };

  function mountMain(root, suite, store) {
    var disposers = [];
    var current = null; // last successful probe {meta, options, normalized}
    var selected = null; // quality key
    var probeSeq = 0;
    var clipboard = null; // {url, startSec} offered by the paste chip
    var ctxInFlight = false;
    var ctxSeq = 0;
    var destSeq = 0;
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var player = null; // {entryId, unmount} while the player is open
    var openSeq = 0;
    var watchedJob = null; // the download the user just started: opens in the player when done
    var watchedVideoId = null; // ...and its video, so probing another link forgets it
    var FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
    var disposedMain = false;

    // ---- Header ---------------------------------------------------------
    var ctxDot = h('span', { class: 'ctx-dot', 'aria-hidden': 'true' });
    var ctxProject = h('span', { class: 'ctx-name' });
    var ctxSep = h('span', { class: 'ctx-sep', 'aria-hidden': 'true', text: '/' });
    var ctxTimeline = h('span', { class: 'ctx-name' });
    var header = h('header', { class: 'cg-header' },
      h('div', { class: 'cg-heading' },
        h('h1', { class: 'cg-title', text: 'Clip Grabber' }),
        h('p', { class: 'cg-sub', text: 'Paste a link, pick a quality, drop it on your timeline.' })),
      h('div', { class: 'ctx-chip', title: 'Current Resolve project and timeline' }, ctxDot, ctxProject, ctxSep, ctxTimeline));

    // ---- URL field --------------------------------------------------------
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

    // ---- Preview card -----------------------------------------------------
    var card = h('section', { class: 'card', 'aria-label': 'Video preview', 'aria-busy': 'false' });

    // ---- Status line + buttons ---------------------------------------------
    var statusDot = h('span', { class: 'status-dot', 'aria-hidden': 'true' });
    var statusText = h('span', { class: 'status-text' });
    var statusLine = h('div', { class: 'status', role: 'status', 'aria-live': 'polite' }, statusDot, statusText);
    // v2: downloads go to the library only; importing and placing happen from the
    // player (Task 9), so the v1 "Download & Import" button is gone.
    var btnDownload = h('button', { class: 'btn btn--primary', type: 'button', disabled: true,
      title: 'Save the file to your library' },
      Shell.icon('download', 15, 2.2), h('span', { text: 'Download' }));
    var actionRow = h('div', { class: 'action-row' }, statusLine, h('div', { class: 'action-btns' }, btnDownload));

    var queueView = CG.createQueueView(suite, store, { onOpen: openPlayer, onJobDone: onJobDone });
    disposers.push(queueView.dispose);

    var playerHost = h('div', { class: 'pl-host', hidden: true });
    root.appendChild(h('div', { class: 'cg' }, header, urlRow, card, actionRow, playerHost, queueView.queueEl, queueView.recentEl));

    // Card parts, rebuilt for each probe.
    var destText = null;
    var destReset = null;
    var destReveal = null;
    var radios = [];

    function setCard(kind, data) {
      Shell.clear(card);
      card.className = 'card card--' + kind;
      card.setAttribute('aria-busy', kind === 'loading' ? 'true' : 'false');
      destText = destReset = destReveal = null;
      radios = [];
      if (kind === 'empty') {
        card.appendChild(h('div', { class: 'card-empty' },
          h('span', { class: 'card-empty-icon' }, Shell.icon('film', 22, 1.5)),
          h('span', { text: 'Paste a video link above to see its preview, qualities and where it will be saved.' })));
      } else if (kind === 'loading') {
        card.appendChild(h('div', { class: 'thumb skeleton' }));
        card.appendChild(h('div', { class: 'card-main' },
          h('span', { class: 'sk-line sk-line--title skeleton' }),
          h('span', { class: 'sk-line sk-line--meta skeleton' }),
          h('span', { class: 'sk-line sk-line--pills skeleton' }),
          h('span', { class: 'visually-hidden', text: 'Loading video details…' })));
      } else if (kind === 'error') {
        renderError(data.message);
      } else if (kind === 'ready') {
        renderReady(data);
      }
      updateButtons();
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
      var box = h('div', { class: 'thumb' }, h('span', { class: 'thumb-icon' }, Shell.icon('film', 34, 1.5)));
      if (meta.thumbnail && /^https:\/\//.test(meta.thumbnail)) {
        var img = h('img', { alt: '', src: meta.thumbnail, referrerpolicy: 'no-referrer', draggable: 'false' });
        img.addEventListener('error', function () { img.remove(); });
        box.appendChild(img);
      }
      var d = F.clock(meta.duration);
      if (d) box.appendChild(h('span', { class: 'thumb-badge', text: d }));
      return box;
    }

    function renderReady(res) {
      var meta = res.meta;
      var settings = store.state.settings || {};
      var dur = F.clock(meta.duration);
      var sub = [meta.channel, dur].filter(Boolean).join(' · ');

      // Quality: the saved default if available, else Best, else the first available.
      var avail = res.options.filter(function (o) { return o.available; });
      var pref = res.options.find(function (o) { return o.available && String(o.key) === String(settings.quality); });
      selected = pref ? pref.key : avail.length ? (avail.find(function (o) { return o.key === 'best'; }) || avail[0]).key : null;

      var group = h('div', { class: 'q-group', role: 'radiogroup', 'aria-labelledby': 'cg-qlabel' });
      res.options.forEach(function (o) {
        var btn = h('button', {
          class: 'q-pill',
          type: 'button',
          role: 'radio',
          'aria-checked': 'false',
          disabled: !o.available,
          title: F.qualityTitle(o),
        }, h('span', { text: o.label }),
        o.available && o.converts ? h('span', { class: 'q-tag', text: 'converts' }) : null,
        o.available && o.hdr ? h('span', { class: 'q-tag q-tag--hdr', text: 'HDR', title: F.HDR_TIP }) : null);
        btn.addEventListener('click', function () { pick(o.key, false); });
        btn.addEventListener('keydown', onRadioKey);
        btn._key = o.key;
        radios.push(btn);
        group.appendChild(btn);
      });
      if (!avail.length) group.appendChild(h('span', { class: 'hint', text: 'No downloadable quality found for this video.' }));

      destText = h('span', { class: 'dest-path' });
      var change = h('button', { class: 'btn btn--sm', type: 'button', text: 'Change',
        title: 'Choose a folder for this project' });
      change.addEventListener('click', changeFolder);
      destReveal = h('button', { class: 'icon-btn icon-btn--sm', type: 'button', 'aria-label': 'Reveal folder',
        title: 'Open in File Explorer' },
        Shell.icon('external', 14));
      destReveal.addEventListener('click', revealFolder);
      destReset = h('button', { class: 'link-btn', type: 'button', text: 'Reset', hidden: true,
        title: "Use this project's default folder again" });
      destReset.addEventListener('click', resetFolder);

      card.appendChild(thumbFor(meta));
      card.appendChild(h('div', { class: 'card-main' },
        h('div', { class: 'card-titles' },
          h('h2', { class: 'card-title', text: meta.title || res.normalized.url }),
          sub ? h('p', { class: 'card-meta', text: sub }) : null),
        h('div', { class: 'stack' }, h('span', { id: 'cg-qlabel', class: 'field-label', text: 'Quality' }), group),
        h('div', { class: 'card-row' },
          h('div', { class: 'stack stack--grow' },
            h('div', { class: 'label-row' }, h('span', { id: 'cg-destlabel', class: 'field-label', text: 'Save to' }), destReset),
            h('div', { class: 'dest-box', role: 'group', 'aria-labelledby': 'cg-destlabel' },
              Shell.icon('folder', 14), destText, change, destReveal)))));
      syncRadios();
      renderDest();
    }

    // ---- Quality radios -------------------------------------------------
    function syncRadios() {
      radios.forEach(function (b) {
        var on = b._key === selected;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      if (!radios.some(function (b) { return b.tabIndex === 0; })) {
        var first = radios.find(function (b) { return !b.disabled; });
        if (first) first.tabIndex = 0;
      }
    }

    function pick(key, focus) {
      if (key === selected) return;
      selected = key;
      syncRadios();
      if (focus) radios.forEach(function (b) { if (b._key === key) b.focus(); });
      updateButtons();
      store.updateSettings({ quality: key }).catch(function (err) {
        Shell.toast("Couldn't save the quality: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    function onRadioKey(e) {
      var dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!dir && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      var enabled = radios.filter(function (b) { return !b.disabled; });
      if (!enabled.length) return;
      var i = enabled.indexOf(e.currentTarget);
      var next = e.key === 'Home' ? enabled[0] : e.key === 'End' ? enabled[enabled.length - 1]
        : enabled[(i + dir + enabled.length) % enabled.length];
      pick(next._key, true);
    }

    function updateButtons() {
      var ok = !!current && card.classList.contains('card--ready') && selected != null && !inflight.busy('grab');
      btnDownload.disabled = !ok;
    }

    // ---- Player -----------------------------------------------------------
    // Replaces the card and the Download row; closing brings them back.
    // how.auto: opened by itself (a download finished), so focus stays where it is.
    function openPlayer(entryId, how) {
      var auto = !!(how && how.auto);
      var seq = ++openSeq;
      return suite.library.get(entryId).then(function (entry) {
        if (seq !== openSeq || disposedMain) return false;
        if (!entry) {
          Shell.toast('That clip is no longer in your library.', { kind: 'warn' });
          return false;
        }
        closePlayer(true);
        card.hidden = true;
        actionRow.hidden = true;
        playerHost.hidden = false;
        player = CG.mountPlayer(playerHost, suite, store, entry, {
          onClose: function () { closePlayer(false); },
          focusSearch: function () { urlInput.focus(); urlInput.select(); },
          pasteLink: pasteIntoField,
          onDownloadAgain: downloadAgain,
          focus: !auto,
        });
        return true;
      }, function (err) {
        if (seq === openSeq) Shell.toast("Couldn't open the clip: " + Shell.errorText(err), { kind: 'error' });
        return false;
      });
    }

    // Ctrl+V in the player: focus moves to the link field during the keydown, so the
    // native paste of that same key press lands there (the paste listener probes it).
    // If no paste arrives (nothing readable on the clipboard), the clipboard-watch
    // link is used instead, when there is one.
    function pasteIntoField() {
      var pasted = false;
      function onPaste() { pasted = true; }
      urlInput.addEventListener('paste', onPaste, { once: true });
      urlInput.focus();
      urlInput.select();
      setTimeout(function () {
        urlInput.removeEventListener('paste', onPaste);
        if (pasted || disposedMain) return;
        suite.clipboard.read().then(function (clip) {
          if (!clip || !clip.url || disposedMain) return;
          urlInput.value = clip.url;
          probe(clip.url, false);
        }).catch(function () {});
      }, 150);
    }

    function closePlayer(silent) {
      if (!player) return;
      player.unmount();
      player = null;
      playerHost.hidden = true;
      card.hidden = false;
      actionRow.hidden = false;
      if (!silent) urlInput.focus();
    }

    // FILE_MISSING in the player: the same video again, at the nearest standard height.
    function downloadAgain(entry) {
      var height = P.downloadHeight(entry.height) || 1080;
      var p = inflight.run('again:' + entry.id, function () {
        return suite.grabber.download({ url: entry.url, height: height });
      });
      if (!p) return;
      p.then(function (id) {
        watchedJob = id;
        watchedVideoId = null;
        closePlayer(false);
        Shell.toast('Downloading “' + (entry.title || 'the clip') + '” again', { kind: 'info' });
      }, function (err) {
        Shell.toast("Couldn't start the download: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    // The download the user just started opens in the player when it finishes,
    // unless they already opened another clip meanwhile.
    // Forgets the watched download: the user moved on to another link (or, from
    // Task 10, a search), so it must not take over the screen when it finishes.
    function forgetWatchedDownload() {
      watchedJob = null;
      watchedVideoId = null;
    }

    // A finished download: 'open' (opened here, without taking focus), 'toast'
    // (the queue offers Open: the user is typing or moved on) or 'none'.
    function onJobDone(job) {
      var active = document.activeElement;
      var decision = P.shouldAutoOpen({
        watchedJobId: watchedJob,
        jobId: job.id,
        playerOpenFor: player ? player.entryId : null,
        focusInField: !!(active && active.closest && active.closest(FIELD)),
        cardVideoId: current && current.normalized ? current.normalized.videoId : null,
        jobVideoId: job.videoId || watchedVideoId,
      });
      if (decision !== 'none') forgetWatchedDownload();
      if (!job.entryId) return 'none';
      if (decision === 'open') openPlayer(job.entryId, { auto: true });
      return decision;
    }

    // ---- Save to ----------------------------------------------------------
    // The main process resolves the folder (grabber:destination); this only shows it.
    function refreshDest() {
      var seq = ++destSeq;
      return suite.grabber.destination().then(function (d) {
        if (seq === destSeq) store.set({ dest: d });
      }, function (err) {
        console.error('grabber.destination failed', err);
      });
    }

    function renderDest() {
      if (!destText) return;
      var d = store.state.dest;
      destText.textContent = d ? d.path : '…';
      destText.title = d ? d.path : '';
      destReset.hidden = !(d && d.overridden);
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
      suite.shell.revealFolder().catch(function (err) {
        Shell.toast("Couldn't open the folder: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    // ---- Probe ----------------------------------------------------------
    function probe(raw, force) {
      var text = String(raw || '').trim();
      if (!text) {
        probeSeq++;
        current = null;
        setCard('empty');
        return;
      }
      // A link typed, pasted or dropped while the player is open goes back to the card.
      closePlayer(true);
      var n = U.normalizeUrl(text);
      if (!n || n.videoId !== watchedVideoId) forgetWatchedDownload();
      if (!n) {
        probeSeq++;
        current = null;
        setCard('error', { message: BAD_LINK });
        return;
      }
      if (!force && current && current.normalized.url === n.url && card.classList.contains('card--ready')) return;
      var seq = ++probeSeq;
      current = null;
      setCard('loading');
      // force (Enter, or retry after an update) reads the video again instead of the main-side cache.
      suite.grabber.probe(text, force ? { force: true } : undefined).then(function (res) {
        if (seq !== probeSeq) return;
        current = res;
        setCard('ready', res);
      }, function (err) {
        if (seq !== probeSeq) return;
        setCard('error', { message: Shell.errorText(err) });
      });
      if (clipboard && clipboard.url === n.url) hideChip();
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
      var text = clip.url;
      urlInput.value = text;
      urlInput.focus();
      probe(text, false);
    });

    // ---- Resolve context ------------------------------------------------
    function renderCtx(ctx) {
      var st = F.statusFor(ctx);
      statusLine.className = 'status status--' + st.kind;
      if (statusText.textContent !== st.text) statusText.textContent = st.text;
      var connected = ctx && ctx.connected && ctx.projectName != null;
      ctxDot.className = 'ctx-dot' + (connected ? ' is-ok' : ' is-off');
      ctxProject.textContent = connected ? ctx.projectName
        : ctx && ctx.timedOut ? 'Resolve not responding'
        : ctx && ctx.connected ? 'No project open' : 'Resolve not connected';
      ctxSep.hidden = !connected;
      ctxTimeline.hidden = !connected;
      ctxTimeline.textContent = connected ? (ctx.timeline ? ctx.timeline.name : 'No timeline') : '';
    }

    // Raced against a timeout so ctxInFlight always resets; a late answer from
    // an older call never overwrites a newer one.
    function refreshCtx() {
      if (ctxInFlight) return;
      ctxInFlight = true;
      var seq = ++ctxSeq;
      F.withTimeout(suite.resolve.context(), CTX_TIMEOUT_MS).then(function (ctx) {
        if (seq === ctxSeq) store.set({ ctx: ctx });
      }, function (err) {
        if (seq !== ctxSeq) return;
        var timedOut = err && err.message === 'TIMEOUT';
        if (!timedOut) console.error('resolve.context failed', err);
        store.set({ ctx: { connected: false, timedOut: timedOut } });
      }).then(function () { ctxInFlight = false; });
    }

    var destKey = null;
    var settingsKey = null;
    disposers.push(store.subscribe(function (state, patch) {
      if ('ctx' in patch) {
        renderCtx(state.ctx);
        // A project switch (or a new media location) changes where files go.
        var c = state.ctx || {};
        var key = JSON.stringify([c.connected, c.projectName, c.projectMediaLocation]);
        if (key !== destKey) { destKey = key; refreshDest(); }
      }
      if ('settings' in patch) {
        var s = state.settings || {};
        var skey = JSON.stringify([s.globalRoot, s.binName, s.projectFolders]);
        if (skey !== settingsKey) { settingsKey = skey; refreshDest(); }
      }
      if ('dest' in patch) renderDest();
    }));

    var timer = setInterval(function () { if (document.hasFocus()) refreshCtx(); }, POLL_MS);
    disposers.push(function () { clearInterval(timer); });
    function onFocus() { refreshCtx(); checkClipboard(); }
    window.addEventListener('focus', onFocus);
    disposers.push(function () { window.removeEventListener('focus', onFocus); });

    // ---- Download -------------------------------------------------------
    // The v1 quality key as a download height: 'best' is the tallest real quality.
    // TODO(v2 Task 10): the quality list will hand out heights directly.
    function heightFor(res, key) {
      if (key !== 'best') return Number(key);
      var q = (res.qualities || [])[0];
      if (q) return q.height;
      var nums = res.options.filter(function (o) { return o.available && typeof o.key === 'number'; })
        .map(function (o) { return o.key; });
      return nums.length ? Math.max.apply(null, nums) : null;
    }

    function grab() {
      if (!current || selected == null) return;
      var res = current;
      var opt = res.options.find(function (o) { return o.key === selected; });
      var height = heightFor(res, selected);
      if (height == null) return;
      var p = inflight.run('grab', function () {
        return suite.grabber.download({ url: res.normalized.url, height: height });
      });
      if (!p) return;
      updateButtons();
      p.then(function (id) {
        // Opens in the player when it finishes (see onJobDone).
        watchedJob = id;
        watchedVideoId = res.normalized.videoId || null;
        // Only for the row label until the job reports its height.
        store.state.jobExtras.set(id, { qualityLabel: opt ? opt.label : String(selected) });
        queueView.render();
      }, function (err) {
        Shell.toast("Couldn't start the download: " + Shell.errorText(err), { kind: 'error' });
      });
      // Re-enable once the guard lets go (after the hold window).
      setTimeout(updateButtons, CLICK_HOLD_MS + 20);
      p.then(updateButtons, updateButtons);
    }
    btnDownload.addEventListener('click', function () { grab(); });

    // ---- Start ----------------------------------------------------------
    setCard('empty');
    renderCtx(null);
    statusText.textContent = 'Checking Resolve…';
    refreshCtx();
    refreshDest();
    checkClipboard();
    urlInput.focus();
    openPlayerHook = openPlayer;

    return function unmount() {
      probeSeq++;
      openSeq++;
      disposedMain = true;
      if (openPlayerHook === openPlayer) openPlayerHook = null;
      closePlayer(true);
      disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
    };
  }

  var activeStore = null;

  function mount(el, suite) {
    var store = CG.createStore(suite);
    activeStore = store;
    var unmountInner = null;
    var disposed = false;

    function showMain() {
      Shell.clear(el);
      unmountInner = mountMain(el, suite, store);
    }

    Promise.all([store.refreshSettings(), suite.tools.status()]).then(function (r) {
      if (disposed) return;
      var tools = r[1] || {};
      if (tools.ytdlp && tools.ffmpeg) showMain();
      else unmountInner = CG.mountSetup(el, suite, tools, function () { if (!disposed) showMain(); });
    }, function (err) {
      if (disposed) return;
      Shell.clear(el);
      el.appendChild(h('p', { class: 'shell-error', text: 'Clip Grabber could not start: ' + Shell.errorText(err) }));
    });

    return function () {
      disposed = true;
      if (typeof unmountInner === 'function') unmountInner();
      if (activeStore === store) activeStore = null;
    };
  }

  Shell.registerApp({
    id: 'clip-grabber',
    name: 'Clip Grabber',
    icon: 'grab',
    mount: mount,
    settings: function (el, suite) {
      return CG.mountSettings(el, suite, activeStore || CG.createStore(suite));
    },
  });
})();
