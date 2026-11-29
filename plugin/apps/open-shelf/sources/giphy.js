'use strict';

// GIPHY API: https://developers.giphy.com/docs/api/endpoint#search
// The key travels in the query string, so (unlike Pexels) requests may use the normal cache.
// Results are tagged non-commercial (named('giphy')): use is limited to non-commercial work.

const { named } = require('../licence');
const {
  PAGE_SIZE, text, qs, onHosts, extOf, rendition, withCredit, result, missingKey,
} = require('./util');

const PREVIEW_HOSTS = [
  'media.giphy.com', 'media0.giphy.com', 'media1.giphy.com', 'media2.giphy.com',
  'media3.giphy.com', 'media4.giphy.com', 'i.giphy.com',
];
const ENDPOINTS = {
  gif: 'https://api.giphy.com/v1/gifs/search',
  sticker: 'https://api.giphy.com/v1/stickers/search',
};
const RATING = 'pg-13';

// GIPHY sends sizes as strings ("480"); both forms are accepted.
function size(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

function itemResult(g, category) {
  const images = g.images || {};
  const original = images.original || {};
  const width = size(original.width);
  const height = size(original.height);
  const renditions = [
    ['gif', 'GIF', original.url, 'gif'],
    ['webp', 'WebP', original.webp, 'webp'],
    // Stickers have no video file.
    ...(category === 'gif' ? [['mp4', 'MP4', original.mp4, 'mp4']] : []),
  ]
    .filter(([, , url]) => typeof url === 'string' && url.startsWith('https://'))
    .map(([id, label, url, ext]) => rendition({
      id, label, url, ext: ext || extOf(url, id), width, height,
      sizeBytes: size(original[id === 'gif' ? 'size' : `${id}_size`]),
    }));
  if (!renditions.length) return null;

  const user = g.user || {};
  const creator = text(user.display_name) || text(g.username);
  const title = text(g.title) || `GIPHY ${g.id}`;
  const still = images.fixed_width_still && images.fixed_width_still.url;
  const moving = images.fixed_width && images.fixed_width.url;
  return result({
    source: 'giphy', sourceId: String(g.id), category, title, creator,
    creatorUrl: text(user.profile_url, 500), sourceUrl: text(g.url, 500),
    thumbnail: onHosts(still, PREVIEW_HOSTS),
    preview: onHosts(moving, PREVIEW_HOSTS) ? { kind: 'image', url: moving } : null,
    width, height,
    licence: withCredit(named('giphy'), { title, creator, sourceName: 'GIPHY' }),
    renditions,
  });
}

module.exports = {
  id: 'giphy',
  name: 'GIPHY',
  categories: ['gif', 'sticker'],
  keyFields: ['apiKey'],
  requiredKeys: ['apiKey'],
  keyUrl: 'https://developers.giphy.com/dashboard/',
  previewHosts: PREVIEW_HOSTS,
  attribution: 'Powered by GIPHY',

  async search({ query, category, page, secrets, http }) {
    const key = await secrets.get('giphy', 'apiKey');
    if (!key) throw missingKey('giphy');
    const kind = category === 'sticker' ? 'sticker' : 'gif';
    const offset = (Math.max(1, Number(page) || 1) - 1) * PAGE_SIZE;
    const url = `${ENDPOINTS[kind]}?${qs({
      api_key: key, q: query, limit: PAGE_SIZE, offset, rating: RATING,
    })}`;
    const data = await http.getJson(url);
    const rows = Array.isArray(data && data.data) ? data.data : [];
    const items = rows.map((row) => (row ? itemResult(row, kind) : null)).filter(Boolean);
    const p = (data && data.pagination) || {};
    // Rows GIPHY sent (not the usable ones) are what advance the offset.
    const hasMore = typeof p.total_count === 'number' && p.total_count > offset + rows.length;
    return { items, hasMore };
  },
};
