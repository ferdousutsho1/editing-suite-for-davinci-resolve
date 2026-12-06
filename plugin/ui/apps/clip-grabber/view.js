'use strict';

// Clip Grabber main screen, the coordinator: header, the search field and
// results (search-view.js), the link field and video card with the quality
// list (link-view.js), the live timeline status line, and the player
// (player-view.js), which replaces the card or the results while it is open.
// It decides what is on screen, which download opens by itself, and the
// Ctrl+F / "/" and Ctrl+V (outside text fields: paste a link) keys. The
// queue/recent lists and setup card live in queue-view.js and setup-view.js (the
// settings sheet is the suite's, in ui/settings/). The first time a project shows up
// it may ask to move the old bin's clips (legacy-bin.js). Registers the app.
// ClipGrabber.openPlayer(entryId) opens a library clip in the player (for the
// Library app). Called while the main screen is not mounted yet (the Library
// just switched to Clip Grabber), it waits for the mount, up to PENDING_MS.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var POLL_MS = 1500;
  // While the player is open and the window is visible but not focused (the user
  // is setting In/Out in Resolve), the context is still read, less often.
  var UNFOCUSED_POLL_MS = 3000;
  var CTX_TIMEOUT_MS = 5000; // a hung Resolve call must not freeze the status line
  var CLICK_HOLD_MS = 700; // swallow the second click of a double-click
  var PENDING_MS = 10000;
  var openPlayerHook = null; // the mounted main screen's openPlayer
  var pendingOpen = null; // {entryId, at, resolve} waiting for the main screen

  CG.openPlayer = function (entryId) {
    if (openPlayerHook) return openPlayerHook(entryId);
    if (pendingOpen) pendingOpen.resolve(false);
    return new Promise(function (resolve) { pendingOpen = { entryId: entryId, at: Date.now(), resolve: resolve }; });
  };

  function takePendingOpen() {
    var p = pendingOpen;
    pendingOpen = null;
    if (!p) return null;
    if (Date.now() - p.at > PENDING_MS) { p.resolve(false); return null; }
    return p;
  }

  function mountMain(root, suite, store) {
    var disposers = [];
    var ctxInFlight = false;
    var ctxSeq = 0;
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var player = null; // {entryId, unmount} while the player is open
    var openSeq = 0;
    var watchedJob = null; // the download the user just started: opens in the player when done
    var watchedVideoId = null; // ...and its video, so probing another link forgets it
    var mode = 'card'; // 'card' (the link card) or 'results' (search results); the player covers both
    var resultsScroll = 0; // where the results were scrolled to, for Back to results
    var disposedMain = false;

    // ---- Header ---------------------------------------------------------
    var ctxDot = h('span', { class: 'ctx-dot', 'aria-hidden': 'true' });
    var ctxProject = h('span', { class: 'ctx-name' });
    var ctxSep = h('span', { class: 'ctx-sep', 'aria-hidden': 'true', text: '/' });
    var ctxTimeline = h('span', { class: 'ctx-name' });
    var backLink = h('button', { class: 'back-link', type: 'button', hidden: true },
      h('span', { 'aria-hidden': 'true', text: '← ' }), 'Back to results');
    var header = h('header', { class: 'cg-header' },
      h('div', { class: 'cg-heading' },
        h('h1', { class: 'cg-title', text: 'Clip Grabber' }),
        h('p', { class: 'cg-sub', text: 'Search YouTube or paste a link, pick a quality, then place it from the player.' })),
      backLink,
      h('div', { class: 'ctx-chip', title: 'Current Resolve project and timeline' }, ctxDot, ctxProject, ctxSep, ctxTimeline));

    // ---- Status line ------------------------------------------------------
    var statusDot = h('span', { class: 'status-dot', 'aria-hidden': 'true' });
    var statusText = h('span', { class: 'status-text' });
    var statusLine = h('div', { class: 'status', role: 'status', 'aria-live': 'polite' }, statusDot, statusText);
    var actionRow = h('div', { class: 'action-row' }, statusLine);

    // ---- Parts ------------------------------------------------------------
    var search = CG.createSearchView(suite, { onSearch: onSearch, onOpen: openResult });
    disposers.push(search.dispose);
    var link = CG.createLinkView(suite, store, { onProbe: onProbe, onDownloadStarted: onDownloadStarted });
    disposers.push(link.dispose);
    var queueView = CG.createQueueView(suite, store, { onOpen: openPlayer, onJobDone: onJobDone });
    disposers.push(queueView.dispose);

    var playerHost = h('div', { class: 'pl-host', hidden: true });
    root.appendChild(h('div', { class: 'cg' }, header, search.fieldEl, link.fieldEl, search.panelEl, link.el,
      actionRow, playerHost, queueView.queueEl, queueView.recentEl));

    // ---- What is on screen -------------------------------------------------
    // The element that scrolls the app (the shell's host), for Back to results.
    function scroller() {
      return (root.closest && root.closest('.app-host')) || document.scrollingElement || document.documentElement;
    }

    function layout() {
      var sc = scroller();
      var resultsWere = !search.panelEl.hidden;
      var resultsNow = !player && mode === 'results';
      if (resultsWere && !resultsNow) resultsScroll = sc.scrollTop;
      search.panelEl.hidden = !resultsNow;
      link.el.hidden = !!player || mode !== 'card';
      actionRow.hidden = !!player;
      playerHost.hidden = !player;
      backLink.hidden = !(search.hasSearched() && (player || mode !== 'results'));
      if (!resultsWere && resultsNow) sc.scrollTop = resultsScroll;
    }

    function setMode(m) {
      mode = m;
      layout();
    }

    // A search starts: the results take the card's place.
    function onSearch() {
      forgetWatchedDownload();
      closePlayer(true);
      resultsScroll = 0; // a new search starts at the top
      setMode('results');
    }

    // A result: probe it and show its card; the results stay one click away.
    function openResult(r, how) {
      forgetWatchedDownload();
      link.openLink(r.url, { videoId: r.videoId, views: r.views, cc: !!(how && how.cc) });
      scroller().scrollTop = 0;
      // Focus is not moved to the link field: a field with focus would make a
      // finished download toast instead of opening. The card focuses its list.
    }

    backLink.addEventListener('click', function () {
      forgetWatchedDownload();
      closePlayer(true);
      setMode('results');
      search.focusResults();
    });

    // Before the link card probes (typed, pasted, dropped or a search result).
    function onProbe(p) {
      if (p.cleared) { forgetWatchedDownload(); return; }
      // A link typed, pasted or dropped while the player is open goes back to the card.
      closePlayer(true);
      if (!p.normalized || p.normalized.videoId !== watchedVideoId) forgetWatchedDownload();
      setMode('card');
    }

    function onDownloadStarted(id, videoId) {
      // Opens in the player when it finishes (see onJobDone).
      watchedJob = id;
      watchedVideoId = videoId;
      queueView.render();
    }

    // ---- Player -----------------------------------------------------------
    // Replaces the card (or the results) and the status line; closing brings them back.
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
        player = { entryId: entryId, unmount: null }; // hides the card and results first
        layout();
        try {
          player = CG.mountPlayer(playerHost, suite, store, entry, {
            onClose: function () { closePlayer(false); },
            focusSearch: function () { search.focus(); },
            pasteLink: link.pasteLink,
            onDownloadAgain: downloadAgain,
            refreshContext: function () { refreshCtx(true); },
            focus: !auto,
          });
        } catch (err) {
          player = null;
          layout();
          throw err;
        }
        return true;
      }, function (err) {
        if (seq === openSeq) Shell.toast("Couldn't open the clip: " + Shell.errorText(err), { kind: 'error' });
        return false;
      });
    }

    function closePlayer(silent) {
      if (!player) return;
      var p = player;
      player = null;
      if (p.unmount) p.unmount();
      layout();
      if (!silent) {
        if (mode === 'results') search.focus();
        else link.focus();
      }
    }

    // FILE_MISSING in the player: the same video again, at the nearest standard height.
    // Like any download it is watched, and shouldAutoOpen decides whether it opens.
    function downloadAgain(entry) {
      var height = P.downloadHeight(entry.height) || 1080;
      var p = inflight.run('again:' + entry.id, function () {
        // replacesEntryId: when done, main merges into or replaces this missing entry
        // (queue-view emits library:changed for the finished download).
        return suite.grabber.download({ url: entry.url, height: height, replacesEntryId: entry.id });
      });
      if (!p) return;
      p.then(function (id) {
        if (disposedMain) return;
        watchedJob = id;
        watchedVideoId = entry.videoId || null;
        // Silent: focusing the link field would make shouldAutoOpen choose the toast.
        closePlayer(true);
        Shell.toast('Downloading “' + (entry.title || 'the clip') + '” again', { kind: 'info' });
      }, function (err) {
        Shell.toast("Couldn't start the download: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    // Forgets the watched download: the user moved on to another link or a search,
    // so it must not take over the screen when it finishes.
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
        focusInField: F.isTextField(active),
        cardVideoId: mode === 'card' ? link.currentVideoId() : null,
        jobVideoId: job.videoId || watchedVideoId,
      });
      if (decision !== 'none') forgetWatchedDownload();
      if (!job.entryId) return 'none';
      if (decision === 'open') openPlayer(job.entryId, { auto: true });
      return decision;
    }

    // ---- Keys -------------------------------------------------------------
    // Ctrl+F or / focuses the search; Ctrl+V pastes a link into the link field
    // and probes it. Not from inside text fields (checkboxes and buttons are not
    // fields). Inside the player its own handler runs first and marks the event
    // handled, except for Ctrl+V, which must keep its native paste: pasteLink
    // ignores the second call of the same key press.
    function onKey(e) {
      if (e.defaultPrevented) return;
      var sheet = document.querySelector('.sheet-layer');
      if (sheet && !sheet.hidden) return;
      var t = e.target;
      var action = P.keyAction({
        key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey || e.metaKey, altKey: e.altKey, repeat: e.repeat,
        targetIsField: F.isTextField(t),
      }, 'slot');
      if (action === 'pasteLink') { link.pasteLink(); return; }
      if (action !== 'focusSearch') return;
      e.preventDefault();
      search.focus();
    }
    document.addEventListener('keydown', onKey);
    disposers.push(function () { document.removeEventListener('keydown', onKey); });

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
    // an older call never overwrites a newer one. `again`: a read already in
    // flight may predate the change, so one more read follows it.
    var ctxAgain = false;
    function refreshCtx(again) {
      if (ctxInFlight) { if (again) ctxAgain = true; return; }
      ctxInFlight = true;
      var seq = ++ctxSeq;
      F.withTimeout(suite.resolve.context(), CTX_TIMEOUT_MS).then(function (ctx) {
        if (seq === ctxSeq) store.set({ ctx: ctx });
      }, function (err) {
        if (seq !== ctxSeq) return;
        var timedOut = err && err.message === 'TIMEOUT';
        if (!timedOut) console.error('resolve.context failed', err);
        store.set({ ctx: { connected: false, timedOut: timedOut } });
      }).then(function () {
        ctxInFlight = false;
        if (ctxAgain && !disposedMain) { ctxAgain = false; refreshCtx(); }
      });
    }

    disposers.push(store.subscribe(function (state, patch) {
      if (!('ctx' in patch)) return;
      renderCtx(state.ctx);
      var c = state.ctx;
      if (c && c.connected && !c.stale && c.projectName != null) CG.checkLegacyBin(suite, c.projectName);
    }));

    var timer = setInterval(function () { if (document.hasFocus()) refreshCtx(); }, POLL_MS);
    disposers.push(function () { clearInterval(timer); });
    // The bridge shares one in-flight read, so this second poll stays cheap.
    var unfocusedTimer = setInterval(function () {
      if (player && !document.hasFocus() && document.visibilityState === 'visible') refreshCtx();
    }, UNFOCUSED_POLL_MS);
    disposers.push(function () { clearInterval(unfocusedTimer); });
    function onFocus() { refreshCtx(); link.checkClipboard(); }
    window.addEventListener('focus', onFocus);
    disposers.push(function () { window.removeEventListener('focus', onFocus); });

    // ---- Start ----------------------------------------------------------
    layout();
    renderCtx(null);
    statusText.textContent = 'Checking Resolve…';
    refreshCtx();
    link.checkClipboard();
    search.focus();
    openPlayerHook = openPlayer;
    var pending = takePendingOpen();
    if (pending) openPlayer(pending.entryId).then(pending.resolve);

    return function unmount() {
      openSeq++;
      disposedMain = true;
      if (openPlayerHook === openPlayer) openPlayerHook = null;
      closePlayer(true);
      disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
    };
  }

  function mount(el, suite) {
    var store = CG.createStore(suite);
    var unmountInner = null;
    var disposed = false;
    // The settings sheet saved something: the link card follows (Save to, quality).
    var offSettings = Shell.on('settings:changed', function (s) { store.set({ settings: s }); });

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
      offSettings();
      if (typeof unmountInner === 'function') unmountInner();
    };
  }

  Shell.registerApp({
    id: 'clip-grabber',
    name: 'Clip Grabber',
    icon: 'grab',
    mount: mount,
  });
})();
