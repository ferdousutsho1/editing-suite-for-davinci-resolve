'use strict';

// YouTube search for Clip Grabber, through yt-dlp (no API key, no scraping of our own).

const proc = require('../../core/proc');
const { commonArgs, friendlyError, errorCode } = require('./ytdlp');

const PAGE_SIZE = 20;
const SEARCH_TIMEOUT_MS = 30000;
// YouTube's "Creative Commons" results filter.
const CC_FILTER = 'EgIwAQ%3D%3D';
const MAX_PAGE = 10;
const MAX_QUERY_LENGTH = 200;
const SHORT_MAX_SEC = 240;
const MEDIUM_MAX_SEC = 1200;

function buildSearchTarget(query, { cc = false, count = PAGE_SIZE } = {}) {
  const q = String(query == null ? '' : query).trim();
  if (!q) throw new Error('EMPTY_QUERY');
  if (q.length > MAX_QUERY_LENGTH) throw new Error('QUERY_TOO_LONG');
  if (cc) return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=${CC_FILTER}`;
  return `ytsearch${count}:${q}`;
}

function buildSearchArgs(target, { count = PAGE_SIZE, tools } = {}) {
  const args = [...commonArgs(tools, { listing: true }), '--flat-playlist', '-J'];
  // ytsearchN already carries its count; a results URL needs it spelled out.
  if (/^https?:\/\//i.test(target)) args.push('--playlist-end', String(count));
  args.push(target);
  return args;
}

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

// Only YouTube's own image hosts; the renderer loads these URLs.
function isTrustedThumbnail(url) {
  if (typeof url !== 'string') return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && /\.(ytimg|ggpht)\.com$/i.test(u.hostname);
}

function pickThumbnail(entry) {
  const list = Array.isArray(entry.thumbnails) ? entry.thumbnails : [];
  let best = null;
  let bestArea = -1;
  for (const t of list) {
    if (!t || !isTrustedThumbnail(t.url)) continue;
    const area = (Number(t.width) || 0) * (Number(t.height) || 0);
    // >= so that, without sizes, the last (YouTube lists them small to large) wins.
    if (area >= bestArea) { best = t.url; bestArea = area; }
  }
  return best || `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`;
}

const numberOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function parseSearchResults(json) {
  const entries = json && Array.isArray(json.entries) ? json.entries : [];
  const seen = new Set();
  const results = [];
  for (const e of entries) {
    if (!e || typeof e.id !== 'string' || !ID_RE.test(e.id)) continue;
    // The same video can come back as /watch and again as /shorts.
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    results.push({
      videoId: e.id,
      url: typeof e.url === 'string' && e.url ? e.url : `https://www.youtube.com/watch?v=${e.id}`,
      title: e.title || '',
      channel: e.channel || e.uploader || '',
      duration: numberOrNull(e.duration),
      thumbnail: pickThumbnail(e),
      views: numberOrNull(e.view_count),
    });
  }
  return results;
}

function filterByDuration(results, filter = 'any') {
  if (filter === 'any' || !filter) return results;
  return results.filter((r) => {
    const d = r.duration;
    if (d === null || d === undefined) return false;
    if (filter === 'short') return d < SHORT_MAX_SEC;
    if (filter === 'medium') return d >= SHORT_MAX_SEC && d <= MEDIUM_MAX_SEC;
    if (filter === 'long') return d > MEDIUM_MAX_SEC;
    return true;
  });
}

// Page N asks yt-dlp for the first 20*N results and returns only the newest 20;
// YouTube has no cursor we can hand to yt-dlp, so earlier pages are refetched.
async function search(
  { query, cc = false, page = 1 } = {},
  tools,
  { run = proc.run, signal, timeoutMs = SEARCH_TIMEOUT_MS } = {},
) {
  const pageNo = page === undefined || page === null ? 1 : page;
  if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > MAX_PAGE) throw new Error('BAD_PAGE');
  const count = PAGE_SIZE * pageNo;
  const target = buildSearchTarget(query, { cc, count });

  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  let r;
  try {
    r = await run(tools.ytdlp, buildSearchArgs(target, { count, tools }), { signal: ac.signal });
  } catch (err) {
    if (timedOut && !(signal && signal.aborted)) {
      const err = new Error('The search took too long. Check your connection and try again.');
      err.code = 'SEARCH_TIMEOUT';
      throw err;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  if (r.code !== 0) {
    const err = new Error(friendlyError(r.stderr));
    const code = errorCode(r.stderr);
    if (code) err.code = code;
    throw err;
  }
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    throw new Error('yt-dlp returned data that could not be read.');
  }
  const raw = json && Array.isArray(json.entries) ? json.entries : [];
  const all = parseSearchResults({ entries: raw });
  // Skip what earlier pages showed. Counted on the parsed prefix, not 20*(page-1):
  // entries dropped from earlier pages must not make this page skip real results.
  const skip = parseSearchResults({ entries: raw.slice(0, PAGE_SIZE * (pageNo - 1)) }).length;
  return {
    results: all.slice(skip),
    // Raw entry count: dropped (id-less / duplicate) entries must not end paging early.
    hasMore: raw.length === count,
  };
}

module.exports = {
  PAGE_SIZE,
  MAX_PAGE,
  MAX_QUERY_LENGTH,
  buildSearchTarget,
  buildSearchArgs,
  parseSearchResults,
  filterByDuration,
  search,
};
