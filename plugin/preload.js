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
  // The open Resolve project's audio files, named by the ids main hands out.
  projectMusic: {
    list: invoke('projectMusic:list'),
    detect: invoke('projectMusic:detect'),
    stop: invoke('projectMusic:stop'),
    onChanged: subscribe('projectMusic:changed'),
  },
  settings: {
    get: invoke('settings:get'),
    update: invoke('settings:update'),
    pickFolder: invoke('settings:pickFolder'),
    setProjectFolder: invoke('settings:setProjectFolder'),
    renameTag: invoke('settings:renameTag'),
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
  // Open Shelf. Results, renditions and captures are named by the ids main hands out.
  shelf: {
    sources: invoke('openshelf:sources'),
    search: invoke('openshelf:search'),
    detail: invoke('openshelf:detail'),
    waveform: invoke('openshelf:waveform'),
    download: invoke('openshelf:download'),
    cancel: invoke('openshelf:cancel'),
    list: invoke('openshelf:list'),
    browse: invoke('openshelf:browse'),
    browseSites: invoke('openshelf:browseSites'),
    ingest: invoke('openshelf:ingest'),
    discard: invoke('openshelf:discard'),
    pasteLink: invoke('openshelf:pasteLink'),
    place: invoke('openshelf:place'),
    credits: invoke('openshelf:credits'),
    revealCredits: invoke('openshelf:revealCredits'),
    openLink: invoke('openshelf:openLink'),
    onJobs: subscribe('openshelf:jobs'),
    onCaptured: subscribe('openshelf:captured'),
    onToast: subscribe('openshelf:toast'),
  },
  // API keys go in and never come back: replies say only hasKey.
  secrets: {
    set: invoke('secrets:set'),
    clear: invoke('secrets:clear'),
    test: invoke('secrets:test'),
  },
  freesound: {
    login: invoke('freesound:login'),
    logout: invoke('freesound:logout'),
  },
  // In-app updates. onProgress gets { phase: 'download'|'verify'|'install', received?, total? }.
  updates: {
    info: invoke('updates:info'),
    check: invoke('updates:check'),
    install: invoke('updates:install'),
    cancel: invoke('updates:cancel'),
    openPage: invoke('updates:openPage'),
    onProgress: subscribe('updates:progress'),
  },
});
