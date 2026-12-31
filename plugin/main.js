'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, clipboard, session, protocol, net, safeStorage, Menu,
} = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const https = require('https');
const { spawn } = require('child_process');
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
const { isCurrent } = require('./core/music-key');
const { createProjectMusic } = require('./apps/project-music/service');
const { registerProjectMusicIpc } = require('./apps/project-music/ipc');
const { registerClipGrabberIpc } = require('./apps/clip-grabber/ipc');
const { isAllowedUrl } = require('./core/ipc-guard');
const { createKeywordSync } = require('./core/keyword-sync');
const { createSecrets } = require('./core/secrets');
const sources = require('./apps/open-shelf/sources');
const { createHttp } = require('./apps/open-shelf/http');
const { createAggregator } = require('./apps/open-shelf/aggregator');
const { createFreesoundAuth } = require('./apps/open-shelf/freesound-auth');
const { createCaptures, CAPTURES_DIR } = require('./apps/open-shelf/capture');
const { createShelfService } = require('./apps/open-shelf/service');
const { registerOpenShelfIpc, createShelfJobRunner } = require('./apps/open-shelf/ipc');
const { currentVersion, isDevInstall, pluginDir } = require('./core/release-info');
const { createUpdates } = require('./core/updates');
const {
  UPDATES_DIR, downloadInstaller, fetchText, launchInstaller, cleanupOld,
} = require('./core/update-install');
const { registerUpdatesIpc } = require('./core/updates-ipc');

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
  if (projectMusic) projectMusic.dispose();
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

let queue = null; // Clip Grabber downloads
let shelfQueue = null; // Open Shelf downloads
let captures = null;
let analyzer = null;
let projectMusic = null;
let closing = false;
let guardOpen = false;

