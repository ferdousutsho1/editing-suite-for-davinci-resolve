'use strict';

const { normalizeUrl } = require('./url');
const { qualityOptions } = require('./formats');
const { resolveDestination } = require('../../core/paths');

const PROBE_CACHE_SIZE = 20;
const INVALID_URL = "That doesn't look like a video link.";
// The renderer may only change these; history is owned by the service.
const SETTINGS_KEYS = ['quality', 'globalRoot', 'projectFolders', 'bringAudio', 'binName', 'watchClipboard'];

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  return out;
}

// Registers every IPC channel the renderer uses. All collaborators are injected:
//   bridge, settings, queue, ytdlp ({probe}), installYtDlp, updateYtDlp,
//   getTools() -> {ytdlp, ffmpeg, node}, refreshTools() -> Promise,
//   localBinDir, dialog, shell, clipboard, getWindow() -> BrowserWindow|null.
function registerClipGrabberIpc(ipcMain, deps) {
  const {
    bridge, settings, queue, ytdlp, installYtDlp, updateYtDlp,
    getTools, refreshTools, localBinDir, dialog, shell, clipboard, getWindow,
  } = deps;

  // Full yt-dlp info stays in the main process (it is large); Map keeps insertion order.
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

  async function infoFor(normalized) {
    if (probeCache.has(normalized.url)) return probeCache.get(normalized.url);
    const tools = getTools();
    if (!tools || !tools.ytdlp) throw new Error('yt-dlp was not found. Install it from the settings.');
    const info = await ytdlp.probe(normalized.url, tools);
    remember(normalized.url, info);
    return info;
  }

  // Snapshot of the timeline the clip is meant for, plus where the file goes.
  async function captureTarget() {
    const ctx = await bridge.getContext();
    const state = settings.get();
    const tl = ctx.timeline;
    const snapshot = tl
      ? { projectName: ctx.projectName, timelineId: tl.id, timelineName: tl.name, marks: tl.marks }
      : null;
    const destDir = resolveDestination({
      projectName: ctx.projectName,
      projectMediaLocation: ctx.projectMediaLocation,
      override: ctx.projectName == null ? undefined : state.projectFolders[ctx.projectName],
      globalRoot: state.globalRoot,
      binName: state.binName,
    });
    return { snapshot, destDir };
  }

  const validOffset = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);

  ipcMain.handle('resolve:context', () => bridge.getContext());

  ipcMain.handle('grabber:probe', async (_e, url) => {
    const normalized = parseUrl(url);
    const info = await infoFor(normalized);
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
    const info = await infoFor(normalized);
    const { snapshot, destDir } = await captureTarget();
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
  ipcMain.handle('grabber:placeAgain', async (_e, args) => {
    const { videoId, height, offsetSec } = args || {};
    const entry = settings.get().history.find((h) => h && h.videoId === videoId && h.height === height);
    if (!entry) throw new Error('That download is no longer in your history.');
    const { snapshot, destDir } = await captureTarget();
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

  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:update', (_e, patch) => settings.update(pick(patch, SETTINGS_KEYS)));
  ipcMain.handle('settings:pickFolder', async () => {
    const result = await dialog.showOpenDialog(getWindow(), { properties: ['openDirectory'] });
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
  });

  ipcMain.handle('tools:status', () => ({ ...getTools() }));
  ipcMain.handle('tools:installYtDlp', async () => {
    await installYtDlp(localBinDir);
    await refreshTools();
    return { ...getTools() };
  });
  ipcMain.handle('tools:updateYtDlp', async () => {
    const tools = getTools();
    if (!tools || !tools.ytdlp) throw new Error('yt-dlp is not installed.');
    return updateYtDlp(tools.ytdlp);
  });

  ipcMain.handle('shell:reveal', (_e, target) => {
    if (typeof target === 'string' && target) shell.showItemInFolder(target);
  });
  ipcMain.handle('clipboard:read', () => clipboard.readText());

  queue.on('update', (jobs) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('grabber:jobs', jobs);
  });
}

module.exports = { registerClipGrabberIpc };
