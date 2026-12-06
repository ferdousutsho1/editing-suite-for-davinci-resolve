'use strict';

// ccMixter query API: http://ccmixter.org/query-api. No key. Uses f=js: same JSON body,
// but f=json also repeats the whole result list in an X-JSON response header, which
// Electron's net.fetch can't handle (huge, and may hold characters like ’ that headers
// can't carry), and that crashed the main process.
// The answer is a bare JSON array of uploads, each with its own files and licence URL.

const { fromCc } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, extOf, rendition, withCredit, result, seconds,
} = require('./util');

const QUERY_URL = 'https://ccmixter.org/api/query';
const PREVIEW_HOSTS = ['ccmixter.org'];

// "(1.57MB)" from the API's " (1.57MB)"; '' when there is no size.
const sizeLabel = (s) => (typeof s === 'string' ? s.trim() : '');

function renditionOf(f) {
  const url = typeof f.download_url === 'string' ? f.download_url : '';
  if (!url.startsWith('https://')) return null;
  const info = f.file_format_info || {};
  const ext = text(info['default-ext'], 10).toLowerCase() || extOf(url, 'bin');
  const kind = text(f.file_nicname, 10) || ext;
  return rendition({
    id: String(f.file_id != null ? f.file_id : f.file_name), label: [kind.toUpperCase(), sizeLabel(f.file_filesize)].filter(Boolean).join(' '),
    url, ext, sizeBytes: f.file_rawsize,
  });
}

function toResult(u) {
  if (!u || u.upload_id == null) return null;
  const files = (Array.isArray(u.files) ? u.files : []).filter(Boolean);
  const pairs = files.map((f) => ({ f, r: renditionOf(f) })).filter((x) => x.r);
  if (!pairs.length) return null;
  const id = String(u.upload_id);
  const title = text(u.upload_name) || `ccMixter upload ${id}`;
  const creator = text(u.user_real_name) || text(u.user_name);
  const mp3 = pairs.find((x) => x.r.ext === 'mp3' && onHosts(x.r.url, PREVIEW_HOSTS));
  // The length is in the file's format info as "m:ss".
  const lengthOf = (x) => seconds((x.f.file_format_info || {}).ps);
  const timed = mp3 || pairs.find((x) => lengthOf(x) != null);
  return result({
    source: 'ccmixter', sourceId: id, category: 'music', title, creator,
    creatorUrl: text(u.artist_page_url, 500), sourceUrl: text(u.file_page_url, 500),
    preview: mp3 ? { kind: 'audio', url: mp3.r.url } : null,
    duration: timed ? lengthOf(timed) : null,
    licence: withCredit(fromCc(u.license_url), { title, creator, sourceName: 'ccMixter' }),
    renditions: pairs.map((x) => x.r),
  });
}

module.exports = {
  id: 'ccmixter',
  name: 'ccMixter',
  categories: ['music'],
  keyFields: [],
  requiredKeys: [],
  keyUrl: '',
  previewHosts: PREVIEW_HOSTS,
  attribution: null,

  async search({ query, category, page, http }) {
    if (category !== 'music') return { items: [], hasMore: false };
    const url = `${QUERY_URL}?${qs({
      f: 'js', search: query, limit: PAGE_SIZE, offset: Math.max(0, (page - 1) * PAGE_SIZE), sort: 'rank',
    })}`;
    const data = await http.getJson(url);
    const rows = Array.isArray(data) ? data : [];
    // The API reports no total: a full page may be followed by another.
    return { items: rows.map(toResult).filter(Boolean), hasMore: rows.length >= PAGE_SIZE };
  },
};
