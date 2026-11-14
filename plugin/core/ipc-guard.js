'use strict';

// IPC sender check: only the plugin's own UI page may call the main process.
// Main process only.

const path = require('path');
const { fileURLToPath } = require('url');

const BLOCKED = 'Blocked IPC from an unknown sender';

// file:// URL -> normalized path for comparison, or null for anything else.
function filePathOf(u) {
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'file:') return null;
    parsed.hash = '';
    parsed.search = '';
    const p = path.resolve(fileURLToPath(parsed));
    return process.platform === 'win32' ? p.toLowerCase() : p;
  } catch {
    return null;
  }
}

// True when the IPC event came from the page at allowedUrl (a file:// URL from
// url.pathToFileURL). Fails closed on anything missing or unparsable.
function isAllowedSender(event, allowedUrl) {
  const frame = event && event.senderFrame;
  return isAllowedUrl(frame && typeof frame.url === 'string' ? frame.url : null, allowedUrl);
}

// True when url names the same local file as allowedUrl.
function isAllowedUrl(url, allowedUrl) {
  if (!allowedUrl || typeof url !== 'string' || !url) return false;
  const want = filePathOf(allowedUrl);
  return want !== null && filePathOf(url) === want;
}

// An ipcMain look-alike whose handle() rejects calls from any other sender.
function guardIpcMain(ipcMain, allowedUrl) {
  if (!allowedUrl) throw new Error('guardIpcMain needs the allowed sender URL');
  return {
    handle(channel, fn) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!isAllowedSender(event, allowedUrl)) throw new Error(BLOCKED);
        return fn(event, ...args);
      });
    },
  };
}

module.exports = { isAllowedSender, isAllowedUrl, guardIpcMain, BLOCKED };
