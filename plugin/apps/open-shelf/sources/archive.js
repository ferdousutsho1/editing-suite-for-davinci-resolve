'use strict';

// Internet Archive: search https://archive.org/advancedsearch.php, then one metadata read per
// hit (https://archive.org/developers/md-read.html) for the item's files. No key.
// Only two collections are searched, both public-domain leaning: Prelinger (video) and
// Musopen (music). The licence is whatever the item says (`licenseurl`), else unknown.

const { fromCc } = require('../licence');
const {
  PAGE_SIZE, text, num, qs, onHosts, extOf, rendition, withCredit, result, first, seconds, mapLimit,
} = require('./util');

const SEARCH_URL = 'https://archive.org/advancedsearch.php';
const PREVIEW_HOSTS = ['archive.org'];
const LOOKUP_CONCURRENCY = 6;
const SCOPE = {
  video: 'collection:(prelinger) AND mediatype:(movies)',
  music: 'collection:(musopen) AND mediatype:(audio)',
};
const FIELDS = ['identifier', 'title', 'creator', 'licenseurl'];
const FORMATS = {
  video: new Set(['h.264', 'MPEG4', '512Kb MPEG4']),
  music: new Set(['VBR MP3', 'Flac', 'Ogg Vorbis']),
};

// The query goes into a Lucene expression. Its operators and grouping are removed so that it
// stays one parenthesised clause and cannot reach outside the collection.
function cleanQuery(query) {
  return String(query == null ? '' : query).replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ').replace(/\s+/g, ' ').trim();
}

const downloadUrl = (id, name) => `https://archive.org/download/${encodeURIComponent(id)}/${
  String(name).split('/').map(encodeURIComponent).join('/')}`;

function renditionsFrom(files, id, category) {
  const wanted = FORMATS[category];
  return (Array.isArray(files) ? files : [])
    .filter((f) => f && typeof f.name === 'string' && wanted.has(f.format))
    .map((f) => {
      const width = num(Number(f.width)) || null;
      const height = num(Number(f.height)) || null;
      const url = downloadUrl(id, f.name);
      return {
        file: f,
        rendition: rendition({
          id: f.name,
          label: [f.format, width && height ? `${width}×${height}` : ''].filter(Boolean).join(' · '),
          url, ext: extOf(url, 'bin'), width, height, sizeBytes: Number(f.size),
        }),
      };
    })
    .sort((a, b) => (b.rendition.sizeBytes || 0) - (a.rendition.sizeBytes || 0));
}

// A video previews as its smallest file; music as an mp3 if there is one, else the smallest.
function previewFor(renditions, category) {
  const usable = renditions.filter((r) => onHosts(r.url, PREVIEW_HOSTS));
  const smallest = [...usable].reverse()[0];
  if (category === 'video') return smallest ? { kind: 'video', url: smallest.url } : null;
  const pick = usable.find((r) => r.ext === 'mp3') || smallest;
  return pick ? { kind: 'audio', url: pick.url } : null;
}

async function toResult(doc, category, http) {
  if (!doc || typeof doc.identifier !== 'string' || !doc.identifier) return null;
  const id = doc.identifier;
  const meta = await http.getJson(`https://archive.org/metadata/${encodeURIComponent(id)}`);
  const found = renditionsFrom(meta && meta.files, id, category);
  if (!found.length) return null;
  const renditions = found.map((x) => x.rendition);
  const best = found[0];
  const title = text(first(doc.title)) || `Internet Archive ${id}`;
  const creator = text(first(doc.creator));
  return result({
    source: 'archive', sourceId: id, category, title, creator,
    sourceUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
    thumbnail: `https://archive.org/services/img/${encodeURIComponent(id)}`,
    preview: previewFor(renditions, category),
    duration: seconds(best.file.length),
    width: best.rendition.width, height: best.rendition.height,
    licence: withCredit(fromCc(first(doc.licenseurl)), { title, creator, sourceName: 'Internet Archive' }),
    renditions,
  });
}

module.exports = {
  id: 'archive',
  name: 'Internet Archive',
  categories: ['video', 'music'],
  keyFields: [],
  requiredKeys: [],
  keyUrl: '',
  previewHosts: PREVIEW_HOSTS,
  attribution: null,

  async search({ query, category, page, http }) {
    const scope = SCOPE[category];
    const q = cleanQuery(query);
    if (!scope || !q) return { items: [], hasMore: false };
    // `fl[]` repeats, which qs() (one value a key) can't say.
    const fields = FIELDS.map((f) => `fl[]=${f}`).join('&');
    const url = `${SEARCH_URL}?${qs({ q: `(${q}) AND ${scope}` })}&${fields}&${qs({
      rows: PAGE_SIZE, page, output: 'json',
    })}`;
    const data = await http.getJson(url);
    const response = (data && data.response) || {};
    const docs = Array.isArray(response.docs) ? response.docs : [];
    const outcomes = await mapLimit(docs, LOOKUP_CONCURRENCY, (doc) => toResult(doc, category, http));
    const items = outcomes.filter((o) => o.value).map((o) => o.value);
    // A lost lookup drops its item; if none could be read, say why instead of "no results".
    if (!items.length && outcomes.length && outcomes.every((o) => o.error)) throw outcomes[0].error;
    return { items, hasMore: page * PAGE_SIZE < (num(response.numFound) || 0) };
  },
};
