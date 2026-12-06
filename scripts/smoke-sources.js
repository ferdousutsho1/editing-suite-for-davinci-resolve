'use strict';

// Live smoke test of the KEYLESS Open Shelf sources: one real search per source and
// category (page 1), printed to stdout. No keys, no downloads, no writes.
//   node scripts/smoke-sources.js "ocean"
// ccMixter may fail here (its ~186 KB X-JSON header trips Node's fetch); the plugin uses
// Electron's net.fetch in production.

const { createHttp } = require('../plugin/apps/open-shelf/http');
const { classify } = require('../plugin/apps/open-shelf/licence');
const sources = require('../plugin/apps/open-shelf/sources');

const NO_SECRETS = { get: async () => null, has: () => false };
const KEYLESS = ['openverse', 'wikimedia', 'nasa', 'archive', 'ccmixter'];

async function main() {
  const query = process.argv[2];
  if (!query) {
    console.error('usage: node scripts/smoke-sources.js "<query>"');
    process.exit(2);
  }
  const http = createHttp({ fetch: globalThis.fetch });
  let failures = 0;
  for (const id of KEYLESS) {
    const src = sources.find((s) => s.id === id);
    if (!src) { console.log(`${id}: adapter missing`); failures++; continue; }
    for (const category of src.categories) {
      const label = `${id}/${category}`;
      try {
        const { items, hasMore } = await src.search({
          query, category, page: 1, filters: {}, secrets: NO_SECRETS, http,
        });
        const head = `${label}: ${items.length} result(s), hasMore=${hasMore}`;
        if (!items.length) { console.log(head); continue; }
        const f = items[0];
        const lic = f.licence || {};
        console.log(`${head} | "${f.title}" | licence=${lic.code} | badge=${classify(lic).badge} | renditions=${(f.renditions || []).length}`);
      } catch (e) {
        failures++;
        console.log(`${label}: ERROR ${e && e.code ? e.code : 'UNKNOWN'} ${e && e.message ? e.message : ''}`);
      }
    }
  }
  if (failures) process.exitCode = 1;
}

main();