function confirmClose(event) {
  if (closing) return;
  const queues = [queue, shelfQueue].filter(Boolean);
  const n = queues.reduce((sum, q) => sum + q.activeCount(), 0);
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
        for (const q of queues) q.cancelAll();
        const idle = Promise.all(queues.map((q) => q.whenIdle()));
        await Promise.race([idle, new Promise((r) => { timer = setTimeout(r, CLOSE_WAIT_MS); })]);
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

// ---- Open Shelf's other windows

const denyAll = (sess) => {
  sess.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  sess.setPermissionCheckHandler(() => false);
};

// The Freesound login: a sandboxed window with no preload, on its own in-memory session.
// freesound-auth.js watches the URLs it visits for the authorisation code.
function openFreesoundLogin(url) {
  const partition = 'openshelf-freesound-login';
  denyAll(session.fromPartition(partition));
  const win = new BrowserWindow({
    width: 560, height: 760, title: 'Log in to Freesound', autoHideMenuBar: true,
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const onNavigate = [];
  const onClosed = [];
  // Electron passes the URL on the event (newer) and as the 2nd argument (older).
  const report = (event, u) => {
    const target = typeof u === 'string' ? u : (event && event.url) || '';
    for (const cb of onNavigate) cb(target);
  };
  for (const name of ['will-navigate', 'will-redirect', 'did-navigate']) win.webContents.on(name, report);
  win.on('closed', () => { for (const cb of onClosed) cb(); });
  win.loadURL(url).catch(() => { /* the window shows its own error page */ });
  return {
    onNavigate: (cb) => onNavigate.push(cb),
    onClosed: (cb) => onClosed.push(cb),
    close: () => { if (!win.isDestroyed()) win.close(); },
  };
}

// The Lottie renderer's hidden offscreen window (its options come from lottie-render.js).
const createOffscreenWindow = (options) => new BrowserWindow(options);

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
  // The one-time migrations below write settings.json; an unreadable one (EBUSY...) runs
  // on in-memory defaults this session, so they wait for a start that can read it.
  const settingsReadable = settings.status.ok;
  // One-time: v1 history -> library, then settings.history is cleared. Failures are logged.
  if (settingsReadable) migrateSettingsHistory(library, libraryStatus, settings);
  // One-time: the entries made before Open Shelf get the B-roll tag. Skipped for an
  // unavailable library, and a failure is tried again next start.
  if (settingsReadable && libraryStatus.ok && !settings.get().tagsMigrated) {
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

  // ---- Open Shelf
  // Keys: encrypted with safeStorage in secrets.json, never in settings.json.
  const secrets = createSecrets({ safeStorage, file: path.join(dataDir, 'secrets.json') });
  // Electron's net.fetch: ccMixter answers with a ~186 KB X-JSON header that Node's fetch refuses.
  const http = createHttp({ fetch: (url, init) => net.fetch(url, init) });
  const aggregator = createAggregator({ sources, http, secrets, settings });
  const freesoundAuth = createFreesoundAuth({ secrets, http, openWindow: openFreesoundLogin });
  // One set of held captures and one folder (%TEMP%\EditingSuite\captures) for the browser
  // panel, paste-a-link and the service, which deletes a capture's file only from there.
  captures = createCaptures();
  const capturesDir = CAPTURES_DIR;
  const shelfService = createShelfService({
    settings,
    library,
    analyzer,
    aggregator,
    freesoundAuth,
    tools,
    encoder: async () => detectEncoder(tools.ffmpeg),
    createWindow: createOffscreenWindow,
    capturesDir,
  });
  // A capture whose job failed is held again and offered to the capture dialog again.
  shelfQueue = createQueue(createShelfJobRunner({
    service: shelfService, captures, capturesDir,
    onRecaptured: (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('openshelf:captured', payload);
    },
  }));

  registerOpenShelfIpc(ipcMain, {
    bridge,
    settings,
    library,
    sources,
    aggregator,
    secrets,
    freesoundAuth,
    queue: shelfQueue,
    captures,
    capturesDir,
    http,
    shell,
    getWindow: () => mainWindow,
    browseWindow: {
      createWindow: (options) => new BrowserWindow(options),
      getSession: (partition) => session.fromPartition(partition),
      openExternal: (url) => { shell.openExternal(url).catch(() => {}); },
      showContextMenu: (win, items) => Menu.buildFromTemplate(items).popup({ window: win }),
    },
    allowedSenderUrl: UI_URL,
  });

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

  // ---- Project Music: the key and tempo of the audio already in the Resolve project.
  projectMusic = createProjectMusic({
    bridge,
    getFfmpeg: async () => tools.ffmpeg,
    cacheFile: path.join(dataDir, 'project-music.json'),
    tempDir: path.join(app.getPath('temp'), 'EditingSuite', 'music'),
  });
  registerProjectMusicIpc(ipcMain, { service: projectMusic, getWindow: () => mainWindow, allowedSenderUrl: UI_URL });

  // Music with no key and tempo yet, or from an older detector: analyzed now, one at a
  // time in the background (after the IPC above, which stores the result).
  if (libraryStatus.ok) {
    for (const e of library.entries()) {
      if (e.kind === 'music' && !isCurrent(e.music) && fs.existsSync(e.path)) analyzer.enqueue(e);
    }
  }

  // ---- Updates: GitHub's latest release, then download, verify and run the installer.
  const version = currentVersion();
  const isDev = isDevInstall(pluginDir());
  try {
    cleanupOld(UPDATES_DIR, version, fs);
  } catch (err) {
    console.error('Editing Suite: removing old update downloads failed', err);
  }
  const updates = createUpdates({
    fetchJson: (url) => http.getJson(url, { cache: false, noStore: true }), // every check asks afresh, past the HTTP cache too
    settings,
    currentVersion: version,
    isDev,
  });
  registerUpdatesIpc(ipcMain, {
    updates,
    install: {
      downloadInstaller: ({ asset, sha256Url, onProgress, signal }) => downloadInstaller({
        asset,
        sha256Url,
        dir: UPDATES_DIR,
        get: https.get,
        fetchText: (url, opts) => fetchText(url, { ...opts, get: https.get }),
        fs,
        onProgress,
        signal,
      }),
      launchInstaller: (file) => launchInstaller(file, { spawn }),
    },
    getWindow: () => mainWindow,
    allowedSenderUrl: UI_URL,
    currentVersion: version,
    isDev,
    openExternal: (url) => { shell.openExternal(url).catch(() => {}); },
  });
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  if (captures) captures.close();
  disposeAnalyzer();
  cleanupResolveInterface();
});
