'use strict';

// The connection to Resolve through WorkflowIntegration.node, cached like
// Blackmagic's SamplePromisePlugin. Main process only. `WI` is injected so the
// caching rules can be tested without Resolve.
//
// - Parallel callers share one InitializePromise / GetResolvePromise call.
// - A failed (rejected or null) initialize or connection is not cached: the
//   next call tries again.
// - After cleanup() nothing may (re)initialize the interface.
function createResolveConnection(WI, pluginId) {
  let initPromise = null; // the in-flight/settled InitializePromise call
  let resolvePromise = null; // the in-flight/settled GetResolvePromise call
  let shuttingDown = false;

  function initialize() {
    if (!initPromise) {
      const p = Promise.resolve(WI.InitializePromise(pluginId)).then(
        (obj) => {
          if (!obj) {
            console.error('Editing Suite: failed to initialize Workflow Integration');
            if (initPromise === p) initPromise = null; // allow a later retry
          }
          return obj;
        },
        (err) => {
          if (initPromise === p) initPromise = null;
          throw err;
        },
      );
      initPromise = p;
    }
    return initPromise;
  }

  async function getResolve() {
    if (shuttingDown) return null;
    if (!resolvePromise) {
      if (!(await initialize())) return null;
      if (shuttingDown) return null;
      if (!resolvePromise) {
        const p = Promise.resolve(WI.GetResolvePromise()).then(
          (obj) => {
            if (!obj && resolvePromise === p) resolvePromise = null;
            return obj || null;
          },
          (err) => {
            if (resolvePromise === p) resolvePromise = null;
            throw err;
          },
        );
        resolvePromise = p;
      }
    }
    return resolvePromise;
  }

  function cleanup() {
    shuttingDown = true;
    if (!initPromise && !resolvePromise) return; // never initialized, or already cleaned up
    try {
      WI.CleanUp(); // blocking
    } catch (err) {
      console.error('Editing Suite: CleanUp failed', err);
    }
    initPromise = null;
    resolvePromise = null;
  }

  return { getResolve, cleanup };
}

module.exports = { createResolveConnection };
