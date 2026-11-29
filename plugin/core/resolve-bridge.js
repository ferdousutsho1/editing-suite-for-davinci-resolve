'use strict';

const { markRange, sourceRange, freeRange, pickTrack, timecodeToFrames } = require('./timeline-math');

const DISCONNECTED = Object.freeze({
  connected: false,
  projectName: null,
  projectMediaLocation: null,
  timeline: null,
});

const CONTEXT_TIMEOUT_MS = 4000;
const PLANNED_TRACK_TTL_MS = 3000;
const ABANDON_READ_MS = 30000;

// Where moveLegacyBin sends the old bin's clips (same as paths.binPath('broll')).
const LEGACY_TARGET = ['Editing Suite', 'Clip Grabber'];

const validFps = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

// TimelineItem 'Scaling' property values. Measured in Resolve Studio 21.1 (Python API):
// resolve.SCALE_USE_PROJECT/CROP/FIT/FILL/STRETCH = 0/1/2/3/4, and on an item returned by
// AppendToTimeline SetProperty('Scaling', resolve.SCALE_FILL) -> true with GetProperty('Scaling') -> 3,
// SCALE_FIT -> 2, and the plain number 3 works the same. The JS Workflow Integration binding could
// not be probed from outside Electron, so scalingValue() reads resolve.SCALE_FILL / SCALE_FIT at
// runtime when the binding exposes them as numbers (or promises of numbers) and falls back to
// these measured values otherwise: either way SetProperty gets a number Resolve accepts.
const SCALE_FIT_VALUE = 2;
const SCALE_FILL_VALUE = 3;
const SCALING = {
  fill: { name: 'SCALE_FILL', fallback: SCALE_FILL_VALUE },
  fit: { name: 'SCALE_FIT', fallback: SCALE_FIT_VALUE },
};

async function scalingValue(resolve, scaling) {
  const { name, fallback } = SCALING[scaling];
  try {
    const value = resolve ? await resolve[name] : undefined;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  } catch {
    // fall through to the measured value
  }
  return fallback;
}

// Width / height -> aspect ratio, or null when either can't be read.
function aspectOf(width, height) {
  const w = parseInt(width, 10);
  const h = parseInt(height, 10);
  return w > 0 && h > 0 ? w / h : null;
}

// GetClipProperty('Resolution') is "1920x1080".
function parseResolution(resolution) {
  const m = /^\s*(\d+)\s*x\s*(\d+)\s*$/i.exec(String(resolution ?? ''));
  return m ? aspectOf(m[1], m[2]) : null;
}

// A Resolve read whose failure must not fail the caller: a rejection (or a
// synchronous throw) answers null instead.
const soft = (fn) => Promise.resolve().then(fn).catch(() => null);

const intOrNull = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};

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
 * getContext is polled by the UI every 1.5 s, so it is kept cheap: callers
 * share one in-flight read, a read that takes longer than contextTimeoutMs
 * answers with the last context (stale: true), and the planned track is
 * cached for plannedTrackTtlMs per timeline, marks and video track count.
 *
 * @param {() => Promise<object|null>} getResolve
 * @param {{contextTimeoutMs?: number, plannedTrackTtlMs?: number, abandonAfterMs?: number, now?: () => number}} [options]
 */
