'use strict';

const fs = require('fs');
const path = require('path');

function DEFAULTS(documentsDir) {
  return {
    quality: 1080,
    globalRoot: path.join(documentsDir, 'Editing Suite', 'Downloads'),
    projectFolders: {},
    binName: 'YouTube B-Roll',
    watchClipboard: true,
    // v1 download history: only read once, to seed the library (see library.migrateHistory).
    history: [],
    importAudio: false,
    scaling: 'fill',
    clipColor: { enabled: true, color: 'Orange' },
    creditMarker: { enabled: true, color: 'Blue' },
    sceneDetection: { enabled: true, sensitivity: 'medium' },
    defaultTags: [],
  };
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function createSettings(dir, defaults) {
  const file = path.join(dir, 'settings.json');
  const tmp = file + '.tmp';
  const bak = file + '.bak';

  function normalize(obj) {
    const s = Object.assign(clone(defaults), obj);
    // v1 stored this as bringAudio; an explicit importAudio wins.
    if (typeof obj.bringAudio === 'boolean' && !('importAudio' in obj)) s.importAudio = obj.bringAudio;
    delete s.bringAudio;
    if (!isPlainObject(s.projectFolders)) s.projectFolders = {};
    if (!Array.isArray(s.history)) s.history = [];
    if (!Array.isArray(s.defaultTags)) s.defaultTags = [];
    return s;
  }

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      return normalize({});
    }
    try {
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed)) throw new Error('settings is not an object');
      return normalize(parsed);
    } catch (e) {
      try { fs.copyFileSync(file, bak); } catch (_) { /* best effort */ }
      return normalize({});
    }
  }

  function save() {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
  }

  let state = load();

  return {
    get() {
      return clone(state);
    },
    update(patch) {
      state = normalize(Object.assign({}, state, clone(patch || {})));
      save();
      return clone(state);
    },
    setProjectFolder(project, folder) {
      const folders = Object.assign({}, state.projectFolders);
      if (folder == null) delete folders[project];
      else folders[project] = folder;
      state = normalize(Object.assign({}, state, { projectFolders: folders }));
      save();
      return clone(state);
    },
  };
}

module.exports = { createSettings, DEFAULTS };
