'use strict';

// Placement from the player: imports a library clip into the open project and puts
// it on the timeline (In/Out slot or playhead) or only in the Media Pool.
// Everything the placement depends on is read once, when the user clicks Place.

const path = require('path');
const { copyNoOverwrite } = require('../../core/safe-copy');
const { ensureDir, binPath } = require('../../core/paths');
const { freeRange, exclusiveToInclusiveOut } = require('../../core/timeline-math');

const MODES = new Set(['slot', 'playhead', 'pool']);
// "To the end of the clip" when no endSec is given; freeRange clamps it to the clip length.
const TO_END_SEC = 24 * 60 * 60;
const MARKS_WARNING = 'Could not set the In/Out marks';
const AUDIO_WARNING = 'Could not place the audio';
const KEYWORDS_WARNING = 'Could not write the Keywords';
// Copied onto the entry made for a copy in another project's folder.
const COPY_FIELDS = ['videoId', 'url', 'title', 'channel', 'thumbnail', 'duration', 'height', 'fps', 'frames', 'codec', 'tags', 'licence', 'suiteTagHistory'];

// The licence name, '' for an entry made before licences were recorded (no line is written then).
const licenceName = (entry) => (entry.licence && entry.licence.name) || '';

const sameFolder = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// "Clip ran out 3 frames early", or in seconds from one second on. `fps` is the
// rate the frames are counted at (the timeline's; the clip's for the Media Pool).
function ranOutWarning(frames, fps) {
  const sec = fps > 0 ? frames / fps : 0;
  if (sec >= 1) return `Clip ran out ${sec.toFixed(1)}s early`;
  return `Clip ran out ${frames} frame${frames === 1 ? '' : 's'} early`;
}
const underfillWarning = (placed, slot) =>
  `Placed ${placed} of ${slot} frames — these frame rates can't fill this slot exactly`;

/**
 * @param {object} deps
 * @param {object} deps.bridge core/resolve-bridge (getProjectName, importFile, placeRange, addToMediaPool, clipInfo)
 * @param {object} deps.library core/library
 * @param {{get: () => object}} deps.settings
 * @param {{existsSync, mkdirSync, copyFile, link, unlink}} deps.fs copyFile/link/unlink return promises
 * @param {(ctx: object) => string} deps.destinationFor the download folder for a Resolve context
 * @param {() => Promise<object>} deps.getContext the Resolve context (bridge.getContext)
 */