function createBridge(getResolve, {
  contextTimeoutMs = CONTEXT_TIMEOUT_MS,
  plannedTrackTtlMs = PLANNED_TRACK_TTL_MS,
  abandonAfterMs = ABANDON_READ_MS,
  now = Date.now,
} = {}) {
  // Busy ranges per track: result[0] is track 1. Item ends are as Resolve reports them.
  // Track 1 is never a placement candidate (pickTrack starts at track 2), so
  // its items are not read: on a long timeline that is most of the calls.
  async function readTracks(timeline, type, knownCount) {
    const count = knownCount != null ? knownCount : await timeline.GetTrackCount(type);
    const indexes = Array.from({ length: count }, (_, i) => i + 1);
    return Promise.all(indexes.map(async (i) => {
      if (i === 1) return [];
      const items = (await timeline.GetItemListInTrack(type, i)) || [];
      return Promise.all(items.map(async (it) => {
        const [start, end] = await Promise.all([it.GetStart(), it.GetEnd()]);
        return { start, end };
      }));
    }));
  }

  // plannedTrack cache: {key, at, plannedTrack}.
  let trackCache = null;
  async function plannedTrackFor(tl, id, startFrame, marks) {
    const count = await tl.GetTrackCount('video');
    const key = JSON.stringify([id, startFrame, marks.in, marks.out, count]);
    if (trackCache && trackCache.key === key && now() - trackCache.at < plannedTrackTtlMs) return trackCache.plannedTrack;
    const recStart = startFrame + marks.in;
    const plannedTrack = pickTrack(await readTracks(tl, 'video', count), recStart, recStart + marks.durationFrames);
    trackCache = { key, at: now(), plannedTrack };
    return plannedTrack;
  }

  // One shared read at a time. A read that never settles is abandoned after
  // abandonAfterMs so the bridge can recover if Resolve drops a call.
  let ctxRead = null;
  let ctxReadStarted = 0;
  let lastContext = null;
  function getContext() {
    if (!ctxRead || now() - ctxReadStarted > abandonAfterMs) {
      const read = readContext().then((ctx) => { lastContext = ctx; return ctx; });
      ctxRead = read;
      ctxReadStarted = now();
      read.then(() => { if (ctxRead === read) ctxRead = null; }, () => { if (ctxRead === read) ctxRead = null; });
    }
    const read = ctxRead;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve(lastContext ? { ...lastContext, stale: true } : { ...DISCONNECTED });
      }, contextTimeoutMs);
      read.then(
        (ctx) => { clearTimeout(timer); resolve(ctx); },
        () => { clearTimeout(timer); resolve({ ...DISCONNECTED }); },
      );
    });
  }

  async function readContext() {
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
        // All cheap reads, issued together so a poll stays one round of calls.
        const [
          id, name, startFrame, fpsSetting, markInOut, timecode, dropSetting, widthSetting, heightSetting,
        ] = await Promise.all([
          tl.GetUniqueId(),
          tl.GetName(),
          tl.GetStartFrame(),
          tl.GetSetting('timelineFrameRate'),
          tl.GetMarkInOut(),
          // v2 additions are soft: a failure only nulls playheadFrame / dropFrame / width / height.
          soft(() => tl.GetCurrentTimecode()),
          soft(() => tl.GetSetting('timelineDropFrameTimecode')),
          soft(() => tl.GetSetting('timelineResolutionWidth')),
          soft(() => tl.GetSetting('timelineResolutionHeight')),
        ]);
        const fpsNum = parseFloat(fpsSetting);
        const fps = validFps(fpsNum) ? fpsNum : null;
        const dropFrame = String(dropSetting) === '1';
        let playheadFrame = null;
        try {
          if (fps) playheadFrame = timecodeToFrames(timecode, fps, dropFrame);
        } catch {
          // unreadable timecode: no playhead placement
        }
        const marks = markRange(markInOut);
        const plannedTrack = marks ? await plannedTrackFor(tl, id, startFrame, marks) : null;
        timeline = {
          id, name, fps, startFrame, marks, plannedTrack,
          playheadFrame, dropFrame, width: intOrNull(widthSetting), height: intOrNull(heightSetting),
        };
      }

      return { connected: true, projectName, projectMediaLocation, timeline };
    } catch (err) {
      console.error('Editing Suite: reading the Resolve context failed', err);
      return { ...DISCONNECTED };
    }
  }

  async function projectOf(resolve) {
    if (!resolve) return null;
    const projectManager = await resolve.GetProjectManager();
    return projectManager ? projectManager.GetCurrentProject() : null;
  }

  async function getProject() {
    return projectOf(await getResolve());
  }

  // Name of the open project, or null with no project (or no Resolve).
  async function getProjectName() {
    const project = await getProject();
    return project ? (await project.GetName()) ?? null : null;
  }

  // The direct sub-bin of `parent` named `name`, or null.
  async function childBin(parent, name) {
    for (const folder of (await parent.GetSubFolderList()) || []) {
      if ((await folder.GetName()) === name) return folder;
    }
    return null;
  }

  // The folder at `binPath` (names below the root). An existing bin is matched by exact
  // name at each level; only the missing levels are created (measured: AddSubFolder nests).
  // Null when a level could not be created.
  async function findBinPath(mediaPool, root, binPath) {
    let folder = root;
    for (const name of binPath) {
      const next = (await childBin(folder, name)) || (await mediaPool.AddSubFolder(folder, name));
      if (!next) return null;
      folder = next;
    }
    return folder;
  }

  // The folder at `binPath` if every level exists, else null. Creates nothing.
  async function lookupBinPath(root, binPath) {
    let folder = root;
    for (const name of binPath) {
      folder = await childBin(folder, name);
      if (!folder) return null;
    }
    return folder;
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

  // Keywords is one comma-separated field (measured: written with ', ', read back verbatim).
  const splitKeywords = (text) => String(text ?? '').split(/\s*,\s*/).map((k) => k.trim()).filter(Boolean);

  /**
   * Makes the Keywords of `item` carry the suite's tags: every keyword that is not in `owned`
   * stays, in the user's spelling and order; then each tag of `add` that is missing is appended.
   * Comparisons are case-insensitive. Returns false when Resolve refuses the write.
   * @param {object} item MediaPoolItem
   * @param {{add: string[], owned: string[]}} tags
   * @returns {Promise<boolean>}
   */
  async function syncKeywords(item, { add = [], owned = [] } = {}) {
    try {
      const ownedSet = new Set(owned.map((k) => String(k).toLowerCase()));
      const result = [];
      const seen = new Set();
      const push = (k) => {
        const key = k.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        result.push(k);
      };
      for (const k of splitKeywords(await item.GetMetadata('Keywords'))) {
        if (!ownedSet.has(k.toLowerCase())) push(k);
      }
      for (const tag of add) {
        const k = String(tag).trim();
        if (k) push(k);
      }
      return (await item.SetMetadata('Keywords', result.join(', '))) !== false;
    } catch (err) {
      console.error('Editing Suite: syncing the Keywords failed', err);
      return false;
    }
  }

  /**
   * Imports `filePath` into the bin at `binPath` (created level by level when missing).
   * @param {string} filePath
   * @param {{binPath: string[], comment?: string, keywords?: {add: string[], owned: string[]}}} options
   */
  async function importFile(filePath, { binPath, comment, keywords } = {}) {
    const project = await getProject();
    if (!project) throw new Error('DaVinci Resolve is not connected.');
    const mediaPool = await project.GetMediaPool();
    const root = await mediaPool.GetRootFolder();
    const bin = await findBinPath(mediaPool, root, binPath);
    if (!bin) throw new Error(`Could not create the "${binPath.join(' / ')}" bin in Resolve.`);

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
    if (keywords) await syncKeywords(item, keywords);
    return item;
  }

  // Every clip in `folder` and its sub-bins, as {item, filePath}.
  async function collectClips(folder, out) {
    for (const item of (await folder.GetClipList()) || []) {
      out.push({ item, filePath: (await item.GetClipProperty('File Path')) || null });
    }
    for (const sub of (await folder.GetSubFolderList()) || []) await collectClips(sub, out);
    return out;
  }

  /**
   * Every clip at or below the bin at `binPath`, recursively. [] when a level is missing
   * (nothing is created).
   * @param {string[]} binPath
   * @returns {Promise<Array<{item: object, filePath: string|null}>>}
   */
  async function findClipsUnder(binPath) {
    const project = await getProject();
    if (!project) throw new Error('DaVinci Resolve is not connected.');
    const root = await (await project.GetMediaPool()).GetRootFolder();
    const folder = await lookupBinPath(root, binPath);
    return folder ? collectClips(folder, []) : [];
  }

  // The root-level bin `name` and its top-level clips (clips of its sub-bins are not counted).
  async function legacyBin(name) {
    const project = await getProject();
    if (!project) throw new Error('DaVinci Resolve is not connected.');
    const mediaPool = await project.GetMediaPool();
    const root = await mediaPool.GetRootFolder();
    const folder = await childBin(root, name);
    const clips = folder ? (await folder.GetClipList()) || [] : [];
    return { mediaPool, root, folder, clips };
  }

  /** @returns {Promise<{exists: boolean, clipCount: number}>} */
  async function legacyBinState(name) {
    const { folder, clips } = await legacyBin(name);
    return { exists: !!folder, clipCount: clips.length };
  }

  /**
   * Moves the top-level clips of the root-level bin `name` into Editing Suite / Clip Grabber
   * (created when missing). The old bin and its sub-bins stay.
   * @returns {Promise<{moved: number}>}
   */
  async function moveLegacyBin(name) {
    const { mediaPool, root, folder, clips } = await legacyBin(name);
    if (!folder || clips.length === 0) return { moved: 0 };
    const target = await findBinPath(mediaPool, root, LEGACY_TARGET);
    if (!target) throw new Error('Could not create the Clip Grabber bin in Resolve.');
    if ((await mediaPool.MoveClips(clips, target)) === false) throw new Error('Resolve could not move the clips.');
    return { moved: clips.length };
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
    const ok = Array.isArray(appended) ? appended.length > 0 : !!appended;
    // AppendToTimeline answers with the new TimelineItems; each call here appends one, so [0] is this track's item.
    return { ok, trackIndex: index, timelineItem: Array.isArray(appended) && appended[0] ? appended[0] : null };
  }

  // Applies the scaling, clip colour and credit marker to the just-placed items.
  // Each option is independent: a failure (a rejection or a false answer) becomes
  // a warning and the others still run. Returns the warnings.
  async function applyPlacementOptions(videoItem, audioItem, { scaling, clipColor, marker, clipAspect, timelineAspect, resolve }) {
    const warnings = [];
    const attempt = async (warning, fn) => {
      try {
        if ((await fn()) === false) warnings.push(warning);
      } catch (err) {
        console.error('Editing Suite: ' + warning.toLowerCase(), err);
        warnings.push(warning);
      }
    };

    if (SCALING[scaling] && clipAspect != null && timelineAspect != null && Math.abs(clipAspect - timelineAspect) > 0.01) {
      await attempt('Could not set scaling', async () => videoItem.SetProperty('Scaling', await scalingValue(resolve, scaling)));
    }
    if (clipColor) {
      await attempt('Could not set clip color', () => videoItem.SetClipColor(clipColor));
      if (audioItem) await attempt('Could not set audio clip color', () => audioItem.SetClipColor(clipColor));
    }
    if (marker) {
      await attempt('Could not add the credit marker', () =>
        videoItem.AddMarker(0, marker.color, marker.name, marker.note, 1, marker.customData));
    }
    return warnings;
  }

  /**
   * Places a source range of `item` on the current timeline, on the lowest free track >= 2.
   * target: {kind: 'slot', timelineId, timelineName, marks, offsetSec}
   *       | {kind: 'playhead', timelineId, timelineName, recordFrame, startSec, endSec}
   * opts: {withAudio, scaling: 'fill'|'fit'|'off', clipColor: string|null, marker: {color, name, note, customData}|null}
   */
  async function placeRange(item, target, { withAudio = false, scaling = 'off', clipColor = null, marker = null } = {}) {
    if (!target || (target.kind !== 'slot' && target.kind !== 'playhead')) return { placed: false, reason: 'NO_TIMELINE' };
    if (target.kind === 'slot' && !target.marks) return { placed: false, reason: 'NO_MARKS' };
    if (target.kind === 'playhead' && !Number.isInteger(target.recordFrame)) return { placed: false, reason: 'NO_TIMELINE' };

    const resolve = await getResolve();
    const project = await projectOf(resolve);
    const timeline = project ? await project.GetCurrentTimeline() : null;
    if (!timeline) return { placed: false, reason: 'NO_TIMELINE' };
    if ((await timeline.GetUniqueId()) !== target.timelineId) {
      return { placed: false, reason: 'TIMELINE_CHANGED' };
    }

    const tlFps = parseFloat(await timeline.GetSetting('timelineFrameRate'));
    if (!validFps(tlFps)) return { placed: false, reason: 'NO_TIMELINE' };

    const clipFps = parseFloat(await item.GetClipProperty('FPS'));
    const clipFrames = parseInt(await item.GetClipProperty('Frames'), 10);

    let range;
    let recordFrame;
    try {
      if (target.kind === 'slot') {
        range = sourceRange({
          offsetSec: target.offsetSec ?? 0, // NaN / Infinity -> BAD_INPUT -> NO_TIMELINE
          durationTlFrames: target.marks.durationFrames,
          tlFps,
          clipFps,
          clipFrames,
        });
        recordFrame = (await timeline.GetStartFrame()) + target.marks.in;
      } else {
        range = freeRange({ startSec: target.startSec, endSec: target.endSec, tlFps, clipFps, clipFrames });
        recordFrame = target.recordFrame;
      }
    } catch (err) {
      return { placed: false, reason: SOURCE_ERROR_REASON[err && err.message] || 'NO_TIMELINE' };
    }

    const mediaPool = await project.GetMediaPool();

    const video = await appendTrack(timeline, mediaPool, item, 'video', range, recordFrame, await readTracks(timeline, 'video'));
    if (!video.ok) return { placed: false, reason: 'APPEND_FAILED' };

    const result = {
      placed: true,
      timelineName: target.timelineName,
      trackIndex: video.trackIndex,
      shortBySec: range.shortBySec || 0,
      // The placer turns these into warnings: the clip ran out (shortByFrames), or
      // the rates can't fill the slot exactly (placedTlFrames < the marked length, R8).
      placedTlFrames: range.placedTlFrames,
      shortByFrames: range.shortByFrames || 0,
    };
    let audioItem = null;
    if (withAudio) {
      try {
        const audio = await appendTrack(timeline, mediaPool, item, 'audio', range, recordFrame, await readTracks(timeline, 'audio'));
        result.audioPlaced = audio.ok;
        if (audio.ok) result.audioTrackIndex = audio.trackIndex;
        audioItem = audio.timelineItem;
      } catch (err) {
        console.error('Editing Suite: placing the audio failed', err);
        result.audioPlaced = false;
      }
    }

    let clipAspect = null;
    let timelineAspect = null;
    if (SCALING[scaling]) {
      // After a successful append nothing may throw: a failed read just skips scaling.
      const [resolution, width, height] = await Promise.all([
        soft(() => item.GetClipProperty('Resolution')),
        soft(() => timeline.GetSetting('timelineResolutionWidth')),
        soft(() => timeline.GetSetting('timelineResolutionHeight')),
      ]);
      clipAspect = parseResolution(resolution);
      timelineAspect = aspectOf(width, height);
    }
    const warnings = await applyPlacementOptions(video.timelineItem, audioItem, {
      scaling, clipColor, marker, clipAspect, timelineAspect, resolve,
    });
    // Scaling was asked for but the shapes couldn't be compared: say so rather than skip silently.
    if (SCALING[scaling] && (clipAspect == null || timelineAspect == null)) {
      warnings.unshift('Could not check the clip shape for scaling');
    }
    result.warnings = warnings;
    return result;
  }

  // The imported clip's frame rate and length, as placement needs them. Unreadable values are null.
  async function clipInfo(item) {
    const [fps, frames] = await Promise.all([
      soft(() => item.GetClipProperty('FPS')),
      soft(() => item.GetClipProperty('Frames')),
    ]);
    const fpsNum = parseFloat(fps);
    const framesNum = intOrNull(frames);
    return { fps: validFps(fpsNum) ? fpsNum : null, frames: framesNum > 0 ? framesNum : null };
  }

  /**
   * Sets Media Pool In/Out marks on the source clip.
   * `outFrame` is INCLUSIVE, as Media Pool marks are (measured in 21.1: SetMarkInOut(60, 209)
   * reads back {in: 60, out: 209}). For a sourceRange / freeRange result pass
   * {inFrame: range.startFrame, outFrame: exclusiveToInclusiveOut(range.endFrame)}.
   * @param {object} item MediaPoolItem
   * @param {{inFrame: number, outFrame: number}} marks integer source frames, inFrame <= outFrame
   * @returns {Promise<{ok: boolean}>}
   */
  async function addToMediaPool(item, { inFrame, outFrame } = {}) {
    if (!Number.isInteger(inFrame) || !Number.isInteger(outFrame) || inFrame < 0 || outFrame < inFrame) return { ok: false };
    try {
      return { ok: (await item.SetMarkInOut(inFrame, outFrame)) !== false };
    } catch (err) {
      console.error('Editing Suite: setting the Media Pool marks failed', err);
      return { ok: false };
    }
  }

  return {
    getContext, getProjectName, importFile, syncKeywords, findClipsUnder, legacyBinState, moveLegacyBin,
    placeRange, clipInfo, addToMediaPool,
  };
}

module.exports = { createBridge, SCALE_FILL_VALUE, SCALE_FIT_VALUE };
