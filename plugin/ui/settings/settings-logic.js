'use strict';

// Pure helpers for the suite's settings sheet: the per-category rows, the Sources list
// (which rows have keys, each row's status), and the small parsers. No DOM.
//
// Loads as CommonJS (node tests) or as a plain <script>, where it attaches
// globalThis.SuiteSettingsLogic. Same pattern as apps/clip-grabber/format.js.
(function () {
  // [id, label]: the categories (core/categories.js) as bins and folders name them.
  var CATEGORIES = [['broll', 'Clip Grabber'], ['music', 'Music'], ['sfx', 'SFX'], ['video', 'Videos'], ['image', 'Images'], ['gif', 'GIFs'], ['sticker', 'Stickers']];
  // The Open Shelf tabs' names, for a source's categories.
  var TAB_NAMES = { music: 'Music', sfx: 'SFX', video: 'Videos', image: 'Images', gif: 'GIFs', sticker: 'Stickers' };
  var FIELD_LABELS = { apiKey: 'API key', clientId: 'Client id', clientSecret: 'Client secret' };
  var MAX_TAG_LENGTH = 40;
  var MAX_SHARED_TAGS = 200;

  var list = function (v) { return Array.isArray(v) ? v : []; };

  // openshelf:sources split for the Sources section: keyed (key rows), open (no key
  // needed, an on/off switch only) and browseOnly (named in the footnote).
  function sourceGroups(sources) {
    var out = { keyed: [], open: [], browseOnly: [] };
    list(sources).forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      if (s.browseOnly) out.browseOnly.push(s);
      else if (list(s.keyFields).length) out.keyed.push(s);
      else out.open.push(s);
    });
    return out;
  }

  // The status pill of a source row: {text, tone: 'ok'|'warn'|'bad'}. tested: the last
  // secrets:test answer for it ({ok, message}), which wins while shown.
  function keyStatus(source, tested) {
    var s = source || {};
    var fields = list(s.keyFields);
    if (!fields.length) return { text: 'No key needed', tone: 'ok' };
    if (tested && typeof tested === 'object') {
      return tested.ok ? { text: 'Key works', tone: 'ok' } : { text: String(tested.message || 'That key didn’t work'), tone: 'bad' };
    }
    var has = s.hasKey || {};
    var required = Array.isArray(s.requiredKeys) ? s.requiredKeys : fields;
    if (!required.length) {
      return fields.some(function (f) { return has[f]; }) ? { text: 'Key saved', tone: 'ok' } : { text: 'Works without a key', tone: 'ok' };
    }
    return required.every(function (f) { return has[f]; }) ? { text: 'Key saved', tone: 'ok' } : { text: 'Add a key', tone: 'warn' };
  }

  function keyFieldLabel(field) {
    return Object.prototype.hasOwnProperty.call(FIELD_LABELS, field) ? FIELD_LABELS[field] : String(field);
  }

  // A key field's placeholder: never the key, only whether one is saved.
  function keyPlaceholder(source, field) {
    var s = source || {};
    if (s.hasKey && s.hasKey[field]) {
      // A source with two fields names which one is saved.
      return (list(s.keyFields).length > 1 ? keyFieldLabel(field) + ': ' : '') + '•••••••• (saved — type to replace)';
    }
    var optional = Array.isArray(s.requiredKeys) && s.requiredKeys.indexOf(field) === -1;
    return keyFieldLabel(field) + (optional ? ' (optional — raises the rate limit)' : '');
  }

  // "Videos · Images"
  function categoryText(categories) {
    return list(categories).filter(function (c) { return TAB_NAMES[c]; }).map(function (c) { return TAB_NAMES[c]; }).join(' · ');
  }

  // A plain decimal number of seconds (comma or point) within [min, max], or null.
  function parseSeconds(text, min, max) {
    var t = String(text == null ? '' : text).trim().replace(',', '.');
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return null;
    var n = Number(t);
    return isFinite(n) && n >= min && n <= max ? n : null;
  }

  // Why settings:update would refuse this shared tag list, or null.
  function sharedTagsProblem(tags) {
    var l = list(tags);
    if (l.some(function (t) { return String(t).trim().length > MAX_TAG_LENGTH; })) return 'Keep each tag to ' + MAX_TAG_LENGTH + ' characters or fewer.';
    if (l.length > MAX_SHARED_TAGS) return 'Up to ' + MAX_SHARED_TAGS + ' tags.';
    return null;
  }

  // A copy of a per-category object (categoryTags, categoryColors) with one category changed.
  function withCategory(obj, id, value) {
    var out = {};
    Object.keys(obj || {}).forEach(function (k) { out[k] = obj[k]; });
    out[id] = value;
    return out;
  }

  var api = {
    CATEGORIES: CATEGORIES,
    sourceGroups: sourceGroups,
    keyStatus: keyStatus,
    keyFieldLabel: keyFieldLabel,
    keyPlaceholder: keyPlaceholder,
    categoryText: categoryText,
    parseSeconds: parseSeconds,
    sharedTagsProblem: sharedTagsProblem,
    withCategory: withCategory,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.SuiteSettingsLogic = api;
})();
