'use strict';

// Sandboxed preload: only `electron/renderer` is available here.
const { contextBridge, ipcRenderer } = require('electron/renderer');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

// Subscribes `callback` to a main-process event; returns an unsubscribe function.
const subscribe = (channel) => (callback) => {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('suite', {
  resolve: {
    context: invoke('resolve:context'),
  },
  grabber: {
    probe: invoke('grabber:probe'),
    search: invoke('grabber:search'),
    download: invoke('grabber:download'),
    cancel: invoke('grabber:cancel'),
    list: invoke('grabber:list'),
    place: invoke('grabber:place'),
    destination: invoke('grabber:destination'),
    onJobs: subscribe('grabber:jobs'),
  },
  bins: {
    legacyState: invoke('bins:legacyState'),
    moveLegacy: invoke('bins:moveLegacy'),
    declineLegacy: invoke('bins:declineLegacy'),
  },
  library: {
    list: invoke('library:list'),
    get: invoke('library:get'),
    setTags: invoke('library:setTags'),
    delete: invoke('library:delete'),
    status: invoke('library:status'),
  },
  analysis: {
    get: invoke('analysis:get'),
    proxy: invoke('analysis:proxy'),
    onReady: subscribe('analysis:ready'),
  },
  settings: {
    get: invoke('settings:get'),
    update: invoke('settings:update'),
    pickFolder: invoke('settings:pickFolder'),
    setProjectFolder: invoke('settings:setProjectFolder'),
  },
  tools: {
    status: invoke('tools:status'),
    installYtDlp: invoke('tools:installYtDlp'),
    updateYtDlp: invoke('tools:updateYtDlp'),
  },
  shell: {
    reveal: invoke('shell:reveal'),
    revealFolder: invoke('shell:revealFolder'),
  },
  clipboard: {
    read: invoke('clipboard:read'),
  },
});
