'use strict';

// Jamendo API v3.0: https://developer.jamendo.com/v3.0/tracks
// The client id goes in the query string. Jamendo's own rule is that a track may be
// downloaded only when `audiodownload_allowed` is true; the others are dropped.

const { fromCc } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, rendition, withCredit, result, missingKey,
} = require('./util');

const TRACKS_URL = 'https://api.jamendo.com/v3.0/tracks/';
const PREVIEW_HOSTS = ['prod-1.storage.jamendo.com', 'usercontent.jamendo.com'];
const INVALID_CLIENT_CODE = 5;

// `waveform` is a JSON string, {"peaks": [numbers]}; anything else is no waveform.
function peaksOf(waveform) {
  try {
    const peaks = JSON.parse(waveform).peaks;
    if (Array.isArray(peaks) && peaks.length && peaks.every((p) => typeof p === 'number' && Number.isFinite(p))) {
      return { kind: 'peaks', peaks };
    }
  } catch (e) {
    // not JSON
  }
  return null;
}

function toResult(t) {
  if (!t || t.id == null || !t.audiodownload_allowed) return null;
  const download = typeof t.audiodownload === 'string' && t.audiodownload.startsWith('https://') ? t.audiodownload : '';
  if (!download) return null;
  const id = String(t.id);
  const title = text(t.name) || `Jamendo track ${id}`;
  const creator = text(t.artist_name);
  const audio = onHosts(t.audio, PREVIEW_HOSTS);
  return result({
    source: 'jamendo', sourceId: id, category: 'music', title, creator,
    creatorUrl: t.artist_id ? `https://www.jamendo.com/artist/${encodeURIComponent(t.artist_id)}` : '',
    sourceUrl: text(t.shareurl, 500) || `https://www.jamendo.com/track/${encodeURIComponent(id)}`,
    thumbnail: onHosts(t.image, PREVIEW_HOSTS) || onHosts(t.album_image, PREVIEW_HOSTS),
    preview: audio ? { kind: 'audio', url: audio } : null,
    waveform: peaksOf(t.waveform),
    duration: num(t.duration),
    licence: withCredit(fromCc(t.license_ccurl), { title, creator, sourceName: 'Jamendo' }),
    // audioformat=mp32 asks for the VBR MP3 download.
    renditions: [rendition({ id: 'mp3', label: 'MP3', url: download, ext: 'mp3' })],
  });
}

module.exports = {
  id: 'jamendo',
  name: 'Jamendo',
  categories: ['music'],
  keyFields: ['clientId'],
  requiredKeys: ['clientId'],
  keyUrl: 'https://devportal.jamendo.com/',
  previewHosts: PREVIEW_HOSTS,
  attribution: 'Music provided by Jamendo',

  async search({ query, category, page, secrets, http }) {
    if (category !== 'music') return { items: [], hasMore: false };
    const clientId = await secrets.get('jamendo', 'clientId');
    if (!clientId) throw missingKey('jamendo');
    const url = `${TRACKS_URL}?${qs({
      client_id: clientId, format: 'json', limit: PAGE_SIZE, offset: Math.max(0, (page - 1) * PAGE_SIZE),
      search: query, include: 'licenses', audioformat: 'mp32',
    })}`;
    const data = await http.getJson(url);
    const headers = (data && data.headers) || {};
    if (headers.status && headers.status !== 'success') {
      const code = headers.code === INVALID_CLIENT_CODE ? 'KEY_REJECTED' : 'BAD_JSON';
      throw Object.assign(new Error('Jamendo rejected the request'), { code });
    }
    const rows = Array.isArray(data && data.results) ? data.results : [];
    return { items: rows.map(toResult).filter(Boolean), hasMore: rows.length >= PAGE_SIZE };
  },
};
