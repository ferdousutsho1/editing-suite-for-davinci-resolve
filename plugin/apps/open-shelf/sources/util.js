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

function result(fields) {
  return {
    creator: '', creatorUrl: '', sourceUrl: '', thumbnail: '', preview: null, waveform: null,
    duration: null, width: null, height: null, ...fields,
  };
}

function missingKey(source) {
  return Object.assign(new Error(`No key for ${source}`), { code: 'NO_KEY' });
}

module.exports = {
  PAGE_SIZE, TEXT_LIMIT, text, num, qs, hostOf, onHosts, extOf, rendition, withCredit, result, missingKey,
};
