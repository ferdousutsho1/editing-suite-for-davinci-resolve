'use strict';

const DISCONNECTED = Object.freeze({
  connected: false,
  projectName: null,
  projectMediaLocation: null,
  timeline: null,
});

/**
 * Builds the Resolve bridge. `getResolve` is injected (main.js passes its cached
 * getResolvePromise) so the bridge can be unit-tested with fakes.
 * Every Resolve API method returns a Promise, so every call is awaited.
 *
 * @param {() => Promise<object|null>} getResolve
 */
function createBridge(getResolve) {
  async function getContext() {
    let resolve;
    try {
      resolve = await getResolve();
    } catch {
      return { ...DISCONNECTED };
    }
    if (!resolve) return { ...DISCONNECTED };

    try {
      const projectManager = await resolve.GetProjectManager();
      const project = projectManager ? await projectManager.GetCurrentProject() : null;
      if (!project) return { ...DISCONNECTED, connected: true };

      const projectName = (await project.GetName()) ?? null;
      const projectMediaLocation = (await project.GetSetting('projectMediaLocation')) || null;

      const tl = await project.GetCurrentTimeline();
      let timeline = null;
      if (tl) {
        const [id, name, startFrame, fpsSetting] = await Promise.all([
          tl.GetUniqueId(),
          tl.GetName(),
          tl.GetStartFrame(),
          tl.GetSetting('timelineFrameRate'),
        ]);
        timeline = {
          id,
          name,
          fps: parseFloat(fpsSetting),
          startFrame,
          marks: null, // filled in by Task 8
          plannedTrack: null, // filled in by Task 8
        };
      }

      return { connected: true, projectName, projectMediaLocation, timeline };
    } catch {
      return { ...DISCONNECTED };
    }
  }

  return { getContext };
}

module.exports = { createBridge };
