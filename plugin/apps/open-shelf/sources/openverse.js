'use strict';

// Openverse API: https://api.openverse.org/v1/ (Swagger docs at the same address).
// Works without a key. With a client id and secret it exchanges them for a bearer token
// (client_credentials), which lifts the anonymous limit of 20 results a page.

const { fromCc } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, extOf, rendition, withCredit, result,
} = require('./util');

const API = 'https://api.openverse.org/v1';
const TOKEN_URL = `${API}/auth_tokens/token/`;
const PREVIEW_HOSTS = ['api.openverse.org'];
const ANONYMOUS_PAGE_SIZE = 20; // above this the API answers 401 to an anonymous request
const TOKEN_MARGIN_MS = 60 * 1000;
const AUDIO_CATEGORY = { music: 'music', sfx: 'sound_effect' };

// One token at a time, in memory only: never written to disk, and gone with the process.
let token = null; // {clientId, clientSecret, value, expiresAt}

async function bearer(secrets, http) {
  const clientId = await secrets.get('openverse', 'clientId');
  const clientSecret = await secrets.get('openverse', 'clientSecret');
  if (!clientId || !clientSecret) return null;
  if (token && token.clientId === clientId && token.clientSecret === clientSecret && Date.now() < token.expiresAt) {
    return token.value;
  }
  token = null;
  const reply = await http.postForm(TOKEN_URL, {
    grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret,
  });
  if (!reply || typeof reply.access_token !== 'string' || !reply.access_token) {
    throw Object.assign(new Error('Key rejected'), { code: 'KEY_REJECTED' });
  }
  const lifetimeMs = (num(Number(reply.expires_in)) || 0) * 1000;
  token = {
    clientId, clientSecret, value: reply.access_token, expiresAt: Date.now() + lifetimeMs - TOKEN_MARGIN_MS,
  };
  return token.value;
}

// Audio previews are only allowed from hosts another adapter already lists for the CSP.
function knownPreviewHosts() {
  try {
    return require('./index').flatMap((a) => a.previewHosts || []);
  } catch (e) {
    return PREVIEW_HOSTS;
  }
}

function toResult(r, category) {
  if (!r || !r.id || !r.url) return null;
  const isAudio = category === 'music' || category === 'sfx';
  const title = text(r.title) || `Openverse ${isAudio ? 'audio' : 'image'} ${r.id}`;
  const creator = text(r.creator);
  const licence = fromCc(r.license, r.license_version);
  const thumbnail = onHosts(r.thumbnail, PREVIEW_HOSTS);
  let preview = null;
  if (isAudio) {
    const url = onHosts(r.url, knownPreviewHosts());
    if (url) preview = { kind: 'audio', url };
  } else if (thumbnail) {
    preview = { kind: 'image', url: thumbnail };
  }
  const seconds = num(r.duration) == null ? null : r.duration / 1000;
  return result({
    source: 'openverse', sourceId: String(r.id), category, title, creator,
    creatorUrl: text(r.creator_url, 500), sourceUrl: text(r.foreign_landing_url, 500),
    thumbnail, preview,
    waveform: isAudio ? { kind: 'lazy' } : null,
    duration: seconds, width: num(r.width), height: num(r.height),
    licence: withCredit(licence, {
      title, creator, sourceName: 'Openverse', line: licence.creditRequired ? text(r.attribution, 500) : '',
    }),
    renditions: [rendition({
      id: 'original', label: 'Original', url: r.url,
      ext: text(r.filetype, 10).toLowerCase() || extOf(r.url, isAudio ? 'mp3' : 'jpg'),
      width: r.width, height: r.height, sizeBytes: r.filesize,
    })],
  });
}

// `free` (no credit needed) can't be asked of the API; commercial use is the nearest
// server-side cut, and the aggregator does the exact filtering.
function wantsFree(filters) {
  const b = filters && filters.badge;
  const list = Array.isArray(b) ? b : [b];
  return list.length > 0 && list.every((x) => x === 'free');
}

module.exports = {
  id: 'openverse',
  name: 'Openverse',
  categories: ['image', 'gif', 'music', 'sfx'],
  keyFields: ['clientId', 'clientSecret'],
  requiredKeys: [],
  keyUrl: 'https://api.openverse.org/v1/',
  previewHosts: PREVIEW_HOSTS,
  attribution: null,

  async search({ query, category, page, filters, secrets, http }) {
    const accessToken = await bearer(secrets, http);
    const isAudio = category === 'music' || category === 'sfx';
    const params = {
      q: query, page, page_size: accessToken ? PAGE_SIZE : ANONYMOUS_PAGE_SIZE,
      license_type: wantsFree(filters) ? 'commercial' : '',
    };
    if (isAudio) params.category = AUDIO_CATEGORY[category];
    else if (category === 'gif') params.extension = 'gif';
    const url = `${API}/${isAudio ? 'audio' : 'images'}/?${qs(params)}`;

    let data;
    try {
      // Cached by URL only, so a request carrying a token must not be.
      data = await http.getJson(url, accessToken
        ? { headers: { Authorization: `Bearer ${accessToken}` }, cache: false }
        : {});
    } catch (err) {
      if (accessToken && err && err.code === 'KEY_REJECTED') token = null;
      throw err;
    }
    const items = (data.results || []).map((r) => toResult(r, category)).filter(Boolean);
    return { items, hasMore: page < (num(data.page_count) || 0) };
  },

  // The peaks (0..1) of one sound, for a card's `lazy` waveform: GET /v1/audio/{id}/waveform/
  // answers {len, points}. Anonymous; cached by URL like the searches.
  async waveform({ sourceId, http }) {
    const data = await http.getJson(`${API}/audio/${encodeURIComponent(String(sourceId))}/waveform/`);
    const points = data && Array.isArray(data.points) ? data.points : [];
    return points.filter((p) => typeof p === 'number' && Number.isFinite(p));
  },
};
