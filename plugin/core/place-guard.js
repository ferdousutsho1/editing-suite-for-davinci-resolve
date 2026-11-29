'use strict';

// What every placer shares, Clip Grabber and Open Shelf: the checks made at the click (the
// Resolve context as it is now, and whether it still matches what the player showed), the
// copy of another project's file into this project's folder, and the Keywords write.

const path = require('path');
const { copyNoOverwrite } = require('./safe-copy');
const { ensureDir } = require('./paths');

/**
 * The snapshot at the click. A stale context (the read timed out and the bridge
 * answered with the last one) is read again once; still stale means Resolve is busy.
 * @param {() => Promise<object>} getContext the Resolve context (bridge.getContext)
 * @returns {Promise<object>}
 */
async function snapshot(getContext) {
  let ctx = await getContext();
  if (ctx && ctx.stale) ctx = await getContext();
  return ctx || {};
}

/**
 * The reason the snapshot's timeline `tl` no longer matches what the player showed
 * (`expect`, from the request), or null. The player is in slot mode exactly when the
 * timeline has In/Out marks and a readable rate (player-logic modeFor).
 * @param {{timelineId: string|null, mode: 'slot'|'free', marks: {in: number, out: number}|null}|undefined} expect
 * @param {object} tl the snapshot's timeline
 * @returns {null|'TIMELINE_CHANGED'|'MODE_CHANGED'|'MARKS_CHANGED'}
 */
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

const KEYWORDS_WARNING = 'Could not write the Keywords';

// Same folder on Windows: resolved, case-insensitive.
const sameFolder = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * Copies `entry`'s file into `dest` (never over an existing file, through a .part so an
 * interrupted copy never looks finished: core/safe-copy.js) and returns the library entry
 * for the copy: an existing one for that path, else a new one made of `fields` of `entry`
 * plus `extra`, belonging to `projectName`.
 * @param {{fs: {existsSync, mkdirSync, copyFile, link, unlink}, library: object}} deps
 * @param {object} entry
 * @param {string} dest
 * @param {string} projectName
 * @param {string[]} fields the entry fields the copy carries over
 * @param {object} [extra] more fields for a new entry
 */
async function copyInto({ fs, library }, entry, dest, projectName, fields, extra = {}) {
  const target = path.join(dest, path.basename(entry.path));
  if (!fs.existsSync(target)) {
    ensureDir(dest, fs);
    await copyNoOverwrite(fs, entry.path, target);
  }
  const known = library.findByPath(target);
  if (known) return library.get(known.id);
  const copied = {};
  for (const k of fields) copied[k] = entry[k];
  return library.add({ ...copied, ...extra, path: target, project: projectName });
}

/**
 * The entry's tags become Resolve Keywords on the imported clip (what the suite wrote before
 * and the entry no longer has is removed; the user's own keywords stay), then the tags are
 * remembered as the suite's. Only keywords Resolve took count as written.
 * @returns {Promise<string|null>} the warning when the Keywords could not be written, else null
 */
async function writeKeywords(bridge, library, entry, item) {
  const tags = entry.tags || [];
  try {
    const ok = await bridge.syncKeywords(item, { add: tags, owned: [...(entry.suiteTagHistory || []), ...tags] });
    if (ok !== true) return KEYWORDS_WARNING;
    library.noteSuiteTags(entry.id, tags);
    return null;
  } catch (err) {
    console.error('Editing Suite: writing the Keywords after the import failed', err);
    return KEYWORDS_WARNING;
  }
}

module.exports = { snapshot, changedSince, sameFolder, copyInto, writeKeywords, KEYWORDS_WARNING };
