'use strict';

// The suite's settings sheet (approved Settings-Sources / Settings-Tags mockups): one sheet
// for every app, opened by the rail's gear whichever app is active, with three sections
// as tabs: General (general-panel.js), Tags & folders (tags-panel.js) and Sources
// (sources-panel.js). The panels share one settings store; every saved change is
// announced as Shell 'settings:changed' (with the stored settings) so the open app
// follows it.
//
// The ctx each panel gets: {store, update(patch | fn(settings) -> patch, what) -> Promise<settings>,
//   save(patch | fn, what, refill(settings)) (update + an error toast + refill), fail(what) -> onError}.
// Updates run one after another, and a function patch is built from the settings as
// they are when its turn comes, so two quick changes to one object both land.
(function () {
  var Shell = globalThis.Shell;
  var CG = globalThis.ClipGrabber;
  var SS = (globalThis.SuiteSettings = globalThis.SuiteSettings || { panels: {} });
  var h = Shell.h;
  var TABS = [['general', 'General'], ['tags', 'Tags & folders'], ['sources', 'Sources']];
  var lastTab = 'general';

  function mountSheet(el, suite) {
    var store = CG.createStore(suite);
    var queue = Promise.resolve();
    var cleanups = [];

    function fail(what) {
      return function (err) { Shell.toast("Couldn't save " + what + ': ' + Shell.errorText(err), { kind: 'error' }); };
    }
    function update(patch) {
      var run = queue.then(function () {
        var p = typeof patch === 'function' ? patch(store.state.settings || {}) : patch;
        return store.updateSettings(p);
      });
      queue = run.catch(function () {});
      return run;
    }
    function save(patch, what, refill) {
      return update(patch).catch(function (err) {
        fail(what)(err);
        if (refill) refill(store.state.settings);
      });
    }
    var ctx = { store: store, update: update, save: save, fail: fail };
    cleanups.push(store.subscribe(function (state, patch) {
      if ('settings' in patch && state.settings) Shell.emit('settings:changed', state.settings);
    }));

    // ---- Tabs (roving tabindex; arrows move between them)
    var tabs = [];
    var panels = {};
    var tablist = h('div', { class: 'set-tabs', role: 'tablist', 'aria-label': 'Settings sections' });
    TABS.forEach(function (t) {
      var tab = h('button', { id: 'set-tab-' + t[0], class: 'set-tab', type: 'button', role: 'tab', 'aria-controls': 'set-panel-' + t[0], text: t[1] });
      tab._id = t[0];
      tab.addEventListener('click', function () { select(t[0], false); });
      tabs.push(tab);
      tablist.appendChild(tab);
      panels[t[0]] = h('div', { id: 'set-panel-' + t[0], class: 'set-panel', role: 'tabpanel', 'aria-labelledby': 'set-tab-' + t[0], hidden: true });
    });
    tablist.addEventListener('keydown', function (e) {
      var i = tabs.indexOf(document.activeElement);
      var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      var next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : d ? (i + d + tabs.length) % tabs.length : null;
      if (next === null || i === -1) return;
      e.preventDefault();
      select(tabs[next]._id, true);
    });
    var mounted = {};
    function select(id, focus) {
      lastTab = id;
      tabs.forEach(function (t) {
        var on = t._id === id;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
        if (on && focus) t.focus();
        panels[t._id].hidden = !on;
      });
      // A panel is built the first time it is shown (Sources reads openshelf:sources).
      if (!mounted[id] && store.state.settings) {
        mounted[id] = true;
        try {
          var c = SS.panels[id](panels[id], suite, ctx);
          if (typeof c === 'function') cleanups.push(c);
        } catch (err) {
          console.error('settings panel failed', err);
        }
      }
    }

    el.appendChild(tablist);
    TABS.forEach(function (t) { el.appendChild(panels[t[0]]); });
    var loading = h('p', { class: 'hint', text: 'Loading settings…' });
    el.appendChild(loading);
    var disposed = false;
    store.refreshSettings().then(function () {
      if (disposed) return;
      loading.remove();
      select(lastTab, false);
    }, function (err) {
      if (disposed) return;
      loading.textContent = "Couldn't read the settings: " + Shell.errorText(err);
      loading.setAttribute('role', 'alert');
    });
    TABS.forEach(function (t, i) { tabs[i].setAttribute('aria-selected', t[0] === lastTab ? 'true' : 'false'); tabs[i].tabIndex = t[0] === lastTab ? 0 : -1; });

    return function () {
      disposed = true;
      cleanups.forEach(function (c) { try { c(); } catch (err) { console.error(err); } });
    };
  }

  Shell.registerSettings(mountSheet);
})();
