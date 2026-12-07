'use strict';

const fs = require('fs');
const path = require('path');
const { CATEGORY_IDS, DEFAULT_CATEGORY_TAGS, DEFAULT_CATEGORY_COLORS } = require('./categories');

const LEGACY_BIN_NAME = 'YouTube B-Roll';

function DEFAULTS(documentsDir) {
  return {
    quality: 1080,
    globalRoot: path.join(documentsDir, 'Editing Suite', 'Downloads'),
    projectFolders: {},
    watchClipboard: true,
    // v1 download history: only read once, to seed the library (see library.migrateHistory).
    history: [],
    importAudio: false,
    scaling: 'fill',
    clipColor: { enabled: true, color: 'Orange' },
    creditMarker: { enabled: true, color: 'Blue' },
    sceneDetection: { enabled: true, sensitivity: 'medium' },
    // Open Shelf and the shared foundation.
    saveTo: 'project',
    sharedRoot: path.join(documentsDir, 'Editing Suite', 'Shared'),
    imageDurationSec: 5,
    audioFades: { music: { in: 0, out: 1 }, sfx: { in: 0, out: 0 } },
    hideNonCommercial: false,
    // How loud previews play in the suite's window, 0..1. Never touches Resolve.
    previewVolume: 1,
    tags: CATEGORY_IDS.map((id) => DEFAULT_CATEGORY_TAGS[id]),
    categoryTags: Object.fromEntries(CATEGORY_IDS.map((id) => [id, [DEFAULT_CATEGORY_TAGS[id]]])),
    categoryColors: { ...DEFAULT_CATEGORY_COLORS },
    sources: {},
    // The pre-Open Shelf bin (settings.binName) and the projects it was dealt with in.
    legacyBin: { name: LEGACY_BIN_NAME, declined: [], done: [] },
    // Set once the B-roll tag has been added to the entries made before Open Shelf.
    tagsMigrated: false,
    // Updates. updateLastCheckedAt is main-process only (not renderer-writable).
    updateCheckOnStartup: true,
    updateSkippedVersion: '',
    updateLastCheckedAt: 0,
  };
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Case-insensitively de-duplicated, first spelling kept, non-strings and blanks dropped.
function dedupeTags(tags) {
  const seen = new Set();
  const out = [];
  for (const t of tags) {
    const trimmed = typeof t === 'string' ? t.trim() : '';
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    out.push(trimmed);
  }
  return out;
}

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// A settings.json that exists but can't be read (EBUSY, EACCES...) must not be
// replaced by defaults: the app then runs on in-memory defaults for the session,
// saves are skipped, and `status` says why (like openLibrary's).
function createSettings(dir, defaults, { readFileSync = fs.readFileSync } = {}) {
  const status = { ok: true, error: null };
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

    // The keys that hold one value per category or per fade are filled in key by key,
    // so an older or partial file still has every one.
    const base = clone(defaults);
    s.categoryTags = isPlainObject(s.categoryTags) ? clone(s.categoryTags) : {};
    s.categoryColors = isPlainObject(s.categoryColors) ? clone(s.categoryColors) : {};
    s.audioFades = isPlainObject(s.audioFades) ? clone(s.audioFades) : {};
    for (const id of CATEGORY_IDS) {
      if (!Array.isArray(s.categoryTags[id])) s.categoryTags[id] = base.categoryTags[id];
    }
    for (const id of Object.keys(base.categoryColors)) {
      if (typeof s.categoryColors[id] !== 'string') s.categoryColors[id] = base.categoryColors[id];
    }
    for (const kind of Object.keys(base.audioFades)) {
      const f = isPlainObject(s.audioFades[kind]) ? s.audioFades[kind] : {};
      s.audioFades[kind] = {
        in: isNumber(f.in) ? f.in : base.audioFades[kind].in,
        out: isNumber(f.out) ? f.out : base.audioFades[kind].out,
      };
    }
    if (!Array.isArray(s.tags)) s.tags = base.tags;
    if (!isPlainObject(s.sources)) s.sources = {};

    // binName and defaultTags are retired. They migrate once: a file without legacyBin
    // is one that hasn't been migrated yet, and the migration then adds it.
    if (!isPlainObject(obj.legacyBin)) {
      const name = typeof obj.binName === 'string' && obj.binName.trim() ? obj.binName : base.legacyBin.name;
      s.legacyBin = { name, declined: [], done: [] };
      if (Array.isArray(obj.defaultTags)) s.categoryTags.broll = dedupeTags([...base.categoryTags.broll, ...obj.defaultTags]);
    } else {
      const l = obj.legacyBin;
      s.legacyBin = {
        name: typeof l.name === 'string' && l.name.trim() ? l.name : base.legacyBin.name,
        declined: Array.isArray(l.declined) ? l.declined : [],
        done: Array.isArray(l.done) ? l.done : [],
      };
    }
    delete s.binName;
    delete s.defaultTags;
    return s;
  }

  function load() {
    let raw;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (e) {
      // Only a missing file means defaults.
      if (!(e && e.code === 'ENOENT')) {
        status.ok = false;
        status.error = `Settings could not be read: ${(e && e.code) || (e && e.message) || e}`;
        console.error('Editing Suite: settings.json could not be read; changes this session are not saved', e);
      }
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
    if (!status.ok) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
  }

  let state = load();

  return {
    status,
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
