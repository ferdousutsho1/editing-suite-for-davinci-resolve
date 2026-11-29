'use strict';

// Small helpers the stock-source adapters share. Nothing here talks to the network.

const { creditLine } = require('../licence');

const PAGE_SIZE = 30;
const TEXT_LIMIT = 200;

// Free text from a remote API: a string, trimmed, at most 200 characters.
function text(value, limit = TEXT_LIMIT) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const s = String(value).trim();
  return s.length > limit ? s.slice(0, limit) : s;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// `a=1&b=2`, skipping empty values. The only place a query string is assembled.
function qs(params) {
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.join('&');
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return '';
  }
}

// The URL if it is https and on one of the hosts, else ''. Previews and thumbnails the
// renderer may load are limited to each adapter's declared previewHosts (the CSP).
function onHosts(url, hosts) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return '';
  return hosts.includes(hostOf(url)) ? url : '';
}

// The extension of a URL's path, without the dot, lower case ('jpeg' becomes 'jpg').
function extOf(url, fallback) {
  let ext = '';
  try {
    ext = (/\.([a-z0-9]{1,5})$/i.exec(new URL(url).pathname) || [])[1] || '';
  } catch (e) {
    ext = '';
  }
  ext = ext.toLowerCase();
  if (ext === 'jpeg') ext = 'jpg';
  return ext || fallback;
}

function rendition({ id, label, url, ext, width, height, fps, sizeBytes }) {
  return {
    id, label, url, ext,
    width: num(width), height: num(height), fps: num(fps), sizeBytes: num(sizeBytes), auth: null,
  };
}

// A licence plus the line to credit it with ('' when none is needed).
function withCredit(licence, { title, creator, sourceName, line } = {}) {
  return { ...licence, creditLine: line || creditLine({ title, creator, sourceName, licence }) };
}

// Links the user may open outside the app: https only. A link that is not https (http:,
// javascript:, a relative path) becomes null; one that is absent stays ''.
function httpsLink(url) {
  if (url == null || url === '') return '';
  return typeof url === 'string' && url.startsWith('https://') ? url : null;
}

function result(fields) {
  const out = {
    creator: '', creatorUrl: '', sourceUrl: '', thumbnail: '', preview: null, waveform: null,
    duration: null, width: null, height: null, ...fields,
  };
  out.creatorUrl = httpsLink(out.creatorUrl);
  out.sourceUrl = httpsLink(out.sourceUrl);
  return out;
}

// Some APIs give a field as a string and others as a list of strings: the first one.
function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

// "1:05" or "01:02:03" or "65.5" (or a number) as seconds; null when it is none of those.
function seconds(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== 'string' || !/^\d+(?::\d+){0,2}(?:\.\d+)?$/.test(value.trim())) return null;
  return value.trim().split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

// fn over items, at most `limit` at a time, results in order. A rejection becomes
// {error} in that slot so one bad item never loses the rest.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const at = next++;
      try {
        out[at] = { value: await fn(items[at], at) };
      } catch (error) {
        out[at] = { error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function missingKey(source) {
  return Object.assign(new Error(`No key for ${source}`), { code: 'NO_KEY' });
}

module.exports = {
  PAGE_SIZE, TEXT_LIMIT, text, num, qs, hostOf, onHosts, extOf, rendition, withCredit, result, missingKey,
  first, seconds, mapLimit,
};
