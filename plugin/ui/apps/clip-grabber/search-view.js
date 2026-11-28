'use strict';

// Clip Grabber YouTube search: the search field (Enter searches), the filters
// (Creative Commons only: a new search; length chips: applied to the results
// already loaded), the results grid and Load more. view.js shows the panel and
// decides what opening a result does.
//
// CG.createSearchView(suite, hooks) -> {fieldEl, panelEl, focus, focusResults, hasSearched, dispose}
//   hooks.onSearch()                 a search starts (also when it comes from the cache)
//   hooks.onOpen(result, {cc})       a result was clicked
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  // search.js refuses pages past 10 (BAD_PAGE), so Load more stops there.
  var MAX_PAGE = 10;
  var LENGTHS = [['any', 'Any length'], ['short', 'Under 4 min'], ['medium', '4–20 min'], ['long', 'Over 20 min']];
  var SKELETONS = 6;

  function createSearchView(suite, hooks) {
    var hk = hooks || {};
    var disposed = false;
    // The search on screen. Results are kept per query + CC for the session.
    var st = null; // {key, query, cc, results, page, hasMore, status: 'loading'|'ready'|'error', error}
    var cache = new Map();
    var bucket = 'any';
    var seq = 0;
    var moreBusy = false;
    var tiles = new Map(); // videoId -> result card element, reused across renders
    var lastOpened = null; // videoId of the result opened last (Back to results returns to it)

    // ---- Field ----------------------------------------------------------
    var input = h('input', {
      id: 'cg-search',
      class: 'url-input',
      type: 'text',
      placeholder: 'Search YouTube',
      autocomplete: 'off',
      spellcheck: 'false',
      enterkeyhint: 'search',
      maxlength: '200',
    });
    var btnSearch = h('button', { class: 'btn btn--primary btn--md search-go', type: 'button', text: 'Search' });
    var fieldEl = h('div', { class: 'url-field search-field', role: 'search' },
      h('label', { for: 'cg-search', class: 'visually-hidden', text: 'Search YouTube' }),
      Shell.icon('search', 15, 2), input, btnSearch);

    // ---- Panel ----------------------------------------------------------
    var ccBox = h('input', { id: 'cg-cc', type: 'checkbox', class: 'cc-check' });
    var ccToggle = h('label', { for: 'cg-cc', class: 'cc-toggle', title: 'Only videos marked Creative Commons on YouTube' },
      ccBox, h('span', { text: 'Creative Commons only' }));
    var chips = LENGTHS.map(function (l) {
      var b = h('button', { class: 'len-chip', type: 'button', 'aria-pressed': l[0] === bucket ? 'true' : 'false', text: l[1] });
      b._bucket = l[0];
      b.addEventListener('click', function () { setBucket(l[0]); });
      return b;
    });
    var count = h('span', { class: 'search-count', 'aria-live': 'polite' });
    var filters = h('div', { class: 'search-filters' },
      ccToggle, h('span', { class: 'search-sep', 'aria-hidden': 'true' }),
      h('div', { class: 'len-chips', role: 'group', 'aria-label': 'Length' }, chips), count);
    var message = h('div', { class: 'search-message', hidden: true });
    var grid = h('div', { class: 'results' });
    var btnMore = h('button', { class: 'btn btn--md search-more', type: 'button', text: 'Load more', hidden: true });
    var panelEl = h('section', { class: 'search', 'aria-label': 'Search results', 'aria-busy': 'false' },
      filters, message, grid, btnMore);

    // ---- Search ---------------------------------------------------------
    function keyFor(query, cc) { return (cc ? 'cc:' : 'all:') + query; }

    function run() {
      var query = input.value.trim();
      if (!query) { input.focus(); return; }
      var cc = ccBox.checked;
      var key = keyFor(query, cc);
      if (hk.onSearch) hk.onSearch();
      var mySeq = ++seq;
      moreBusy = false;
      var hit = cache.get(key);
      if (hit && hit.status === 'ready') {
        st = hit;
        render();
        return;
      }
      st = { key: key, query: query, cc: cc, results: [], page: 0, hasMore: false, status: 'loading', error: null };
      render();
      suite.grabber.search({ query: query, cc: cc, page: 1 }).then(function (res) {
        if (mySeq !== seq || disposed) return;
        st.results = F.mergeResults([], res && res.results);
        st.page = 1;
        st.hasMore = !!(res && res.hasMore) && st.page < MAX_PAGE;
        st.status = 'ready';
        cache.set(key, st);
        render();
      }, function (err) {
        if (mySeq !== seq || disposed) return;
        st.status = 'error';
        st.error = Shell.errorText(err);
        render();
      });
    }

    function loadMore() {
      if (!st || st.status !== 'ready' || !st.hasMore || moreBusy) return;
      var mine = st;
      var mySeq = seq;
      var page = mine.page + 1;
      var before = mine.results.length;
      moreBusy = true;
      render();
      suite.grabber.search({ query: mine.query, cc: mine.cc, page: page }).then(function (res) {
        if (mySeq !== seq || disposed) return;
        moreBusy = false;
        // The order can shift between fetches: videos already shown are dropped.
        mine.results = F.mergeResults(mine.results, res && res.results);
        mine.page = page;
        mine.hasMore = !!(res && res.hasMore) && page < MAX_PAGE;
        render();
        // Load more went away: move focus to the first new result instead of <body>.
        if (!mine.hasMore && document.activeElement === document.body) focusFirstNew(before);
      }, function (err) {
        if (mySeq !== seq || disposed) return;
        moreBusy = false;
        render();
        Shell.toast("Couldn't load more results: " + Shell.errorText(err), { kind: 'error' });
      });
    }

    function focusFirstNew(before) {
      var fresh = st ? st.results.slice(before) : [];
      var shown = F.filterByDuration(fresh, bucket);
      var tile = shown.length ? tiles.get(shown[0].videoId) : null;
      if (tile) tile.focus();
    }

    function setBucket(b) {
      if (b === bucket) return;
      bucket = b;
      chips.forEach(function (c) { c.setAttribute('aria-pressed', c._bucket === b ? 'true' : 'false'); });
      render();
    }

    // ---- Rendering --------------------------------------------------------
    function tileFor(r) {
      var t = tiles.get(r.videoId);
      if (t) return t;
      var thumb = h('span', { class: 'result-thumb' }, h('span', { class: 'thumb-icon' }, Shell.icon('film', 26, 1.5)));
      // Main only hands out *.ytimg.com / *.ggpht.com thumbnails (search.js); the CSP allows only those.
      if (r.thumbnail && /^https:\/\//.test(r.thumbnail)) {
        var img = h('img', { alt: '', referrerpolicy: 'no-referrer', draggable: 'false', loading: 'lazy' });
        img.addEventListener('error', function () { img.remove(); });
        img.src = r.thumbnail;
        thumb.appendChild(img);
      }
      var dur = F.formatDuration(r.duration);
      if (dur) thumb.appendChild(h('span', { class: 'thumb-badge', text: dur }));
      var meta = [r.channel, F.formatViews(r.views)].filter(Boolean).join(' · ');
      t = h('button', { class: 'result', type: 'button', title: r.title || '' },
        thumb,
        h('span', { class: 'result-title', text: r.title || 'Untitled video' }),
        meta ? h('span', { class: 'result-meta', text: meta }) : null);
      t.addEventListener('click', function () {
        lastOpened = r.videoId;
        if (hk.onOpen) hk.onOpen(r, { cc: !!(st && st.cc) });
      });
      tiles.set(r.videoId, t);
      return t;
    }

    function plural(n) { return n + (n === 1 ? ' result' : ' results'); }

    function lengthText(b) {
      var l = LENGTHS.find(function (x) { return x[0] === b; });
      return l ? l[1].toLowerCase() : '';
    }

    function render() {
      panelEl.setAttribute('aria-busy', st && st.status === 'loading' ? 'true' : 'false');
      Shell.clear(grid);
      Shell.clear(message);
      message.hidden = true;
      message.className = 'search-message';
      btnMore.hidden = true;
      count.textContent = '';
      if (!st) return;

      if (st.status === 'loading') {
        for (var i = 0; i < SKELETONS; i++) {
          grid.appendChild(h('span', { class: 'result result--skeleton', 'aria-hidden': 'true' },
            h('span', { class: 'result-thumb skeleton' }),
            h('span', { class: 'sk-line sk-line--title skeleton' }),
            h('span', { class: 'sk-line sk-line--meta skeleton' })));
        }
        grid.appendChild(h('span', { class: 'visually-hidden', text: 'Searching…' }));
        return;
      }
      if (st.status === 'error') {
        var retry = h('button', { class: 'btn btn--md', type: 'button', text: 'Try again' });
        retry.addEventListener('click', function () {
          input.value = st.query;
          ccBox.checked = st.cc;
          ccToggle.classList.toggle('is-on', st.cc);
          run();
        });
        message.className = 'search-message search-message--error';
        message.setAttribute('role', 'alert');
        message.appendChild(h('span', { class: 'card-error-icon' }, Shell.icon('alert', 16, 2.2)));
        message.appendChild(h('div', { class: 'card-error-text' },
          h('strong', { text: "Couldn't search YouTube" }), h('span', { text: st.error || 'Something went wrong.' })));
        message.appendChild(retry);
        message.hidden = false;
        return;
      }
      message.removeAttribute('role');

      var shown = F.filterByDuration(st.results, bucket);
      count.textContent = shown.length === st.results.length ? plural(st.results.length)
        : shown.length + ' of ' + plural(st.results.length);
      shown.forEach(function (r) { grid.appendChild(tileFor(r)); });
      if (!st.results.length) {
        message.appendChild(h('span', { text: 'No videos found for “' + st.query + '”' + (st.cc ? ' with a Creative Commons licence.' : '.') }));
        message.hidden = false;
      } else if (!shown.length) {
        message.appendChild(h('span', { text: 'None of the loaded results are ' + lengthText(bucket) + '.' +
          (st.hasMore ? ' Load more, or pick another length.' : ' Pick another length.') }));
        message.hidden = false;
      }
      btnMore.hidden = !st.hasMore;
      // Not disabled while loading: a disabled button drops focus to <body>.
      btnMore.setAttribute('aria-disabled', moreBusy ? 'true' : 'false');
      btnMore.classList.toggle('is-busy', moreBusy);
      btnMore.textContent = moreBusy ? 'Loading…' : 'Load more';
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); run(); }
    });
    btnSearch.addEventListener('click', run);
    btnMore.addEventListener('click', loadMore);
    // Creative Commons is a different YouTube query: the search on screen runs
    // again with the new value (its own query, even if the field was edited
    // since). Before any search it only sets the filter for the first one.
    ccBox.addEventListener('change', function () {
      ccToggle.classList.toggle('is-on', ccBox.checked);
      if (!st) return;
      input.value = st.query;
      run();
    });

    return {
      fieldEl: fieldEl,
      panelEl: panelEl,
      focus: function () { input.focus(); input.select(); },
      // Back to results: the result opened last when it is still shown, else the field.
      focusResults: function () {
        var t = lastOpened ? tiles.get(lastOpened) : null;
        if (t && t.isConnected) t.focus({ preventScroll: true });
        else input.focus({ preventScroll: true });
      },
      hasSearched: function () { return !!st; },
      dispose: function () { disposed = true; seq++; },
    };
  }

  CG.createSearchView = createSearchView;
})();
