'use strict';

// Library, analysis and media IPC for Clip Grabber. The renderer never sees a
// file path here: library files, filmstrips and proxies go out as es-media ids
// (core/media-protocol.js), registered only when they are handed out. Scenes and
// filmstrip frame counts travel over IPC, so es-media serves only the media file, the
// proxy, filmstrip.jpg and (for music and SFX) waveform.png.

const path = require('path');
const { cacheDirFor } = require('./analysis');
const { CATEGORY_IDS } = require('../../core/categories');
const { entryKey } = require('../../core/library');

const FILMSTRIP_FILE = 'filmstrip.jpg';
const PROXY_FILE = 'proxy.mp4';
const WAVEFORM_FILE = 'waveform.png';
const CACHE_ROOT = '.editingsuite-cache';
const MAX_ID_LENGTH = 200;
const MAX_LIST_LIMIT = 1000;
const BADGES = ['free', 'credit', 'nc', 'unknown'];

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH;

// The entry's own analysis folder (named after its entryKey, made safe as a folder
// name), or null when it would be anything but one folder directly inside the
// clip's cache root: deleting must never reach outside it.
function safeCacheDir(entry) {
  if (!entryKey(entry)) return null;
  const dir = cacheDirFor(entry);
  const root = path.join(path.dirname(entry.path), CACHE_ROOT);
  const name = path.basename(dir);
  if (path.dirname(dir) !== root || !name || name === '.' || name === '..') return null;
  return dir;
}

// Only the filters library.list understands, each of the right type.
function cleanFilters(f) {
  const out = {};
  if (!f || typeof f !== 'object') return out;
  if (typeof f.query === 'string') out.query = f.query;
  if (typeof f.project === 'string' || f.project === null) out.project = f.project;
  if (Number.isInteger(f.height)) out.height = f.height;
  if (typeof f.tag === 'string') out.tag = f.tag;
  if (typeof f.kind === 'string' && CATEGORY_IDS.includes(f.kind)) out.kind = f.kind;
  if (typeof f.badge === 'string' && BADGES.includes(f.badge)) out.badge = f.badge;
  if (typeof f.limit === 'number' && Number.isFinite(f.limit)) out.limit = Math.min(MAX_LIST_LIMIT, Math.max(0, Math.floor(f.limit)));
  return out;
}

/**
 * Registers library:*, analysis:* and the analysis:ready event.
 * @param {object} ipcMain an ipcMain already wrapped by guardIpcMain
 * @param {object} deps {library, analyzer, mediaRegistry, libraryStatus: {ok, error},
 *   getWindow, fs: {existsSync, promises: {rm}}, keywordSync?: {syncEntry}}
 */
