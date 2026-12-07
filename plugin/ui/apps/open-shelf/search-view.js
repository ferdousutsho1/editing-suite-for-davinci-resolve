'use strict';

// Open Shelf search: the field, the category tabs, the source chips (click to leave a
// source out of the search; each shows how its last answer went), the licence, length
// and orientation filters, the results grid with infinite scroll (shelf-logic's
// shouldLoadMore and loadMode; a Load more button when a page brought nothing new, R11)
// and the attribution line some sources ask for ("Powered by GIPHY").
//
// OS.createSearchView(suite, hooks) -> {el, focus, category(), focusCard(resultId), setPaused(bool), dispose}
//   hooks.sources     openshelf:sources (browse-only ones are left out here)
//   hooks.onOpen(item) a card was opened
//   hooks.scroller()  the element that scrolls the app
//   hooks.fieldAside  an element beside the search field (optional)
//   hooks.footLead    an element beside the footer line (optional)
//   hooks.beforeResults an element between the filters and the results (optional)
//   hooks.onCategory(id) the tab changed (optional)
(function () {
  var Shell = globalThis.Shell;
  var L = globalThis.OpenShelfLogic;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var SKELETONS = 8;
  var CACHE_LIMIT = 8;

  function categoryLabel(id) {
    var row = L.CATEGORIES.filter(function (c) { return c[0] === id; })[0];
    return row ? row[1] : id;
  }

  function createSearchView(suite, hooks) {
    var hk = hooks || {};
    var sources = (hk.sources || []).filter(function (s) { return s && !s.browseOnly; });
    var byId = {};
    sources.forEach(function (s) { byId[s.id] = s; });
    var sourceName = function (id) { return byId[id] ? byId[id].name : id; };

    var disposed = false;
    var paused = false;
    var category = L.CATEGORIES[0][0];
    var leftOut = {}; // source id -> true: the user switched its chip off
    var choice = { licence: 'any', length: 'any', orientation: 'any' };
    var st = null; // {key, req, page, loading, error}
    var cache = new Map();
    var cards = []; // the cards in the grid, in order
    var cardById = new Map();
    var gridFor = null; // the search the grid shows
    var checkQueued = false;

    // ---- Field ----------------------------------------------------------------------
    var input = h('input', {
      id: 'os-search', class: 'url-input', type: 'text', placeholder: 'Search free media',
      autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search', maxlength: '200',
    });
    var btnSearch = h('button', { class: 'btn btn--primary btn--md search-go', type: 'button', text: 'Search' });
    var field = h('div', { class: 'url-field os-search', role: 'search' },
      h('label', { for: 'os-search', class: 'visually-hidden', text: 'Search free media' }),
      Shell.icon('search', 15, 2), input, btnSearch);

    // ---- Tabs -----------------------------------------------------------------------
    var tabs = L.CATEGORIES.map(function (c) {
      var t = h('button', { class: 'os-tab', type: 'button', role: 'tab', id: 'os-tab-' + c[0], text: c[1] });
      t.addEventListener('click', function () { setCategory(c[0]); });
      return t;
    });
    var tablist = h('div', { class: 'os-tabs', role: 'tablist', 'aria-label': 'Category' }, tabs);
    // Arrows move between tabs; Enter or Space (the button's click) picks one.
    tablist.addEventListener('keydown', function (e) {
      var i = tabs.indexOf(document.activeElement);
      if (i === -1) return;
      var next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
      if (next === null) return;
      e.preventDefault();
      var t = tabs[(next + tabs.length) % tabs.length];
      tabs.forEach(function (b) { b.tabIndex = b === t ? 0 : -1; });
      t.focus();
    });

    // ---- Chips and filters ------------------------------------------------------------
    var chipsBox = h('div', { class: 'os-chips', role: 'group', 'aria-label': 'Sources' });
    function select(id, label) {
      var s = h('select', { id: id, class: 'field os-select' });
      return { el: s, wrap: h('label', { class: 'os-filter', for: id }, h('span', { class: 'os-filter-label', text: label }), s) };
    }
    var selLicence = select('os-licence', 'Licence');
    var selLength = select('os-length', 'Length');
    var selOrientation = select('os-orientation', 'Shape');
    // Preview volume, on the Music and SFX tabs (the play buttons on the cards).
    var vol = Shell.volumeControl();
    var filterRow = h('div', { class: 'os-filters' },
      h('span', { class: 'os-filter-label', 'aria-hidden': 'true', text: 'Sources' }), chipsBox,
      h('span', { class: 'grow' }), selLicence.wrap, selLength.wrap, selOrientation.wrap, vol.el);

    function fill(sel, options, value) {
      Shell.clear(sel);
      options.forEach(function (o) { sel.appendChild(h('option', { value: o[0], text: o[1] })); });
      sel.value = value;
    }

    function renderFilters() {
      var opts = L.filterOptions(category);
      vol.el.hidden = !L.isAudio(category);
      fill(selLicence.el, opts.licences, choice.licence);
      selLength.wrap.hidden = !opts.lengths;
      if (opts.lengths) fill(selLength.el, opts.lengths, choice.length);
      selOrientation.wrap.hidden = !opts.orientation;
      if (opts.orientation) fill(selOrientation.el, opts.orientations, choice.orientation);
    }

    [[selLicence.el, 'licence'], [selLength.el, 'length'], [selOrientation.el, 'orientation']].forEach(function (p) {
      p[0].addEventListener('change', function () {
        choice[p[1]] = p[0].value;
        if (st) run();
      });
    });

    function inCategory() {
      return sources.filter(function (s) { return (s.categories || []).indexOf(category) !== -1; });
    }

    function renderChips() {
      Shell.clear(chipsBox);
      var shownSearch = st && st.req.category === category && !st.error ? st : null;
      var total = shownSearch ? shownSearch.page.items.length : 0;
      inCategory().forEach(function (s) {
        var status = shownSearch ? shownSearch.page.status[s.id] : undefined;
        var c = L.chipFor(s, status, { count: shownSearch ? shownSearch.page.counts[s.id] || 0 : 0, total: total });
        var userOff = !!leftOut[s.id];
        var chip = h('button', {
          class: 'os-chip os-chip--' + c.tone + (userOff || c.inactive ? ' is-off' : ''),
          type: 'button',
          'aria-pressed': userOff ? 'false' : 'true',
          title: userOff ? s.name + ' is left out of this search. Click to include it.' : c.title,
        },
        h('span', { class: 'os-chip-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'os-chip-name', text: s.name }),
        c.label && !userOff ? h('span', { class: 'os-chip-note', text: '· ' + c.label }) : null);
        chip.addEventListener('click', function () {
          if (c.inactive && !userOff) {
            Shell.toast(c.title + '.', { kind: 'info' });
            return;
          }
          if (userOff) delete leftOut[s.id];
          else leftOut[s.id] = true;
          if (st) run();
          else renderChips();
        });
        chipsBox.appendChild(chip);
      });
    }

    // ---- Results ----------------------------------------------------------------------
    var message = h('div', { class: 'search-message os-message', hidden: true });
    var grid = h('div', { class: 'os-grid', 'aria-label': 'Results' });
    var attribution = h('p', { class: 'os-attrib', hidden: true });
    var footText = h('span', { class: 'os-foot-text' });
    var btnMore = h('button', { class: 'btn btn--md os-more', type: 'button', text: 'Load more', hidden: true });
    var foot = h('div', { class: 'os-foot', 'aria-live': 'polite' }, footText, btnMore);
    var panel = h('section', { class: 'os-results', 'aria-label': 'Search results', 'aria-busy': 'false' },
      message, grid, attribution, hk.footLead ? h('div', { class: 'os-foot-row' }, hk.footLead, foot) : foot);
    // hk.fieldAside sits beside the search field (the paste-a-link field), hk.footLead
    // beside the footer (the timeline slot readout), hk.beforeResults above the grid (the queue).
    var el = h('div', { class: 'os-search-view' },
      hk.fieldAside ? h('div', { class: 'os-field-row' }, field, hk.fieldAside) : field,
      tablist, filterRow, hk.beforeResults || null, panel);

    function request() {
      var query = input.value.trim();
      var picked = inCategory().filter(function (s) { return !leftOut[s.id]; }).map(function (s) { return s.id; });
      var req = { query: query, category: category, filters: L.buildFilters(category, choice) };
      // All picked: the aggregator asks every source and reports the ones that are off.
      if (picked.length !== inCategory().length) req.sourceIds = picked;
      return req;
    }

    function run() {
      var req = request();
      if (!req.query) { input.focus(); return; }
      if (req.sourceIds && !req.sourceIds.length) {
        resetGrid(null);
        st = null;
        showMessage('Switch on at least one source to search ' + categoryLabel(category) + '.');
        renderChips();
        return;
      }
      var key = L.searchKey(req);
      if (hk.onSearch) hk.onSearch();
      OS.stopPreview();
      var hit = cache.get(key);
      if (hit && !hit.error) {
        st = hit;
        render();
        scrollTop();
        return;
      }
      var mine = { key: key, req: req, page: L.emptyState(), loading: true, error: null };
      st = mine;
      remember(mine);
      render();
      scrollTop();
      suite.shelf.search(req).then(function (res) {
        mine.page = L.mergePage(mine.page, res);
        mine.loading = false;
        if (!disposed && st === mine) render();
      }, function (err) {
        mine.loading = false;
        mine.error = Shell.errorText(err);
        cache.delete(key);
        if (!disposed && st === mine) render();
      });
    }

    function remember(s) {
      cache.delete(s.key);
      cache.set(s.key, s);
      while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    }

    function loadMore() {
      var mine = st;
      if (!mine || mine.loading || mine.error || !mine.page.cursor) return;
      mine.loading = true;
      render();
      suite.shelf.search(Object.assign({}, mine.req, { cursor: mine.page.cursor })).then(function (res) {
        mine.page = L.mergePage(mine.page, res);
        mine.loading = false;
        if (!disposed && st === mine) render();
      }, function (err) {
        mine.loading = false;
        // No auto-loading after a failure: Load more tries again.
        mine.page = Object.assign({}, mine.page, { added: 0 });
        if (disposed || st !== mine) return;
        render();
        Shell.toast("Couldn't load more results: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    function scrollTop() {
      var sc = hk.scroller && hk.scroller();
      var top = el.offsetTop;
      if (sc && sc.scrollTop > top) sc.scrollTop = top;
    }

    // Loads the next page when the bottom of the grid is near (and the last page
    // brought something new).
    function check() {
      checkQueued = false;
      if (paused || disposed || !st || st.error || el.hidden) return;
      var sc = hk.scroller && hk.scroller();
      if (!sc) return;
      var bottom = grid.getBoundingClientRect().bottom - sc.getBoundingClientRect().top;
      if (L.shouldLoadMore(bottom, sc.clientHeight, st.loading, L.loadMode(st.page) !== 'auto')) loadMore();
    }
    function queueCheck() {
      if (checkQueued) return;
      checkQueued = true;
      requestAnimationFrame(check);
    }

    function resetGrid(forSearch) {
      cards.forEach(function (c) { c.dispose(); });
      cards = [];
      cardById.clear();
      Shell.clear(grid);
      gridFor = forSearch;
    }

    // Adds the cards the grid doesn't have yet.
    function syncGrid() {
      if (gridFor !== st) resetGrid(st);
      var items = st.page.items;
      for (var i = cards.length; i < items.length; i++) {
        var c = OS.createCard(items[i], { suite: suite, sourceName: sourceName, onOpen: hk.onOpen });
        cards.push(c);
        cardById.set(items[i].resultId, c);
        grid.appendChild(c.el);
      }
    }

    function showMessage(text, kind) {
      Shell.clear(message);
      message.className = 'search-message os-message' + (kind === 'error' ? ' search-message--error' : '');
      message.removeAttribute('role');
      message.appendChild(h('span', { text: text }));
      message.hidden = false;
    }

    function renderTabs() {
      tabs.forEach(function (t, i) {
        var on = L.CATEGORIES[i][0] === category;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
      });
    }

    function render() {
      renderTabs();
      renderChips();
      message.hidden = true;
      attribution.hidden = true;
      btnMore.hidden = true;
      footText.textContent = '';
      panel.setAttribute('aria-busy', st && st.loading ? 'true' : 'false');
      if (!st) {
        resetGrid(null);
        showMessage('Search free music, sound effects, videos, images, GIFs and stickers. Every result shows its licence.');
        return;
      }
      var label = categoryLabel(st.req.category);
      if (st.error) {
        resetGrid(null);
        Shell.clear(message);
        message.className = 'search-message os-message search-message--error';
        message.setAttribute('role', 'alert');
        var retry = h('button', { class: 'btn btn--md', type: 'button', text: 'Try again' });
        retry.addEventListener('click', function () { input.value = st.req.query; run(); });
        message.appendChild(h('span', { class: 'card-error-icon' }, Shell.icon('alert', 16, 2.2)));
        message.appendChild(h('div', { class: 'card-error-text' },
          h('strong', { text: "Couldn't search " + label }), h('span', { text: st.error || 'Something went wrong.' })));
        message.appendChild(retry);
        message.hidden = false;
        return;
      }
      if (st.loading && !st.page.pages) {
        resetGrid(st);
        for (var i = 0; i < SKELETONS; i++) {
          grid.appendChild(h('div', { class: 'os-card os-card--skeleton', 'aria-hidden': 'true' },
            h('div', { class: 'os-card-media skeleton' + (L.isAudio(st.req.category) ? ' os-card-media--audio' : '') }),
            h('span', { class: 'sk-line sk-line--title skeleton' }),
            h('span', { class: 'sk-line sk-line--meta skeleton' })));
        }
        footText.textContent = 'Searching…';
        gridFor = null; // the skeletons go when the first page comes
        return;
      }
      syncGrid();
      var page = st.page;
      var mode = L.loadMode(page);
      var q = '“' + st.req.query + '”';
      if (!page.items.length) {
        showMessage(mode === 'button'
          ? 'Nothing yet for ' + q + ': some sources didn’t answer. Try again in a moment.'
          : 'Nothing found for ' + q + ' in ' + label + '.');
      }
      // The credit some sources ask for wherever their results are shown.
      var lines = [];
      Object.keys(page.counts).forEach(function (id) {
        var a = byId[id] && byId[id].attribution;
        if (a && page.counts[id] > 0 && lines.indexOf(a) === -1) lines.push(a);
      });
      attribution.textContent = lines.join(' · ');
      attribution.hidden = !lines.length;

      if (st.loading) {
        footText.textContent = 'Loading more…';
      } else if (mode === 'auto') {
        footText.textContent = 'Scroll for more — results keep loading';
      } else if (mode === 'button') {
        btnMore.hidden = false;
        btnMore.textContent = page.items.length ? 'Load more' : 'Try again';
        if (page.done && page.items.length) footText.textContent = 'Some sources didn’t answer.';
      } else if (page.items.length) {
        footText.textContent = 'That’s everything for ' + q + '.';
      }
      // Not disabled while loading: a disabled button drops focus to <body>.
      btnMore.setAttribute('aria-disabled', st.loading ? 'true' : 'false');
      queueCheck();
    }

    function setCategory(id) {
      if (id === category) return;
      category = id;
      if (hk.onCategory) hk.onCategory(id);
      choice.length = 'any';
      choice.orientation = 'any';
      renderFilters();
      if (input.value.trim()) run();
      else {
        st = null;
        render();
      }
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); run(); }
    });
    btnSearch.addEventListener('click', run);
    btnMore.addEventListener('click', loadMore);

    var sc = hk.scroller && hk.scroller();
    if (sc) sc.addEventListener('scroll', queueCheck, { passive: true });
    window.addEventListener('resize', queueCheck);

    renderFilters();
    render();

    return {
      el: el,
      focus: function () { input.focus(); input.select(); },
      category: function () { return category; },
      // Back from the detail: the card that was opened, else the field.
      focusCard: function (resultId) {
        var c = cardById.get(resultId);
        if (c && c.el.isConnected) c.focus({ preventScroll: true });
        else input.focus({ preventScroll: true });
      },
      setPaused: function (p) {
        paused = !!p;
        if (paused) OS.stopPreview();
        else queueCheck();
      },
      dispose: function () {
        disposed = true;
        OS.stopPreview();
        vol.dispose();
        resetGrid(null);
        if (sc) sc.removeEventListener('scroll', queueCheck);
        window.removeEventListener('resize', queueCheck);
      },
    };
  }

  OS.createSearchView = createSearchView;
})();