function createPlacer({ bridge, library, settings, fs, destinationFor, getContext }) {
  let busy = false;

  // The snapshot at the click. A stale context (the read timed out and the bridge
  // answered with the last one) is read again once; still stale means Resolve is busy.
  async function snapshot() {
    let ctx = await getContext();
    if (ctx && ctx.stale) ctx = await getContext();
    return ctx || {};
  }

  // Copies `entry` into `dest` (never over an existing file) and returns the
  // library entry for the copy: an existing one for that path, else a new one.
  async function copyInto(entry, dest, projectName) {
    const target = path.join(dest, path.basename(entry.path));
    if (!fs.existsSync(target)) {
      ensureDir(dest, fs);
      // Through a .part (an interrupted copy never looks finished), and never over
      // a file that appears meanwhile (core/safe-copy.js).
      await copyNoOverwrite(fs, entry.path, target);
    }
    const known = library.findByPath(target);
    if (known) return library.get(known.id);
    const fields = {};
    for (const k of COPY_FIELDS) fields[k] = entry[k];
    return library.add({ ...fields, path: target, project: projectName });
  }

  // The reason the snapshot no longer matches what the player showed (`expect`,
  // from the request), or null. The player is in slot mode exactly when the
  // timeline has In/Out marks and a readable rate (player-logic modeFor).
  function changedSince(expect, tl) {
    if (!expect) return null;
    if (expect.timelineId !== tl.id) return 'TIMELINE_CHANGED';
    const mode = tl.marks && typeof tl.fps === 'number' && tl.fps > 0 ? 'slot' : 'free';
    if (expect.mode !== mode) return 'MODE_CHANGED';
    if (mode === 'slot' && (!expect.marks || expect.marks.in !== tl.marks.in || expect.marks.out !== tl.marks.out)) {
      return 'MARKS_CHANGED';
    }
    return null;
  }

  function optionsFor(entry, withAudio) {
    const s = settings.get() || {};
    const color = s.clipColor && s.clipColor.enabled ? s.clipColor.color : null;
    const marker = s.creditMarker && s.creditMarker.enabled
      ? {
        color: s.creditMarker.color,
        name: entry.title || path.basename(entry.path),
        note: [`${entry.channel || ''}\n${entry.url || ''}`, licenceName(entry)].filter(Boolean).join('\n'),
        customData: `editingsuite:${entry.videoId}`,
      }
      : null;
    return { withAudio: !!withAudio, scaling: s.scaling || 'fill', clipColor: color, marker };
  }

  async function run({ entryId, mode, startSec, endSec, withAudio, expect }) {
    const fail = (reason, extra = {}) => ({ ok: false, reason, mode, warnings: [], entryId, ...extra });

    // 1. The snapshot: project, timeline, marks and playhead, as they are at the click.
    //    Never read again after this: AppendToTimeline moves the playhead.
    const ctx = await snapshot();
    if (ctx.stale) return fail('RESOLVE_BUSY');
    if (ctx.projectName == null) return fail('NO_PROJECT');
    const tl = ctx.timeline;
    if (mode !== 'pool' && !tl) return fail('NO_TIMELINE');
    // What the player showed must still be true: it polls the context, so after
    // In/Out changes in Resolve it can be one poll behind when Place lands.
    const changed = mode !== 'pool' ? changedSince(expect, tl) : null;
    if (changed) return fail(changed);
    if (mode === 'slot' && !tl.marks) return fail('NO_MARKS');
    if (mode === 'playhead' && !Number.isInteger(tl.playheadFrame)) return fail('PLAYHEAD_UNREADABLE');

    // 2. The file, in this project's download folder.
    let entry = library.get(entryId);
    if (!entry || !entry.path || !fs.existsSync(entry.path)) return fail('FILE_MISSING');
    const dest = destinationFor(ctx);
    let copied = false;
    // Only another project's clip is copied in. One of this project's own stays where it is,
    // whatever folder layout it was downloaded under (files never move), and a global
    // one is used from the shared folder.
    const ownClip = entry.project != null && entry.project === ctx.projectName;
    if (entry.location !== 'global' && !ownClip && !sameFolder(path.dirname(entry.path), dest)) {
      entry = await copyInto(entry, dest, ctx.projectName);
      if (!entry) return fail('FILE_MISSING');
      copied = true; // the copy is a library entry of its own: the UI refreshes Recent
    }
    const done = (outcome) => ({ ...outcome, entryId: entry.id, ...(copied ? { copied: true } : {}) });

    // 3. A copy can take a while: the clip must still go into the project it was meant for.
    if ((await bridge.getProjectName()) !== ctx.projectName) return done(fail('PROJECT_CHANGED'));

    // The URL, then the licence name (no line for an entry that has none).
    const comment = [entry.url, licenceName(entry)].filter(Boolean).join('\n');
    const item = await bridge.importFile(entry.path, { binPath: binPath('broll'), comment });
    const keywordsOk = await writeKeywords(entry, item);
    // Resolve's own rate and length, so the player's window is what gets placed next time.
    const info = await rememberClipInfo(entry, item);

    // 4. Media Pool only: In/Out marks on the source clip. The clip is in the pool
    //    either way, so marks that can't be set are a warning, not a failure.
    if (mode === 'pool') {
      const warnings = [];
      try {
        const { fps, frames } = info || {};
        const range = freeRange({ startSec, endSec: endSec ?? TO_END_SEC, tlFps: fps, clipFps: fps, clipFrames: frames });
        const marks = await bridge.addToMediaPool(item, {
          inFrame: range.startFrame,
          outFrame: exclusiveToInclusiveOut(range.endFrame),
        });
        if (!marks || !marks.ok) warnings.push(MARKS_WARNING);
        else if (endSec != null && range.shortByFrames > 0) warnings.push(ranOutWarning(range.shortByFrames, fps));
      } catch {
        warnings.push(MARKS_WARNING);
      }
      if (!keywordsOk) warnings.push(KEYWORDS_WARNING);
      library.touch(entry.id);
      return done({ ok: true, mode, warnings });
    }

    // 5. On the timeline captured at the click (placeRange re-checks TIMELINE_CHANGED).
    const target = mode === 'slot'
      ? { kind: 'slot', timelineId: tl.id, timelineName: tl.name, marks: tl.marks, offsetSec: startSec }
      : {
        kind: 'playhead', timelineId: tl.id, timelineName: tl.name, recordFrame: tl.playheadFrame,
        startSec, endSec: endSec ?? TO_END_SEC,
      };
    const r = await bridge.placeRange(item, target, optionsFor(entry, withAudio)) || {};
    if (!r.placed) return done(fail(r.reason || 'APPEND_FAILED'));
    const warnings = Array.isArray(r.warnings) ? r.warnings.slice() : [];
    // "To the end of the clip" (no endSec) is never short: the end is where it stops.
    const shortByFrames = mode === 'playhead' && endSec == null ? 0 : (Number.isInteger(r.shortByFrames) ? r.shortByFrames : 0);
    if (shortByFrames > 0) {
      warnings.unshift(ranOutWarning(shortByFrames, tl.fps));
    } else if (mode === 'slot' && Number.isInteger(r.placedTlFrames) && r.placedTlFrames < tl.marks.durationFrames) {
      // R8: the clip lasted, but no source length places exactly the marked frames at these rates.
      warnings.unshift(underfillWarning(r.placedTlFrames, tl.marks.durationFrames));
    }
    if (withAudio && r.audioPlaced === false) warnings.push(AUDIO_WARNING);
    if (!keywordsOk) warnings.push(KEYWORDS_WARNING);
    library.touch(entry.id);
    const outcome = { ok: true, mode, trackIndex: r.trackIndex, shortBySec: r.shortBySec || 0, shortByFrames, warnings };
    if (withAudio && r.audioPlaced && Number.isInteger(r.audioTrackIndex)) outcome.audioTrackIndex = r.audioTrackIndex;
    return done(outcome);
  }

  // The entry's tags become Resolve Keywords on the imported clip (what the suite wrote
  // before and the entry no longer has is removed; the user's own keywords stay). Then
  // the tags are remembered as the suite's. False when the Keywords could not be written.
  async function writeKeywords(entry, item) {
    const tags = entry.tags || [];
    try {
      const ok = await bridge.syncKeywords(item, { add: tags, owned: [...(entry.suiteTagHistory || []), ...tags] });
      if (ok === true) library.noteSuiteTags(entry.id, tags); // only keywords Resolve took count as written
      return ok === true;
    } catch (err) {
      console.error('Editing Suite: writing the Keywords after the import failed', err);
      return false;
    }
  }

  // Reads the imported clip's FPS and Frames and stores them on the library entry
  // (library.add merges by path) when they are new. Never fails the placement.
  async function rememberClipInfo(entry, item) {
    let info = null;
    try {
      info = await bridge.clipInfo(item);
      if (info && info.fps > 0 && Number.isInteger(info.frames) && info.frames > 0
        && (entry.fps !== info.fps || entry.frames !== info.frames)) {
        library.add({ path: entry.path, fps: info.fps, frames: info.frames });
      }
    } catch (err) {
      console.error('Editing Suite: reading the clip rate after the import failed', err);
    }
    return info;
  }

  /**
   * @param {{entryId: string, mode: 'slot'|'playhead'|'pool', startSec: number, endSec?: number, withAudio?: boolean,
   *   expect?: {timelineId: string|null, mode: 'slot'|'free', marks: {in: number, out: number}|null}}} req
   *   expect is what the player showed; slot / playhead placements fail with TIMELINE_CHANGED,
   *   MODE_CHANGED or MARKS_CHANGED when the snapshot differs from it.
   * @returns {Promise<{ok: boolean, reason?: string, mode: string, trackIndex?: number, shortBySec?: number,
   *   shortByFrames?: number, audioTrackIndex?: number, copied?: true, warnings: string[], entryId: string}>}
   *   copied: the clip was copied into this project's folder (a new library entry). shortByFrames: timeline frames the clip
   *   ran out early (the warning says so); a slot the rates can't fill exactly is a warning too (R8).
   */
  async function place(req) {
    const r = req || {};
    // One placement at a time: a second click must not take its snapshot mid-placement.
    if (busy) return { ok: false, reason: 'BUSY', mode: r.mode, warnings: [], entryId: r.entryId };
    if (!MODES.has(r.mode)) throw new Error('Invalid place request');
    busy = true;
    try {
      return await run(r);
    } finally {
      busy = false;
    }
  }

  return { place };
}

module.exports = { createPlacer };
