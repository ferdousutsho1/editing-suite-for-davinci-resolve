'use strict';

const { classify } = require('./licence');

const PAGE_SIZE = 30;
const RESULT_CACHE_LIMIT = 3000;

const MESSAGES = {
  RATE_LIMITED: 'Rate limited — try again in a minute',
  KEY_REJECTED: 'Key rejected',
  TIMEOUT: 'Took too long',
};

function failure(adapter, err) {
  const code = (err && typeof err.code === 'string' && err.code) || 'ERROR';
  const out = { error: code, message: MESSAGES[code] || `Couldn't reach ${adapter.name || adapter.id}` };
  if (err && typeof err.retryAfterSec === 'number') out.retryAfterSec = err.retryAfterSec;
  return out;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// A filter only applies to a result that has the thing it measures: an image has no
// duration, and audio has no orientation.
function passesFilters(item, filters, hideNonCommercial) {
  const badge = classify(item.licence).badge;
  if (hideNonCommercial && badge === 'nc') return false;
  if (filters.badge) {
    const wanted = Array.isArray(filters.badge) ? filters.badge : [filters.badge];
    if (wanted.length && !wanted.includes(badge)) return false;
  }
  if (isNum(item.duration)) {
    if (isNum(filters.minSec) && item.duration < filters.minSec) return false;
    if (isNum(filters.maxSec) && item.duration > filters.maxSec) return false;
  }
  if (filters.orientation && isNum(item.width) && isNum(item.height) && item.width > 0 && item.height > 0) {
    const o = item.width > item.height ? 'landscape' : item.width < item.height ? 'portrait' : 'square';
    if (o !== filters.orientation) return false;
  }
  return true;
}

// `sources` is the ordered list of adapters. The cursor is {[sourceId]: {page, skip}} or
// {done: true} for an exhausted source; it is opaque to callers: hand back what search()
// returned to get the next 30.
function createAggregator({ sources = [], http, secrets, settings } = {}) {
  const results = new Map(); // resultId -> Result, as an LRU

  function remember(id, item) {
    results.delete(id);
    results.set(id, item);
    while (results.size > RESULT_CACHE_LIMIT) results.delete(results.keys().next().value);
  }

  function missingKey(adapter) {
    const required = Array.isArray(adapter.requiredKeys) ? adapter.requiredKeys : adapter.keyFields || [];
    return required.some((field) => !(secrets && secrets.has(adapter.id, field)));
  }

  async function search({ query, category, sourceIds, filters, cursor } = {}) {
    const f = filters || {};
    const config = settings ? settings.get() : {};
    const hideNonCommercial = !!config.hideNonCommercial;
    const enabled = config.sources || {};
    const prior = cursor && typeof cursor === 'object' ? cursor : {};

    // A browseOnly source has no search (it is only a link in Browse sites).
    const candidates = sources.filter((s) => (
      !s.browseOnly
      && (!category || (s.categories || []).includes(category))
      && (!Array.isArray(sourceIds) || sourceIds.includes(s.id))
    ));

    const status = {};
    const asked = [];
    for (const adapter of candidates) {
      const state = prior[adapter.id] || { page: 1, skip: 0 };
      if (enabled[adapter.id] && enabled[adapter.id].enabled === false) status[adapter.id] = 'off';
      else if (state.done) status[adapter.id] = 'exhausted';
      else if (missingKey(adapter)) status[adapter.id] = { error: 'NO_KEY', message: 'Add a key in Settings' };
      else asked.push({ adapter, state });
    }

    const fetched = await Promise.all(asked.map(async ({ adapter, state }) => {
      try {
        const page = await adapter.search({
          query, category, page: state.page, filters: f, secrets, http,
        });
        if (!page || !Array.isArray(page.items)) throw new Error('Bad result');
        const usable = page.items
          .filter((item) => item && item.sourceId != null && passesFilters(item, f, hideNonCommercial))
          .slice(state.skip || 0);
        return { adapter, state, usable, hasMore: !!page.hasMore };
      } catch (err) {
        // The source keeps its page: the next call asks it again.
        status[adapter.id] = failure(adapter, err);
        return { adapter, state, failed: true };
      }
    }));

    // Round-robin in source order, up to a page, dropping duplicate ids.
    const items = [];
    const seen = new Set();
    const taken = new Map(); // adapter id -> how many of its usable items were consumed
    const queues = fetched.filter((r) => !r.failed);
    for (const r of queues) taken.set(r.adapter.id, 0);
    const position = new Map(queues.map((r) => [r.adapter.id, 0]));
    let progressed = true;
    while (items.length < PAGE_SIZE && progressed) {
      progressed = false;
      for (const r of queues) {
        if (items.length >= PAGE_SIZE) break;
        const at = position.get(r.adapter.id);
        if (at >= r.usable.length) continue;
        position.set(r.adapter.id, at + 1);
        taken.set(r.adapter.id, at + 1);
        progressed = true;
        const item = r.usable[at];
        const id = `${item.source || r.adapter.id}:${item.sourceId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        items.push(item);
        remember(id, item);
      }
    }

    // Where each source continues: the rest of this page if it wasn't used up, else the
    // next page, else done. Nothing is lost between calls.
    const next = {};
    let more = false;
    for (const adapter of candidates) {
      const r = queues.find((q) => q.adapter === adapter);
      const state = prior[adapter.id] || { page: 1, skip: 0 };
      if (!r) {
        const st = status[adapter.id];
        if (state.done) next[adapter.id] = { done: true };
        else {
          next[adapter.id] = state;
          // A failed source is retried on the next call; an off or keyless one is not waited for.
          if (st && typeof st === 'object' && st.error !== 'NO_KEY') more = true;
        }
        continue;
      }
      const used = taken.get(adapter.id);
      if (used < r.usable.length) {
        next[adapter.id] = { page: r.state.page, skip: (r.state.skip || 0) + used };
        status[adapter.id] = 'ok';
        more = true;
      } else if (r.hasMore) {
        next[adapter.id] = { page: r.state.page + 1, skip: 0 };
        status[adapter.id] = 'ok';
        more = true;
      } else {
        // The last page: 'ok' now, 'exhausted' from the next call on.
        next[adapter.id] = { done: true };
        status[adapter.id] = 'ok';
      }
    }

    return { items, cursor: more ? next : null, status };
  }

  function result(resultId) {
    const item = results.get(resultId);
    if (!item) return null;
    remember(resultId, item);
    return item;
  }

  return { search, result };
}

module.exports = { createAggregator, PAGE_SIZE };
