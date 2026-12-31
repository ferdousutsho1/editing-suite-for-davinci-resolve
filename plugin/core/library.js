'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CATEGORIES } = require('./categories');
const { classify } = require('../apps/open-shelf/licence');

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const MAX_SUITE_TAG_HISTORY = 100;

// Persisted fields of a LibraryEntry. `missing` is computed on read, never stored.
const FIELDS = [
  'videoId', 'url', 'title', 'channel', 'thumbnail', 'duration', 'height', 'fps', 'frames', 'codec',
  'path', 'project', 'tags', 'addedAt', 'lastUsedAt',
  // Added for every suite app. Clip Grabber entries carry videoId/height; Open Shelf ones
  // carry source/sourceId/rendition. `licence` is {code, name, url, creditRequired,
  // commercialOk, derivativesOk, creditLine} or null; `location` is 'project' or 'global'.
  'app', 'kind', 'source', 'sourceId', 'rendition', 'sourceUrl', 'creator', 'licence',
  'hasAlpha', 'width', 'location', 'suiteTagHistory',
  // Music only, from the analysis: {v, key: {name, camelot, percent, confidence, alt} | null, bpm | null}.
  'music',
];

// An entry saved before the suite had other apps is a Clip Grabber B-roll download
// kept next to its project. Fills what's missing (in place) and returns the entry.
function withDefaults(e) {
  if (!e.app) {
    e.app = 'clip-grabber';
    e.kind = e.kind || 'broll';
    e.location = e.location || 'project';
  }
  if (e.kind === undefined) e.kind = null;
  if (e.location === undefined) e.location = null;
  if (!Array.isArray(e.suiteTagHistory)) e.suiteTagHistory = [];
  return e;
}

// The key an entry goes by in Resolve (marker custom data, credits): Clip Grabber's
// video and height, or the source, its id and the rendition for everything else.
function entryKey(entry) {
  if (!entry) return '';
  if (!entry.app || entry.app === 'clip-grabber') return `${entry.videoId}-${entry.height}`;
  return `${entry.source}-${entry.sourceId}-${entry.rendition}`;
}

