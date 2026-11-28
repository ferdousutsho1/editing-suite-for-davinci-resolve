'use strict';

const nodeFs = require('fs');
const path = require('path');
const { normalizeUrl } = require('./url');
const { availableQualities, QUALITIES } = require('./formats');
const { createPlacer } = require('./placer');
const { registerLibraryIpc } = require('./library-ipc');
const { resolveDestination } = require('../../core/paths');
const { guardIpcMain } = require('../../core/ipc-guard');
const { normalizeTags } = require('../../core/library');

const PROBE_CACHE_SIZE = 20;
const INVALID_URL = "That doesn't look like a video link.";
const NO_YTDLP = 'yt-dlp was not found. Install it from the settings.';
const VERSION_TIMEOUT_MS = 5000;

// Heights a download may ask for: the buckets availableQualities() reports.
const DOWNLOAD_HEIGHTS = QUALITIES.filter((q) => typeof q === 'number');
const PLACE_MODES = new Set(['slot', 'playhead', 'pool']);

// search.js error codes (thrown as the message, or as .code for the timeout) as sentences.
const SEARCH_MESSAGES = {
  EMPTY_QUERY: 'Type something to search.',
  QUERY_TOO_LONG: 'That search is too long.',
  BAD_PAGE: 'Invalid page.',
  SEARCH_TIMEOUT: 'Search took too long. Try again.',
};

// Resolve's clip colours and marker colours.
const CLIP_COLORS = [
  'Orange', 'Apricot', 'Yellow', 'Lime', 'Olive', 'Green', 'Teal', 'Navy',
  'Blue', 'Purple', 'Violet', 'Pink', 'Tan', 'Beige', 'Brown', 'Chocolate',
];
const MARKER_COLORS = [
  'Blue', 'Cyan', 'Green', 'Yellow', 'Red', 'Pink', 'Purple', 'Fuchsia',
  'Rose', 'Lavender', 'Sky', 'Mint', 'Lemon', 'Sand', 'Cocoa', 'Cream',
];
const SCALING = ['fill', 'fit', 'off'];
const SENSITIVITIES = ['low', 'medium', 'high'];

