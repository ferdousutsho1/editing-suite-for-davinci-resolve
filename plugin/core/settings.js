'use strict';

const fs = require('fs');
const path = require('path');

const HISTORY_LIMIT = 200;

function DEFAULTS(documentsDir) {
  return {
    quality: 1080,
    globalRoot: path.join(documentsDir, 'Editing Suite', 'Downloads'),
    projectFolders: {},
    bringAudio: false,
    binName: 'YouTube B-Roll',
    watchClipboard: true,
    history: [],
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
    if (!isPlainObject(s.projectFolders)) s.projectFolders = {};
    if (!Array.isArray(s.history)) s.history = [];
    s.history = s.history.slice(0, HISTORY_LIMIT);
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
    addHistory(entry) {
      // A re-import of the same file moves to the top instead of duplicating.
      const same = (h) => h && h.videoId === entry.videoId && h.height === entry.height
        && String(h.path).toLowerCase() === String(entry.path).toLowerCase();
      const rest = state.history.filter((h) => !same(h));
      state = normalize(Object.assign({}, state, { history: [clone(entry)].concat(rest) }));
      save();
      return clone(state);
    },
  };
}

module.exports = { createSettings, DEFAULTS };
