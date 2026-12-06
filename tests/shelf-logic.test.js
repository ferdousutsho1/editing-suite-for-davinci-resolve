'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../plugin/ui/apps/open-shelf/shelf-logic');
const { classify } = require('../plugin/apps/open-shelf/licence');

const card = (source, id, extra) => ({ resultId: `${source}:${id}`, source, sourceId: String(id), ...extra });

// ---- mergePage ----------------------------------------------------------------------

test('mergePage appends items and drops a resultId it already has', () => {
  let s = L.mergePage(L.emptyState(), {
    items: [card('pexels', 1), card('nasa', 2)],
    cursor: { pexels: { page: 2, skip: 0 }, nasa: { page: 2, skip: 0 } },
    status: { pexels: 'ok', nasa: 'ok' },
  });
  s = L.mergePage(s, {
    items: [card('pexels', 1), card('pexels', 3)],
    cursor: { pexels: { page: 3, skip: 0 }, nasa: { page: 2, skip: 0 } },
    status: { pexels: 'ok', nasa: 'ok' },
  });
  assert.deepEqual(s.items.map((i) => i.resultId), ['pexels:1', 'nasa:2', 'pexels:3']);
  assert.equal(s.added, 1);
  assert.deepEqual(s.counts, { pexels: 2, nasa: 1 });
  assert.equal(s.done, false);
});

test('mergePage does not change the state it was given', () => {
  const before = L.emptyState();
  L.mergePage(before, { items: [card('pexels', 1)], cursor: null, status: { pexels: 'ok' } });
  assert.equal(before.items.length, 0);
  assert.deepEqual(before.counts, {});
});

test('mergePage sets done only when every source is exhausted or errored', () => {
  // One source has more, one is finished: not done.
  let s = L.mergePage(L.emptyState(), {
    items: [card('pexels', 1)],
    cursor: { pexels: { page: 2, skip: 0 }, nasa: { done: true } },
    status: { pexels: 'ok', nasa: 'ok' },
  });
  assert.equal(s.done, false);
  // A rate-limited source keeps the cursor alive, but every source is now finished or failing.
  s = L.mergePage(s, {
    items: [],
    cursor: { pexels: { page: 2, skip: 0 }, nasa: { done: true } },
    status: { pexels: { error: 'RATE_LIMITED', message: 'Rate limited — try again in a minute' }, nasa: 'exhausted' },
  });
  assert.equal(s.done, true);
  assert.ok(s.cursor, 'the cursor is kept, so Load more can try again');
  // A source switched off or without a key counts as finished too.
  s = L.mergePage(L.emptyState(), {
    items: [card('pexels', 1)],
    cursor: { pexels: { page: 2, skip: 0 }, pixabay: { page: 1, skip: 0 }, nasa: { page: 1, skip: 0 } },
    status: { pexels: 'ok', pixabay: { error: 'NO_KEY', message: 'Add a key in Settings' }, nasa: 'off' },
  });
  assert.equal(s.done, false);
  // No cursor at all: the aggregator has nothing more.
  s = L.mergePage(L.emptyState(), { items: [card('pexels', 1)], cursor: null, status: { pexels: 'ok' } });
  assert.equal(s.done, true);
});

test('loadMode: auto-loads only while pages bring new items (R11), else a button, else nothing', () => {
  const more = { pexels: { page: 2, skip: 0 } };
  let s = L.mergePage(L.emptyState(), { items: [card('pexels', 1)], cursor: more, status: { pexels: 'ok' } });
  assert.equal(L.loadMode(s), 'auto');
  // A page with nothing new (a source keeps failing, so the cursor stays alive): stop auto-loading.
  s = L.mergePage(s, { items: [card('pexels', 1)], cursor: more, status: { pexels: 'ok' } });
  assert.equal(s.added, 0);
  assert.equal(L.loadMode(s), 'button');
  // Every source failed: done, but the cursor is still there to try again.
  s = L.mergePage(s, { items: [], cursor: more, status: { pexels: { error: 'TIMEOUT', message: 'Took too long' } } });
  assert.equal(L.loadMode(s), 'button');
  s = L.mergePage(s, { items: [card('pexels', 2)], cursor: null, status: { pexels: 'ok' } });
  assert.equal(L.loadMode(s), 'none');
  assert.equal(L.loadMode(L.emptyState()), 'none');
});

