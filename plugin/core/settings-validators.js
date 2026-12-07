'use strict';

const path = require('path');
const { QUALITIES } = require('../apps/clip-grabber/formats');
const { normalizeTags } = require('./library');
const { CATEGORY_IDS, OPEN_SHELF_IDS } = require('./categories');
const SOURCE_IDS = require('../apps/open-shelf/sources').map((a) => a.id);

// Resolve's clip colours and marker colours.
const CLIP_COLORS = [
  'Orange', 'Apricot', 'Yellow', 'Lime', 'Olive', 'Green', 'Teal', 'Navy',
  'Blue', 'Purple', 'Violet', 'Pink', 'Tan', 'Beige', 'Brown', 'Chocolate',
];
const MARKER_COLORS = [
  'Blue', 'Cyan', 'Green', 'Yellow', 'Red', 'Pink', 'Purple', 'Fuchsia',
  'Rose', 'Lavender', 'Sky', 'Mint', 'Lemon', 'Sand', 'Cocoa', 'Cream',
];
const SCALING = ['fill', 'fit', 'off'];
const SENSITIVITIES = ['low', 'medium', 'high'];
const SAVE_TO = ['project', 'global'];
const MAX_SHARED_TAGS = 200;
const MAX_FADE_SEC = 30;
const MIN_IMAGE_SEC = 0.1;
const MAX_IMAGE_SEC = 3600;

// The renderer may only change these, each with a validator that returns the
// cleaned value or undefined when invalid. The library is owned by the service and
// projectFolders goes through the folder picker, so neither is updatable here.
// (binName and defaultTags are retired: they migrate in settings.js.)
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isUnc = (p) => p.startsWith('\\\\') || p.startsWith('//');
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
const toggleWithColor = (colors) => (v) =>
  (isObject(v) && typeof v.enabled === 'boolean' && colors.includes(v.color) ? { enabled: v.enabled, color: v.color } : undefined);
// The same rules as library tags (`max` raised for the shared list), or undefined.
const tagList = (v, max) => {
  try {
    return normalizeTags(v, max);
  } catch {
    return undefined;
  }
};
// An object with exactly these keys, each cleaned by `clean`; undefined if any isn't.
function exactKeys(v, keys, clean) {
  if (!isObject(v)) return undefined;
  const have = Object.keys(v);
  if (have.length !== keys.length || !keys.every((k) => Object.prototype.hasOwnProperty.call(v, k))) return undefined;
  const out = {};
  for (const k of keys) {
    out[k] = clean(v[k]);
    if (out[k] === undefined) return undefined;
  }
  return out;
}

const SETTINGS_VALIDATORS = {
  quality(v) {
    const q = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    return QUALITIES.includes(q) ? q : undefined;
  },
  globalRoot: (v) => (typeof v === 'string' && v.trim() && path.isAbsolute(v) ? v : undefined),
  importAudio: bool,
  watchClipboard: bool,
  scaling: (v) => (SCALING.includes(v) ? v : undefined),
  clipColor: toggleWithColor(CLIP_COLORS),
  creditMarker: toggleWithColor(MARKER_COLORS),
  sceneDetection: (v) => (isObject(v) && typeof v.enabled === 'boolean' && SENSITIVITIES.includes(v.sensitivity)
    ? { enabled: v.enabled, sensitivity: v.sensitivity } : undefined),
  // Open Shelf.
  saveTo: (v) => (SAVE_TO.includes(v) ? v : undefined),
  sharedRoot: (v) => (typeof v === 'string' && v.trim() && path.isAbsolute(v) && !isUnc(v) ? v : undefined),
  imageDurationSec: (v) => num(v, MIN_IMAGE_SEC, MAX_IMAGE_SEC),
  audioFades: (v) => exactKeys(v, ['music', 'sfx'], (f) => exactKeys(f, ['in', 'out'], (n) => num(n, 0, MAX_FADE_SEC))),
  hideNonCommercial: bool,
  previewVolume: (v) => num(v, 0, 1),
  // Updates (updateLastCheckedAt is deliberately absent: only the main process writes it).
  updateCheckOnStartup: bool,
  updateSkippedVersion: (v) => (typeof v === 'string' && (v === '' || /^\d+\.\d+\.\d+$/.test(v)) ? v : undefined),
  tags: (v) => tagList(v, MAX_SHARED_TAGS),
  categoryTags: (v) => exactKeys(v, CATEGORY_IDS, (t) => tagList(t)),
  categoryColors: (v) => exactKeys(v, OPEN_SHELF_IDS, (c) => (CLIP_COLORS.includes(c) ? c : undefined)),
  // Only the adapter registry's ids (browse-only sites included).
  sources(v) {
    if (!isObject(v)) return undefined;
    const out = {};
    for (const [id, s] of Object.entries(v)) {
      if (!SOURCE_IDS.includes(id) || !isObject(s) || typeof s.enabled !== 'boolean') return undefined;
      out[id] = { enabled: s.enabled };
    }
    return out;
  },
};

function validateSettingsPatch(patch) {
  const out = {};
  for (const key of Object.keys(SETTINGS_VALIDATORS)) {
    if (!patch || !Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const value = SETTINGS_VALIDATORS[key](patch[key]);
    if (value === undefined) throw new Error(`Invalid setting: ${key}`);
    out[key] = value;
  }
  return out;
}

module.exports = { SETTINGS_VALIDATORS, validateSettingsPatch, CLIP_COLORS, MARKER_COLORS };