// The renderer may only change these, each with a validator that returns the
// cleaned value or undefined when invalid. The library is owned by the service and
// projectFolders goes through the folder picker, so neither is updatable here.
const BIN_NAME_ILLEGAL = /[\\/:*?"<>|]/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const toggleWithColor = (colors) => (v) =>
  (isObject(v) && typeof v.enabled === 'boolean' && colors.includes(v.color) ? { enabled: v.enabled, color: v.color } : undefined);
const SETTINGS_VALIDATORS = {
  quality(v) {
    const q = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    return QUALITIES.includes(q) ? q : undefined;
  },
  globalRoot: (v) => (typeof v === 'string' && v.trim() && path.isAbsolute(v) ? v : undefined),
  binName: (v) => (typeof v === 'string' && v.trim() && v.length <= 60 && !BIN_NAME_ILLEGAL.test(v) ? v : undefined),
  importAudio: bool,
  watchClipboard: bool,
  scaling: (v) => (SCALING.includes(v) ? v : undefined),
  clipColor: toggleWithColor(CLIP_COLORS),
  creditMarker: toggleWithColor(MARKER_COLORS),
  sceneDetection: (v) => (isObject(v) && typeof v.enabled === 'boolean' && SENSITIVITIES.includes(v.sensitivity)
    ? { enabled: v.enabled, sensitivity: v.sensitivity } : undefined),
  // The same rules as library tags.
  defaultTags: (v) => {
    try {
      return normalizeTags(v);
    } catch {
      return undefined;
    }
  },
};

function validateSettingsPatch(patch) {
  const out = {};
  for (const key of Object.keys(SETTINGS_VALIDATORS)) {
    if (!patch || !Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const value = SETTINGS_VALIDATORS[key](patch[key]);
    if (value === undefined) throw new Error(`Invalid setting: ${key}`);
    out[key] = value;
  }
  return out;
}

// Only the fields the UI meta and formats.js read are kept (fps and the sizes feed availableQualities).
const INFO_FIELDS = ['id', 'title', 'channel', 'uploader', 'thumbnail', 'duration', 'webpage_url'];
const FORMAT_FIELDS = [
  'format_id', 'ext', 'vcodec', 'acodec', 'width', 'height', 'tbr', 'abr', 'fps',
  'filesize', 'filesize_approx', 'format_note', 'language_preference', 'dynamic_range',
];
function pickFields(obj, fields) {
  const out = {};
  for (const k of fields) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}
function stripInfo(info) {
  const src = info || {};
  const out = pickFields(src, INFO_FIELDS);
  out.formats = Array.isArray(src.formats) ? src.formats.filter(Boolean).map((f) => pickFields(f, FORMAT_FIELDS)) : [];
  return out;
}

const isUnc = (p) => p.startsWith('\\\\') || p.startsWith('//');

const frameIndex = (n) => Number.isInteger(n) && n >= 0;

// What the player showed at the click: {timelineId, mode: 'slot'|'free', marks: {in, out}|null}.
// Slot mode always has marks and free mode never does. Undefined when invalid.
function cleanExpect(x) {
  if (!isObject(x)) return undefined;
  const { timelineId, mode, marks } = x;
  if (!(timelineId === null || (typeof timelineId === 'string' && timelineId.length <= 200))) return undefined;
  if (mode === 'free') return marks === null ? { timelineId, mode, marks: null } : undefined;
  if (mode !== 'slot' || !isObject(marks) || !frameIndex(marks.in) || !frameIndex(marks.out) || marks.out < marks.in) return undefined;
  return { timelineId, mode, marks: { in: marks.in, out: marks.out } };
}

// A grabber:place request with the right types, or null. `expect` is optional
// (older callers), but the player always sends it.
function cleanPlaceRequest(req) {
  if (!isObject(req)) return null;
  const { entryId, mode, startSec, endSec, withAudio } = req;
  if (typeof entryId !== 'string' || !entryId || entryId.length > 200) return null;
  if (!PLACE_MODES.has(mode)) return null;
  if (typeof startSec !== 'number' || !Number.isFinite(startSec) || startSec < 0) return null;
  if (endSec != null && !(typeof endSec === 'number' && Number.isFinite(endSec) && endSec > startSec)) return null;
  if (withAudio !== undefined && typeof withAudio !== 'boolean') return null;
  const out = { entryId, mode, startSec, endSec: endSec == null ? undefined : endSec, withAudio: withAudio === true };
  if (req.expect !== undefined) {
    const expect = cleanExpect(req.expect);
    if (!expect) return null;
    out.expect = expect;
  }
  return out;
}

// Registers every IPC channel the renderer uses. All collaborators are injected:
//   bridge, settings, library, queue, ytdlp ({probe}), installYtDlp, updateYtDlp,
//   analyzer (analysis.js), mediaRegistry (core/media-protocol.js), libraryStatus {ok, error},
//   search (search.js search; default the real one), placer (default: createPlacer over Node's fs),
//   getTools() -> {ytdlp, ffmpeg, node}, refreshTools() -> Promise,
//   localBinDir, dialog, shell, clipboard, getWindow() -> BrowserWindow|null,
//   fs ({mkdirSync, existsSync, promises.rm}; defaults to Node's fs), run (core/proc run; used for
//   `yt-dlp --version`), versionTimeoutMs (default 5000),
//   allowedSenderUrl (required: the UI page's file:// URL; every other sender is rejected).
function registerClipGrabberIpc(rawIpcMain, deps) {
  const ipcMain = guardIpcMain(rawIpcMain, deps.allowedSenderUrl);
  const {
    bridge, settings, library, queue, ytdlp, installYtDlp, updateYtDlp, analyzer, mediaRegistry,
    getTools, refreshTools, localBinDir, dialog, shell, clipboard, getWindow,
  } = deps;
  const fs = deps.fs || nodeFs;
  const run = deps.run || require('../../core/proc').run;
  const search = deps.search || require('./search').search;
  const versionTimeoutMs = deps.versionTimeoutMs != null ? deps.versionTimeoutMs : VERSION_TIMEOUT_MS;

  // `yt-dlp --version`, cached per path (null on failure or timeout). Refreshed
  // after install and update.
  let versionCache = { path: null, promise: null };
  function readYtDlpVersion(ytdlpPath) {
    const ac = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => { ac.abort(); resolve(null); }, versionTimeoutMs);
    });
    const ask = Promise.resolve()
      .then(() => run(ytdlpPath, ['--version'], { signal: ac.signal }))
      .then((r) => (r && r.code === 0 ? String(r.stdout).trim().split(/\r?\n/)[0] || null : null), () => null);
    return Promise.race([ask, timeout]).finally(() => clearTimeout(timer));
  }
  function ytdlpVersion({ refresh = false } = {}) {
    const tools = getTools();
    const p = tools && tools.ytdlp;
    if (!p) return Promise.resolve(null);
    if (refresh || versionCache.path !== p || !versionCache.promise) {
      versionCache = { path: p, promise: readYtDlpVersion(p) };
    }
    return versionCache.promise;
  }
  ytdlpVersion(); // warm the cache so the first tools:status does not wait

  // A stripped copy of the yt-dlp info stays in the main process (the full -J
  // output can be megabytes); Map keeps insertion order.
  const probeCache = new Map();

  function remember(key, info) {
    probeCache.delete(key);
    probeCache.set(key, info);
    while (probeCache.size > PROBE_CACHE_SIZE) probeCache.delete(probeCache.keys().next().value);
  }

  function parseUrl(input) {
    const normalized = normalizeUrl(input);
    if (!normalized) throw new Error(INVALID_URL);
    return normalized;
  }

  async function infoFor(normalized, { force = false } = {}) {
    if (!force && probeCache.has(normalized.url)) return probeCache.get(normalized.url);
    const tools = getTools();
    if (!tools || !tools.ytdlp) throw new Error(NO_YTDLP);
    const info = stripInfo(await ytdlp.probe(normalized.url, tools));
    remember(normalized.url, info);
    return info;
  }

  const overrideFor = (ctx, state) => (ctx.projectName == null ? undefined : state.projectFolders[ctx.projectName]);

  function destinationFor(ctx, state) {
    return resolveDestination({
      projectName: ctx.projectName,
      projectMediaLocation: ctx.projectMediaLocation,
      override: overrideFor(ctx, state),
      globalRoot: state.globalRoot,
      binName: state.binName,
    });
  }

  // Every import and placement happens here, from the player's Place actions.
  const placer = deps.placer || createPlacer({
    bridge,
    library,
    settings,
    fs: {
      existsSync: nodeFs.existsSync,
      mkdirSync: nodeFs.mkdirSync,
      copyFile: nodeFs.promises.copyFile,
      link: nodeFs.promises.link,
      unlink: nodeFs.promises.unlink,
    },
    destinationFor: (ctx) => destinationFor(ctx, settings.get()),
    getContext: () => bridge.getContext(),
  });

  ipcMain.handle('resolve:context', () => bridge.getContext());

  // opts.force (the user pressed Enter on a link) reads the video again.
  ipcMain.handle('grabber:probe', async (_e, url, opts) => {
    const normalized = parseUrl(url);
    const info = await infoFor(normalized, { force: !!(opts && opts.force === true) });
    return {
      meta: {
        id: info.id != null ? info.id : normalized.videoId,
        title: info.title,
        channel: info.channel || info.uploader || null,
        thumbnail: info.thumbnail || null,
        duration: info.duration == null ? null : info.duration,
      },
      qualities: availableQualities(info),
      normalized,
    };
  });

  // YouTube search through yt-dlp. page arrives from the renderer as whatever it sent.
  ipcMain.handle('grabber:search', async (_e, args) => {
    const a = isObject(args) ? args : {};
    const tools = getTools();
    if (!tools || !tools.ytdlp) throw new Error(NO_YTDLP);
    const page = a.page == null ? 1 : Number(a.page);
    try {
      return await search({ query: typeof a.query === 'string' ? a.query : '', cc: a.cc === true, page }, tools);
    } catch (err) {
      const sentence = err && (SEARCH_MESSAGES[err.code] || SEARCH_MESSAGES[err.message]);
      if (sentence) throw new Error(sentence);
      throw err;
    }
  });

  // Download only: the file goes to the library, then to background analysis.
  // Where it goes (and which project it belongs to) is read at the click.
  ipcMain.handle('grabber:download', async (_e, args) => {
    const { url, height, replacesEntryId } = isObject(args) ? args : {};
    if (!DOWNLOAD_HEIGHTS.includes(height)) throw new Error('Invalid download request');
    // Download again: the missing library entry this download replaces.
    if (replacesEntryId !== undefined && !(typeof replacesEntryId === 'string' && replacesEntryId && replacesEntryId.length <= 200)) {
      throw new Error('Invalid download request');
    }
    const normalized = parseUrl(url);
    // Before the probe: it can take seconds and the user may switch projects meanwhile.
    const ctx = await bridge.getContext();
    const destDir = destinationFor(ctx, settings.get());
    const info = await infoFor(normalized);
    const job = {
      url: normalized.url,
      videoId: normalized.videoId != null ? normalized.videoId : info.id,
      title: info.title,
      channel: info.channel || info.uploader || null,
      thumbnail: info.thumbnail || null,
      duration: typeof info.duration === 'number' ? info.duration : null,
      info,
      quality: height,
      destDir,
      projectName: ctx.projectName ?? null,
    };
    if (replacesEntryId !== undefined) job.replacesEntryId = replacesEntryId;
    return queue.add(job);
  });

  ipcMain.handle('grabber:cancel', (_e, id) => { queue.cancel(id); });

  ipcMain.handle('grabber:list', () => queue.list());

  // Import and place a library clip (the player's Place in slot / at playhead / Add to Media Pool).
  ipcMain.handle('grabber:place', (_e, req) => {
    const clean = cleanPlaceRequest(req);
    if (!clean) throw new Error('Invalid place request');
    return placer.place(clean);
  });

  // Where a download would go right now, and whether it is this project's override.
  async function currentDestination() {
    const ctx = await bridge.getContext();
    const state = settings.get();
    return { path: destinationFor(ctx, state), overridden: !!overrideFor(ctx, state) };
  }
  ipcMain.handle('grabber:destination', () => currentDestination());

  // The stored settings, minus the v1 history (the library replaced it; Recent
  // reads library:list).
  function settingsForRenderer(s) {
    const { history, ...rest } = s || {};
    return rest;
  }
  ipcMain.handle('settings:get', () => settingsForRenderer(settings.get()));
  ipcMain.handle('settings:update', (_e, patch) => settingsForRenderer(settings.update(validateSettingsPatch(patch))));
  ipcMain.handle('settings:pickFolder', async () => {
    const result = await dialog.showOpenDialog(getWindow(), { properties: ['openDirectory'] });
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
  });

  // Per-project download folder for the CURRENT project only; null resets to the default.
  ipcMain.handle('settings:setProjectFolder', async (_e, folder) => {
    if (folder !== null && !(typeof folder === 'string' && folder.trim() && path.isAbsolute(folder) && !isUnc(folder))) {
      throw new Error('Invalid setting: projectFolder');
    }
    const ctx = await bridge.getContext();
    if (ctx.projectName == null) throw new Error('No project open');
    settings.setProjectFolder(ctx.projectName, folder);
    return destinationFor(ctx, settings.get());
  });

  ipcMain.handle('tools:status', async () => ({ ...getTools(), ytdlpVersion: await ytdlpVersion() }));
  ipcMain.handle('tools:installYtDlp', async () => {
    await installYtDlp(localBinDir);
    await refreshTools();
    return { ...getTools(), ytdlpVersion: await ytdlpVersion({ refresh: true }) };
  });
  ipcMain.handle('tools:updateYtDlp', async () => {
    const tools = getTools();
    if (!tools || !tools.ytdlp) throw new Error('yt-dlp is not installed.');
    try {
      return await updateYtDlp(tools.ytdlp);
    } finally {
      ytdlpVersion({ refresh: true });
    }
  });

  // Only files in the library: a path (the v1 Recent strip) or {entryId}. Every
  // finished download is a library entry, and a deleted entry is no longer allowed.
  function revealPath(target) {
    if (typeof target === 'string') {
      return target && !isUnc(target) && library.findByPath(target) ? target : null;
    }
    if (isObject(target) && typeof target.entryId === 'string') {
      const entry = library.get(target.entryId);
      return entry && entry.path && !isUnc(entry.path) ? entry.path : null;
    }
    return null;
  }
  ipcMain.handle('shell:reveal', (_e, target) => {
    const p = revealPath(target);
    if (!p) throw new Error('Unknown file');
    shell.showItemInFolder(path.resolve(p));
  });
  // Opens the current destination folder, creating it first so it always opens.
  ipcMain.handle('shell:revealFolder', async () => {
    const { path: dir } = await currentDestination();
    fs.mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  });
  // The passive check (window focus) respects watchClipboard; an explicit read
  // ({explicit: true}: the user pressed Ctrl+V) is the user asking, so it doesn't.
  ipcMain.handle('clipboard:read', (_e, opts) => {
    const explicit = isObject(opts) && opts.explicit === true;
    if (!explicit && !settings.get().watchClipboard) return null;
    const n = normalizeUrl(clipboard.readText());
    return n ? { url: n.url, startSec: n.startSec } : null;
  });

  queue.on('update', (jobs) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('grabber:jobs', jobs);
  });

  registerLibraryIpc(ipcMain, { library, analyzer, mediaRegistry, libraryStatus: deps.libraryStatus, getWindow, fs });
}

module.exports = { registerClipGrabberIpc, stripInfo, CLIP_COLORS, MARKER_COLORS };
