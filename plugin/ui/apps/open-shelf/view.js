'use strict';

// Open Shelf main screen, the coordinator: the header (Browse sites, Credits, the Resolve
// project and timeline), the search (search-view.js) with the paste-a-link field and the
// timeline slot readout, the download queue (above the results, or under an open page), and the page that
// opens over the grid: a result's detail (detail-view.js) or a player
// (place-panel.js mountShelfPlayer). Going back restores the grid's scroll position.
// It also opens the capture dialog for files caught in the browser panel (one at a time,
// from OS.captureInbox) and owns the Esc, Ctrl+F and "/" keys. Registers the app.
//
// The player hook: OpenShelf.registerPlayer(fn) -> unregister. The coordinator registers
// its own player; fn(entryId, {auto, resultId, category}) opens a library entry in it.
// OpenShelf.openPlayer(entryId) opens a library entry in that player (for the Library,
// which switches the rail to Open Shelf first): called before the main screen is mounted,
// it waits for the mount, up to PENDING_MS.
// R25: the downloads started from the detail view are watched; only the newest of them
// opens the player by itself when it finishes, the others offer Open.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var L = globalThis.OpenShelfLogic;
  var CG = globalThis.ClipGrabber;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var CTX_POLL_MS = 3000;
  var CTX_TIMEOUT_MS = 5000;
  var PENDING_MS = 10000;
  var player = null;
  var pendingOpen = null; // {entryId, at} waiting for the main screen

  OS.registerPlayer = function (fn) {
    player = typeof fn === 'function' ? fn : null;
    return function () { if (player === fn) player = null; };
  };

  OS.openPlayer = function (entryId) {
    if (player) { player(entryId, { auto: false }); return; }
    pendingOpen = { entryId: entryId, at: Date.now() };
  };

  function takePendingOpen() {
    var p = pendingOpen;
    pendingOpen = null;
    return p && Date.now() - p.at <= PENDING_MS ? p : null;
  }

  // "Browse sites ▾": a menu of the sites the browser panel opens.
  function createBrowseMenu(suite) {
    var btn = h('button', { class: 'btn btn--md os-head-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
      Shell.icon('external', 14, 2), h('span', { text: 'Browse sites' }), h('span', { class: 'os-caret', 'aria-hidden': 'true', text: '▾' }));
    function itemFor(s) {
      var it = h('button', { class: 'os-menu-item', type: 'button', role: 'menuitem', tabindex: '-1', text: s[1] });
      it.addEventListener('click', function () {
        close(true);
        suite.shelf.browse(s[0]).catch(function (err) { Shell.toast("Couldn't open " + s[1] + ': ' + Shell.errorText(err), { kind: 'error' }); });
      });
      return it;
    }
    var items = L.browseMenuSites(null).map(itemFor);
    var menu = h('div', { class: 'os-menu', role: 'menu', 'aria-label': 'Browse sites', hidden: true }, items);
    var el = h('div', { class: 'os-menu-wrap' }, btn, menu);
    // Main says which sites are available (LottieFiles only once its renderer is installed).
    if (suite.shelf.browseSites) {
      suite.shelf.browseSites().then(function (ids) {
        var next = L.browseMenuSites(ids).map(itemFor);
        if (!next.length) return;
        items.forEach(function (it) { it.remove(); });
        items = next;
        items.forEach(function (it) { menu.appendChild(it); });
      }, function () { /* keep the default list */ });
    }
    function open() {
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      items[0].focus();
      document.addEventListener('pointerdown', onOutside, true);
    }
    function close(refocus) {
      if (menu.hidden) return;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onOutside, true);
      if (refocus) btn.focus();
    }
    function onOutside(e) { if (!el.contains(e.target)) close(false); }
    btn.addEventListener('click', function () { if (menu.hidden) open(); else close(true); });
    menu.addEventListener('keydown', function (e) {
      var i = items.indexOf(document.activeElement);
      var next = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); return; }
      if (next === null) return;
      e.preventDefault();
      items[(next + items.length) % items.length].focus();
    });
    return { el: el, dispose: function () { close(false); } };
  }

  function mountMain(root, suite, data) {
    var disposers = [];
    var disposed = false;
    var sources = data.sources;
    var settings = data.settings;
    var store = CG.createStore(suite);
    store.set({ settings: settings, ctx: null });
    var page = null; // {kind: 'detail'|'player', item?, entryId?, unmount}
    var openSeq = 0;
    var savedScroll = 0;
    var watched = new Map(); // jobId -> item: downloads started from the detail view (R25)
    var newestWatched = null;
    var dialog = null; // {source, close}: the capture dialog on screen
    var closeCredits = null; // the open Credits panel's close()
    var lastProject;

    // ---- Header
    var ctxDot = h('span', { class: 'ctx-dot', 'aria-hidden': 'true' });
    var ctxProject = h('span', { class: 'ctx-name', text: 'Checking Resolve…' });
    var ctxSep = h('span', { class: 'ctx-sep', 'aria-hidden': 'true', text: '/', hidden: true });
    var ctxTimeline = h('span', { class: 'ctx-name', hidden: true });
    var back = h('button', { class: 'back-link', type: 'button', hidden: true },
      h('span', { 'aria-hidden': 'true', text: '← ' }), 'Back to results');
    var browse = createBrowseMenu(suite);
    disposers.push(browse.dispose);
    var creditCount = h('span', { class: 'os-count', hidden: true });
    var creditsBtn = h('button', { class: 'btn btn--md os-head-btn', type: 'button', title: 'Credits for this project' },
      h('span', { text: 'Credits' }), creditCount);
    var header = h('header', { class: 'os-header' },
      h('h1', { class: 'os-title', text: 'Open Shelf' }), back, browse.el, creditsBtn,
      h('div', { class: 'ctx-chip', title: 'Current Resolve project and timeline' }, ctxDot, ctxProject, ctxSep, ctxTimeline));

    // ---- Paste a link, slot readout
    var pasteIn = h('input', { id: 'os-paste', class: 'url-input', type: 'text', placeholder: 'Paste a file link (https)',
      autocomplete: 'off', spellcheck: 'false', maxlength: '2000' });
    var pasteField = h('div', { class: 'url-field os-paste' },
      h('label', { for: 'os-paste', class: 'visually-hidden', text: 'Paste a file link' }), Shell.icon('link', 14, 2), pasteIn);
    var slotPill = h('div', { class: 'os-slot-pill', hidden: true },
      h('span', { class: 'os-slot-dot', 'aria-hidden': 'true' }), h('span', { class: 'os-slot-text' }));

    // ---- Parts. The queue sits above the results on the grid (R25) and under an open page.
    var gridQueueSlot = h('div', { class: 'os-queue-slot' });
    var search = OS.createSearchView(suite, {
      sources: sources, onOpen: openDetail, scroller: function () { return root; }, fieldAside: pasteField, footLead: slotPill,
      beforeResults: gridQueueSlot, onCategory: function () { renderSlotPill(); },
    });
    disposers.push(search.dispose);
    var queue = OS.createQueue(suite, { onFinished: onFinished, openAction: openAction });
    disposers.push(queue.dispose);
    var pageSlot = h('div', { class: 'os-detail-slot' });
    var pageHost = h('div', { class: 'os-detail-host', hidden: true }, pageSlot);
    gridQueueSlot.appendChild(queue.el);
    root.appendChild(h('div', { class: 'os' }, header, search.el, pageHost));

    // ---- The page over the grid: a detail or a player
    function showPage(next) {
      var wasOpen = !!page;
      closePage(true, true);
      if (!wasOpen) savedScroll = root.scrollTop;
      search.setPaused(true);
      search.el.hidden = true;
      pageHost.hidden = false;
      pageHost.appendChild(queue.el);
      back.hidden = false;
      root.scrollTop = 0;
      page = next;
      page.unmount = next.mount(pageSlot);
    }

    function closePage(silent, keepHidden) {
      if (!page) return;
      var d = page;
      page = null;
      try { d.unmount(); } catch (err) { console.error(err); }
      OS.stopPreview();
      if (keepHidden) return;
      pageHost.hidden = true;
      gridQueueSlot.appendChild(queue.el);
      search.el.hidden = false;
      back.hidden = true;
      root.scrollTop = savedScroll;
      search.setPaused(false);
      if (silent) return;
      if (d.kind === 'detail') search.focusCard(d.item.resultId);
      else search.focus();
    }
    back.addEventListener('click', function () { openSeq++; closePage(false); });

    function refreshData() {
      return Promise.all([suite.settings.get(), suite.shelf.sources()]).then(function (r) {
        settings = r[0] || settings;
        sources = r[1] || sources;
        store.set({ settings: settings });
      }, function (err) { console.error('Open Shelf: refreshing settings failed', err); });
    }

    function openDetail(item) {
      var seq = ++openSeq;
      // Fresh settings (Save to, the shared folder) and sources (the Freesound login).
      refreshData().then(function () {
        if (seq !== openSeq || disposed) return;
        showPage({ kind: 'detail', item: item, mount: function (slot) {
          return OS.mountDetail(slot, suite, item, { settings: settings, sources: sources, onDownloadStarted: onDownloadStarted });
        } });
        back.focus();
      });
    }

    function sourceName(id) {
      var s = (sources || []).filter(function (x) { return x.id === id; })[0];
      if (s) return s.name;
      var site = L.BROWSE_SITES.filter(function (x) { return x[0] === id; })[0];
      return site ? site[1] : id;
    }

    // how: {auto, resultId, category} (the hook's argument; the player is the same either way).
    function openPlayer(entryId) {
      var seq = ++openSeq;
      Promise.all([suite.library.get(entryId), refreshData()]).then(function (r) {
        var entry = r[0];
        if (seq !== openSeq || disposed) return;
        if (!entry) { Shell.toast("That file isn't in the library any more.", { kind: 'warn' }); return; }
        showPage({ kind: 'player', entryId: entryId, mount: function (slot) {
          var p = OS.mountShelfPlayer(slot, suite, store, entry, {
            onClose: function () { if (page && page.kind === 'player') { openSeq++; closePage(false); } },
            refreshContext: refreshCtx, focusSearch: function () { openSeq++; closePage(true); search.focus(); },
            pasteLink: function () { pasteIn.focus(); }, sourceName: sourceName,
          });
          return p.unmount;
        } });
      }, function (err) {
        if (seq === openSeq) Shell.toast("Couldn't open the player: " + Shell.errorText(err), { kind: 'error' });
      });
    }
    disposers.push(OS.registerPlayer(openPlayer));
    // The settings sheet saved something, or a source changed (a key, a switch, the login).
    disposers.push(Shell.on('settings:changed', function (s) { settings = s; store.set({ settings: s }); }));
    disposers.push(Shell.on('sources:changed', function () { refreshData(); }));

    // ---- Downloads
    function onDownloadStarted(jobId, item) {
      watched.set(jobId, item);
      newestWatched = jobId;
    }

    function openInPlayer(entryId, how) {
      if (!player) return;
      try { player(entryId, how); } catch (err) { console.error('Open Shelf player failed', err); }
    }

    function openAction(job) {
      if (!player || !job.entryId) return null;
      var entryId = job.entryId;
      return { label: 'Open', title: 'Open in the player to place it', onClick: function () { openInPlayer(entryId, { auto: false }); } };
    }

    // The newest watched download opens the player by itself, unless the user is typing
    // somewhere else (the search or the paste field) or has a dialog open.
    function mayAutoOpen() {
      if (dialog) return false;
      if (page && page.kind === 'detail') return true;
      return !F.isTextField(document.activeElement);
    }

    function onFinished(job) {
      var title = job.title || 'The download';
      var mine = watched.get(job.id) || null;
      watched.delete(job.id);
      var newest = job.id === newestWatched;
      if (newest) newestWatched = null;
      if (job.status === 'error') {
        Shell.toast(title + ': ' + (job.message || 'download failed'), { kind: 'error' });
        return;
      }
      if (job.status !== 'done') return;
      Shell.emit('library:changed', { reason: 'download' });
      if (mine && newest && player && job.entryId && mayAutoOpen()) {
        openInPlayer(job.entryId, { auto: true, resultId: mine.resultId, category: mine.category });
        Shell.toast('Saved “' + title + '”', { kind: 'success' });
        return;
      }
      Shell.toast('Saved “' + title + '” to your library', { kind: 'success', action: openAction(job) });
    }

    // ---- Captures and pasted links: one dialog at a time, from the session-wide inbox
    // (capture-dialog.js), which keeps what arrived while Open Shelf was closed.
    function drainCaptures() {
      if (disposed || dialog) return;
      var source = OS.captureInbox.next();
      if (!source) return;
      dialog = { source: source, close: null };
      dialog.close = OS.openCaptureDialog(suite, source, { settings: settings, onClose: function () {
        dialog = null;
        drainCaptures();
      } });
    }
    disposers.push(OS.captureInbox.attach(drainCaptures));

    function pasteLink() {
      var text = pasteIn.value.trim();
      if (!text) return;
      var guess = L.linkGuess(text);
      if (!guess) { Shell.toast("That doesn't look like a web link.", { kind: 'warn' }); return; }
      if (!guess.https) { Shell.toast('Only https links can be added.', { kind: 'warn' }); return; }
      pasteIn.value = '';
      OS.captureInbox.add({ kind: 'paste', url: text, guess: guess });
    }
    pasteIn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); pasteLink(); }
    });
    // A pasted link opens the dialog straight away.
    pasteIn.addEventListener('paste', function () { setTimeout(function () { if (!disposed && L.linkGuess(pasteIn.value)) pasteLink(); }, 0); });

    // ---- Credits
    var creditsSeq = 0;
    function refreshCredits() {
      var seq = ++creditsSeq;
      suite.shelf.credits().then(function (r) {
        if (disposed || seq !== creditsSeq) return;
        var n = L.creditItems(r).length;
        creditCount.textContent = String(n);
        creditCount.hidden = !n;
        creditsBtn.setAttribute('aria-label', n ? 'Credits, ' + n + (n === 1 ? ' line' : ' lines') : 'Credits');
      }, function (err) { console.error('Open Shelf: reading credits failed', err); });
    }
    creditsBtn.addEventListener('click', function () {
      var c = store.state.ctx;
      closeCredits = OS.openCredits(suite, { projectName: c && c.projectName, onClose: function () { closeCredits = null; refreshCredits(); } });
    });
    disposers.push(Shell.on('openshelf:placed', refreshCredits));

    // ---- Keys: Esc goes back; Ctrl+F or / (outside text fields) searches.
    function onKey(e) {
      if (e.defaultPrevented) return;
      var sheet = document.querySelector('.sheet-layer');
      if ((sheet && !sheet.hidden) || document.querySelector('.confirm-layer, .os-cap-layer, .os-cr-layer')) return;
      if (e.key === 'Escape' && page && !F.isTextField(e.target)) {
        e.preventDefault();
        openSeq++;
        closePage(false);
        return;
      }
      var ctrlF = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'f' || e.key === 'F');
      var slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !F.isTextField(e.target);
      if (!ctrlF && !slash) return;
      e.preventDefault();
      openSeq++;
      closePage(true);
      search.focus();
    }
    document.addEventListener('keydown', onKey);
    disposers.push(function () { document.removeEventListener('keydown', onKey); });

    // ---- Resolve project and timeline
    var ctxBusy = false;
    function refreshCtx() {
      if (ctxBusy || disposed) return;
      ctxBusy = true;
      F.withTimeout(suite.resolve.context(), CTX_TIMEOUT_MS).then(renderCtx, function (err) {
        renderCtx({ connected: false, timedOut: !!(err && err.message === 'TIMEOUT') });
      }).then(function () { ctxBusy = false; });
    }
    function renderCtx(ctx) {
      if (disposed) return;
      var connected = !!(ctx && ctx.connected && ctx.projectName != null);
      ctxDot.className = 'ctx-dot' + (connected ? ' is-ok' : ' is-off');
      ctxProject.textContent = connected ? ctx.projectName
        : ctx && ctx.timedOut ? 'Resolve not responding'
        : ctx && ctx.connected ? 'No project open' : 'Resolve not connected';
      ctxSep.hidden = !connected;
      ctxTimeline.hidden = !connected;
      ctxTimeline.textContent = connected ? (ctx.timeline ? ctx.timeline.name : 'No timeline') : '';
      store.set({ ctx: ctx });
      renderSlotPill();
      var project = connected ? ctx.projectName : null;
      if (project !== lastProject) { lastProject = project; refreshCredits(); }
    }
    // The track named is the one the current tab's media goes to: A for music and SFX,
    // V for videos and images, none for GIFs and stickers (they go on top).
    function renderSlotPill() {
      var c = store.state.ctx;
      var tl = c && c.connected && c.projectName != null ? c.timeline : null;
      var slot = P.modeFor({ timeline: tl }) === 'slot';
      slotPill.hidden = !tl;
      slotPill.classList.toggle('is-slot', slot);
      var cat = search.category();
      var track = L.isAudio(cat) ? 'audio' : cat === 'gif' || cat === 'sticker' ? false : 'video';
      var r = slot ? P.slotReadout(tl, { track: track }) : null;
      slotPill.lastChild.textContent = slot ? 'In/Out set · ' + r.range + ' · ' + r.detail : 'No In/Out on the timeline — Place puts it at the playhead';
    }
    var timer = setInterval(function () { if (document.hasFocus()) refreshCtx(); }, CTX_POLL_MS);
    disposers.push(function () { clearInterval(timer); });
    window.addEventListener('focus', refreshCtx);
    disposers.push(function () { window.removeEventListener('focus', refreshCtx); });
    refreshCtx();
    search.focus();
    var pending = takePendingOpen();
    if (pending) openPlayer(pending.entryId);

    return function unmount() {
      disposed = true;
      openSeq++;
      // The capture on screen goes back to the inbox (a pasted link is dropped); the
      // dialog and the Credits panel close with the app.
      if (dialog) {
        var d = dialog;
        if (d.source.kind === 'capture') OS.captureInbox.putBack(d.source);
        d.close();
      }
      if (closeCredits) closeCredits();
      closePage(true);
      disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
    };
  }

  function mount(el, suite) {
    var disposed = false;
    var unmountInner = null;
    var waiting = h('p', { class: 'os-loading' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Opening Open Shelf…');
    el.appendChild(waiting);
    Promise.all([suite.shelf.sources(), suite.settings.get()]).then(function (r) {
      if (disposed) return;
      Shell.clear(el);
      unmountInner = mountMain(el, suite, { sources: Array.isArray(r[0]) ? r[0] : [], settings: r[1] || {} });
    }, function (err) {
      if (disposed) return;
      Shell.clear(el);
      el.appendChild(h('p', { class: 'shell-error', text: 'Open Shelf could not start: ' + Shell.errorText(err) }));
    });
    return function () {
      disposed = true;
      if (typeof unmountInner === 'function') unmountInner();
    };
  }

  Shell.registerApp({ id: 'open-shelf', name: 'Open Shelf', icon: 'shelf', mount: mount });
})();
