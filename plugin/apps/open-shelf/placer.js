'use strict';

// Placement of Open Shelf media: imports a library entry into the open project (its
// category's bin, licence note in Comments, tags as Keywords) and puts it on the timeline
// (In/Out slot or playhead, through bridge.placeMedia) or only in the Media Pool. Items
// that need credit get a line in the project's credits.txt. Like Clip Grabber's placer,
// everything the placement depends on is read once, when the user clicks Place.

const path = require('path');
const { copyNoOverwrite } = require('../../core/safe-copy');
const { ensureDir, binPath, suiteFolder } = require('../../core/paths');
const { OPEN_SHELF_IDS } = require('../../core/categories');
const { entryKey } = require('../../core/library');
const { freeRange, exclusiveToInclusiveOut } = require('../../core/timeline-math');
const { snapshot, changedSince } = require('../../core/place-guard');
const { markerFor, noteFor } = require('./licence');

const MODES = new Set(['slot', 'playhead', 'pool']);
// "To the end of the clip" for Media Pool marks with no endSec; freeRange clamps it.
const TO_END_SEC = 24 * 60 * 60;
const DEFAULT_IMAGE_SEC = 5;
const AUDIO = new Set(['music', 'sfx']);
const ON_TOP = new Set(['gif', 'sticker']);
const MARKS_WARNING = 'Could not set the In/Out marks';
const KEYWORDS_WARNING = 'Could not write the Keywords';
const CREDITS_WARNING = 'Could not write credits.txt';
// Copied onto the entry made for a copy in this project's folder.
const COPY_FIELDS = [
  'url', 'title', 'thumbnail', 'duration', 'width', 'height', 'fps', 'frames', 'codec', 'tags', 'suiteTagHistory',
  'app', 'kind', 'source', 'sourceId', 'rendition', 'sourceUrl', 'creator', 'licence', 'hasAlpha',
];

const sameFolder = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const isSeconds = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;

// placeMedia's media for a category.
const mediaOf = (kind) => (kind === 'image' ? 'still' : AUDIO.has(kind) ? 'audio' : 'video');

/**
 * @param {object} deps
 * @param {object} deps.bridge core/resolve-bridge (getProjectName, importFile, syncKeywords, placeMedia, addToMediaPool, clipInfo)
 * @param {object} deps.library core/library
 * @param {{get: () => object}} deps.settings
 * @param {{existsSync, mkdirSync, copyFile, link, unlink}} deps.fs copyFile/link/unlink return promises
 * @param {(ctx: object) => string} deps.destinationFor this project's base folder (paths.projectBase) for a
 *   Resolve context: files go to its `Open Shelf\<Folder>`, and credits.txt sits in it
 * @param {() => Promise<object>} deps.getContext the Resolve context (bridge.getContext)
 * @param {{add: (baseDir: string, entry: object) => Promise<{added: boolean}>}} deps.credits ./credits
 *   Keywords are written with bridge.syncKeywords right after the import, as Clip Grabber does,
 *   so a `keywordSync` dependency is accepted but not needed.
 */
