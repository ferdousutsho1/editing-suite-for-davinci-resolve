'use strict';

// Pixabay API: https://pixabay.com/api/docs/
// The key is a query parameter, so it is part of the cache key and a new key never sees
// an old reply.

const { named } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, extOf, rendition, withCredit, result, missingKey,
} = require('./util');

const PREVIEW_HOSTS = ['cdn.pixabay.com', 'pixabay.com'];
const VIDEO_SIZES = ['large', 'medium', 'small', 'tiny'];
const ORIENTATION = { landscape: 'horizontal', portrait: 'vertical' };

const creatorUrl = (h) => (h.user && h.user_id ? `https://pixabay.com/users/${h.user}-${h.user_id}/` : '');

// Pixabay's `tags` is a comma-separated list: it is the nearest thing to a title.
const titleOf = (h, kind) => text(h.tags) || `Pixabay ${kind} ${h.id}`;

function imageResult(h) {
  const renditions = [
    ['large', 'Large', h.largeImageURL, h.imageWidth, h.imageHeight, h.imageSize],
    ['webformat', 'Web', h.webformatURL, h.webformatWidth, h.webformatHeight, null],
  ].filter((r) => r[2]).map(([id, label, url, width, height, sizeBytes]) => rendition({
    id, label, url, ext: extOf(url, 'jpg'), width, height, sizeBytes,
  }));
  if (!renditions.length) return null;
  const title = titleOf(h, 'image');
  const creator = text(h.user);
  const web = onHosts(h.webformatURL, PREVIEW_HOSTS);
  return result({
    source: 'pixabay', sourceId: String(h.id), category: 'image', title, creator,
    creatorUrl: creatorUrl(h), sourceUrl: text(h.pageURL, 500),
    thumbnail: web,
    preview: web ? { kind: 'image', url: web } : null,
    width: num(h.imageWidth), height: num(h.imageHeight),
    licence: withCredit(named('pixabay'), { title, creator, sourceName: 'Pixabay' }),
    renditions,
  });
}

function videoResult(h) {
  const files = h.videos || {};
  const sizes = VIDEO_SIZES.filter((name) => files[name] && files[name].url);
  const renditions = sizes.map((name) => {
    const f = files[name];
    return rendition({
      id: name, label: `${f.width}×${f.height}`, url: f.url, ext: 'mp4',
      width: f.width, height: f.height, sizeBytes: f.size,
    });
  });
  if (!renditions.length) return null;
  const thumbs = VIDEO_SIZES.map((name) => (files[name] ? onHosts(files[name].thumbnail, PREVIEW_HOSTS) : ''));
  const small = [...sizes].reverse().find((name) => onHosts(files[name].url, PREVIEW_HOSTS));
  const title = titleOf(h, 'video');
  const creator = text(h.user);
  return result({
    source: 'pixabay', sourceId: String(h.id), category: 'video', title, creator,
    creatorUrl: creatorUrl(h), sourceUrl: text(h.pageURL, 500),
    thumbnail: thumbs.find(Boolean) || '',
    preview: small ? { kind: 'video', url: files[small].url } : null,
    duration: num(h.duration), width: renditions[0].width, height: renditions[0].height,
    licence: withCredit(named('pixabay'), { title, creator, sourceName: 'Pixabay' }),
    renditions,
  });
}

// Pixabay answers a bad key with HTTP 400 and a text body (an "[ERROR 400]" line about an
// invalid or missing API key); the http layer reports that as HTTP_400.
function rejectBadKey(err) {
  if (err && err.code === 'HTTP_400') {
    throw Object.assign(new Error('Key rejected'), { code: 'KEY_REJECTED', status: 400 });
  }
  throw err;
}

module.exports = {
  id: 'pixabay',
  name: 'Pixabay',
  categories: ['image', 'video'],
  keyFields: ['apiKey'],
  requiredKeys: ['apiKey'],
  keyUrl: 'https://pixabay.com/api/docs/',
  previewHosts: PREVIEW_HOSTS,
  attribution: 'Images and videos from Pixabay',

  async search({ query, category, page, filters, secrets, http }) {
    const key = await secrets.get('pixabay', 'apiKey');
    if (!key) throw missingKey('pixabay');
    const isVideo = category === 'video';
    const base = isVideo ? 'https://pixabay.com/api/videos/' : 'https://pixabay.com/api/';
    const params = {
      key, q: text(query, 100), page, per_page: PAGE_SIZE, safesearch: 'true',
    };
    // Only the image endpoint takes an orientation.
    if (!isVideo && filters && ORIENTATION[filters.orientation]) params.orientation = ORIENTATION[filters.orientation];
    const data = await http.getJson(`${base}?${qs(params)}`).catch(rejectBadKey);
    const items = (data.hits || []).map((h) => (h ? (isVideo ? videoResult(h) : imageResult(h)) : null)).filter(Boolean);
    return { items, hasMore: page * PAGE_SIZE < (num(data.totalHits) || 0) };
  },
};
