'use strict';

// Library: a rail app. Everything the suite saved (Clip Grabber's B-roll and Open
// Shelf's media) from every project, with a toolbar (search, project, type, licence,
// quality, length, tag), a grid of cards with a licence badge each, and a detail drawer
// (library-drawer.js). A card click opens the drawer; double-click (or "Open in
// player") switches to the app that saved it (Clip Grabber or Open Shelf) and opens it
// in that app's player. The ⋯ menu offers Edit tags, Reveal file, Download again
// (missing Clip Grabber files) and Delete.
// After a delete, a tag change or a finished download it emits Shell's
// 'library:changed' (Clip Grabber's Recent listens) and reloads on it.
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var P = globalThis.ClipGrabberPlayerLogic;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var LIB = (globalThis.LibraryApp = globalThis.LibraryApp || {});
  var h = Shell.h;
  var SEARCH_DEBOUNCE_MS = 200;
  var CLICK_HOLD_MS = 700;

  var KIND_ICONS = { music: 'wave', sfx: 'wave', image: 'image', gif: 'image', sticker: 'image' };
  var isShelf = function (e) { return !!e && e.app === 'open-shelf'; };
  LIB.isShelf = isShelf;

  function thumbEl(entry, cls) {
    var t = h('div', { class: cls, 'aria-hidden': 'true' }, h('span', { class: 'thumb-icon' }, Shell.icon(KIND_ICONS[entry.kind] || 'film', 22, 1.5)));
    // Main hands out https thumbnails of the hosts the CSP allows (YouTube, Open Shelf's previews).
    if (entry.thumbnail && /^https:\/\//.test(entry.thumbnail)) {
      var img = h('img', { alt: '', referrerpolicy: 'no-referrer', draggable: 'false', loading: 'lazy' });
      img.addEventListener('error', function () { img.remove(); });
      img.src = entry.thumbnail;
      t.appendChild(img);
    }
    return t;
  }
  LIB.thumbEl = thumbEl;

  function mount(root, suite) {
    var disposed = false;
    var disposers = [];
    var all = []; // the whole library (summary, select options)
    var shown = []; // what the filters match
    var selectedId = null;
    var focusId = null; // the card that holds the roving tabindex
    var loadSeq = 0;
    var listSeq = 0;
    var inflight = F.createInFlight(CLICK_HOLD_MS);
    var menu = null; // {el, anchor, off}
    var refocusIndex = null; // after a delete: focus the card now at this index
    var deleting = new Set(); // entry ids whose delete is in flight: they can't be opened

    // ---- Header and toolbar ----------------------------------------------
    var summary = h('span', { class: 'lib-summary' });
    var header = h('header', { class: 'lib-header' }, h('h1', { class: 'lib-title', text: 'Library' }), summary);
    var search = h('input', { id: 'lib-search', class: 'lib-search-input', type: 'text', placeholder: 'Search titles and channels',
      autocomplete: 'off', spellcheck: 'false', maxlength: '200' });
    var searchBox = h('div', { class: 'url-field lib-search', role: 'search' },
      h('label', { for: 'lib-search', class: 'visually-hidden', text: 'Search the library' }), Shell.icon('search', 14, 2), search);
    function sel(id, label) { return h('select', { id: id, class: 'field lib-filter', 'aria-label': label }); }
    var selProject = sel('lib-project', 'Project');
    var selHeight = sel('lib-height', 'Quality');
    var selTag = sel('lib-tag', 'Tag');
    var selKey = sel('lib-key', 'Key'); // hidden until some music has one
    // Type (the suite's categories) and Licence (the badges): fixed options.
    var selType = sel('lib-type', 'Type');
    selType.appendChild(h('option', { value: '', text: 'All types' }));
    F.LIBRARY_TYPES.forEach(function (t) { selType.appendChild(h('option', { value: t[0], text: t[1] })); });
    var selLicence = sel('lib-licence', 'Licence');
    selLicence.appendChild(h('option', { value: '', text: 'Any licence' }));
    F.LIBRARY_LICENCES.forEach(function (l) { selLicence.appendChild(h('option', { value: l[0], text: l[1] })); });
    // Fixed options (the same buckets as Search); filtered here, not by library:list.
    var selDuration = sel('lib-duration', 'Length');
    F.LENGTHS.forEach(function (l) { selDuration.appendChild(h('option', { value: l[0] === 'any' ? '' : l[0], text: l[1] })); });
    var toolbar = h('div', { class: 'lib-toolbar' }, searchBox,
      h('div', { class: 'lib-filters' }, selProject, selType, selLicence, selHeight, selDuration, selKey, selTag));

    var grid = h('div', { class: 'lib-grid', role: 'list', 'aria-label': 'Clips' });
    var empty = h('div', { class: 'lib-empty', hidden: true });
    var main = h('div', { class: 'lib-main' }, header, toolbar, grid, empty);

    var actions = {
      openInPlayer: openInPlayer,
      reveal: reveal,
      downloadAgain: downloadAgain,
      remove: remove,
      saveTags: saveTags,
      openLicence: openLicence,
      onClose: function () { selectedId = null; syncSelection(); focusCard(focusId); },
    };
    var drawer = LIB.createDrawer(actions);
    disposers.push(drawer.dispose);
    var wrap = h('div', { class: 'lib' }, main, drawer.el);
    root.appendChild(wrap);

    function values() {
      return { query: search.value, project: selProject.value, type: selType.value, licence: selLicence.value,
        height: selHeight.value, tag: selTag.value, duration: selDuration.value, key: selKey.value };
    }

    // ---- Data -------------------------------------------------------------
    function load() {
      var seq = ++loadSeq;
      ++listSeq;
      var f = F.libraryFilters(values());
      return Promise.all([suite.library.list({}), suite.library.list(f)]).then(function (r) {
        if (disposed || seq !== loadSeq) return;
        all = Array.isArray(r[0]) ? r[0] : [];
        shown = F.filterLibrary(r[1], values());
        if (renderOptions()) { refreshShown(); return; }
        render();
      }, failed);
    }

    function refreshShown() {
      var seq = ++listSeq;
      return suite.library.list(F.libraryFilters(values())).then(function (list) {
        if (disposed || seq !== listSeq) return;
        shown = F.filterLibrary(list, values());
        render();
      }, failed);
    }

    function failed(err) {
      if (disposed) return;
      console.error('library.list failed', err);
      showMessage("Couldn't read the library: " + Shell.errorText(err), true);
    }

    // Rebuilds the selects from the whole library; true when a selected value
    // no longer exists (it is reset, so the list must be fetched again).
    function renderOptions() {
      var o = F.libraryOptions(all);
      var reset = false;
      [[selProject, 'All projects', o.projects], [selHeight, 'Any quality', o.heights], [selKey, 'Any key', o.keys], [selTag, 'All tags', o.tags]].forEach(function (x) {
        var el = x[0];
        var keep = el.value;
        Shell.clear(el);
        el.appendChild(h('option', { value: '', text: x[1] }));
        x[2].forEach(function (opt) { el.appendChild(h('option', { value: opt.value, text: x[0] === selTag ? 'Tag: ' + opt.label : opt.label })); });
        var has = x[2].some(function (opt) { return opt.value === keep; });
        el.value = has ? keep : '';
        if (keep && !has) reset = true;
      });
      selKey.hidden = !o.keys.length;
      summary.textContent = F.librarySummary(all);
      return reset;
    }

    // ---- Grid ---------------------------------------------------------------
    var cards = []; // [{entry, main, more}] in grid order
    function render() {
      closeMenu();
      var hadFocus = grid.contains(document.activeElement);
      Shell.clear(grid);
      cards = [];
      empty.hidden = true;
      Shell.clear(empty);
      if (!all.length) {
        showMessage('Nothing here yet — download something in Clip Grabber or Open Shelf', false);
      } else if (!shown.length) {
        var clearBtn = h('button', { class: 'link-btn', type: 'button', text: 'Clear filters' });
        clearBtn.addEventListener('click', clearFilters);
        empty.appendChild(h('p', { text: 'No clips match these filters' }));
        empty.appendChild(clearBtn);
        empty.hidden = false;
      }
      if (focusId && !shown.some(function (e) { return e.id === focusId; })) focusId = null;
      if (!focusId && shown.length) focusId = shown[0].id;
      shown.forEach(function (e) { grid.appendChild(card(e)); });
      if (refocusIndex !== null && cards.length) {
        var c = cards[Math.min(refocusIndex, cards.length - 1)];
        setFocusId(c.entry.id);
        c.main.focus();
      } else if (hadFocus) {
        focusCard(focusId);
      }
      if (refocusIndex !== null && !cards.length) search.focus();
      refocusIndex = null;
      var cur = selectedId && all.find(function (e) { return e.id === selectedId; });
      if (selectedId && !cur) { selectedId = null; drawer.hide(false); } else if (cur) drawer.update(cur);
      syncSelection();
    }

    function showMessage(text, isError) {
      Shell.clear(grid);
      Shell.clear(empty);
      empty.appendChild(h('p', { text: text, role: isError ? 'alert' : null }));
      empty.classList.toggle('lib-empty--error', !!isError);
      empty.hidden = false;
    }

    function card(e) {
      var title = e.title || 'Untitled video';
      var thumb = thumbEl(e, 'lib-thumb' + (e.missing ? ' is-missing' : ''));
      if (e.height && !isShelf(e)) thumb.appendChild(h('span', { class: 'lib-q', text: e.height + 'p' }));
      if (e.missing) thumb.appendChild(h('span', { class: 'lib-missing', text: 'Missing' }));
      var meta = F.libraryMeta(e);
      var music = F.musicLabel(e);
      var tags = (e.tags || []).join(' · ');
      var who = e.channel || e.creator || '';
      var badge = F.libraryBadge(e);
      var type = F.libraryTypeLabel(e.kind);
      var mainBtn = h('button', {
        class: 'lib-card-main', type: 'button', tabindex: e.id === focusId ? '0' : '-1',
        title: title + '\nClick for details · double-click to open in the player',
        'aria-label': title + ', ' + [type, who, meta, music, e.height && !isShelf(e) ? e.height + 'p' : null, badge.label,
          e.missing ? 'file missing' : null, tags ? 'tags ' + tags : null].filter(Boolean).join(', '),
      },
      thumb,
      h('span', { class: 'lib-card-title', text: title }),
      who ? h('span', { class: 'lib-card-channel', text: who }) : null,
      h('span', { class: 'lib-card-row' },
        h('span', { class: 'lib-card-meta', text: [type, meta].filter(Boolean).join(' · ') }),
        h('span', { class: 'os-badge os-badge--' + badge.badge, title: badge.label, 'aria-hidden': 'true', text: badge.short })),
      music ? h('span', { class: 'lib-card-meta', text: music }) : null,
      tags ? h('span', { class: 'lib-card-tags', text: tags }) : null);
      mainBtn.addEventListener('click', function () { focusId = e.id; select(e); });
      mainBtn.addEventListener('dblclick', function () { openInPlayer(e); });
      mainBtn.addEventListener('focus', function () { setFocusId(e.id); });
      var more = h('button', { class: 'icon-btn lib-card-more', type: 'button', tabindex: '-1', 'aria-haspopup': 'menu',
        'aria-expanded': 'false', 'aria-label': 'More actions for ' + title, title: 'More actions' }, Shell.icon('more', 16, 2.4));
      more.addEventListener('click', function (ev) { ev.stopPropagation(); openMenu(e, more); });
      var el = h('div', { class: 'lib-card', role: 'listitem' }, mainBtn, more);
      if (deleting.has(e.id)) { el.classList.add('is-busy'); mainBtn.setAttribute('aria-busy', 'true'); }
      cards.push({ entry: e, main: mainBtn, more: more, el: el });
      return el;
    }

    // One card in the grid is in the Tab order (its main button and its ⋯).
    function setFocusId(id) {
      focusId = id;
      cards.forEach(function (c) {
        var on = c.entry.id === id;
        c.main.tabIndex = on ? 0 : -1;
        c.more.tabIndex = on ? 0 : -1;
      });
    }
    function focusCard(id) {
      var c = cards.find(function (x) { return x.entry.id === id; });
      if (c) c.main.focus();
    }
    function syncSelection() {
      cards.forEach(function (c) {
        var on = c.entry.id === selectedId;
        c.el.classList.toggle('is-selected', on);
        if (on) c.main.setAttribute('aria-current', 'true'); else c.main.removeAttribute('aria-current');
      });
      wrap.classList.toggle('has-drawer', !!selectedId);
    }

    function columns() {
      var cols = getComputedStyle(grid).gridTemplateColumns;
      return cols && cols !== 'none' ? cols.split(' ').filter(Boolean).length : 1;
    }
    grid.addEventListener('keydown', function (ev) {
      if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
      var i = cards.findIndex(function (c) { return c.main === ev.target; });
      if (i === -1) return;
      var next = F.gridMove(i, ev.key, cards.length, columns());
      if (next === null) return;
      ev.preventDefault();
      setFocusId(cards[next].entry.id);
      cards[next].main.focus();
    });

    // ---- Selection / drawer ----------------------------------------------
    function select(entry, how) {
      selectedId = entry.id;
      syncSelection();
      drawer.show(entry, how);
    }

    // ---- ⋯ menu -------------------------------------------------------------
    function openMenu(entry, anchor) {
      var again = menu && menu.anchor === anchor;
      closeMenu();
      if (again) return;
      var items = [
        ['Edit tags', function () { focusId = entry.id; select(entry, { focusTags: true }); }],
        ['Open in player', function () { openInPlayer(entry); }],
        entry.missing && !isShelf(entry) ? ['Download again', function () { downloadAgain(entry); }] : null,
        ['Reveal file', function () { reveal(entry); }],
        ['Delete…', function () { remove(entry); }, 'lib-menu-danger'],
      ].filter(Boolean);
      var btns = items.map(function (it) {
        var b = h('button', { class: 'lib-menu-item' + (it[2] ? ' ' + it[2] : ''), type: 'button', role: 'menuitem', tabindex: '-1', text: it[0] });
        // Focus goes back to ⋯ first, so a dialog the action opens returns there.
        b.addEventListener('click', function () { closeMenu(); anchor.focus(); it[1](); });
        return b;
      });
      var el = h('div', { class: 'lib-menu', role: 'menu', 'aria-label': 'Actions for ' + (entry.title || 'clip') }, btns);
      el.addEventListener('keydown', function (ev) {
        var i = btns.indexOf(document.activeElement);
        var n = null;
        if (ev.key === 'ArrowDown') n = (i + 1) % btns.length;
        else if (ev.key === 'ArrowUp') n = (i - 1 + btns.length) % btns.length;
        else if (ev.key === 'Home') n = 0;
        else if (ev.key === 'End') n = btns.length - 1;
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeMenu(); anchor.focus(); return; }
        else if (ev.key === 'Tab') { closeMenu(); return; }
        if (n === null) return;
        ev.preventDefault();
        btns[n].focus();
      });
      function outside(ev) { if (!el.contains(ev.target) && ev.target !== anchor && !anchor.contains(ev.target)) closeMenu(); }
      document.addEventListener('pointerdown', outside, true);
      anchor.parentNode.appendChild(el);
      anchor.setAttribute('aria-expanded', 'true');
      menu = { el: el, anchor: anchor, off: function () { document.removeEventListener('pointerdown', outside, true); } };
      btns[0].focus();
    }
    function closeMenu() {
      if (!menu) return;
      var m = menu;
      menu = null;
      m.off();
      m.anchor.setAttribute('aria-expanded', 'false');
      if (m.el.parentNode) m.el.parentNode.removeChild(m.el);
    }
    disposers.push(closeMenu);

    // ---- Actions ------------------------------------------------------------
    function openInPlayer(entry) {
      if (deleting.has(entry.id)) {
        Shell.toast('“' + (entry.title || 'That clip') + '” is being deleted.', { kind: 'info', timeoutMs: 3000 });
        return;
      }
      // Open Shelf's items open in its player (OpenShelf.openPlayer waits for its mount).
      if (isShelf(entry)) {
        Shell.activate('open-shelf');
        if (globalThis.OpenShelf && globalThis.OpenShelf.openPlayer) globalThis.OpenShelf.openPlayer(entry.id);
        return;
      }
      Shell.activate('clip-grabber');
      if (CG.openPlayer) CG.openPlayer(entry.id);
    }

    // The licence page of an entry, by its id (main resolves the https URL).
    function openLicence(entry) {
      suite.shelf.openLink({ link: 'licence', entryId: entry.id }).catch(function (err) {
        Shell.toast("Couldn't open the licence: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    function reveal(entry) {
      suite.shell.reveal({ entryId: entry.id }).catch(function (err) {
        Shell.toast("Couldn't show the file: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    // A missing file: the same video again, at the nearest standard height.
    function downloadAgain(entry) {
      var p = inflight.run('again:' + entry.id, function () {
        // replacesEntryId: when done, main merges into or replaces this missing entry.
        return suite.grabber.download({ url: entry.url, height: P.downloadHeight(entry.height) || 1080, replacesEntryId: entry.id });
      });
      if (!p) return;
      p.then(function () {
        Shell.toast('Downloading “' + (entry.title || 'the clip') + '” again. It shows up here when it finishes.', { kind: 'info' });
      }, function (err) {
        Shell.toast("Couldn't start the download: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    function remove(entry) {
      var title = entry.title || 'Untitled video';
      Shell.confirm({
        title: 'Delete clip',
        message: 'Delete "' + title + '"? Resolve projects using this file will show it offline.',
        confirmLabel: 'Delete',
        danger: true,
      }).then(function (ok) {
        if (!ok) return null;
        var p = inflight.run('delete:' + entry.id, function () { return suite.library.delete(entry.id); });
        if (!p) return null;
        setDeleting(entry.id, true);
        return p.then(function () {
          setDeleting(entry.id, false);
          Shell.toast('Deleted “' + title + '”', { kind: 'success' });
          var at = cards.findIndex(function (c) { return c.entry.id === entry.id; });
          refocusIndex = at === -1 ? 0 : at;
          if (selectedId === entry.id) { selectedId = null; drawer.hide(false); }
          Shell.emit('library:changed', { reason: 'delete', entryId: entry.id });
        }, function (err) {
          setDeleting(entry.id, false);
          Shell.toast("Couldn't delete “" + title + '”: ' + Shell.errorText(err), { kind: 'error' });
        });
      });
    }

    function setDeleting(id, on) {
      if (on) deleting.add(id); else deleting.delete(id);
      cards.forEach(function (c) {
        if (c.entry.id !== id) return;
        c.el.classList.toggle('is-busy', on);
        if (on) c.main.setAttribute('aria-busy', 'true'); else c.main.removeAttribute('aria-busy');
      });
    }

    // Resolves with the stored tags; a refusal rejects (the editor shows it).
    function saveTags(entry, tags) {
      return suite.library.setTags(entry.id, tags).then(function (stored) {
        if (!stored) throw new Error('That clip is no longer in your library.');
        Shell.emit('library:changed', { reason: 'tags', entryId: entry.id });
        return stored.tags;
      });
    }

    function clearFilters() {
      search.value = '';
      selProject.value = '';
      selHeight.value = '';
      selTag.value = '';
      selKey.value = '';
      selDuration.value = '';
      selType.value = '';
      selLicence.value = '';
      refreshShown();
      search.focus();
    }

    // ---- Wiring ---------------------------------------------------------------
    var debounce = null;
    search.addEventListener('input', function () {
      clearTimeout(debounce);
      debounce = setTimeout(refreshShown, SEARCH_DEBOUNCE_MS);
    });
    search.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && search.value) { ev.preventDefault(); search.value = ''; refreshShown(); }
    });
    disposers.push(function () { clearTimeout(debounce); });
    [selProject, selType, selLicence, selHeight, selDuration, selKey, selTag].forEach(function (s) { s.addEventListener('change', refreshShown); });

    disposers.push(Shell.on('library:changed', function () { load(); }));
    // A song's key and tempo arrive when its analysis ends.
    var offReady = suite.analysis.onReady(function (p) { if (p && p.music) load(); });
    if (typeof offReady === 'function') disposers.push(offReady);
    // Esc closes the drawer from anywhere in the Library (a focused card, the toolbar),
    // after the search field, the ⋯ menu and the drawer itself had their turn.
    wrap.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape' || ev.defaultPrevented || !selectedId) return;
      ev.preventDefault();
      drawer.hide();
    });
    // A download that finishes while the Library is open (Download again) is a new entry.
    var jobStatus = new Map();
    var primed = false;
    var offJobs = suite.grabber.onJobs(function (jobs) {
      var done = false;
      (Array.isArray(jobs) ? jobs : []).forEach(function (j) {
        if (primed && j.status === 'done' && jobStatus.get(j.id) !== 'done') done = true;
        jobStatus.set(j.id, j.status);
      });
      primed = true;
      if (done) Shell.emit('library:changed', { reason: 'download' });
    });
    if (typeof offJobs === 'function') disposers.push(offJobs);
    suite.grabber.list().then(function (jobs) {
      if (primed || disposed) return;
      (Array.isArray(jobs) ? jobs : []).forEach(function (j) { jobStatus.set(j.id, j.status); });
      primed = true;
    }, function () {});

    // ---- Start ------------------------------------------------------------------
    suite.library.status().then(function (s) {
      if (disposed) return;
      if (s && s.ok) { load(); search.focus(); return; }
      toolbar.hidden = true;
      showMessage('Library unavailable: ' + ((s && s.error) || 'unknown error'), true);
    }, function (err) {
      if (!disposed) showMessage('Library unavailable: ' + Shell.errorText(err), true);
    });

    return function unmount() {
      disposed = true;
      loadSeq++;
      listSeq++;
      disposers.forEach(function (d) { try { d(); } catch (err) { console.error(err); } });
    };
  }

  Shell.registerApp({
    id: 'library',
    name: 'Library',
    icon: 'library',
    mount: mount,
  });
})();