// ---- chipFor -------------------------------------------------------------------------

const openverse = { id: 'openverse', name: 'Openverse', enabled: true };

test('chipFor: rate limited is a warning with the aggregator wording', () => {
  const c = L.chipFor(openverse, { error: 'RATE_LIMITED' });
  assert.equal(c.tone, 'warn');
  assert.equal(c.label, 'Rate limited — try again in a minute');
  assert.match(c.title, /Openverse/);
});

test('chipFor: ok, a missing key, off in Settings, other errors', () => {
  assert.deepEqual(L.chipFor(openverse, 'ok'), { label: '', tone: 'ok', title: 'Openverse', inactive: false });
  assert.deepEqual(L.chipFor(openverse, undefined), { label: '', tone: 'ok', title: 'Openverse', inactive: false });
  const key = L.chipFor({ id: 'pixabay', name: 'Pixabay' }, { error: 'NO_KEY', message: 'Add a key in Settings' });
  assert.equal(key.label, 'Add a key in Settings');
  assert.equal(key.tone, 'off');
  assert.equal(key.inactive, true);
  const off = L.chipFor({ id: 'nasa', name: 'NASA Images', enabled: false }, undefined);
  assert.equal(off.tone, 'off');
  assert.equal(off.inactive, true);
  assert.equal(L.chipFor(openverse, 'off').inactive, true);
  const bad = L.chipFor(openverse, { error: 'KEY_REJECTED', message: 'Key rejected' });
  assert.equal(bad.tone, 'error');
  assert.equal(bad.label, 'Key rejected');
  assert.equal(L.chipFor(openverse, { error: 'ERROR' }).label, "Couldn't reach Openverse");
  assert.equal(L.chipFor(openverse, { error: 'TIMEOUT', message: 'Took too long' }).tone, 'warn');
});

test('chipFor: "No results" for a source with nothing while others had items (R12)', () => {
  const none = L.chipFor(openverse, 'ok', { count: 0, total: 12 });
  assert.equal(none.label, 'No results');
  assert.equal(none.tone, 'off');
  assert.equal(none.inactive, false);
  assert.equal(L.chipFor(openverse, 'exhausted', { count: 0, total: 3 }).label, 'No results');
  assert.equal(L.chipFor(openverse, 'ok', { count: 0, total: 0 }).label, '');
  assert.equal(L.chipFor(openverse, 'ok', { count: 4, total: 12 }).label, '');
});

// ---- badges and licences -------------------------------------------------------------

test('badgeFor is licence.js classify; no licence at all is "Licence unclear"', () => {
  const cc0 = { code: 'cc0', commercialOk: true, derivativesOk: true, creditRequired: false };
  const by = { code: 'cc-by', commercialOk: true, derivativesOk: true, creditRequired: true };
  const nc = { code: 'giphy', commercialOk: false, derivativesOk: false, creditRequired: false };
  for (const l of [cc0, by, nc]) assert.deepEqual(L.badgeFor(l), classify(l));
  assert.deepEqual(L.badgeFor(null), { badge: 'nc', label: 'Licence unclear' });
  assert.equal(L.BADGE_SHORT.free, 'No credit');
  assert.equal(L.BADGE_SHORT.credit, 'Credit');
  assert.equal(L.BADGE_SHORT.nc, 'Non-commercial');
});

