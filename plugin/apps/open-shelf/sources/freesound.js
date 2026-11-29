'use strict';

// Freesound APIv2: https://freesound.org/docs/api/resources_apiv2.html#text-search
// Searching and the MP3 previews need only the client secret, sent as the `token` query
// parameter. The original file needs a logged-in user (freesound-auth.js): its rendition is
// marked auth 'freesound' and the download code supplies the OAuth token.

const { fromCc } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, rendition, withCredit, result, missingKey,
} = require('./util');

const SEARCH_URL = 'https://freesound.org/apiv2/search/text/';
const PREVIEW_HOSTS = ['cdn.freesound.org'];
// `type` (the original's file format) is the one field beyond the usual list: it names the
// download's extension.
const FIELDS = 'id,name,username,license,duration,previews,images,url,type';
const FILTER = {
  sfx: 'duration:[0 TO 30]',
  music: 'tag:music OR tag:loop',
};

// Freesound names often carry the file's extension: "Rain on window.wav".
function titleOf(name) {
  return text(String(name || '').replace(/\.(wav|mp3|flac|aiff?|ogg|m4a)$/i, ''));
}

function toResult(s, category) {
  if (!s || s.id == null) return null;
  const id = String(s.id);
  const title = titleOf(s.name) || `Freesound sound ${id}`;
  const creator = text(s.username);
  const previews = s.previews || {};
  const images = s.images || {};
  const hq = onHosts(previews['preview-hq-mp3'], PREVIEW_HOSTS);
  const wave = onHosts(images.waveform_m, PREVIEW_HOSTS);
  const renditions = [];
  if (hq) {
    renditions.push(rendition({ id: 'preview-hq', label: 'Preview quality (MP3)', url: hq, ext: 'mp3' }));
  }
  renditions.push({
    ...rendition({
      id: 'original', label: 'Original file', url: `https://freesound.org/apiv2/sounds/${encodeURIComponent(id)}/download/`,
      ext: text(s.type, 10).toLowerCase() || 'bin', sizeBytes: null,
    }),
    auth: 'freesound',
  });
  return result({
    source: 'freesound', sourceId: id, category, title, creator,
    creatorUrl: creator ? `https://freesound.org/people/${encodeURIComponent(creator)}/` : '',
    sourceUrl: text(s.url, 500),
    preview: hq ? { kind: 'audio', url: hq } : null,
    waveform: wave ? { kind: 'image', url: wave } : null,
    duration: num(s.duration),
    licence: withCredit(fromCc(s.license), { title, creator, sourceName: 'Freesound' }),
    renditions,
  });
}

module.exports = {
  id: 'freesound',
  name: 'Freesound',
  categories: ['sfx', 'music'],
  keyFields: ['clientId', 'clientSecret'],
  requiredKeys: ['clientSecret'],
  keyUrl: 'https://freesound.org/apiv2/apply/',
  previewHosts: PREVIEW_HOSTS,
  attribution: null,

  async search({ query, category, page, secrets, http }) {
    if (!FILTER[category]) return { items: [], hasMore: false };
    const token = await secrets.get('freesound', 'clientSecret');
    if (!token) throw missingKey('freesound');
    const url = `${SEARCH_URL}?${qs({
      query, page, page_size: PAGE_SIZE, fields: FIELDS, token, filter: FILTER[category],
    })}`;
    const data = await http.getJson(url);
    const items = ((data && data.results) || []).map((s) => toResult(s, category)).filter(Boolean);
    return { items, hasMore: !!(data && data.next) };
  },
};
