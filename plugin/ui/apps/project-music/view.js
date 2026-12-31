'use strict';

// Project Music: a rail app. The audio files in the open Resolve project, each with its key
// and tempo once it has been listened to. "Find key and BPM" does everything long enough to
// be music; shorter files (sound effects) have their own button on the row.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var h = Shell.h;

  var BUSY = { queued: 'Waiting…', running: 'Listening…' };

  function mount(root, suite) {
    var disposed = false;
    var seq = 0;
    var project = null;
    var items = [];
    var rows = {}; // id -> {result, btn}

    var summary = h('span', { class: 'lib-summary' });
    var refreshBtn = h('button', { class: 'btn btn--md', type: 'button', text: 'Refresh', title: 'Read the project again' });
    var mainBtn = h('button', { class: 'btn btn--primary btn--md', type: 'button', text: 'Find key and BPM' });
    var search = h('input', { id: 'pm-search', class: 'lib-search-input', type: 'text', placeholder: 'Search names, bins or keys, like “A minor”',
      autocomplete: 'off', spellcheck: 'false', maxlength: '200' });
    var searchBox = h('div', { class: 'url-field lib-search pm-search', role: 'search' },
      h('label', { for: 'pm-search', class: 'visually-hidden', text: 'Search the project’s music' }), Shell.icon('search', 14, 2), search);
    var list = h('div', { class: 'pm-list', role: 'list', 'aria-label': 'Audio in this project' });
    var empty = h('p', { class: 'lib-empty', hidden: true });
    root.appendChild(h('div', { class: 'lib' }, h('div', { class: 'lib-main' },
      h('header', { class: 'lib-header' }, h('h1', { class: 'lib-title', text: 'Project Music' }), summary),
      h('div', { class: 'pm-toolbar' }, searchBox, refreshBtn, mainBtn), list, empty)));

    var isBusy = function (i) { return i.status === 'queued' || i.status === 'running'; };

    function load() {
      var mine = ++seq;
      refreshBtn.disabled = true;
      if (!items.length) message('Reading the project…');
      return suite.projectMusic.list().then(function (r) {
        if (disposed || mine !== seq) return;
        refreshBtn.disabled = false;
        project = r.project;
        items = r.items;
        render();
      }, function (err) {
        if (disposed || mine !== seq) return;
        refreshBtn.disabled = false;
        items = [];
        render();
        message("Couldn't read the project: " + Shell.errorText(err));
      });
    }

    function message(text) {
      empty.textContent = text;
      empty.hidden = false;
    }

    function render() {
      var shown = F.filterProjectMusic(items, search.value);
      Shell.clear(list);
      rows = {};
      empty.hidden = true;
      shown.forEach(function (i) { list.appendChild(row(i)); });
      if (project === null) message('Open a project in DaVinci Resolve, then press Refresh.');
      else if (!items.length) message('No audio files in this project yet.');
      else if (!shown.length) message('Nothing matches your search.');
      renderTop();
    }

    function renderTop() {
      var left = F.musicToFind(items);
      var busy = items.filter(isBusy).length;
      summary.textContent = project === null ? '' : project + ' · ' + items.length + (items.length === 1 ? ' audio file' : ' audio files');
      mainBtn.textContent = busy ? 'Stop (' + busy + ' left)' : left.length ? 'Find key and BPM (' + left.length + ')' : 'Find key and BPM';
      mainBtn.disabled = !busy && !left.length;
      mainBtn.title = !busy && !left.length && items.length ? 'Every music-length file is done. Shorter files have their own button.' : '';
    }

    function row(i) {
      var result = h('span', { class: 'pm-result' });
      var btn = h('button', { class: 'btn btn--sm', type: 'button' });
      btn.addEventListener('click', function () { detect([i.id]); });
      var el = h('div', { class: 'pm-row', role: 'listitem' }, Shell.icon('wave', 16),
        h('div', { class: 'pm-titles' }, h('span', { class: 'pm-name', text: i.name, title: i.name }),
          h('span', { class: 'pm-meta', text: [F.clock(i.durationSec), i.bin].filter(Boolean).join(' · ') })),
        result, btn);
      rows[i.id] = { result: result, btn: btn };
      renderRow(i);
      return el;
    }

    function renderRow(i) {
      var r = rows[i.id];
      if (!r) return;
      var text = BUSY[i.status] || (i.status === 'missing' ? 'File missing' : i.status === 'failed' ? i.error || 'Failed'
        : i.music ? F.musicLabel(i) || 'No clear key or beat' : '');
      r.result.textContent = text;
      r.result.title = i.music ? F.musicDetail(i) : text;
      r.result.classList.toggle('is-found', i.status === 'ready');
      r.btn.hidden = isBusy(i) || i.status === 'missing' || i.status === 'ready';
      r.btn.textContent = i.status === 'failed' ? 'Try again' : 'Find';
      r.btn.setAttribute('aria-label', r.btn.textContent + ': ' + i.name);
    }

    function detect(ids) {
      suite.projectMusic.detect(ids).catch(function (err) {
        Shell.toast("Couldn't start: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    mainBtn.addEventListener('click', function () {
      if (items.some(isBusy)) suite.projectMusic.stop();
      else detect(F.musicToFind(items).map(function (i) { return i.id; }));
    });
    refreshBtn.addEventListener('click', load);
    search.addEventListener('input', render);

    var off = suite.projectMusic.onChanged(function (next) {
      var at = items.findIndex(function (i) { return i.id === next.id; });
      if (disposed || at === -1) return;
      items[at] = next;
      renderRow(next);
      renderTop();
    });
    load();

    return function unmount() {
      disposed = true;
      if (typeof off === 'function') off();
    };
  }

  Shell.registerApp({ id: 'project-music', name: 'Project Music', icon: 'wave', mount: mount });
})();
