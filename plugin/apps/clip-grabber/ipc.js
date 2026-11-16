'use strict';

const { normalizeUrl } = require('./url');
const path = require('path');
const { qualityOptions, QUALITIES } = require('./formats');
const { resolveDestination } = require('../../core/paths');
const { guardIpcMain } = require('../../core/ipc-guard');

const PROBE_CACHE_SIZE = 20;
const INVALID_URL = "That doesn't look like a video link.";
const VERSION_TIMEOUT_MS = 5000;

// The renderer may only change these, each with a validator that returns the
// cleaned value or undefined when invalid. The library is owned by the service and
// projectFolders goes through the folder picker, so neither is updatable here.
const BIN_NAME_ILLEGAL = /[\\/:*?"<>|]/;
const SETTINGS_VALIDATORS = {
  quality(v) {
    const q = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    return QUALITIES.includes(q) ? q : undefined;
  },
  globalRoot: (v) => (typeof v === 'string' && v.trim() && path.isAbsolute(v) ? v : undefined),
  binName: (v) => (typeof v === 'string' && v.trim() && v.length <= 60 && !BIN_NAME_ILLEGAL.test(v) ? v : undefined),
  // v1 name; stored as importAudio (see settings:update).
  bringAudio: (v) => (typeof v === 'boolean' ? v : undefined),
  watchClipboard: (v) => (typeof v === 'boolean' ? v : undefined),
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

// Only the fields the UI meta and formats.js read are kept.
const INFO_FIELDS = ['id', 'title', 'channel', 'uploader', 'thumbnail', 'duration', 'webpage_url'];
const FORMAT_FIELDS = [
  'format_id', 'ext', 'vcodec', 'acodec', 'width', 'height', 'tbr', 'abr',
  'format_note', 'language_preference', 'dynamic_range',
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

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const isUnc = (p) => p.startsWith('\\\\') || p.startsWith('//');

// Registers every IPC channel the renderer uses. All collaborators are injected:
//   bridge, settings, library, queue, ytdlp ({probe}), installYtDlp, updateYtDlp,
//   getTools() -> {ytdlp, ffmpeg, node}, refreshTools() -> Promise,
//   localBinDir, dialog, shell, clipboard, getWindow() -> BrowserWindow|null,
//   fs ({mkdirSync}; defaults to Node's fs), run (core/proc run; used for
//   `yt-dlp --version`), versionTimeoutMs (default 5000),
//   allowedSenderUrl (required: the UI page's file:// URL; every other sender is rejected).
function registerClipGrabberIpc(rawIpcMain, deps) {
  const ipcMain = guardIpcMain(rawIpcMain, deps.allowedSenderUrl);
  const {
    bridge, settings, library, queue, ytdlp, installYtDlp, updateYtDlp,
    getTools, refreshTools, localBinDir, dialog, shell, clipboard, getWindow,
  } = deps;
  const fs = deps.fs || require('fs');
  const run = deps.run || require('../../core/proc').run;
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
    if (!tools || !tools.ytdlp) throw new Error('yt-dlp was not found. Install it from the settings.');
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

  // Snapshot of the timeline the clip is meant for, plus where the file goes.
  async function captureTarget() {
    const ctx = await bridge.getContext();
    const state = settings.get();
    const tl = ctx.timeline;
    const snapshot = tl
      ? { projectName: ctx.projectName, timelineId: tl.id, timelineName: tl.name, marks: tl.marks }
      : null;
    const destDir = destinationFor(ctx, state);
    return { snapshot, destDir };
  }

  const validOffset = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);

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
      options: qualityOptions(info),
      normalized,
    };
  });

  ipcMain.handle('grabber:enqueue', async (_e, args) => {
    const { url, quality, offsetSec, importToResolve } = args || {};
    const normalized = parseUrl(url);
    // Snapshot first: the probe can take seconds and the user may switch timelines meanwhile.
    const { snapshot, destDir } = await captureTarget();
    const info = await infoFor(normalized);
    return queue.add({
      url: normalized.url,
      videoId: normalized.videoId != null ? normalized.videoId : info.id,
      title: info.title,
      channel: info.channel || info.uploader || null,
      thumbnail: info.thumbnail || null,
      info,
      quality,
      offsetSec: validOffset(offsetSec),
      importToResolve: !!importToResolve,
      destDir,
      snapshot,
    });
  });

  ipcMain.handle('grabber:cancel', (_e, id) => { queue.cancel(id); });

  ipcMain.handle('grabber:list', () => queue.list());

  // Re-import or place a previous download; the newest matching history entry wins.
  // With expectTimelineId, the current timeline must be that one (SWITCH_TIMELINE otherwise).
  ipcMain.handle('grabber:placeAgain', async (_e, args) => {
    const { videoId, height, offsetSec, expectTimelineId } = args || {};
    const entry = library.findByVideo(videoId, height)[0];
    if (!entry) throw new Error('That download is no longer in your history.');
    const { snapshot, destDir } = await captureTarget();
    if (expectTimelineId != null && (!snapshot || snapshot.timelineId !== expectTimelineId)) {
      throw new Error('SWITCH_TIMELINE');
    }
    return queue.add({
      url: entry.url,
      videoId: entry.videoId,
      title: entry.title,
      channel: entry.channel,
      thumbnail: entry.thumbnail,
      cached: { path: entry.path, height: entry.height },
      offsetSec: validOffset(offsetSec),
      importToResolve: true,
      destDir,
      snapshot,
    });
  });

  // Where a download would go right now, and whether it is this project's override.
  async function currentDestination() {
    const ctx = await bridge.getContext();
    const state = settings.get();
    return { path: destinationFor(ctx, state), overridden: !!overrideFor(ctx, state) };
  }
  ipcMain.handle('grabber:destination', () => currentDestination());

  // TODO(v2 Task 11): renderer reads library directly. Until then the Recent strip
  // and the audio toggle keep reading the v1 field names, mapped back here (both
  // settings:get and settings:update return this shape; the store keeps the result).
  function settingsForRenderer(s) {
    const history = library.list().slice(0, 50).map((e) => ({
      videoId: e.videoId, url: e.url, title: e.title, channel: e.channel, thumbnail: e.thumbnail,
      height: e.height, path: e.path, project: e.project, at: e.addedAt,
    }));
    return { ...s, history, bringAudio: s.importAudio };
  }
  ipcMain.handle('settings:get', () => settingsForRenderer(settings.get()));
  ipcMain.handle('settings:update', (_e, patch) => {
    const clean = validateSettingsPatch(patch);
    if ('bringAudio' in clean) {
      clean.importAudio = clean.bringAudio;
      delete clean.bringAudio;
    }
    return settingsForRenderer(settings.update(clean));
  });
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

  // Only files this app downloaded: library entries and finished jobs' results.
  function knownFile(target) {
    if (library.list().some((e) => e.path && samePath(e.path, target))) return true;
    return queue.list().some((j) => j.status === 'done' && j.result && j.result.path && samePath(j.result.path, target));
  }
  ipcMain.handle('shell:reveal', (_e, target) => {
    if (typeof target !== 'string' || !target || isUnc(target) || !knownFile(target)) throw new Error('Unknown file');
    shell.showItemInFolder(path.resolve(target));
  });
  // Opens the current destination folder, creating it first so it always opens.
  ipcMain.handle('shell:revealFolder', async () => {
    const { path: dir } = await currentDestination();
    fs.mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  });
  ipcMain.handle('clipboard:read', () => {
    if (!settings.get().watchClipboard) return null;
    const n = normalizeUrl(clipboard.readText());
    return n ? { url: n.url, startSec: n.startSec } : null;
  });

  queue.on('update', (jobs) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('grabber:jobs', jobs);
  });
}

module.exports = { registerClipGrabberIpc, stripInfo };
