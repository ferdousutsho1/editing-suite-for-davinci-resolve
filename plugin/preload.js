'use strict';

// Sandboxed preload: only `electron/renderer` is available here.
const { contextBridge, ipcRenderer } = require('electron/renderer');

contextBridge.exposeInMainWorld('suite', {
  resolve: {
    context: () => ipcRenderer.invoke('resolve:context'),
  },
});