test('licenceText says what the badge allows', () => {
  assert.match(L.licenceText({ code: 'cc0', commercialOk: true, derivativesOk: true }), /No credit needed/);
  assert.match(L.licenceText({ code: 'cc-by', commercialOk: true, derivativesOk: true, creditRequired: true }), /credit/i);
  assert.match(L.licenceText({ code: 'giphy', commercialOk: false }), /non-commercial/i);
  assert.match(L.licenceText({ code: 'cc-by-nd', commercialOk: true, derivativesOk: false, creditRequired: true }), /unchanged/i);
  assert.match(L.licenceText(null), /couldn't be confirmed/);
});

// ---- shouldLoadMore ------------------------------------------------------------------

test('shouldLoadMore: within 600 px of the bottom, not while loading or done', () => {
  assert.equal(L.shouldLoadMore(500, 400, false, false), true);
  assert.equal(L.shouldLoadMore(500, 400, true, false), false);
  assert.equal(L.shouldLoadMore(500, 400, false, true), false);
  assert.equal(L.shouldLoadMore(1000, 400, false, false), true);
  assert.equal(L.shouldLoadMore(1001, 400, false, false), false);
  assert.equal(L.shouldLoadMore(NaN, 400, false, false), false);
});

// ---- renditions ----------------------------------------------------------------------

test('renditionLabel: size, rate and file size, parts dropped when unknown', () => {
  assert.equal(L.renditionLabel({ width: 3840, height: 2160, fps: 25, sizeBytes: 120e6 }), '3840×2160 · 25 fps · ~120 MB');
  assert.equal(L.renditionLabel({ width: 1920, height: 1080, fps: 30 }), '1920×1080 · 30 fps');
  assert.equal(L.renditionLabel({ width: 1920, height: 1080, fps: 29.97, sizeBytes: null }), '1920×1080 · 29.97 fps');
  assert.equal(L.renditionLabel({ label: 'MP3', sizeBytes: 4.2e6 }), 'MP3 · ~4.2 MB');
  assert.equal(L.renditionLabel({ label: 'Original file' }), 'Original file');
  assert.equal(L.renditionLabel({}), '');
});

test('orderRenditions: GIPHY gif first and webp last (R18); others keep their order', () => {
  const giphy = [{ id: 'webp', ext: 'webp' }, { id: 'mp4', ext: 'mp4' }, { id: 'gif', ext: 'gif' }];
  assert.deepEqual(L.orderRenditions('gif', giphy).map((r) => r.id), ['gif', 'mp4', 'webp']);
  assert.deepEqual(L.orderRenditions('sticker', [{ id: 'webp', ext: 'webp' }, { id: 'gif', ext: 'gif' }]).map((r) => r.id), ['gif', 'webp']);
  const pexels = [{ id: 'a', ext: 'mp4' }, { id: 'b', ext: 'mp4' }];
  assert.deepEqual(L.orderRenditions('video', pexels).map((r) => r.id), ['a', 'b']);
  assert.deepEqual(L.orderRenditions('image', [{ id: 'w', ext: 'webp' }, { id: 'j', ext: 'jpg' }]).map((r) => r.id), ['w', 'j']);
});

test('defaultRendition: gif for GIPHY, the biggest up to 1080p for video, else the first usable', () => {
  const giphy = L.orderRenditions('gif', [{ id: 'webp', ext: 'webp' }, { id: 'gif', ext: 'gif' }, { id: 'mp4', ext: 'mp4' }]);
  assert.equal(L.defaultRendition('gif', giphy), 'gif');
  const video = [
    { id: '4k', width: 3840, height: 2160 }, { id: 'hd', width: 1920, height: 1080 }, { id: 'sd', width: 1280, height: 720 },
  ];
  assert.equal(L.defaultRendition('video', video), 'hd');
  assert.equal(L.defaultRendition('video', [{ id: 'p', width: 1080, height: 1920 }, { id: 'q', width: 720, height: 1280 }]), 'p');
  assert.equal(L.defaultRendition('video', [{ id: 'only4k', width: 3840, height: 2160 }]), 'only4k');
  const sounds = [{ id: 'original', auth: 'freesound' }, { id: 'preview-hq' }];
  assert.equal(L.defaultRendition('sfx', sounds, { loggedIn: false }), 'preview-hq');
  assert.equal(L.defaultRendition('sfx', sounds, { loggedIn: true }), 'original');
  assert.equal(L.defaultRendition('sfx', []), null);
});

test('downloadLabel names what is downloaded', () => {
  assert.equal(L.downloadLabel('video', { width: 3840, height: 2160 }), 'Download 2160p');
  assert.equal(L.downloadLabel('video', { width: 1080, height: 1920 }), 'Download 1080p');
  assert.equal(L.downloadLabel('image', { width: 4000, height: 3000, ext: 'jpg' }), 'Download 4000×3000');
  assert.equal(L.downloadLabel('gif', { ext: 'gif', width: 480, height: 270 }), 'Download GIF');
  assert.equal(L.downloadLabel('music', { ext: 'mp3' }), 'Download MP3');
  assert.equal(L.downloadLabel('music', null), 'Download');
});

// ---- filters, tabs, folders ----------------------------------------------------------

test('the tabs are the six Open Shelf categories, in order', () => {
  assert.deepEqual(L.CATEGORIES.map((c) => c[0]), ['music', 'sfx', 'video', 'image', 'gif', 'sticker']);
  assert.equal(L.isAudio('music'), true);
  assert.equal(L.isAudio('sfx'), true);
  assert.equal(L.isAudio('gif'), false);
});

test('buildFilters turns the selects into the search request filters', () => {
  assert.deepEqual(L.buildFilters('sfx', { licence: 'any', length: 'any' }), {});
  assert.deepEqual(L.buildFilters('sfx', { licence: 'free', length: 'short' }), { badge: 'free', maxSec: 3 });
  assert.deepEqual(L.buildFilters('sfx', { length: 'mid' }), { minSec: 3, maxSec: 30 });
  assert.deepEqual(L.buildFilters('music', { length: 'long' }), { minSec: 180 });
  assert.deepEqual(L.buildFilters('image', { length: 'short', orientation: 'portrait' }), { orientation: 'portrait' });
  assert.deepEqual(L.buildFilters('music', { orientation: 'portrait' }), {});
  assert.equal(L.filterOptions('image').lengths, null);
  assert.equal(L.filterOptions('music').orientation, false);
  assert.equal(L.filterOptions('video').orientation, true);
});

test('searchKey ignores source order', () => {
  const a = L.searchKey({ query: 'rain', category: 'sfx', sourceIds: ['a', 'b'], filters: { badge: 'free' } });
  const b = L.searchKey({ query: 'rain', category: 'sfx', sourceIds: ['b', 'a'], filters: { badge: 'free' } });
  assert.equal(a, b);
  assert.notEqual(a, L.searchKey({ query: 'rain', category: 'music', sourceIds: ['a', 'b'], filters: { badge: 'free' } }));
});

test('whereText says where the file goes', () => {
  assert.equal(L.whereText('global', 'video', 'C:\\Users\\me\\Documents\\Editing Suite\\Shared'),
    'C:\\Users\\me\\Documents\\Editing Suite\\Shared\\Open Shelf\\Videos — reusable in every project');
  assert.equal(L.whereText('project', 'sfx', 'X'), "Open Shelf\\SFX in this project's folder — this project only");
});

// ---- cards ---------------------------------------------------------------------------

test('durationBadge: the length, else GIF / Sticker, else nothing', () => {
  assert.equal(L.durationBadge({ duration: 18, category: 'video' }), '0:18');
  assert.equal(L.durationBadge({ duration: null, category: 'gif' }), 'GIF');
  assert.equal(L.durationBadge({ category: 'sticker' }), 'Sticker');
  assert.equal(L.durationBadge({ category: 'image' }), '');
});

test('bars: peaks down-sampled to n bars between 0 and 1', () => {
  const b = L.bars([0, 0.5, -1, 0.25], 2);
  assert.deepEqual(b, [0.5, 1]);
  assert.equal(L.bars([], 10).length, 0);
  assert.equal(L.bars([0.1, 0.2], 10).length, 2);
  assert.deepEqual(L.bars([0, 0, 0], 3), [0, 0, 0]);
});


// ---- Browse sites, paste a link, the capture dialog (Task 18) ---------------------------

test('BROWSE_SITES lists exactly the sites browse.js opens, by id', () => {
  const { BROWSE_SITES } = require('../plugin/apps/open-shelf/browse');
  assert.deepEqual(L.BROWSE_SITES.map((s) => s[0]).sort(), Object.keys(BROWSE_SITES).sort());
  L.BROWSE_SITES.forEach((s) => assert.equal(s[1], BROWSE_SITES[s[0]].title));
});

test('browseMenuSites: the menu rows for the site ids main says are available, in menu order', () => {
  assert.deepEqual(L.browseMenuSites(['tenor', 'pixabay-music', 'nope']), [['pixabay-music', 'Pixabay Music'], ['tenor', 'Tenor']]);
  assert.deepEqual(L.browseMenuSites([]), []);
  assert.deepEqual(L.browseMenuSites(null).map((s) => s[0]), L.BROWSE_SITES.filter((s) => s[0] !== 'lottiefiles').map((s) => s[0]),
    'no answer from main: every site but LottieFiles');
});

test('captureDismissal: only Discard deletes a capture; Esc keeps it for later; the scrim does nothing', () => {
  assert.equal(L.captureDismissal('scrim', 'capture'), 'none');
  assert.equal(L.captureDismissal('scrim', 'paste'), 'none');
  assert.equal(L.captureDismissal('escape', 'capture'), 'keep');
  assert.equal(L.captureDismissal('escape', 'paste'), 'close');
  assert.equal(L.captureDismissal('discard', 'capture'), 'discard');
  assert.equal(L.captureDismissal('discard', 'paste'), 'close');
});

test('linkGuess: an https media link gives a category and a title from its file name', () => {
  assert.deepEqual(L.linkGuess('https://cdn.example.com/a/summer-vibes.mp3'), { https: true, ext: 'mp3', category: 'music', title: 'summer-vibes', fileName: 'summer-vibes.mp3' });
  assert.equal(L.linkGuess(' https://x.example/clip.MP4?x=1 ').category, 'video');
  assert.equal(L.linkGuess('https://x.example/funny.gif').category, 'gif');
  assert.equal(L.linkGuess('https://x.example/photo.jpeg').category, 'image');
  assert.equal(L.linkGuess('https://x.example/anim.lottie').category, 'sticker');
  assert.equal(L.linkGuess('https://x.example/My%20Song.wav').title, 'My Song');
  assert.deepEqual(L.linkGuess('https://x.example/page'), { https: true, ext: '', category: null, title: 'page', fileName: 'page' });
  assert.equal(L.linkGuess('http://x.example/a.mp3').https, false);
  assert.equal(L.linkGuess('not a link'), null);
  assert.equal(L.linkGuess(''), null);
});

test('licenceChoices: the usual licences, the suggested one added, Other / unclear last', () => {
  const codes = L.licenceChoices('pixabay').map((c) => c.code);
  assert.deepEqual(codes, ['pixabay', 'pexels', 'cc0', 'cc-by', 'cc-by-sa', 'cc-by-nc', 'tenor', 'unknown']);
  const withLottie = L.licenceChoices('lottie-simple').map((c) => c.code);
  assert.deepEqual(withLottie.slice(-2), ['lottie-simple', 'unknown']);
  assert.equal(L.licenceChoices('nonsense').length, 8);
  assert.equal(L.licenceChoices('pexels').length, 8);
  const byCode = Object.fromEntries(L.licenceChoices().map((c) => [c.code, c]));
  assert.equal(byCode.pixabay.label, 'Pixabay Content License — no credit needed');
  assert.equal(byCode['cc-by'].label, 'CC BY 4.0 — credit required');
  assert.equal(byCode['cc-by-nc'].label, 'CC BY-NC 4.0 — non-commercial');
  assert.equal(byCode.tenor.label, 'Tenor (non-commercial only)');
  assert.equal(byCode.unknown.label, 'Other / unclear');
  // The value sent to openshelf:ingest is a code ipc.js accepts (by, cc0, pixabay...).
  assert.equal(byCode['cc-by'].value, 'by');
  assert.equal(byCode.pixabay.value, 'pixabay');
  assert.equal(byCode.pexels.label, 'Pexels License — no credit needed');
});

test('creditItems: the credit lines the panel lists and the Credits button counts', () => {
  assert.deepEqual(L.creditItems({ lines: [{ text: 'A', category: 'music' }, { text: '  ' }, { text: 'B', category: null }, 'C', null, { text: 5 }] }), [
    { text: 'A', category: 'music', label: 'Music' },
    { text: 'B', category: null, label: '' },
    { text: 'C', category: null, label: '' },
  ]);
  assert.deepEqual(L.creditItems(null), []);
  assert.deepEqual(L.creditItems({ lines: 'x' }), []);
});

test('ncWarning: the non-commercial items placed in this project, in one sentence', () => {
  assert.equal(L.ncWarning([]), '');
  assert.equal(L.ncWarning([{ title: 'Thumbs up reaction', source: 'GIPHY' }]),
    '1 non-commercial item is also on the timeline (red marker): “Thumbs up reaction” from GIPHY. Swap it out before using this video commercially.');
  assert.equal(L.ncWarning([{ title: 'A', source: 'GIPHY' }, { title: 'B', source: 'Tenor' }, { title: 'C', source: '' }]),
    '3 non-commercial items are also on the timeline (red markers): “A” from GIPHY, “B” from Tenor, “C”. Swap them out before using this video commercially.');
});
