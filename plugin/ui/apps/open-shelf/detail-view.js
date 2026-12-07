'use strict';

// Open Shelf result detail and the download queue.
//
// OS.mountDetail(host, suite, item, opts) -> unmount
//   The result's preview, title, creator and source (both open in the user's browser),
//   its licence, the versions on offer (openshelf:detail; GIPHY's gif first and webp
//   last, R18), Save to This project / Global library (default: the saveTo setting) and
//   Download. opts: {settings, sources, onDownloadStarted(jobId, item)}.
//
// OS.createQueue(suite, hooks) -> {el, dispose}
//   The shelf queue's rows (openshelf:jobs). hooks.onFinished(job): a job just finished
//   (done, error or cancelled). hooks.openAction(job) -> {label, title, onClick} | null:
//   what a finished row offers (the player, once Task 18 registers it).
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var L = globalThis.OpenShelfLogic;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var CLICK_HOLD_MS = 700;

  // ---- Detail ----------------------------------------------------------------------

  function mediaFor(item, suite, disposers) {
    var box = h('div', { class: 'os-detail-media' + (item.category === 'sticker' ? ' os-card-media--sticker' : '') });
    var p = item.preview;
    var url = p ? OS.previewUrl(p.url) : null;
    if (L.isAudio(item.category)) {
      box.classList.add('os-detail-media--audio');
      var play = OS.createPlayButton(item, { large: true });
      var wave = OS.createWaveform(item, suite);
      var vol = Shell.volumeControl();
      disposers.push(play.dispose, wave.dispose, vol.dispose);
      box.appendChild(play.el);
      box.appendChild(wave.el);
      box.appendChild(vol.el);
    } else if (p && p.kind === 'video' && url) {
      var v = h('video', { class: 'os-detail-video', controls: true, 'aria-label': 'Preview: ' + (item.title || 'video') });
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      v.autoplay = true;
      var poster = OS.previewUrl(item.thumbnail);
      if (poster) v.poster = poster;
      v.src = url;
      disposers.push(Shell.previewMedia(v));
      disposers.push(function () { v.pause(); v.removeAttribute('src'); v.load(); });
      box.appendChild(v);
    } else {
      box.appendChild(h('span', { class: 'thumb-icon', 'aria-hidden': 'true' }, Shell.icon(item.category === 'video' ? 'film' : 'image', 32, 1.4)));
      var img = OS.thumbImg(p && p.kind === 'image' && url ? url : item.thumbnail, 'os-detail-img');
      if (img) box.appendChild(img);
    }
    var dur = L.durationBadge(item);
    if (dur && !(p && p.kind === 'video' && url)) box.appendChild(h('span', { class: 'thumb-badge', 'aria-hidden': 'true', text: dur }));
    return box;
  }

  function mountDetail(host, suite, item, opts) {
    var o = opts || {};
    var settings = o.settings || {};
    var sources = o.sources || [];
    var source = sources.filter(function (s) { return s.id === item.source; })[0] || { id: item.source, name: item.source };
    var loggedIn = !!source.loggedIn;
    var disposed = false;
    var disposers = [];
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var renditions = [];
    var picked = null;
    var location = settings.saveTo === 'global' ? 'global' : 'project';
    var title = item.title || 'Untitled';

    // ---- Left: preview and names
    function linkOut(link, text, what) {
      return h('button', { class: 'link-btn os-link', type: 'button', text: text, title: 'Open ' + what + ' in your browser',
        on: { click: function () {
          suite.shelf.openLink({ link: link, resultId: item.resultId }).catch(function (err) {
            Shell.toast("Couldn't open the page: " + Shell.errorText(err), { kind: 'error' });
          });
        } } });
    }
    var meta = h('p', { class: 'os-detail-meta' });
    if (item.creator) {
      meta.appendChild(document.createTextNode('by '));
      meta.appendChild(item.links && item.links.creator ? linkOut('creator', item.creator, item.creator + '’s page') : document.createTextNode(item.creator));
      meta.appendChild(document.createTextNode(' · '));
    }
    meta.appendChild(document.createTextNode('on '));
    meta.appendChild(item.links && item.links.source ? linkOut('source', source.name, 'this on ' + source.name) : document.createTextNode(source.name));
    var facts = [F.formatDuration(item.duration),
      !L.isAudio(item.category) && item.width && item.height ? item.width + '×' + item.height : ''].filter(Boolean);
    if (facts.length) meta.appendChild(document.createTextNode(' · ' + facts.join(' · ')));

    var left = h('div', { class: 'os-detail-left' },
      mediaFor(item, suite, disposers),
      h('div', { class: 'os-detail-titles' }, h('h2', { class: 'os-detail-title', text: title }), meta));

    // ---- Right: licence
    var badge = L.badgeFor(item.licence);
    var lic = item.licence || {};
    var licence = h('div', { class: 'os-licence os-licence--' + badge.badge },
      h('div', { class: 'os-licence-head' },
        h('span', { class: 'os-licence-badge', text: badge.label }),
        h('span', { class: 'os-licence-name', text: lic.name || 'Licence unclear' })),
      h('span', { class: 'os-licence-text', text: L.licenceText(item.licence) }),
      lic.creditRequired && lic.creditLine ? h('span', { class: 'os-licence-credit' }, h('span', { class: 'os-licence-credit-label', text: 'Credit line ' }), lic.creditLine) : null,
      item.links && item.links.licence ? OS.licenceLink(suite, { resultId: item.resultId }) : null);

    // ---- Right: versions
    var rendList = h('div', { class: 'os-rends', role: 'radiogroup', 'aria-labelledby': 'os-rends-h', 'aria-busy': 'true' },
      h('div', { class: 'os-rend os-rend--skeleton skeleton', 'aria-hidden': 'true' }),
      h('div', { class: 'os-rend os-rend--skeleton skeleton', 'aria-hidden': 'true' }));
    var rendBlock = h('div', { class: 'os-rend-block' },
      h('h3', { id: 'os-rends-h', class: 'section-label', text: 'Available versions' }), rendList);
    var rows = [];

    function renderRends() {
      Shell.clear(rendList);
      rendList.setAttribute('aria-busy', 'false');
      rows = renditions.map(function (r) {
        var parts = L.renditionParts(r);
        var ok = L.usable(r, { loggedIn: loggedIn });
        var row = h('button', {
          class: 'os-rend', type: 'button', role: 'radio', 'aria-checked': 'false',
          'aria-label': L.renditionLabel(r) + (ok ? '' : ' (needs a Freesound login)'),
          title: ok ? null : 'Log in to Freesound in Settings to download the original file',
        },
        h('span', { class: 'os-rend-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'os-rend-main', text: parts.main || 'File' }),
        h('span', { class: 'os-rend-meta', text: ok ? parts.meta : 'Needs a Freesound login' }),
        h('span', { class: 'os-rend-size', text: parts.size }));
        if (!ok) row.setAttribute('aria-disabled', 'true');
        row.addEventListener('click', function () { if (ok) pick(r.id); });
        row._id = r.id;
        row._ok = ok;
        rendList.appendChild(row);
        return row;
      });
      if (!renditions.length) {
        rendList.appendChild(h('p', { class: 'os-rend-empty', text: 'No downloadable version was offered for this result.' }));
      }
      pick(L.defaultRendition(item.category, renditions, { loggedIn: loggedIn }));
    }

    function pick(id) {
      picked = id;
      rows.forEach(function (row) {
        var on = row._id === id;
        row.setAttribute('aria-checked', on ? 'true' : 'false');
        row.tabIndex = on || (!id && row === rows[0]) ? 0 : -1;
      });
      var r = renditions.filter(function (x) { return x.id === id; })[0] || null;
      btnLabel.textContent = L.downloadLabel(item.category, r);
      btnDownload.disabled = !r;
    }

    // Arrows move the choice, skipping versions that can't be downloaded.
    rendList.addEventListener('keydown', function (e) {
      var step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      var i = rows.indexOf(document.activeElement);
      if (i === -1) return;
      e.preventDefault();
      for (var k = 1; k <= rows.length; k++) {
        var row = rows[(i + step * k + rows.length * k) % rows.length];
        if (row._ok) { pick(row._id); row.focus(); return; }
      }
    });

    // ---- Right: where to save, and Download
    var where = h('span', { class: 'os-where' });
    var segProject = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: 'This project' });
    var segGlobal = h('button', { class: 'seg-btn', type: 'button', role: 'radio', text: 'Global library' });
    var seg = h('div', { class: 'seg os-seg', role: 'radiogroup', 'aria-label': 'Save to' }, segProject, segGlobal);
    function setLocation(loc) {
      location = loc;
      segProject.setAttribute('aria-checked', loc === 'project' ? 'true' : 'false');
      segGlobal.setAttribute('aria-checked', loc === 'global' ? 'true' : 'false');
      segProject.tabIndex = loc === 'project' ? 0 : -1;
      segGlobal.tabIndex = loc === 'global' ? 0 : -1;
      where.textContent = L.whereText(loc, item.category, settings.sharedRoot);
    }
    segProject.addEventListener('click', function () { setLocation('project'); });
    segGlobal.addEventListener('click', function () { setLocation('global'); });
    seg.addEventListener('keydown', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key) === -1) return;
      e.preventDefault();
      setLocation(location === 'project' ? 'global' : 'project');
      (location === 'project' ? segProject : segGlobal).focus();
    });

    var btnLabel = h('span', { text: 'Download' });
    var btnDownload = h('button', { class: 'btn btn--primary os-download', type: 'button', disabled: true }, Shell.icon('download', 15, 2.2), btnLabel);
    btnDownload.addEventListener('click', function () {
      if (!picked) return;
      var req = { resultId: item.resultId, renditionId: picked, location: location };
      var p = inflight.run('download:' + item.resultId + ':' + picked, function () { return suite.shelf.download(req); });
      if (!p) return;
      btnDownload.setAttribute('aria-disabled', 'true');
      p.then(function (jobId) {
        if (o.onDownloadStarted) o.onDownloadStarted(jobId, item);
      }, function (err) {
        Shell.toast("Couldn't start the download: " + Shell.errorText(err), { kind: 'error' });
      }).then(function () { btnDownload.removeAttribute('aria-disabled'); });
    });

    var right = h('div', { class: 'os-detail-right' },
      licence, rendBlock,
      h('div', { class: 'os-save-row' }, h('span', { class: 'os-save-label', 'aria-hidden': 'true', text: 'Save to' }), seg),
      where, h('div', { class: 'grow' }), btnDownload);

    var section = h('section', { class: 'os-detail', 'aria-label': title }, left, right);
    host.appendChild(section);
    setLocation(location);

    suite.shelf.detail(item.resultId).then(function (d) {
      if (disposed) return;
      renditions = L.orderRenditions(item.category, (d && d.renditions) || []);
      renderRends();
    }, function (err) {
      if (disposed) return;
      Shell.clear(rendList);
      rendList.setAttribute('aria-busy', 'false');
      rendList.appendChild(h('p', { class: 'os-rend-empty os-rend-empty--error', role: 'alert', text: Shell.errorText(err) }));
    });

    return function unmount() {
      disposed = true;
      disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
      section.remove();
    };
  }

  // ---- Queue -----------------------------------------------------------------------

  var FINISHED = { done: 1, error: 1, cancelled: 1 };
  var ACTIVE = { downloading: 1, converting: 1 };

  function metaText(job, pct) {
    if (job.status === 'downloading') {
      if (pct == null && job.speedBps == null) return 'Starting…';
      return [pct != null ? Math.floor(pct) + '%' : null, F.speed(job.speedBps), F.eta(job.etaSec)].filter(Boolean).join(' · ');
    }
    if (job.status === 'converting') return pct != null ? Math.floor(pct) + '% · converting for Resolve' : 'Converting for Resolve…';
    if (job.status === 'queued') return 'Waiting';
    return '';
  }

  function createQueue(suite, hooks) {
    var hk = hooks || {};
    var rows = new Map();
    var prev = new Map();
    var progress = F.createProgressTracker();
    var primed = false;
    var list = h('div', { class: 'queue-list' });
    var el = h('section', { class: 'queue os-queue', 'aria-labelledby': 'os-queue-h', hidden: true },
      h('h3', { id: 'os-queue-h', class: 'section-label', text: 'Queue' }), list);

    function makeRow(job) {
      var r = { id: job.id, chipKey: null, thumbUrl: undefined };
      r.thumb = h('div', { class: 'q-thumb', 'aria-hidden': 'true' });
      r.title = h('span', { class: 'q-title' });
      r.meta = h('span', { class: 'q-meta' });
      r.fill = h('div', { class: 'q-fill' });
      r.bar = h('div', { class: 'q-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, r.fill);
      r.chipSlot = h('div', { class: 'q-chip-slot' });
      r.cancel = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Cancel download' }, Shell.icon('x', 14, 2));
      r.cancel.addEventListener('click', function () {
        r.cancel.disabled = true;
        suite.shelf.cancel(r.id).catch(function (err) {
          r.cancel.disabled = false;
          Shell.toast("Couldn't cancel: " + Shell.errorText(err), { kind: 'error' });
        });
      });
      r.el = h('div', { class: 'q-row' }, r.thumb,
        h('div', { class: 'q-main' }, h('div', { class: 'q-line' }, r.title, r.meta), r.bar), r.chipSlot, r.cancel);
      return r;
    }

    function update(r, job) {
      var title = job.title || 'Untitled';
      if (r.title.textContent !== title) { r.title.textContent = title; r.title.title = title; }
      if (r.thumbUrl !== job.thumbnail) {
        r.thumbUrl = job.thumbnail;
        Shell.clear(r.thumb);
        var img = OS.thumbImg(job.thumbnail);
        if (img) r.thumb.appendChild(img);
      }
      var active = !!ACTIVE[job.status];
      var st = active ? progress.update(job.id, job.status, job.percent) : null;
      var pct = st ? st.max : null;
      r.bar.hidden = !active;
      r.bar.setAttribute('aria-label', 'Progress: ' + title);
      if (active) {
        r.bar.classList.toggle('is-indeterminate', pct == null);
        r.fill.style.width = pct == null ? '' : pct + '%';
        if (pct == null) r.bar.removeAttribute('aria-valuenow');
        else r.bar.setAttribute('aria-valuenow', String(Math.round(pct)));
      }
      var m = metaText(job, pct);
      if (r.meta.textContent !== m) r.meta.textContent = m;
      r.cancel.hidden = !!FINISHED[job.status];

      var chip = F.resultChip(job, st ? st.pass : 1);
      var action = job.status === 'done' && hk.openAction ? hk.openAction(job) : null;
      var key = chip.kind + '|' + chip.text + '|' + (action ? action.label : '');
      if (key === r.chipKey) return;
      r.chipKey = key;
      Shell.clear(r.chipSlot);
      if (action) {
        r.chipSlot.appendChild(h('button', { class: 'chip chip--action', type: 'button', text: action.label, title: action.title || null,
          on: { click: action.onClick } }));
      } else {
        r.chipSlot.appendChild(h('span', { class: 'chip chip--' + chip.kind, text: chip.text, title: chip.tooltip || null }));
      }
    }

    function onJobs(next) {
      var jobs = Array.isArray(next) ? next : [];
      var finished = [];
      var seen = new Set();
      // Running and waiting first, then finished, newest first.
      var order = jobs.filter(function (j) { return !FINISHED[j.status]; })
        .concat(jobs.filter(function (j) { return FINISHED[j.status]; }).reverse());
      order.forEach(function (job) {
        seen.add(job.id);
        var r = rows.get(job.id);
        if (!r) { r = makeRow(job); rows.set(job.id, r); }
        update(r, job);
        var before = prev.get(job.id);
        if (primed && FINISHED[job.status] && before !== job.status && !FINISHED[before]) finished.push(job);
        prev.set(job.id, job.status);
      });
      rows.forEach(function (r, id) {
        if (!seen.has(id)) { r.el.remove(); rows.delete(id); progress.forget(id); prev.delete(id); }
      });
      var want = order.map(function (j) { return rows.get(j.id).el; });
      var same = want.length === list.children.length && want.every(function (x, i) { return list.children[i] === x; });
      if (!same) want.forEach(function (x) { list.appendChild(x); });
      el.hidden = !order.length;
      primed = true;
      finished.forEach(function (job) { if (hk.onFinished) hk.onFinished(job); });
    }

    var off = suite.shelf.onJobs(onJobs);
    suite.shelf.list().then(function (j) { if (!primed) onJobs(j); }, function (err) { console.error('shelf.list failed', err); });
    return {
      el: el,
      dispose: function () { if (typeof off === 'function') off(); },
    };
  }

  OS.mountDetail = mountDetail;
  OS.createQueue = createQueue;
})();
