'use strict';

// Open Shelf main screen, the coordinator: the header (with the Resolve project and
// timeline), the search (search-view.js) and the result detail (detail-view.js), which
// opens over the grid and goes back to the same scroll position. It owns the download
// queue, the toasts when a download finishes, and the Esc, Ctrl+F and "/" keys.
// Registers the app.
//
// The player is Task 18's: it registers itself with
//   OpenShelf.registerPlayer(fn) -> unregister
// and fn(entryId, {auto, resultId, category}) is called when the download the user
// started from the detail view finishes (auto: true), or when they click Open on a
// finished queue row or toast (auto: false). Until a player is registered a finished
// download only says it was saved.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var CTX_POLL_MS = 3000;
  var CTX_TIMEOUT_MS = 5000;
  var player = null;

  OS.registerPlayer = function (fn) {
    player = typeof fn === 'function' ? fn : null;
    return function () { if (player === fn) player = null; };
  };

  function mountMain(root, suite, data) {
    var disposers = [];
    var disposed = false;
    var sources = data.sources;
    var settings = data.settings;
    var detail = null; // {item, unmount}
    var openSeq = 0;
    var savedScroll = 0;
    var watched = null; // {jobId, item}: the download started from the detail view

    // ---- Header
    var ctxDot = h('span', { class: 'ctx-dot', 'aria-hidden': 'true' });
    var ctxProject = h('span', { class: 'ctx-name', text: 'Checking Resolve…' });
    var ctxSep = h('span', { class: 'ctx-sep', 'aria-hidden': 'true', text: '/', hidden: true });
    var ctxTimeline = h('span', { class: 'ctx-name', hidden: true });
    var back = h('button', { class: 'back-link', type: 'button', hidden: true },
      h('span', { 'aria-hidden': 'true', text: '← ' }), 'Back to results');
    var header = h('header', { class: 'os-header' },
      h('h1', { class: 'os-title', text: 'Open Shelf' }), back,
      h('div', { class: 'ctx-chip', title: 'Current Resolve project and timeline' }, ctxDot, ctxProject, ctxSep, ctxTimeline));

    // ---- Parts
    var search = OS.createSearchView(suite, { sources: sources, onOpen: openDetail, scroller: function () { return root; } });
    disposers.push(search.dispose);
    var queue = OS.createQueue(suite, { onFinished: onFinished, openAction: openAction });
    disposers.push(queue.dispose);
    var detailSlot = h('div', { class: 'os-detail-slot' });
    var detailHost = h('div', { class: 'os-detail-host', hidden: true }, detailSlot, queue.el);
    root.appendChild(h('div', { class: 'os' }, header, search.el, detailHost));

    // ---- Detail over the grid
    function openDetail(item) {
      var seq = ++openSeq;
      // Fresh settings (Save to, the shared folder) and sources (the Freesound login).
      Promise.all([suite.settings.get(), suite.shelf.sources()]).then(function (r) {
        settings = r[0] || settings;
        sources = r[1] || sources;
      }, function (err) { console.error('Open Shelf: refreshing settings failed', err); }).then(function () {
        if (seq !== openSeq || disposed) return;
        closeDetail(true);
        savedScroll = root.scrollTop;
        search.setPaused(true);
        search.el.hidden = true;
        detailHost.hidden = false;
        back.hidden = false;
        root.scrollTop = 0;
        detail = {
          item: item,
          unmount: OS.mountDetail(detailSlot, suite, item, { settings: settings, sources: sources, onDownloadStarted: onDownloadStarted }),
        };
        back.focus();
      });
    }

    function closeDetail(silent) {
      if (!detail) return;
      var d = detail;
      detail = null;
      d.unmount();
      OS.stopPreview();
      detailHost.hidden = true;
      search.el.hidden = false;
      back.hidden = true;
      root.scrollTop = savedScroll;
      search.setPaused(false);
      if (!silent) search.focusCard(d.item.resultId);
    }
    back.addEventListener('click', function () { openSeq++; closeDetail(false); });

    // ---- Downloads
    function onDownloadStarted(jobId, item) {
      watched = { jobId: jobId, item: item };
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

    function onFinished(job) {
      var title = job.title || 'The download';
      if (job.status === 'error') {
        Shell.toast(title + ': ' + (job.message || 'download failed'), { kind: 'error' });
        return;
      }
      if (job.status !== 'done') return;
      Shell.emit('library:changed', { reason: 'download' });
      var mine = watched && watched.jobId === job.id ? watched : null;
      if (mine) watched = null;
      if (mine && player && job.entryId) {
        openInPlayer(job.entryId, { auto: true, resultId: mine.item.resultId, category: mine.item.category });
        Shell.toast('Saved “' + title + '”', { kind: 'success' });
        return;
      }
      Shell.toast('Saved “' + title + '” to your library', { kind: 'success', action: openAction(job) });
    }

    // ---- Keys: Esc goes back; Ctrl+F or / (outside text fields) searches.
    function onKey(e) {
      if (e.defaultPrevented) return;
      var sheet = document.querySelector('.sheet-layer');
      if ((sheet && !sheet.hidden) || document.querySelector('.confirm-layer')) return;
      if (e.key === 'Escape' && detail && !F.isTextField(e.target)) {
        e.preventDefault();
        openSeq++;
        closeDetail(false);
        return;
      }
      var ctrlF = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'f' || e.key === 'F');
      var slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !F.isTextField(e.target);
      if (!ctrlF && !slash) return;
      e.preventDefault();
      openSeq++;
      closeDetail(true);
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
    }
    var timer = setInterval(function () { if (document.hasFocus()) refreshCtx(); }, CTX_POLL_MS);
    disposers.push(function () { clearInterval(timer); });
    window.addEventListener('focus', refreshCtx);
    disposers.push(function () { window.removeEventListener('focus', refreshCtx); });
    refreshCtx();
    search.focus();

    return function unmount() {
      disposed = true;
      openSeq++;
      closeDetail(true);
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