function createShelfPlacer({ bridge, library, settings, fs, destinationFor, getContext, credits }) {
  let busy = false;

  // Copies `entry` into `dest` (never over an existing file) and returns the library
  // entry for the copy: an existing one for that path, else a new one of this project.
  async function copyInto(entry, dest, projectName) {
    const target = path.join(dest, path.basename(entry.path));
    if (!fs.existsSync(target)) {
      ensureDir(dest, fs);
      await copyNoOverwrite(fs, entry.path, target);
    }
    const known = library.findByPath(target);
    if (known) return library.get(known.id);
    const fields = {};
    for (const k of COPY_FIELDS) fields[k] = entry[k];
    return library.add({ ...fields, path: target, project: projectName, location: 'project' });
  }

  // The entry's tags become Resolve Keywords on the imported clip, then are remembered
  // as the suite's. False when the Keywords could not be written.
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

  // A credit-required item gets its line in credits.txt (whatever its badge: CC BY-NC
  // needs credit too). A failed write is a warning; the placement stands.
  async function addCredit(base, entry, warnings) {
    if (!(entry.licence && entry.licence.creditRequired)) return;
    try {
      await credits.add(base, entry);
    } catch (err) {
      console.error('Editing Suite: writing credits.txt failed', err);
      warnings.push(CREDITS_WARNING);
    }
  }

  function optionsFor(entry, media, mode, req) {
    const s = settings.get() || {};
    const kind = entry.kind;
    const licenceMarker = markerFor({ licence: entry.licence, creditMarker: s.creditMarker });
    const fades = (s.audioFades && s.audioFades[kind]) || {};
    const audio = media === 'audio';
    return {
      media,
      // Video repeats to fill a slot; audio only when asked; a still never.
      loop: mode === 'slot' && (media === 'video' || (audio && !!req.loop)),
      trackRule: ON_TOP.has(kind) ? 'top' : 'lowest',
      scaling: entry.hasAlpha || kind === 'sticker' ? 'crop' : s.scaling || 'fill',
      clipColor: s.clipColor && s.clipColor.enabled ? (s.categoryColors && s.categoryColors[kind]) || null : null,
      marker: licenceMarker
        ? {
          color: licenceMarker.color,
          name: entry.title || path.basename(entry.path),
          note: noteFor(entry),
          customData: `editingsuite:${entryKey(entry)}`,
        }
        : null,
      fadeInSec: audio ? (isSeconds(req.fadeInSec) ? req.fadeInSec : fades.in || 0) : 0,
      fadeOutSec: audio ? (isSeconds(req.fadeOutSec) ? req.fadeOutSec : fades.out || 0) : 0,
    };
  }

  function targetFor(tl, mode, media, { startSec, endSec, durationSec }) {
    if (mode === 'slot') return { kind: 'slot', timelineId: tl.id, timelineName: tl.name, marks: tl.marks, startSec };
    const target = { kind: 'playhead', timelineId: tl.id, timelineName: tl.name, recordFrame: tl.playheadFrame, startSec };
    if (endSec != null) target.endSec = endSec;
    if (media === 'still') {
      const s = settings.get() || {};
      target.durationSec = isSeconds(durationSec) && durationSec > 0 ? durationSec
        : isSeconds(s.imageDurationSec) && s.imageDurationSec > 0 ? s.imageDurationSec : DEFAULT_IMAGE_SEC;
    } else if (durationSec != null) {
      target.durationSec = durationSec;
    }
    return target;
  }

  // Media Pool only: In/Out marks on the source clip (none for an image). The clip is in
  // the pool either way, so marks that can't be set are a warning.
  async function poolMarks(item, media, { startSec, endSec }, warnings) {
    if (media === 'still') return;
    try {
      const { fps, frames } = (await bridge.clipInfo(item)) || {};
      const range = freeRange({ startSec, endSec: endSec ?? TO_END_SEC, tlFps: fps, clipFps: fps, clipFrames: frames });
      const marks = await bridge.addToMediaPool(item, { inFrame: range.startFrame, outFrame: exclusiveToInclusiveOut(range.endFrame) });
      if (!marks || !marks.ok) warnings.push(MARKS_WARNING);
    } catch {
      warnings.push(MARKS_WARNING);
    }
  }

  async function run(req) {
    const { entryId, mode, endSec, expect } = req;
    const fail = (reason, extra = {}) => ({ ok: false, reason, mode, warnings: [], entryId, ...extra });

    // 1. The snapshot at the click. Never read again: AppendToTimeline moves the playhead.
    const ctx = await snapshot(getContext);
    if (ctx.stale) return fail('RESOLVE_BUSY');
    if (ctx.projectName == null) return fail('NO_PROJECT');
    const tl = ctx.timeline;
    if (mode !== 'pool' && !tl) return fail('NO_TIMELINE');
    const changed = mode !== 'pool' ? changedSince(expect, tl) : null;
    if (changed) return fail(changed);
    if (mode === 'slot' && !tl.marks) return fail('NO_MARKS');
    if (mode === 'playhead' && !Number.isInteger(tl.playheadFrame)) return fail('PLAYHEAD_UNREADABLE');

    // 2. The file. One from another project is copied into this project's folder; this
    //    project's own and a global one are used where they are.
    let entry = library.get(entryId);
    if (!entry || !entry.path || !fs.existsSync(entry.path)) return fail('FILE_MISSING');
    if (!OPEN_SHELF_IDS.includes(entry.kind)) return fail('BAD_CATEGORY');
    const base = destinationFor(ctx);
    const dest = suiteFolder(base, entry.kind);
    let copied = false;
    const ownClip = entry.project != null && entry.project === ctx.projectName;
    if (entry.location !== 'global' && !ownClip && !sameFolder(path.dirname(entry.path), dest)) {
      entry = await copyInto(entry, dest, ctx.projectName);
      if (!entry) return fail('FILE_MISSING');
      copied = true;
    }
    const done = (outcome) => ({ ...outcome, entryId: entry.id, ...(copied ? { copied: true } : {}) });

    // 3. A copy can take a while: the clip must still go into the project it was meant for.
    if ((await bridge.getProjectName()) !== ctx.projectName) return done(fail('PROJECT_CHANGED'));

    const media = mediaOf(entry.kind);
    const item = await bridge.importFile(entry.path, { binPath: binPath(entry.kind), comment: noteFor(entry) });
    const keywordsOk = await writeKeywords(entry, item);

    // 4. Media Pool only.
    if (mode === 'pool') {
      const warnings = [];
      await poolMarks(item, media, req, warnings);
      if (!keywordsOk) warnings.push(KEYWORDS_WARNING);
      await addCredit(base, entry, warnings);
      library.touch(entry.id);
      return done({ ok: true, mode, warnings });
    }

    // 5. On the timeline captured at the click (placeMedia re-checks TIMELINE_CHANGED).
    const opts = optionsFor(entry, media, mode, req);
    const r = await bridge.placeMedia(item, targetFor(tl, mode, media, req), opts) || {};
    if (!r.placed) return done(fail(r.reason || 'APPEND_FAILED'));
    const warnings = Array.isArray(r.warnings) ? r.warnings.slice() : [];
    const pieces = Number.isInteger(r.pieces) ? r.pieces : 1;
    const shortByFrames = Number.isInteger(r.shortByFrames) ? r.shortByFrames : 0;
    if (pieces > 1) warnings.unshift(`Repeated ${pieces}× to fill the slot`);
    // An unlooped sound that ends before Out (at the playhead, only when an end was asked for).
    if (media === 'audio' && !opts.loop && shortByFrames > 0 && (mode === 'slot' || endSec != null)) {
      warnings.unshift(`Sound ends ${(shortByFrames / tl.fps).toFixed(1)}s before Out`);
    }
    if (!keywordsOk) warnings.push(KEYWORDS_WARNING);
    await addCredit(base, entry, warnings);
    library.touch(entry.id);
    return done({
      ok: true, mode, trackIndex: r.trackIndex, pieces, placedTlFrames: r.placedTlFrames, shortByFrames, warnings,
    });
  }

  /**
   * @param {{entryId: string, mode: 'slot'|'playhead'|'pool', startSec: number, endSec?: number, durationSec?: number,
   *   loop?: boolean, fadeInSec?: number, fadeOutSec?: number,
   *   expect?: {timelineId: string|null, mode: 'slot'|'free', marks: {in: number, out: number}|null}}} req
   *   durationSec is an image's length at the playhead (default: the imageDurationSec setting). loop and the
   *   fades are for audio (the fades default to the audioFades setting); video always repeats to fill a slot.
   * @returns {Promise<{ok: boolean, reason?: string, mode: string, trackIndex?: number, pieces?: number,
   *   placedTlFrames?: number, shortByFrames?: number, copied?: true, warnings: string[], entryId: string}>}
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

module.exports = { createShelfPlacer };
