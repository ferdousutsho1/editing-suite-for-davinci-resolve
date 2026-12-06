'use strict';

const path = require('path');

const SUITE_BIN = ['Editing Suite'];

// Same rule as the library's own path lookups: resolved, case-insensitive.
const pathKey = (p) => path.resolve(String(p)).toLowerCase();

/**
 * Keeps the Resolve Keywords of the suite's clips in step with their library tags.
 * Only keywords the suite once wrote (an entry's tags and its suiteTagHistory) are
 * ever removed; what the user typed in Resolve stays.
 * @param {{bridge: object, library: object, getProjectName: () => Promise<string|null>}} deps
 */
function createKeywordSync({ bridge, library, getProjectName }) {
  async function openProject() {
    return (await getProjectName()) != null;
  }

  // Writes one entry's tags onto one Resolve clip. When Resolve took them, they are
  // queued in `notes` to be remembered as the suite's own (only keywords Resolve took
  // count as written); the caller notes them all with one library write.
  async function syncClip(item, entry, notes) {
    const owned = [...(entry.suiteTagHistory || []), ...(entry.tags || [])];
    const ok = await bridge.syncKeywords(item, { add: entry.tags || [], owned });
    if (ok === true) notes.push({ id: entry.id, tags: entry.tags || [] });
    return ok === true;
  }

  function noteAll(notes) {
    if (!notes.length) return;
    try {
      library.noteSuiteTagsMany(notes);
    } catch (err) {
      console.error('Editing Suite: remembering the synced Keywords failed', err);
    }
  }

  /**
   * Every clip under "Editing Suite" in the open project whose file is in the library.
   * One clip failing does not stop the rest.
   * @returns {Promise<{updated: number}>}
   */
  async function syncOpenProject() {
    if (!(await openProject())) return { updated: 0 };
    const byPath = new Map();
    for (const entry of library.entries()) byPath.set(pathKey(entry.path), entry);
    let updated = 0;
    const notes = [];
    for (const { item, filePath } of await bridge.findClipsUnder(SUITE_BIN)) {
      if (!filePath) continue;
      const entry = byPath.get(pathKey(filePath));
      if (!entry) continue;
      try {
        if (await syncClip(item, entry, notes)) updated++;
      } catch (err) {
        console.error('Editing Suite: syncing the Keywords of a clip failed', err);
      }
    }
    noteAll(notes);
    return { updated };
  }

  /**
   * The Resolve clips of one library entry, after its tags changed. False when the entry
   * isn't in the open project (nothing to sync) or a clip could not be written.
   * @returns {Promise<boolean>}
   */
  async function syncEntry(entryId) {
    const entry = library.get(entryId);
    if (!entry || !(await openProject())) return false;
    const key = pathKey(entry.path);
    let found = 0;
    let failed = 0;
    const notes = [];
    for (const { item, filePath } of await bridge.findClipsUnder(SUITE_BIN)) {
      if (!filePath || pathKey(filePath) !== key) continue;
      found++;
      try {
        if (!(await syncClip(item, entry, notes))) failed++;
      } catch (err) {
        failed++;
        console.error('Editing Suite: syncing the Keywords of a clip failed', err);
      }
    }
    noteAll(notes);
    return found > 0 && failed === 0;
  }

  return { syncOpenProject, syncEntry };
}

module.exports = { createKeywordSync };
