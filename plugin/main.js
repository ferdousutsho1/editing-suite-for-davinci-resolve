'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const WorkflowIntegration = require('./WorkflowIntegration.node');
const { createBridge } = require('./core/resolve-bridge');

const PLUGIN_ID = 'com.editingsuite.resolve';

// Cached objects (mirrors Blackmagic's SamplePromisePlugin).
let initObj = null;
let resolvePromiseObj = null;
let mainWindow = null;

async function initialize() {
  if (!initObj) {
    // Await so parallel callers don't initialize twice.
    initObj = await WorkflowIntegration.InitializePromise(PLUGIN_ID);
    if (!initObj) console.error('Editing Suite: failed to initialize Workflow Integration');
  }
  return initObj;
}

async function getResolvePromise() {
  if (resolvePromiseObj) return resolvePromiseObj;
  if (!initObj && !(await initialize())) return null;
  resolvePromiseObj = WorkflowIntegration.GetResolvePromise();
  return resolvePromiseObj;
}

function cleanupResolveInterface() {
  try {
    WorkflowIntegration.CleanUp(); // blocking
  } catch (err) {
    console.error('Editing Suite: CleanUp failed', err);
  }
  initObj = null;
  resolvePromiseObj = null;
}

const bridge = createBridge(getResolvePromise);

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
  mainWindow.on('close', () => app.quit());
  mainWindow.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

app.whenReady().then(() => {
  ipcMain.handle('resolve:context', () => bridge.getContext());
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', cleanupResolveInterface);
