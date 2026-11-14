'use strict';

// Clip Grabber queue rows and the Recent strip.
// createQueueView(suite, store, {offsetFor(videoId)}) -> {queueEl, recentEl, render, dispose}
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var ACTIVE = { downloading: 1, converting: 1, importing: 1 };
  var FINISHED = { done: 1, error: 1, cancelled: 1 };
  var RECENT_COUNT = 4;
  var TICK_MS = 30000; // refreshes the "4 min ago" labels
  var CLICK_HOLD_MS = 700; // swallow the second click of a double-click

  function thumbImg(url) {
    if (!url || !/^https:\/\//.test(url)) return null;
    var img = h('img', { alt: '', src: url, referrerpolicy: 'no-referrer', draggable: 'false', loading: 'lazy' });
    img.addEventListener('error', function () { img.remove(); });
    return img;
  }

  function createQueueView(suite, store, opts) {
    var jobs = [];
    var rows = new Map(); // id -> row parts
    var prevStatus = new Map();
    var finishedAt = new Map();
    var progress = F.createProgressTracker();
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var placedAgain = new Set(); // job ids whose "Place on" chip already queued a job
    var primed = false; // no toasts for jobs already finished when we mounted

    var list = h('div', { class: 'queue-list' });
    var queueEl = h('section', { class: 'queue', 'aria-labelledby': 'cg-queue-h', hidden: true },
      h('h3', { id: 'cg-queue-h', class: 'section-label', text: 'Queue' }), list);

    var grid = h('div', { class: 'recent-grid' });
    var recentEl = h('section', { class: 'recent', 'aria-labelledby': 'cg-recent-h', hidden: true },
      h('div', { class: 'section-head' },
        h('h3', { id: 'cg-recent-h', class: 'section-label', text: 'Recent' }),
        h('span', { class: 'section-hint', text: 'Click to import again — no re-download. Right-click to show the file.' })),
      grid);

    // ---- Actions --------------------------------------------------------
    // Marks a button busy while its request runs. aria-disabled (not disabled)
    // keeps keyboard focus on it.
    function setBusy(el, on) {
      if (!el) return;
      if (on) { el.setAttribute('aria-busy', 'true'); el.setAttribute('aria-disabled', 'true'); }
      else { el.removeAttribute('aria-busy'); el.removeAttribute('aria-disabled'); }
    }

    // Runs placeAgain at most once at a time per key. Resolves true when a job was queued.
    function placeAgain(key, el, args, label, timelineName) {
      var p = inflight.run(key, function () {
        setBusy(el, true);
        return suite.grabber.placeAgain(args);
      });
      if (!p) return Promise.resolve(false);
      return p.then(function () { return true; }, function (err) {
        var m = Shell.errorText(err);
        if (m === 'SWITCH_TIMELINE') {
          Shell.toast('Switch to ' + (timelineName || 'that timeline') + ' first, then click again', { kind: 'warn' });
        } else {
          Shell.toast("Couldn't " + label + ': ' + m, { kind: 'error' });
        }
        return false;
      }).then(function (ok) {
        setTimeout(function () { if (!inflight.busy(key)) setBusy(el, false); }, CLICK_HOLD_MS + 20);
        return ok;
      });
    }

    // TIMELINE_CHANGED: place on the timeline the job was meant for, once the
    // user is back on it (the main process checks expectTimelineId). Once that
    // queued a job, the chip stays done so it cannot place the clip twice.
    function placeJobAgain(job, el) {
      if (placedAgain.has(job.id)) return;
      placeAgain('job:' + job.id, el, {
        videoId: job.videoId,
        height: job.height,
        offsetSec: job.offsetSec || 0,
        expectTimelineId: job.timelineId || undefined,
      }, 'place the clip', job.timelineName).then(function (ok) {
        if (!ok) return;
        placedAgain.add(job.id);
        var r = rows.get(job.id);
        if (r) { r.chipKey = null; render(); }
      });
    }

    // PROJECT_CHANGED: the file is saved but was not imported. Import it (from
    // history) once the project it was meant for is open again.
    function projectOpen(name) {
      var ctx = store.state.ctx;
      return !!(ctx && ctx.connected && name != null && ctx.projectName === name);
    }
    function importJobInto(job, el, projectName) {
      if (placedAgain.has(job.id)) return;
      if (!projectOpen(projectName)) {
        Shell.toast('Open ' + (projectName || 'that project') + ' first', { kind: 'warn' });
        return;
      }
      placeAgain('job:' + job.id, el, {
        videoId: job.videoId,
        height: job.height,
        offsetSec: job.offsetSec || 0,
      }, 'import the clip').then(function (ok) {
        if (!ok) return;
        placedAgain.add(job.id);
        var r = rows.get(job.id);
        if (r) { r.chipKey = null; render(); }
      });
    }

    // FILE_MISSING: the history file is gone; download the same video again.
    function downloadJobAgain(job, el) {
      if (placedAgain.has(job.id) || !job.url) return;
      var p = inflight.run('dl:' + job.id, function () {
        setBusy(el, true);
        return suite.grabber.enqueue({
          url: job.url,
          quality: F.requeueQuality(job.height),
          offsetSec: job.offsetSec || 0,
          importToResolve: true,
        });
      });
      if (!p) return;
      p.then(function () {
        placedAgain.add(job.id);
        var r = rows.get(job.id);
        if (r) { r.chipKey = null; render(); }
      }, function (err) {
        Shell.toast("Couldn't start the download: " + Shell.errorText(err), { kind: 'error' });
      }).then(function () {
        setTimeout(function () { if (!inflight.busy('dl:' + job.id)) setBusy(el, false); }, CLICK_HOLD_MS + 20);
      });
    }

    function syncImportButton(btn, projectName) {
      var open = projectOpen(projectName);
      btn.setAttribute('aria-disabled', open ? 'false' : 'true');
      btn.classList.toggle('is-waiting', !open);
      btn.title = open ? 'Import the saved file into ' + projectName
        : 'Open ' + (projectName || 'that project') + ' in Resolve first';
    }

    function reveal(filePath) {
      suite.shell.reveal(filePath).catch(function (err) {
        Shell.toast("Couldn't show the file: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    // ---- Rows -----------------------------------------------------------
    function makeRow(job) {
      var r = {};
      r.thumb = h('div', { class: 'q-thumb', 'aria-hidden': 'true' });
      r.title = h('span', { class: 'q-title' });
      r.meta = h('span', { class: 'q-meta' });
      r.fill = h('div', { class: 'q-fill' });
      r.bar = h('div', { class: 'q-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, r.fill);
      r.chipSlot = h('div', { class: 'q-chip-slot' });
      r.cancel = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Cancel download' }, Shell.icon('x', 14, 2));
      r.cancel.addEventListener('click', function () {
        r.cancel.disabled = true;
        suite.grabber.cancel(r.id).catch(function (err) {
          r.cancel.disabled = false;
          Shell.toast("Couldn't cancel: " + Shell.errorText(err), { kind: 'error' });
        });
      });
      r.el = h('div', { class: 'q-row' }, r.thumb,
        h('div', { class: 'q-main' }, h('div', { class: 'q-line' }, r.title, r.meta), r.bar),
        r.chipSlot, r.cancel);
      r.id = job.id;
      r.thumbUrl = undefined;
      r.chipKey = null;
      r.pass = 1;
      return r;
    }

    function qualityText(job, extra) {
      return job.height ? job.height + 'p' : extra.qualityLabel || null;
    }

    function metaText(job, extra, pct) {
      var s = job.status;
      if (s === 'downloading') {
        if (pct == null && job.speedBps == null) return 'Starting…';
        return [job.percent != null ? Math.floor(job.percent) + '%' : null, F.speed(job.speedBps), F.eta(job.etaSec)]
          .filter(Boolean).join(' · ');
      }
      if (s === 'converting') return job.percent != null ? Math.floor(job.percent) + '% · converting for Resolve' : 'Converting for Resolve';
      if (s === 'importing') return 'Importing into Resolve';
      if (s === 'queued') return qualityText(job, extra) || '';
      var when = finishedAt.has(job.id) ? F.ago(finishedAt.get(job.id), Date.now()) : null;
      return [qualityText(job, extra), when].filter(Boolean).join(' · ');
    }

    function updateRow(r, job) {
      var extra = store.state.jobExtras.get(job.id) || {};
      var title = job.title || 'Untitled video';
      if (r.title.textContent !== title) { r.title.textContent = title; r.title.title = title; }
      if (r.thumbUrl !== job.thumbnail) {
        r.thumbUrl = job.thumbnail;
        Shell.clear(r.thumb);
        var img = thumbImg(job.thumbnail);
        if (img) r.thumb.appendChild(img);
      }

      var active = !!ACTIVE[job.status];
      var st = active ? progress.update(job.id, job.status, job.percent) : null;
      var pct = st ? st.max : null;
      var pass = st ? st.pass : 1;
      r.bar.hidden = !active;
      r.bar.setAttribute('aria-label', 'Progress: ' + title);
      if (active) {
        var indeterminate = pct == null;
        r.bar.classList.toggle('is-indeterminate', indeterminate);
        if (pass !== r.pass) {
          // A new pass jumps back without animating backwards.
          r.pass = pass;
          r.fill.style.transition = 'none';
          r.fill.style.width = indeterminate ? '' : pct + '%';
          void r.fill.offsetWidth;
          r.fill.style.transition = '';
        }
        r.fill.style.width = indeterminate ? '' : pct + '%';
        if (indeterminate) r.bar.removeAttribute('aria-valuenow');
        else r.bar.setAttribute('aria-valuenow', String(Math.round(pct)));
      }
      var m = metaText(job, extra, pct);
      if (r.meta.textContent !== m) r.meta.textContent = m;

      r.cancel.hidden = !!FINISHED[job.status];
      if (FINISHED[job.status]) r.cancel.disabled = false;

      var chip = F.resultChip(job, pass);
      if (chip.action && placedAgain.has(job.id)) {
        chip = { kind: 'neutral', text: 'Sent to the queue',
          tooltip: chip.action === 'placeAgain' ? 'A new row places this clip again' : 'A new row handles this clip' };
      }
      var key = chip.kind + '|' + chip.text + '|' + (chip.tooltip || '');
      if (key !== r.chipKey) {
        r.chipKey = key;
        Shell.clear(r.chipSlot);
        r.importBtn = null;
        if (chip.action === 'placeAgain') {
          var b = h('button', { class: 'chip chip--action', type: 'button', text: chip.text, title: chip.tooltip });
          b.addEventListener('click', function () { placeJobAgain(job, b); });
          r.chipSlot.appendChild(b);
        } else if (chip.action === 'downloadAgain') {
          var d = h('button', { class: 'chip chip--action', type: 'button', text: chip.text, title: chip.tooltip });
          d.addEventListener('click', function () { downloadJobAgain(job, d); });
          r.chipSlot.appendChild(d);
        } else if (chip.action === 'importInto') {
          var imp = h('button', { class: 'chip chip--action', type: 'button', text: chip.actionText });
          imp.addEventListener('click', function () { importJobInto(job, imp, chip.projectName); });
          r.importBtn = { el: imp, projectName: chip.projectName };
          r.chipSlot.appendChild(h('span', { class: 'chip chip--' + chip.kind, text: chip.text, title: chip.tooltip || null }));
          r.chipSlot.appendChild(imp);
        } else {
          r.chipSlot.appendChild(h('span', { class: 'chip chip--' + chip.kind, text: chip.text, title: chip.tooltip || null }));
        }
      }
      if (r.importBtn) syncImportButton(r.importBtn.el, r.importBtn.projectName);
    }

    // Active and queued jobs first, in queue order; then finished, newest first.
    function ordered() {
      var open = jobs.filter(function (j) { return !FINISHED[j.status]; });
      var done = jobs.filter(function (j) { return FINISHED[j.status]; }).reverse();
      done.sort(function (a, b) { return (finishedAt.get(b.id) || 0) - (finishedAt.get(a.id) || 0); });
      return open.concat(done);
    }

    function render() {
      var order = ordered();
      var seen = new Set();
      order.forEach(function (job) {
        seen.add(job.id);
        var r = rows.get(job.id);
        if (!r) { r = makeRow(job); rows.set(job.id, r); }
        updateRow(r, job);
      });
      rows.forEach(function (r, id) {
        if (!seen.has(id)) { r.el.remove(); rows.delete(id); progress.forget(id); }
      });
      // Re-append only when the order changed, so focus inside a row survives.
      var want = order.map(function (j) { return rows.get(j.id).el; });
      var same = want.length === list.children.length && want.every(function (el, i) { return list.children[i] === el; });
      if (!same) want.forEach(function (el) { list.appendChild(el); });
      queueEl.hidden = order.length === 0;
    }

    // ---- Toasts on finish -----------------------------------------------
    function announce(job) {
      var title = job.title || 'The clip';
      if (job.status === 'error') {
        var again = job.code === 'FILE_MISSING' && job.url
          ? { label: 'Download again', onClick: function () { var r = rows.get(job.id); downloadJobAgain(job, r && r.chipSlot.firstChild); } }
          : null;
        Shell.toast(title + ': ' + (job.message || 'download failed'), { kind: 'error', action: again });
        return;
      }
      if (job.status !== 'done') return;
      var result = job.result || {};
      var placed = result.placed;
      if (!placed) {
        Shell.toast('Saved “' + title + '”', {
          kind: 'success',
          action: result.path ? { label: 'Show file', onClick: function () { reveal(result.path); } } : null,
        });
        return;
      }
      if (placed.placed) {
        var tl = F.trackLabel(placed.trackIndex);
        Shell.toast('Placed on ' + (tl || 'the timeline') + (placed.timelineName ? ' in ' + placed.timelineName : ''), { kind: 'success' });
        if (placed.shortBySec > 0) {
          Shell.toast('Clip ran out ' + Number(placed.shortBySec).toFixed(1) + 's early', { kind: 'warn' });
        }
        return;
      }
      var chip = F.resultChip(job);
      if (placed.reason === 'PROJECT_CHANGED') {
        Shell.toast('Saved “' + title + '” — open ' + (placed.projectName || 'its project') + ' to import it', {
          kind: 'warn',
          action: { label: chip.actionText, onClick: function () {
            var r = rows.get(job.id);
            importJobInto(job, r && r.importBtn ? r.importBtn.el : null, placed.projectName);
          } },
        });
        return;
      }
      if (placed.reason === 'TIMELINE_CHANGED') {
        Shell.toast('The timeline changed during the download — the clip is in the Media Pool.', {
          kind: 'warn',
          action: { label: chip.text, onClick: function () { placeJobAgain(job, rows.get(job.id) && rows.get(job.id).chipSlot.firstChild); } },
        });
      } else if (placed.reason === 'NO_MARKS') {
        Shell.toast('No In/Out marks — added “' + title + '” to the Media Pool', { kind: 'info' });
      } else {
        Shell.toast('Added to the Media Pool. ' + (chip.tooltip || ''), { kind: placed.reason === 'OFFSET_PAST_END' ? 'warn' : 'info' });
      }
    }

    function onJobs(next) {
      jobs = Array.isArray(next) ? next : [];
      var newlyFinished = [];
      jobs.forEach(function (j) {
        var before = prevStatus.get(j.id);
        if (FINISHED[j.status] && !finishedAt.has(j.id)) finishedAt.set(j.id, Date.now());
        if (primed && FINISHED[j.status] && before !== j.status && !FINISHED[before]) newlyFinished.push(j);
        prevStatus.set(j.id, j.status);
      });
      primed = true;
      render();
      if (newlyFinished.some(function (j) { return j.status === 'done'; })) {
        // History changed: refresh it before any toast action looks a file up.
        store.refreshSettings().catch(function () {}).then(function () { newlyFinished.forEach(announce); });
      } else {
        newlyFinished.forEach(announce);
      }
    }

    // ---- Recent ---------------------------------------------------------
    var recentKey = null;
    function renderRecent() {
      var hist = ((store.state.settings && store.state.settings.history) || []).slice(0, RECENT_COUNT);
      var key = JSON.stringify(hist.map(function (e) { return [e.path, e.thumbnail, e.title, e.height]; }));
      if (key === recentKey) return;
      recentKey = key;
      Shell.clear(grid);
      hist.forEach(function (e) {
        var tile = h('button', {
          class: 'recent-tile',
          type: 'button',
          title: (e.title || '') + '\nClick to import again · right-click to show the file',
        },
        h('div', { class: 'recent-thumb', 'aria-hidden': 'true' },
          thumbImg(e.thumbnail),
          e.height ? h('span', { class: 'recent-badge', text: e.height + 'p' }) : null),
        h('span', { class: 'recent-title', text: e.title || 'Untitled video' }));
        tile.setAttribute('aria-label', 'Import again: ' + (e.title || 'video') + (e.height ? ', ' + e.height + 'p' : ''));
        tile.addEventListener('click', function () {
          placeAgain('tile:' + e.videoId + ':' + e.height, tile,
            { videoId: e.videoId, height: e.height, offsetSec: opts.offsetFor(e.videoId) }, 'import it again');
        });
        tile.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          if (e.path) reveal(e.path);
        });
        grid.appendChild(tile);
      });
      recentEl.hidden = hist.length === 0;
    }

    var unsubJobs = suite.grabber.onJobs(onJobs);
    var unsubStore = store.subscribe(function (state, patch) {
      if ('settings' in patch) renderRecent();
      // "Import into <project>" is only live while that project is open.
      if ('ctx' in patch) rows.forEach(function (r) { if (r.importBtn) syncImportButton(r.importBtn.el, r.importBtn.projectName); });
    });
    suite.grabber.list().then(function (j) { if (!primed) onJobs(j); }, function (err) { console.error(err); });
    var tick = setInterval(render, TICK_MS);
    renderRecent();

    return {
      queueEl: queueEl,
      recentEl: recentEl,
      render: render,
      dispose: function () {
        clearInterval(tick);
        if (typeof unsubJobs === 'function') unsubJobs();
        unsubStore();
      },
    };
  }

  CG.createQueueView = createQueueView;
})();
