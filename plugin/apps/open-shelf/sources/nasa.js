'use strict';

// NASA Image and Video Library API: https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf
// No key. A search result carries the item's metadata and an `href` to its asset manifest,
// a JSON list of every file. The manifest URLs are plain http on images-assets.nasa.gov
// (which serves https as well) and can contain spaces, so each is upgraded to https and
// percent-encoded, and anything off that host is dropped.

const { named } = require('../licence');
const {
  PAGE_SIZE, text, qs, onHosts, extOf, rendition, withCredit, result, mapLimit,
} = require('./util');

const SEARCH_URL = 'https://images-api.nasa.gov/search';
const ASSET_HOST = 'images-assets.nasa.gov';
const PREVIEW_HOSTS = [ASSET_HOST];
const MANIFEST_CONCURRENCY = 6;
const MEDIA_TYPE = { video: 'video', image: 'image', sfx: 'audio' };
const SIZE_LABEL = { orig: 'Original', large: 'Large', medium: 'Medium' };
const SIZE_RANK = { orig: 0, large: 1, medium: 2 };
const SIZES = new Set(['orig', 'large', 'medium']);
const EXTENSIONS = {
  video: new Set(['mp4', 'mov']),
  image: new Set(['jpg', 'png', 'tif', 'gif']),
  sfx: new Set(['mp3', 'wav']),
};
const VIDEO_PREVIEW_ORDER = ['small', 'mobile', 'medium'];

// An https, percent-encoded URL on the assets host, or ''.
function secure(url) {
  if (typeof url !== 'string') return '';
  const s = url.trim().replace(/^http:\/\//i, 'https://');
  try {
    return onHosts(new URL(s).href, PREVIEW_HOSTS);
  } catch (e) {
    return '';
  }
}

// "Name~orig.mp4" -> {tag: 'orig', ext: 'mp4'}; null for a file without a ~tag.
function partsOf(url) {
  const m = /~([a-z0-9]+)\.([a-z0-9]{1,5})$/i.exec(new URL(url).pathname);
  return m ? { tag: m[1].toLowerCase(), ext: m[2].toLowerCase() } : null;
}

function renditionsFrom(manifest, category) {
  const seen = new Set();
  const found = [];
  for (const raw of manifest) {
    const url = secure(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const p = partsOf(url);
    if (!p) continue;
    const ext = extOf(url, p.ext);
    // Video and images: the three sizes. Audio: every mp3 and wav.
    if (category !== 'sfx' && !SIZES.has(p.tag)) continue;
    if (!EXTENSIONS[category].has(ext)) continue;
    found.push({ tag: p.tag, ext, url });
  }
  // original, large, medium; anything else (audio bitrates) keeps the manifest's order.
  found.sort((a, b) => (SIZE_RANK[a.tag] ?? 3) - (SIZE_RANK[b.tag] ?? 3));
  // A tag can come in two formats (~orig.mp3 and ~orig.wav), so the id is tag and ext,
  // and the label names the format when the tag repeats.
  const count = {};
  for (const f of found) count[f.tag] = (count[f.tag] || 0) + 1;
  return found.map(({ tag, ext, url }) => {
    const label = SIZE_LABEL[tag] || tag;
    return rendition({ id: `${tag}-${ext}`, label: count[tag] > 1 ? `${label} (${ext.toUpperCase()})` : label, url, ext });
  });
}

function previewFor(manifest, renditions, category) {
  if (category === 'sfx') return renditions.length ? { kind: 'audio', url: renditions[0].url } : null;
  if (category === 'image') {
    const r = renditions.find((x) => x.id.startsWith('medium-')) || renditions.find((x) => x.id.startsWith('large-'));
    return r && /^(jpg|png|gif)$/.test(r.ext) ? { kind: 'image', url: r.url } : null;
  }
  // A small file of the video, from the manifest even if it is not one of the renditions.
  const byTag = {};
  for (const raw of manifest) {
    const url = secure(raw);
    const p = url && partsOf(url);
    if (p && p.ext === 'mp4' && !byTag[p.tag]) byTag[p.tag] = url;
  }
  const tag = VIDEO_PREVIEW_ORDER.find((t) => byTag[t]);
  return tag ? { kind: 'video', url: byTag[tag] } : null;
}

function thumbnailOf(item) {
  const links = Array.isArray(item.links) ? item.links : [];
  const link = links.find((l) => l && l.rel === 'preview' && l.render === 'image');
  return link ? secure(link.href) : '';
}

async function toResult(item, category, http) {
  const data = item && Array.isArray(item.data) ? item.data[0] : null;
  if (!data || !data.nasa_id) return null;
  const manifestUrl = secure(item.href);
  if (!manifestUrl) return null;
  const manifest = await http.getJson(manifestUrl);
  if (!Array.isArray(manifest)) throw Object.assign(new Error('Manifest was not a list'), { code: 'BAD_JSON' });
  const renditions = renditionsFrom(manifest, category);
  if (!renditions.length) return null;
  const id = String(data.nasa_id);
  const title = text(data.title) || `NASA ${category} ${id}`;
  const creator = text(data.center);
  return result({
    source: 'nasa', sourceId: id, category, title, creator,
    sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(id)}`,
    thumbnail: thumbnailOf(item),
    preview: previewFor(manifest, renditions, category),
    licence: withCredit(named('nasa'), { title, creator, sourceName: 'NASA' }),
    renditions,
  });
}

module.exports = {
  id: 'nasa',
  name: 'NASA Images',
  categories: ['video', 'image', 'sfx'],
  keyFields: [],
  requiredKeys: [],
  keyUrl: '',
  previewHosts: PREVIEW_HOSTS,
  attribution: null,

  async search({ query, category, page, http }) {
    const mediaType = MEDIA_TYPE[category];
    if (!mediaType) return { items: [], hasMore: false };
    // The API's default page is 100 items, and each one costs a manifest request.
    const url = `${SEARCH_URL}?${qs({ q: query, page, page_size: PAGE_SIZE, media_type: mediaType })}`;
    const data = await http.getJson(url);
    const collection = (data && data.collection) || {};
    const rows = Array.isArray(collection.items) ? collection.items : [];
    const outcomes = await mapLimit(rows, MANIFEST_CONCURRENCY, (item) => toResult(item, category, http));
    const items = outcomes.filter((o) => o.value).map((o) => o.value);
    // A lost manifest drops its item; if none could be read, say why instead of "no results".
    if (!items.length && outcomes.length && outcomes.every((o) => o.error)) throw outcomes[0].error;
    const links = Array.isArray(collection.links) ? collection.links : [];
    return { items, hasMore: links.some((l) => l && l.rel === 'next') };
  },
};
