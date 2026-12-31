'use strict';

const { guardIpcMain } = require('../../core/ipc-guard');

const MAX_IDS = 5000;
const isId = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);

/**
 * Registers projectMusic:list, :detect and :stop, and the projectMusic:changed event.
 * The window names files by the ids `list` hands out, never by path.
 */
function registerProjectMusicIpc(ipcMain, { service, getWindow, allowedSenderUrl }) {
  const ipc = guardIpcMain(ipcMain, allowedSenderUrl);
  ipc.handle('projectMusic:list', () => service.list());
  ipc.handle('projectMusic:detect', (_e, ids) => {
    if (!Array.isArray(ids) || ids.length > MAX_IDS || !ids.every(isId)) throw new Error('Invalid ids');
    return service.detect(ids);
  });
  ipc.handle('projectMusic:stop', async () => { await service.stop(); });
  service.on('changed', (item) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('projectMusic:changed', item);
  });
}

module.exports = { registerProjectMusicIpc };
