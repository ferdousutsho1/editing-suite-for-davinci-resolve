'use strict';

// Shared state for the Clip Grabber parts (main view, queue, settings sheet):
// settings, the polled Resolve context, the destination folder and per-job
// renderer-only extras. createStore(suite) -> {state, set, subscribe, refreshSettings, updateSettings}
(function () {
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});

  function createStore(suite) {
    var state = { settings: null, ctx: null, dest: null, jobExtras: new Map() };
    var subs = [];
    function set(patch) {
      Object.assign(state, patch);
      subs.slice().forEach(function (fn) {
        try { fn(state, patch); } catch (err) { console.error(err); }
      });
    }
    return {
      state: state,
      set: set,
      subscribe: function (fn) {
        subs.push(fn);
        return function () { subs = subs.filter(function (f) { return f !== fn; }); };
      },
      refreshSettings: function () {
        return suite.settings.get().then(function (s) { set({ settings: s }); return s; });
      },
      updateSettings: function (patch) {
        return suite.settings.update(patch).then(function (s) { set({ settings: s }); return s; });
      },
    };
  }

  CG.createStore = createStore;
})();