function registerLibraryIpc(ipcMain, { library, analyzer, mediaRegistry, libraryStatus, getWindow, fs, keywordSync }) {
  const status = libraryStatus || { ok: true, error: null };

  function mediaView(entry) {
    if (!entry) return null;
    const { path: file, ...rest } = entry;
    const dir = cacheDirFor(entry);
    // A cache file's id, once the file exists.
    const cached = (name) => {
      const p = path.join(dir, name);
      try { return fs.existsSync(p) ? mediaRegistry.register(p) : null; } catch { return null; }
    };
    return {
      ...rest,
      mediaId: mediaRegistry.register(file),
      cache: { filmstrip: cached(FILMSTRIP_FILE), waveform: cached(WAVEFORM_FILE) },
    };
  }

  function analysisView(state) {
    const s = state || { status: 'none' };
    const ready = s.status === 'ready';
    const out = {
      status: s.status,
      filmstripId: ready && s.filmstrip ? mediaRegistry.register(s.filmstrip) : null,
      // Music and SFX: the waveform picture instead of a filmstrip.
      waveformId: ready && s.waveform ? mediaRegistry.register(s.waveform) : null,
      frames: ready && Number.isFinite(s.frames) ? s.frames : null,
      scenes: ready && Array.isArray(s.scenes) ? s.scenes.slice() : null,
      // The clip's own rate and frame count (from its video stream), for the player's
      // window length; `frames` above is the filmstrip's frame count.
      video: ready && s.video && s.video.fps > 0 && Number.isInteger(s.video.frames)
        ? { fps: s.video.fps, frames: s.video.frames } : null,
    };
    if (ready && s.music) out.music = s.music; // {key, bpm}
    if (s.error) out.error = String(s.error);
    return out;
  }

  function entryOrThrow(id) {
    if (!validId(id)) throw new Error('Invalid library id');
    const entry = library.get(id);
    if (!entry) throw new Error('Unknown library entry');
    return entry;
  }

  ipcMain.handle('library:status', () => ({ ok: !!status.ok, error: status.error == null ? null : String(status.error) }));

  ipcMain.handle('library:list', (_e, filters) => library.list(cleanFilters(filters)).map(mediaView));

  ipcMain.handle('library:get', (_e, id) => {
    if (!validId(id)) throw new Error('Invalid library id');
    return mediaView(library.get(id));
  });

  // library.setTags validates the tags and throws 'Invalid tags'.
  ipcMain.handle('library:setTags', (_e, id, tags) => {
    if (!validId(id)) throw new Error('Invalid library id');
    const entry = library.setTags(id, tags);
    // The Resolve clip's Keywords follow the tags (fire and forget: the answer is the entry).
    if (entry && keywordSync) {
      Promise.resolve()
        .then(() => keywordSync.syncEntry(id))
        .catch((err) => console.error('Editing Suite: syncing the Keywords after a tag change failed', err));
    }
    return mediaView(entry);
  });

  // Deletes the file from disk, then its analysis folder, then the entry. A file
  // that can't be deleted (open in Resolve, say) keeps everything as it was.
  ipcMain.handle('library:delete', async (_e, id) => {
    if (!validId(id)) throw new Error('Invalid library id');
    const entry = library.get(id);
    if (!entry) return false;
    // A running ffmpeg holds the file open on Windows: stop the entry's analysis
    // (and drop its queued work) first. Resolves once that run has ended.
    if (analyzer && typeof analyzer.forget === 'function') {
      try {
        await analyzer.forget(id);
      } catch (err) {
        console.error('Editing Suite: stopping the analysis before a delete failed', err);
      }
    }
    try {
      await fs.promises.rm(entry.path, { force: true });
    } catch (err) {
      const inUse = err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES');
      throw new Error(inUse
        ? 'The file could not be deleted. It may be open in Resolve or another app.'
        : `The file could not be deleted: ${(err && err.message) || err}`);
    }
    const cacheDir = safeCacheDir(entry);
    if (cacheDir) {
      try {
        await fs.promises.rm(cacheDir, { recursive: true, force: true });
      } catch (err) {
        console.error('Editing Suite: removing the analysis cache failed', err);
      }
    }
    library.remove(id);
    // The file is gone: its ids must not resolve again, even if a file reappears there.
    const dir = cacheDirFor(entry);
    for (const name of [FILMSTRIP_FILE, PROXY_FILE, WAVEFORM_FILE]) mediaRegistry.unregister(path.join(dir, name));
    mediaRegistry.unregister(entry.path);
    return true;
  });

  // Analysis is lazy for clips that never had one (e.g. migrated from v1): asking queues it.
  ipcMain.handle('analysis:get', (_e, id) => {
    const entry = entryOrThrow(id);
    if (entry.missing) return analysisView({ status: 'failed', error: 'FILE_MISSING' });
    let state = analyzer.status(entry);
    if (state.status === 'none') {
      analyzer.enqueue(entry);
      state = analyzer.status(entry);
      if (state.status === 'none') state = { status: 'queued' };
    }
    return analysisView(state);
  });

  // The 540p H.264 preview proxy, built on first use; resolves with its media id.
  ipcMain.handle('analysis:proxy', async (_e, id) => {
    const entry = entryOrThrow(id);
    const file = await analyzer.proxy(entry);
    return mediaRegistry.register(file);
  });

  analyzer.on('ready', (entryId, state) => {
    // Stored with the entry, so the Library can show and filter by it. Before the event:
    // the window reads the library again when it hears it.
    if (state && state.music) {
      try {
        library.setMusic(entryId, state.music);
      } catch (err) {
        console.error('Editing Suite: saving the key and tempo failed', err);
      }
    }
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('analysis:ready', { entryId, ...analysisView(state) });
  });
}

module.exports = { registerLibraryIpc, safeCacheDir };
