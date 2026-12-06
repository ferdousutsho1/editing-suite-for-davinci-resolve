'use strict';

// Pexels API: https://www.pexels.com/api/documentation/
// The key travels in the Authorization header, so requests are never cached by URL.

const { named } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, extOf, rendition, withCredit, result, missingKey,
} = require('./util');

const PREVIEW_HOSTS = ['images.pexels.com', 'videos.pexels.com'];
const ORIENTATIONS = ['landscape', 'portrait', 'square'];

// "https://www.pexels.com/video/two-cats-playing-3045163/" -> "two cats playing"
function titleFromUrl(url) {
  const m = /\/(?:video|photo)\/(.+?)-\d+\/?$/.exec(typeof url === 'string' ? url : '');
  return m ? m[1].replace(/-/g, ' ') : '';
}

const fpsLabel = (fps) => (num(fps) ? ` · ${Math.round(fps * 100) / 100} fps` : '');
const byHeightDesc = (a, b) => (b.height || 0) - (a.height || 0);

function videoResult(v) {
  // Only MP4 files with a known size on an https link: Pexels also lists HLS playlists
  // (.m3u8) and files without a size, which aren't a downloadable video.
  const files = (Array.isArray(v.video_files) ? v.video_files : []).filter((f) => f
    && f.file_type === 'video/mp4' && num(f.width) && num(f.height)
    && typeof f.link === 'string' && f.link.startsWith('https://'));
  const renditions = files
    .map((f) => rendition({
      id: String(f.id),
      label: `${f.width}×${f.height}${fpsLabel(f.fps)}`,
      url: f.link, ext: 'mp4', width: f.width, height: f.height, fps: f.fps,
    }))
    .sort(byHeightDesc);
  if (!renditions.length) return null;
  // The smallest file that is still on a host the renderer may load.
  const small = [...renditions].reverse().find((r) => onHosts(r.url, PREVIEW_HOSTS));
  const user = v.user || {};
  const title = text(titleFromUrl(v.url)) || `Pexels video ${v.id}`;
  const creator = text(user.name);
  return result({
    source: 'pexels', sourceId: String(v.id), category: 'video', title, creator,
    creatorUrl: text(user.url, 500), sourceUrl: text(v.url, 500),
    thumbnail: onHosts(v.image, PREVIEW_HOSTS),
    preview: small ? { kind: 'video', url: small.url } : null,
    duration: num(v.duration), width: num(v.width), height: num(v.height),
    licence: withCredit(named('pexels'), { title, creator, sourceName: 'Pexels' }),
    renditions,
  });
}

function photoResult(p) {
  const src = p.src || {};
  const w = num(p.width);
  const h = num(p.height);
  const renditions = [
    ['original', 'Original', src.original, w, h],
    ['large2x', 'Large 2x', src.large2x, null, null],
    ['large', 'Large', src.large, null, null],
  ].filter((r) => r[2]).map(([id, label, url, width, height]) => rendition({
    id, label, url, ext: extOf(url, 'jpg'), width, height,
  }));
  if (!renditions.length) return null;
  const title = text(p.alt) || text(titleFromUrl(p.url)) || `Pexels photo ${p.id}`;
  const creator = text(p.photographer);
  return result({
    source: 'pexels', sourceId: String(p.id), category: 'image', title, creator,
    creatorUrl: text(p.photographer_url, 500), sourceUrl: text(p.url, 500),
    thumbnail: onHosts(src.medium, PREVIEW_HOSTS),
    preview: onHosts(src.large, PREVIEW_HOSTS) ? { kind: 'image', url: src.large } : null,
    width: w, height: h,
    licence: withCredit(named('pexels'), { title, creator, sourceName: 'Pexels' }),
    renditions,
  });
}

module.exports = {
  id: 'pexels',
  name: 'Pexels',
  categories: ['video', 'image'],
  keyFields: ['apiKey'],
  requiredKeys: ['apiKey'],
  keyUrl: 'https://www.pexels.com/api/',
  previewHosts: PREVIEW_HOSTS,
  attribution: 'Photos and videos provided by Pexels',

  async search({ query, category, page, filters, secrets, http }) {
    const key = await secrets.get('pexels', 'apiKey');
    if (!key) throw missingKey('pexels');
    const isVideo = category === 'video';
    const base = isVideo ? 'https://api.pexels.com/videos/search' : 'https://api.pexels.com/v1/search';
    const orientation = filters && ORIENTATIONS.includes(filters.orientation) ? filters.orientation : '';
    const url = `${base}?${qs({ query, page, per_page: PAGE_SIZE, orientation })}`;
    const data = await http.getJson(url, { headers: { Authorization: key }, cache: false });
    const rows = (isVideo ? data.videos : data.photos) || [];
    const items = rows.map((row) => (row ? (isVideo ? videoResult(row) : photoResult(row)) : null)).filter(Boolean);
    return { items, hasMore: !!data.next_page };
  },
};
