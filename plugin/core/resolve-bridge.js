'use strict';

const { markRange, sourceRange, pickTrack } = require('./timeline-math');

const DISCONNECTED = Object.freeze({
  connected: false,
  projectName: null,
  projectMediaLocation: null,
  timeline: null,
});

const validFps = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

// sourceRange errors that mean "this clip or timeline can't be placed" map to a PlaceResult reason.
const SOURCE_ERROR_REASON = {
  OFFSET_PAST_END: 'OFFSET_PAST_END',
  EMPTY_RANGE: 'EMPTY_RANGE',
  BAD_FPS: 'NO_TIMELINE',
  BAD_INPUT: 'NO_TIMELINE',
};

/**
 * Builds the Resolve bridge. `getResolve` is injected (main.js passes its cached
 * getResolvePromise) so the bridge can be unit-tested with fakes.
 * Every Resolve API method returns a Promise, so every call is awaited.
 *
 * @param {() => Promise<object|null>} getResolve
 */
function createBridge(getResolve) {
  // Busy ranges per track: result[0] is track 1. Item ends are as Resolve reports them.
  async function readTracks(timeline, type) {
    const count = await timeline.GetTrackCount(type);
    const indexes = Array.from({ length: count }, (_, i) => i + 1);
    return Promise.all(indexes.map(async (i) => {
      const items = (await timeline.GetItemListInTrack(type, i)) || [];
      return Promise.all(items.map(async (it) => {
        const [start, end] = await Promise.all([it.GetStart(), it.GetEnd()]);
        return { start, end };
      }));
    }));
  }

  async function getContext() {
    let resolve;
    try {
      resolve = await getResolve();
    } catch (err) {
      console.error('Editing Suite: could not reach Resolve', err);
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
        const [id, name, startFrame, fpsSetting, markInOut] = await Promise.all([
          tl.GetUniqueId(),
          tl.GetName(),
          tl.GetStartFrame(),
          tl.GetSetting('timelineFrameRate'),
          tl.GetMarkInOut(),
        ]);
        const fps = parseFloat(fpsSetting);
        const marks = markRange(markInOut);
        let plannedTrack = null;
        if (marks) {
          const recStart = startFrame + marks.in;
          plannedTrack = pickTrack(await readTracks(tl, 'video'), recStart, recStart + marks.durationFrames);
        }
        timeline = { id, name, fps: validFps(fps) ? fps : null, startFrame, marks, plannedTrack };
      }

      return { connected: true, projectName, projectMediaLocation, timeline };
    } catch (err) {
      console.error('Editing Suite: reading the Resolve context failed', err);
      return { ...DISCONNECTED };
    }
  }

  async function getProject() {
    const resolve = await getResolve();
    if (!resolve) return null;
    const projectManager = await resolve.GetProjectManager();
    return projectManager ? projectManager.GetCurrentProject() : null;
  }

  // Name of the open project, or null with no project (or no Resolve).
  async function getProjectName() {
    const project = await getProject();
    return project ? (await project.GetName()) ?? null : null;
  }

  async function findBin(mediaPool, root, binName) {
    for (const folder of (await root.GetSubFolderList()) || []) {
      if ((await folder.GetName()) === binName) return folder;
    }
    return mediaPool.AddSubFolder(root, binName);
  }

  // The pool item for `filePath` in `folder`, for when Resolve returns nothing
  // because the file is already imported there.
  async function findExisting(folder, filePath) {
    const norm = (p) => String(p).replace(/\\/g, '/').toLowerCase();
    for (const clip of (await folder.GetClipList()) || []) {
      const p = await clip.GetClipProperty('File Path');
      if (p && norm(p) === norm(filePath)) return clip;
    }
    return null;
  }

  async function importFile(filePath, { binName, comment } = {}) {
    const project = await getProject();
    if (!project) throw new Error('DaVinci Resolve is not connected.');
    const mediaPool = await project.GetMediaPool();
    const root = await mediaPool.GetRootFolder();
    const bin = await findBin(mediaPool, root, binName);
    if (!bin) throw new Error(`Could not create the "${binName}" bin in Resolve.`);

    const previous = await mediaPool.GetCurrentFolder();
    let item;
    try {
      await mediaPool.SetCurrentFolder(bin);
      const imported = await mediaPool.ImportMedia([filePath]);
      item = imported && imported[0] ? imported[0] : await findExisting(bin, filePath);
    } finally {
      if (previous) await mediaPool.SetCurrentFolder(previous);
    }
    if (!item) throw new Error('Resolve could not import this file.');
    if (comment != null) await item.SetMetadata('Comments', comment);
    return item;
  }

  async function appendTrack(timeline, mediaPool, item, type, range, recordFrame, tracks) {
    const { trackIndex, needsNewTrack } = pickTrack(tracks, recordFrame, recordFrame + range.placedTlFrames);
    let index = trackIndex;
    if (needsNewTrack) {
      index = tracks.length + 1; // old count + 1
      if (!(await timeline.AddTrack(type))) return { ok: false };
    }
    const appended = await mediaPool.AppendToTimeline([{
      mediaPoolItem: item,
      startFrame: range.startFrame,
      endFrame: range.endFrame,
      mediaType: type === 'video' ? 1 : 2,
      trackIndex: index,
      recordFrame,
    }]);
    return { ok: Array.isArray(appended) ? appended.length > 0 : !!appended, trackIndex: index };
  }

  async function placeClip(item, snapshot, { bringAudio = false, offsetSec = 0 } = {}) {
    if (!snapshot) return { placed: false, reason: 'NO_TIMELINE' };
    if (!snapshot.marks) return { placed: false, reason: 'NO_MARKS' };

    const project = await getProject();
    const timeline = project ? await project.GetCurrentTimeline() : null;
    if (!timeline) return { placed: false, reason: 'NO_TIMELINE' };
    if ((await timeline.GetUniqueId()) !== snapshot.timelineId) {
      return { placed: false, reason: 'TIMELINE_CHANGED' };
    }

    const tlFps = parseFloat(await timeline.GetSetting('timelineFrameRate'));
    if (!validFps(tlFps)) return { placed: false, reason: 'NO_TIMELINE' };
    const tlStart = await timeline.GetStartFrame();

    const clipFps = parseFloat(await item.GetClipProperty('FPS'));
    const clipFrames = parseInt(await item.GetClipProperty('Frames'), 10);

    let range;
    try {
      range = sourceRange({
        offsetSec,
        durationTlFrames: snapshot.marks.durationFrames,
        tlFps,
        clipFps,
        clipFrames,
      });
    } catch (err) {
      return { placed: false, reason: SOURCE_ERROR_REASON[err && err.message] || 'NO_TIMELINE' };
    }

    const mediaPool = await project.GetMediaPool();
    const recordFrame = tlStart + snapshot.marks.in;

    const video = await appendTrack(timeline, mediaPool, item, 'video', range, recordFrame, await readTracks(timeline, 'video'));
    if (!video.ok) return { placed: false, reason: 'APPEND_FAILED' };

    const result = { placed: true, timelineName: snapshot.timelineName, trackIndex: video.trackIndex, shortBySec: range.shortBySec };
    if (bringAudio) {
      try {
        const audio = await appendTrack(timeline, mediaPool, item, 'audio', range, recordFrame, await readTracks(timeline, 'audio'));
        result.audioPlaced = audio.ok;
      } catch (err) {
        console.error('Editing Suite: placing the audio failed', err);
        result.audioPlaced = false;
      }
    }
    return result;
  }

  return { getContext, getProjectName, importFile, placeClip };
}

module.exports = { createBridge };
