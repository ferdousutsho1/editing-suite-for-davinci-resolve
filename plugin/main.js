'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, session, protocol } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const WorkflowIntegration = require('./WorkflowIntegration.node');
const { createBridge } = require('./core/resolve-bridge');
const { createResolveConnection } = require('./core/resolve-connection');
const { createSettings, DEFAULTS } = require('./core/settings');
const { openLibrary, migrateSettingsHistory } = require('./core/library');
const { MEDIA_SCHEME, MEDIA_PRIVILEGES, createMediaRegistry, createProtocolHandler } = require('./core/media-protocol');
const { locateTools, installYtDlp, updateYtDlp, detectEncoder } = require('./core/tools');
const ytdlp = require('./apps/clip-grabber/ytdlp');
const { createQueue } = require('./apps/clip-grabber/queue');
const { createGrabberService } = require('./apps/clip-grabber/service');
const { createAnalyzer } = require('./apps/clip-grabber/analysis');
const { registerClipGrabberIpc } = require('./apps/clip-grabber/ipc');
const { isAllowedUrl } = require('./core/ipc-guard');
const { createKeywordSync } = require('./core/keyword-sync');

const PLUGIN_ID = 'com.editingsuite.resolve';
const CLOSE_WAIT_MS = 5000;
const UI_FILE = path.join(__dirname, 'ui', 'index.html');
const UI_URL = pathToFileURL(UI_FILE).href; // the only page allowed to call IPC

let mainWindow = null;

// es-media:// serves library videos, proxies and filmstrips to the sandboxed page by
// opaque id (core/media-protocol.js). Schemes must be registered before app ready.
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: MEDIA_PRIVILEGES }]);

// Cached Resolve connection; a failed connection is retried on the next call,
// and after cleanup nothing may (re)initialize the Resolve interface.
const resolveConnection = createResolveConnection(WorkflowIntegration, PLUGIN_ID);
const cleanupResolveInterface = () => resolveConnection.cleanup();

// Stops background analysis: the running ffmpeg is killed (with its tree) and the
// queue dropped, so no ffmpeg outlives the plugin. Safe to call more than once.
function disposeAnalyzer() {
  if (!analyzer) return;
  try {
    analyzer.dispose();
  } catch (err) {
    console.error('Editing Suite: stopping the analysis failed', err);
  }
}

const bridge = createBridge(resolveConnection.getResolve);

// `tools` is mutated in place so the service always sees the latest paths.
const tools = { ytdlp: null, ffmpeg: null, node: null };
const localBinDir = path.join(
  process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'),
  'EditingSuite',
  'bin',
);

async function refreshTools() {
  Object.assign(tools, await locateTools({ localBinDir }));
}

let queue = null;
let analyzer = null;
let closing = false;
let guardOpen = false;

function confirmClose(event) {
  if (closing) return;
  const n = queue ? queue.activeCount() : 0;
  if (n === 0) {
    app.quit();
    return;
  }
  event.preventDefault();
  if (guardOpen) return;
  guardOpen = true;
  dialog
    .showMessageBox(mainWindow, {
      type: 'warning',
      message: `${n} download${n === 1 ? '' : 's'} in progress — cancel and close?`,
      buttons: ['Cancel downloads and close', 'Keep open'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    .then(async ({ response }) => {
      guardOpen = false;
      if (response !== 0) return;
      closing = true;
      let timer;
      try {
        disposeAnalyzer();
        queue.cancelAll();
        await Promise.race([queue.whenIdle(), new Promise((r) => { timer = setTimeout(r, CLOSE_WAIT_MS); })]);
      } catch (err) {
        console.error('Editing Suite: cancelling downloads on close failed', err);
      } finally {
        clearTimeout(timer);
        cleanupResolveInterface(); // also blocks any late job from re-initializing Resolve
        app.quit();
      }
    })
    .catch((err) => {
      guardOpen = false;
      console.error('Editing Suite: close confirmation failed', err);
    });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    backgroundColor: '#0f1012',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.removeMenu();
  // The UI is one local page: never navigate away (a dropped link would) or open windows.
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.on('close', confirmClose);
  mainWindow.loadFile(UI_FILE);
  if (process.env.EDITING_SUITE_DEV === '1') mainWindow.webContents.openDevTools({ mode: 'detach' });
}

// Deny every permission (camera, notifications, ...). The one exception is
// clipboard writes from our own page: the setup card's Copy button uses
// navigator.clipboard.writeText, which Electron gates on this permission.
function allowedPermission(permission, requestingUrl) {
  return permission === 'clipboard-sanitized-write' && isAllowedUrl(requestingUrl, UI_URL);
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(allowedPermission(permission, (details && details.requestingUrl) || (wc && wc.getURL())));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) =>
    allowedPermission(permission, (details && details.requestingUrl) || requestingOrigin));

  // Only ids handed to the renderer resolve (registered by the library IPC); the window
  // uses the default session, which is where `protocol` registers.
  const mediaRegistry = createMediaRegistry();
  protocol.handle(MEDIA_SCHEME, createProtocolHandler(mediaRegistry, { fs }));

  const dataDir = path.join(app.getPath('appData'), 'EditingSuite');
  const settings = createSettings(dataDir, DEFAULTS(app.getPath('documents')));
  // An unreadable library.json must not block the window: the app runs on an empty
  // in-memory library and library:status tells the UI why.
  const { library, status: libraryStatus } = openLibrary(dataDir);
  // One-time: v1 history -> library, then settings.history is cleared. Failures are logged.
  migrateSettingsHistory(library, libraryStatus, settings);
  // One-time: the entries made before Open Shelf get the B-roll tag. Skipped for an
  // unavailable library, and a failure is tried again next start.
  if (libraryStatus.ok && !settings.get().tagsMigrated) {
    try {
      library.migrateBrollTag();
      settings.update({ tagsMigrated: true });
    } catch (err) {
      console.error('Editing Suite: adding the B-roll tag to the library failed', err);
    }
  }
  try {
    await refreshTools();
  } catch (err) {
    console.error('Editing Suite: locating tools failed', err);
  }

  // Filmstrip, scene cuts and preview proxies, with the located ffmpeg (read at use time).
  analyzer = createAnalyzer({ getFfmpeg: async () => tools.ffmpeg, settings });

  const service = createGrabberService({
    settings,
    library,
    analyzer,
    ytdlp,
    fs: {
      existsSync: fs.existsSync,
      mkdirSync: fs.mkdirSync,
      copyFile: fs.promises.copyFile,
      link: fs.promises.link,
      unlink: fs.promises.unlink,
    },
    tools,
    encoder: async () => detectEncoder(tools.ffmpeg), // memoized per ffmpeg path inside tools.js
    probe: (url, opts) => ytdlp.probe(url, tools, opts), // fresh info for the one re-pick after FORMAT_UNAVAILABLE
  });
  queue = createQueue((job, opts) => service.runJob(job, opts));

  const keywordSync = createKeywordSync({ bridge, library, getProjectName: bridge.getProjectName });

  registerClipGrabberIpc(ipcMain, {
    bridge,
    keywordSync,
    settings,
    library,
    libraryStatus,
    analyzer,
    mediaRegistry,
    queue,
    ytdlp,
    installYtDlp,
    updateYtDlp,
    getTools: () => tools,
    refreshTools,
    localBinDir,
    dialog,
    shell,
    clipboard,
    getWindow: () => mainWindow,
    allowedSenderUrl: UI_URL,
  });
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  disposeAnalyzer();
  cleanupResolveInterface();
});
