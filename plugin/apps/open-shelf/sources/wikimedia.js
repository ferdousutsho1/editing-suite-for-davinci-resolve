'use strict';

// MediaWiki Action API on Wikimedia Commons: https://commons.wikimedia.org/w/api.php
// (docs: https://www.mediawiki.org/wiki/API:Search and https://www.mediawiki.org/wiki/API:Imageinfo).
// No key. Every result is a File: page, so licences come from the page's extmetadata.

const { fromCc, named } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, extOf, rendition, withCredit, result,
} = require('./util');

const API = 'https://commons.wikimedia.org/w/api.php';
const PREVIEW_HOSTS = ['upload.wikimedia.org'];
const PREVIEW_MAX_BYTES = 25 * 1024 * 1024; // a clip bigger than this is not worth streaming as a preview

const FILTER = {
  video: 'filetype:video',
  image: 'filetype:bitmap -filemime:image/gif',
  gif: 'filemime:image/gif',
  music: 'filetype:audio',
  sfx: 'filetype:audio',
};

const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/tiff': 'tif',
  'image/svg+xml': 'svg', 'video/webm': 'webm', 'video/ogg': 'ogv', 'video/mp4': 'mp4',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac',
  'audio/midi': 'mid', 'audio/webm': 'webm', 'audio/opus': 'opus',
};

function extFor(info) {
  const mime = String(info.mime || '').toLowerCase();
  if (mime === 'application/ogg') return info.mediatype === 'VIDEO' ? 'ogv' : 'ogg';
  return MIME_EXT[mime] || extOf(info.url, 'bin');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// The Artist and Credit fields are HTML: keep the words, drop the markup.
function plain(html) {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return Object.prototype.hasOwnProperty.call(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

// The first link in the artist's markup, when it is a web address.
function linkIn(html) {
  const m = /href\s*=\s*"((?:https?:)?\/\/[^"]+)"/i.exec(typeof html === 'string' ? html : '');
  if (!m) return '';
  const url = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
  return url.replace(/&amp;/g, '&');
}

const meta = (em, key) => (em && em[key] && typeof em[key].value === 'string' ? em[key].value : '');

function licenceOf(em) {
  const cc = fromCc(meta(em, 'LicenseUrl'));
  if (cc.code !== 'unknown') return cc;
  const shortName = meta(em, 'LicenseShortName').trim().toLowerCase();
  const tag = meta(em, 'License').trim().toLowerCase();
  if (tag === 'pd' || shortName === 'pd' || shortName.startsWith('public domain')) return fromCc('pdm');
  return named('unknown');
}

// File:Domestic_cats_eating.ogg -> Domestic cats eating
function titleOf(pageTitle) {
  return String(pageTitle || '').replace(/^File:/i, '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/_/g, ' ').trim();
}

function toResult(p, category) {
  const info = p && Array.isArray(p.imageinfo) ? p.imageinfo[0] : null;
  if (!info || !info.url) return null;
  const em = info.extmetadata || {};
  const isMedia = category === 'video' || category === 'music' || category === 'sfx';
  const title = text(titleOf(p.title)) || `Commons file ${p.pageid}`;
  const artist = meta(em, 'Artist');
  const creator = text(plain(artist));
  const licence = licenceOf(em);
  const ext = extFor(info);
  const width = num(info.width) || null; // audio reports 0
  const height = num(info.height) || null;
  const size = num(info.size);

  // The thumbnail of an audio file is a file-type icon on another host: unusable.
  const thumbnail = onHosts(info.thumburl, PREVIEW_HOSTS);
  let preview = null;
  if (isMedia) {
    const url = onHosts(info.url, PREVIEW_HOSTS);
    if (url && size != null && size <= PREVIEW_MAX_BYTES) preview = { kind: category === 'video' ? 'video' : 'audio', url };
  } else if (thumbnail) {
    preview = { kind: 'image', url: thumbnail };
  }
  return result({
    source: 'wikimedia', sourceId: String(p.pageid), category, title, creator,
    creatorUrl: text(linkIn(artist), 500), sourceUrl: text(info.descriptionurl, 500),
    thumbnail, preview,
    duration: num(info.duration) > 0 ? info.duration : null, width, height,
    licence: withCredit(licence, { title, creator, sourceName: 'Wikimedia Commons' }),
    renditions: [rendition({
      id: 'original', label: 'Original', url: info.url, ext, width, height, sizeBytes: size,
    })],
  });
}

module.exports = {
  id: 'wikimedia',
  name: 'Wikimedia Commons',
  categories: ['video', 'image', 'gif', 'music', 'sfx'],
  keyFields: [],
  requiredKeys: [],
  keyUrl: '',
  previewHosts: PREVIEW_HOSTS,
  attribution: null,

  async search({ query, category, page, http }) {
    const filter = FILTER[category];
    if (!filter) return { items: [], hasMore: false };
    const url = `${API}?${qs({
      action: 'query', format: 'json', generator: 'search', gsrnamespace: 6, gsrlimit: PAGE_SIZE,
      gsroffset: Math.max(0, (page - 1) * PAGE_SIZE), gsrsearch: `${query} ${filter}`,
      prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata|mediatype', iiurlwidth: 480,
    })}`;
    const data = await http.getJson(url);
    if (data && data.error) throw Object.assign(new Error('Commons rejected the request'), { code: 'BAD_JSON' });
    // `pages` is keyed by page id, not in rank order: `index` is the rank.
    const pages = Object.values((data && data.query && data.query.pages) || {})
      .sort((a, b) => (a.index || 0) - (b.index || 0));
    const items = pages.map((p) => toResult(p, category)).filter(Boolean);
    return { items, hasMore: !!(data && data.continue) };
  },
};
