'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;

// Persisted fields of a LibraryEntry. `missing` is computed on read, never stored.
const FIELDS = [
  'videoId', 'url', 'title', 'channel', 'thumbnail', 'duration', 'height', 'fps', 'codec',
  'path', 'project', 'tags', 'addedAt', 'lastUsedAt',
];

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

const samePath = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// Trimmed, case-insensitively de-duplicated, empties dropped. Throws on bad input.
function normalizeTags(tags) {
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
  if (out.length > MAX_TAGS) throw new Error('Invalid tags');
  return out;
}

// The cross-project B-roll library: every download ever made, uncapped, in one
// library.json under `dir`. Writes are atomic (tmp + rename); a corrupt file
// is kept as library.json.bak and an empty library is used.
function createLibrary(dir, {
  exists = fs.existsSync,
  now = () => new Date().toISOString(),
  newId = crypto.randomUUID,
} = {}) {
  const file = path.join(dir, 'library.json');
  const tmp = file + '.tmp';
  const bak = file + '.bak';

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.entries)) throw new Error('library is malformed');
      return parsed.entries.filter((e) => e && typeof e === 'object' && e.id && e.path);
    } catch (e) {
      try { fs.copyFileSync(file, bak); } catch (_) { /* best effort */ }
      return [];
    }
  }

  function save() {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2));
    fs.renameSync(tmp, file);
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
    e.addedAt = fields.addedAt || addedAt;
    e.lastUsedAt = fields.lastUsedAt || null;
    return e;
  }

  return {
    list({ query, project, height, tag } = {}) {
      const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
      const t = typeof tag === 'string' ? tag.trim().toLowerCase() : '';
      return entries
        .filter((e) => {
          if (q && !`${e.title || ''}\n${e.channel || ''}`.toLowerCase().includes(q)) return false;
          if (project !== undefined && e.project !== project) return false;
          if (height !== undefined && e.height !== height) return false;
          if (t && !(e.tags || []).some((x) => x.toLowerCase() === t)) return false;
          return true;
        })
        .map(view);
    },

    get(id) {
      const e = entries.find((x) => x.id === id);
      return e ? view(e) : null;
    },

    // A second add of the same file (path, case-insensitive) updates that entry.
    add(fields) {
      const f = fields || {};
      const at = now();
      const i = entries.findIndex((x) => samePath(x.path, f.path));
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
        if (f[k] !== undefined) merged[k] = f[k];
      }
      if (Array.isArray(f.tags)) merged.tags = normalizeTags(f.tags);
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

    // One-time import of v1 settings.history. Runs only while library.json does
    // not exist; even an empty history writes the file, so it never runs twice.
    migrateHistory(history) {
      if (fs.existsSync(file)) return;
      const migrated = [];
      for (const h of Array.isArray(history) ? history : []) {
        if (!h || typeof h !== 'object' || !h.path) continue;
        if (migrated.some((e) => samePath(e.path, h.path))) continue;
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

module.exports = { createLibrary };