// The licence badge of an entry, for the Library's badge filter: 'free' | 'credit' | 'nc'
// | 'unknown'. An entry with no licence at all (every Clip Grabber one) is 'unknown'.
function badgeOf(entry) {
  return entry.licence == null ? 'unknown' : classify(entry.licence).badge;
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

// Same rule as the IPC layer's samePath: resolved, case-insensitive (so D:/a.mp4 == D:\a.mp4).
const pathKey = (p) => path.resolve(String(p)).toLowerCase();

// Trimmed, case-insensitively de-duplicated, empties dropped. Throws on bad input.
// `max` is the most tags allowed (a library entry's 20; the shared tag list takes more).
function normalizeTags(tags, max = MAX_TAGS) {
  if (!Array.isArray(tags)) throw new Error('Invalid tags');
  const out = [];
  const seen = new Set();
  for (const t of tags) {
    if (typeof t !== 'string') throw new Error('Invalid tags');
    const trimmed = t.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_TAG_LENGTH) throw new Error('Invalid tags');
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  if (out.length > max) throw new Error('Invalid tags');
  return out;
}

// The cross-project B-roll library: every download ever made, uncapped, in one
// library.json under `dir`. Writes are atomic (tmp + rename); a corrupt file
// is kept as library.json.bak and an empty library is used.
// `memory: true` gives an empty library that never touches the disk (used when
// library.json can't be read, so the real file is never overwritten).
function createLibrary(dir, {
  exists = fs.existsSync,
  now = () => new Date().toISOString(),
  newId = crypto.randomUUID,
  readFileSync = fs.readFileSync,
  memory = false,
} = {}) {
  const file = path.join(dir, 'library.json');
  const tmp = file + '.tmp';
  const bak = file + '.bak';

  function load() {
    if (memory) return [];
    let raw;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (e) {
      // Only a missing file means an empty library; anything else (EACCES, EBUSY...)
      // must not be treated as empty, or the next save would wipe the real file.
      if (e && e.code === 'ENOENT') return [];
      throw new Error(`Library could not be read: ${e && e.code}`);
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.entries)) throw new Error('library is malformed');
      const kept = parsed.entries.filter((e) => e && typeof e === 'object' && e.id && typeof e.path === 'string' && e.path);
      if (kept.length !== parsed.entries.length) {
        try { fs.copyFileSync(file, bak); } catch (_) { /* best effort */ }
      }
      return kept.map(withDefaults);
    } catch (e) {
      try { fs.copyFileSync(file, bak); } catch (_) { /* best effort */ }
      return [];
    }
  }

  function save() {
    if (memory) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2));
    fs.renameSync(tmp, file);
  }

  // Adds `cleaned` tags to e.suiteTagHistory; true when the history changed.
  function noteInto(e, cleaned) {
    const history = Array.isArray(e.suiteTagHistory) ? e.suiteTagHistory : [];
    const have = new Set(history.map((x) => x.toLowerCase()));
    const next = history.slice();
    for (const t of cleaned) {
      if (have.has(t.toLowerCase())) continue;
      have.add(t.toLowerCase());
      next.push(t);
    }
    if (next.length === history.length && next.length <= MAX_SUITE_TAG_HISTORY) return false;
    e.suiteTagHistory = next.slice(-MAX_SUITE_TAG_HISTORY);
    return true;
  }

  // Newest first; entries is kept in that order, and ties keep insertion order.
  let entries = load();

  function sortEntries() {
    entries = entries
      .map((e, i) => [e, i])
      .sort((a, b) => {
        if (a[0].addedAt === b[0].addedAt) return a[1] - b[1];
        return a[0].addedAt < b[0].addedAt ? 1 : -1;
      })
      .map((p) => p[0]);
  }

  function view(e) {
    const out = clone(e);
    out.missing = !exists(e.path);
    return out;
  }

  function build(fields, id, addedAt) {
    const e = { id };
    for (const k of FIELDS) {
      const v = fields[k];
      e[k] = v === undefined ? null : v;
    }
    e.tags = Array.isArray(fields.tags) ? normalizeTags(fields.tags) : [];
    withDefaults(e);
    e.addedAt = fields.addedAt || addedAt;
    e.lastUsedAt = fields.lastUsedAt || null;
    return e;
  }

  return {
    // Filters, sorts, applies `limit`, and only then checks the disk (once per returned entry).
    list({ query, project, height, tag, kind, badge, limit } = {}) {
      const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
      const t = typeof tag === 'string' ? tag.trim().toLowerCase() : '';
      const found = entries
        .filter((e) => {
          if (q && !`${e.title || ''}\n${e.channel || ''}`.toLowerCase().includes(q)) return false;
          if (project !== undefined && e.project !== project) return false;
          if (height !== undefined && e.height !== height) return false;
          if (t && !(e.tags || []).some((x) => x.toLowerCase() === t)) return false;
          if (typeof kind === 'string' && kind && e.kind !== kind) return false;
          if (typeof badge === 'string' && badge && badgeOf(e) !== badge) return false;
          return true;
        });
      const n = Number.isInteger(limit) && limit >= 0 ? limit : found.length;
      return found.slice(0, n).map(view);
    },

    // Raw accessors for internal callers: clones, no disk check, no `missing`.
    entries() {
      return clone(entries);
    },

    findByPath(p) {
      if (typeof p !== 'string' || !p) return null;
      const key = pathKey(p);
      const e = entries.find((x) => pathKey(x.path) === key);
      return e ? clone(e) : null;
    },

    has(p) {
      return this.findByPath(p) !== null;
    },

    get(id) {
      const e = entries.find((x) => x.id === id);
      return e ? view(e) : null;
    },

    // A second add of the same file (path, case-insensitive) updates that entry, but
    // keeps what the user curated: its tags (unless replaceTags) and a known project
    // (a null project never overwrites one). `tags` is otherwise for new entries.
    add(fields, { replaceTags = false } = {}) {
      const f = fields || {};
      if (typeof f.path !== 'string' || !f.path) throw new Error('Invalid library entry');
      const at = now();
      const key = pathKey(f.path);
      const i = entries.findIndex((x) => pathKey(x.path) === key);
      if (i === -1) {
        const e = build(f, newId(), at);
        entries.unshift(e);
        sortEntries();
        save();
        return view(e);
      }
      const old = entries[i];
      const merged = Object.assign({}, old);
      for (const k of FIELDS) {
        if (k === 'tags' || k === 'lastUsedAt' || k === 'addedAt') continue;
        if (k === 'project' && f.project == null) continue;
        if (f[k] !== undefined) merged[k] = f[k];
      }
      if (replaceTags && Array.isArray(f.tags)) merged.tags = normalizeTags(f.tags);
      if (f.addedAt) merged.addedAt = f.addedAt;
      if (f.lastUsedAt) merged.lastUsedAt = f.lastUsedAt;
      entries[i] = merged;
      sortEntries();
      save();
      return view(merged);
    },

    touch(id) {
      const e = entries.find((x) => x.id === id);
      if (!e) return null;
      e.lastUsedAt = now();
      save();
      return view(e);
    },

    setTags(id, tags) {
      const cleaned = normalizeTags(tags);
      const e = entries.find((x) => x.id === id);
      if (!e) return null;
      e.tags = cleaned;
      save();
      return view(e);
    },

    // The key and tempo the analysis heard. Writes only when they changed; true if so.
    setMusic(id, music) {
      const e = entries.find((x) => x.id === id);
      if (!e || !music || JSON.stringify(e.music) === JSON.stringify(music)) return false;
      e.music = clone(music);
      save();
      return true;
    },

    remove(id) {
      const before = entries.length;
      entries = entries.filter((x) => x.id !== id);
      if (entries.length === before) return false;
      save();
      return true;
    },

    findByVideo(videoId, height) {
      return entries.filter((e) => e.videoId === videoId && e.height === height).map(view);
    },

    findBySource(source, sourceId, rendition) {
      const r = rendition === undefined ? null : rendition;
      return entries
        .filter((e) => e.source === source && e.sourceId === sourceId && (e.rendition === undefined ? null : e.rendition) === r)
        .map(view);
    },

    // Adds the B-roll tag to every B-roll entry that lacks it, unless the entry already
    // has the most tags allowed. The caller runs this once (guarded by the `tagsMigrated`
    // setting). Writes only when something changed; returns how many entries changed.
    migrateBrollTag() {
      const tag = CATEGORIES.broll.label;
      let changed = 0;
      for (const e of entries) {
        if (e.kind !== 'broll') continue;
        const tags = e.tags || [];
        if (tags.some((x) => x.toLowerCase() === tag.toLowerCase())) continue;
        if (tags.length >= MAX_TAGS) continue;
        e.tags = [...tags, tag];
        changed++;
      }
      if (changed) save();
      return changed;
    },

    // Remembers the tags the user gave this entry from the suite's shared tag list:
    // de-duplicated, the newest 100 kept. Writes only when the history changed.
    noteSuiteTags(id, tags) {
      const cleaned = normalizeTags(tags, MAX_SUITE_TAG_HISTORY);
      const e = entries.find((x) => x.id === id);
      if (!e) return null;
      if (noteInto(e, cleaned)) save();
      return view(e);
    },

    // noteSuiteTags for many entries ([{id, tags}]) with at most one write, for a
    // whole-project Keywords sync. Unknown ids are skipped. Returns how many changed.
    noteSuiteTagsMany(notes) {
      const cleaned = (Array.isArray(notes) ? notes : []).map((n) => [n && n.id, normalizeTags(n && n.tags, MAX_SUITE_TAG_HISTORY)]);
      let changed = 0;
      for (const [id, tags] of cleaned) {
        const e = entries.find((x) => x.id === id);
        if (e && noteInto(e, tags)) changed++;
      }
      if (changed) save();
      return changed;
    },

    // One-time import of v1 settings.history. Runs only while library.json does
    // not exist; even an empty history writes the file, so it never runs twice.
    migrateHistory(history) {
      if (memory || fs.existsSync(file)) return;
      const migrated = [];
      for (const h of Array.isArray(history) ? history : []) {
        if (!h || typeof h !== 'object' || !h.path) continue;
        if (typeof h.path !== 'string' || migrated.some((e) => pathKey(e.path) === pathKey(h.path))) continue;
        migrated.push(build({
          videoId: h.videoId, url: h.url, title: h.title, channel: h.channel, thumbnail: h.thumbnail,
          height: h.height, path: h.path, project: h.project, tags: [], addedAt: h.at,
        }, newId(), now()));
      }
      entries = migrated;
      sortEntries();
      save();
    },
  };
}

// Opens the library at startup. An unreadable library.json must not block the
// window: the app then runs on an empty in-memory library, and `status` says why
// (the UI shows "Library unavailable: <error>").
function openLibrary(dir, opts = {}) {
  try {
    return { library: createLibrary(dir, opts), status: { ok: true, error: null } };
  } catch (err) {
    console.error('Editing Suite: the library could not be opened', err);
    return {
      library: createLibrary(dir, { ...opts, memory: true }),
      status: { ok: false, error: (err && err.message) || String(err) },
    };
  }
}

// One-time v1 history -> library, then settings.history is emptied. Skipped for
// an unavailable library, and a failed migration keeps the history for next time.
function migrateSettingsHistory(library, status, settings) {
  if (!status || !status.ok) return;
  try {
    const history = settings.get().history;
    library.migrateHistory(history);
    if (Array.isArray(history) && history.length) settings.update({ history: [] });
  } catch (err) {
    console.error('Editing Suite: migrating the v1 history failed', err);
  }
}

module.exports = { createLibrary, openLibrary, migrateSettingsHistory, normalizeTags, entryKey };
