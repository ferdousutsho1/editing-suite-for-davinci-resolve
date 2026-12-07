'use strict';

// The one place Open Shelf talks to the network. Errors carry a stable `.code` and a
// message that never includes the request URL or headers: keys travel in both.

const DEFAULT_USER_AGENT = 'EditingSuite/1.0 (DaVinci Resolve workflow plugin)';
const CACHE_LIMIT = 500;
const DEFAULT_RETRY_AFTER_SEC = 60;

function httpError(code, message, extra) {
  const e = new Error(message);
  e.code = code;
  return Object.assign(e, extra);
}

// Retry-After is either a number of seconds or an HTTP date.
function parseRetryAfter(value, nowMs) {
  if (value == null || value === '') return DEFAULT_RETRY_AFTER_SEC;
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Math.max(1, Number(s));
  const when = Date.parse(s);
  if (Number.isFinite(when)) return Math.max(1, Math.ceil((when - nowMs) / 1000));
  return DEFAULT_RETRY_AFTER_SEC;
}

function errorForStatus(status, res, nowMs) {
  if (status === 429) {
    const header = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
    return httpError('RATE_LIMITED', 'HTTP 429', { status, retryAfterSec: parseRetryAfter(header, nowMs) });
  }
  if (status === 401 || status === 403) return httpError('KEY_REJECTED', `HTTP ${status}`, { status });
  if (status === 404) return httpError('NOT_FOUND', 'HTTP 404', { status });
  return httpError(`HTTP_${status}`, `HTTP ${status}`, { status });
}

function createHttp({
  fetch: fetchImpl = globalThis.fetch,
  now = Date.now,
  ttlMs = 24 * 3600e3,
  timeoutMs = 15000,
  userAgent = DEFAULT_USER_AGENT,
} = {}) {
  // LRU keyed by URL: a Map keeps insertion order, so re-inserting on a hit makes the
  // first key the least recently used.
  const cache = new Map();

  function cacheGet(url) {
    const hit = cache.get(url);
    if (!hit) return undefined;
    if (now() - hit.at >= ttlMs) {
      cache.delete(url);
      return undefined;
    }
    cache.delete(url);
    cache.set(url, hit);
    return hit;
  }

  function cacheSet(url, value) {
    cache.delete(url);
    cache.set(url, { at: now(), value });
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  }

  async function exchange(url, init) {
    const res = await fetchImpl(url, init);
    if (!res.ok) throw errorForStatus(res.status, res, now());
    try {
      return typeof res.text === 'function' ? JSON.parse(await res.text()) : await res.json();
    } catch (e) {
      throw httpError('BAD_JSON', 'Response was not valid JSON');
    }
  }

  // The timeout covers the whole exchange, body included.
  async function request(url, init) {
    const controller = new AbortController();
    let timer;
    const timedOut = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(httpError('TIMEOUT', 'No answer in time'));
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        exchange(url, { ...init, signal: controller.signal }).catch((e) => {
          if (e && e.code) throw e;
          throw httpError('NETWORK', 'Network error');
        }),
        timedOut,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function baseHeaders(extra) {
    return { 'User-Agent': userAgent, Accept: 'application/json', ...(extra || {}) };
  }

  return {
    async getJson(url, { headers, cache: useCache = true, noStore = false } = {}) {
      if (useCache) {
        const hit = cacheGet(url);
        if (hit) return hit.value;
      }
      const value = await request(url, { method: 'GET', headers: baseHeaders(headers), ...(noStore ? { cache: 'no-store' } : {}) });
      if (useCache) cacheSet(url, value);
      return value;
    },

    // A form POST (application/x-www-form-urlencoded). Never cached.
    async postForm(url, fields, { headers } = {}) {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(fields || {})) {
        if (v != null) body.append(k, String(v));
      }
      return request(url, {
        method: 'POST',
        headers: baseHeaders({ 'Content-Type': 'application/x-www-form-urlencoded', ...(headers || {}) }),
        body: body.toString(),
      });
    },
  };
}

module.exports = { createHttp };
