'use strict';

// Sandboxed preload: only `electron/renderer` is available here.
const { contextBridge, ipcRenderer } = require('electron/renderer');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('suite', {
  resolve: {
    context: invoke('resolve:context'),
  },
  grabber: {
    probe: invoke('grabber:probe'),
    enqueue: invoke('grabber:enqueue'),
    cancel: invoke('grabber:cancel'),
    list: invoke('grabber:list'),
    placeAgain: invoke('grabber:placeAgain'),
    destination: invoke('grabber:destination'),
    // Subscribes to job list updates; returns an unsubscribe function.
    onJobs: (callback) => {
      const listener = (_event, jobs) => callback(jobs);
      ipcRenderer.on('grabber:jobs', listener);
      return () => ipcRenderer.removeListener('grabber:jobs', listener);
    },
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
