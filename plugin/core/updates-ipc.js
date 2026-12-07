'use strict';

// The update IPC: check GitHub, then download, verify and launch the installer. Main process only.
// `install` is { downloadInstaller, launchInstaller } already bound to real I/O (update-install.js).

const { guardIpcMain } = require('./ipc-guard');

const MESSAGES = {
  NOT_CHECKED: 'Check for updates first.',
  ALREADY_INSTALLED: 'Close and reopen Editing Suite to finish the update.',
  CANCELLED: 'Update cancelled.',
  FAILED: "The update didn't finish. If Editing Suite doesn't open, download the installer from the Releases page.",
  DOWNLOAD_FAILED: "Couldn't download the update. Check your internet connection.",
};

const failure = (code, message = MESSAGES[code]) => ({ ok: false, code, message });

function downloadFailure(err) {
  if (err && err.code === 'VERIFY_FAILED') return failure('VERIFY_FAILED', err.message);
  if (err && err.message === 'CANCELLED') return failure('CANCELLED');
  return failure('DOWNLOAD_FAILED');
}

// Only https pages on github.com itself (release notes and links from GitHub are untrusted).
function isGithubPage(url) {
  if (typeof url !== 'string' || !url.startsWith('https://github.com/')) return false;
  try {
    return new URL(url).hostname === 'github.com';
  } catch {
    return false;
  }
}

function registerUpdatesIpc(ipcMain, {
  updates, install, getWindow, allowedSenderUrl, currentVersion, isDev, openExternal,
}) {
  const ipc = guardIpcMain(ipcMain, allowedSenderUrl);
  let running = null; // the AbortController of the install in progress
  let phase = null; // the running install's phase: 'download' | 'verify' | 'install'
  let installedVersion = null; // installed this session; takes effect when the plugin reopens

  function sendProgress(payload) {
    phase = payload.phase;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('updates:progress', payload);
  }

  async function runInstall(release, controller) {
    const { asset, sha256Url } = release;
    let verifying = false;
    const startVerify = () => {
      if (verifying) return;
      verifying = true;
      sendProgress({ phase: 'verify' });
    };
    sendProgress({ phase: 'download', received: 0, total: asset.size });
    let file;
    try {
      file = await install.downloadInstaller({
        asset,
        sha256Url,
        signal: controller.signal,
        onProgress: ({ received, total }) => {
          if (verifying) return;
          sendProgress({ phase: 'download', received, total: total == null ? asset.size : total });
          if (received >= asset.size) startVerify(); // every byte is in: the checksum is next
        },
      });
    } catch (err) {
      return downloadFailure(err);
    }
    startVerify();
    if (controller.signal.aborted) return failure('CANCELLED');
    sendProgress({ phase: 'install' });
    let launched;
    try {
      launched = await install.launchInstaller(file);
    } catch {
      launched = { ok: false, code: 'FAILED' };
    }
    if (launched && launched.ok) {
      installedVersion = release.latest;
      return { ok: true, version: release.latest };
    }
    return failure(launched && launched.code === 'CANCELLED' ? 'CANCELLED' : 'FAILED');
  }

  ipc.handle('updates:info', () => ({ version: currentVersion, dev: Boolean(isDev) }));

  ipc.handle('updates:check', (_event, manual) => updates.check({ manual: manual === true }));

  ipc.handle('updates:install', async () => {
    if (running) return { ok: false, code: 'BUSY' };
    const release = updates.last();
    if (!release || release.status !== 'available') return failure('NOT_CHECKED');
    if (release.latest === installedVersion) return failure('ALREADY_INSTALLED');
    const controller = new AbortController();
    running = controller;
    try {
      return await runInstall(release, controller);
    } finally {
      running = null;
      phase = null;
    }
  });

  // Once the installer is launched (UAC prompt or install under way) it can't be stopped from here.
  ipc.handle('updates:cancel', () => {
    if (running && phase === 'install') return { ok: false, code: 'TOO_LATE' };
    if (running) running.abort();
    return { ok: true };
  });

  ipc.handle('updates:openPage', (_event, url) => {
    if (!isGithubPage(url)) return { ok: false };
    openExternal(url);
    return { ok: true };
  });
}

module.exports = { registerUpdatesIpc };
