'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { pathToFileURL } = require('url');
const { registerOpenShelfIpc, createShelfJobRunner, createLimiter } = require('../plugin/apps/open-shelf/ipc');
const { createAggregator } = require('../plugin/apps/open-shelf/aggregator');
const { createSecrets } = require('../plugin/core/secrets');
const registry = require('../plugin/apps/open-shelf/sources');

const UI_URL = pathToFileURL(path.resolve('C:/Plugins/Editing Suite/ui/index.html')).href;
const SENDER = { senderFrame: { url: UI_URL } };
const EXPIRED = 'That result has expired — search again.';
const BAD_SEARCH = 'Invalid search request';

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').reverse().map((b) => b ^ 0x5a)),
    decryptString: (buf) => Buffer.from(Buffer.from(buf).map((b) => b ^ 0x5a)).reverse().toString('utf8'),
  };
}

const LICENCE = { code: 'cc-by', name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', creditRequired: true, commercialOk: true, derivativesOk: true, creditLine: '"Ocean" by Ann (Fake) — CC BY 4.0' };

// One fake searchable adapter ('fake') in front of the real registry's entries, so the
// renderer-facing checks run against known preview hosts.
function item(n, extra = {}) {
  return {
    source: 'fake', sourceId: String(n), category: 'video', title: `Ocean ${n}`, creator: 'Ann',
    creatorUrl: 'https://fake.example/ann', sourceUrl: `https://fake.example/v/${n}`,
    thumbnail: `https://img.fake.test/t/${n}.jpg`,
    preview: { kind: 'video', url: `https://img.fake.test/p/${n}.mp4` },
    waveform: null, duration: 12, width: 1920, height: 1080, licence: LICENCE,
    renditions: [{ id: 'hd', label: '1920×1080', url: `https://dl.fake.example/${n}.mp4`, ext: 'mp4', width: 1920, height: 1080, fps: 25, sizeBytes: 1000, auth: null }],
    ...extra,
  };
}

function setup({ items, ctx, state = {}, waveform, creditsLines = [], fakeSources, http = { getJson: async () => ({}) }, entries = {}, extraDeps = {} } = {}) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'os-ipc-'));
  const secrets = createSecrets({ safeStorage: fakeSafeStorage(), file: path.join(dir, 'secrets.json') });
  const searches = [];
  const fake = {
    id: 'fake', name: 'Fake', categories: ['video', 'image', 'music'], keyFields: ['apiKey'], requiredKeys: [],
    keyUrl: 'https://fake.example/keys', previewHosts: ['img.fake.test'], attribution: null,
    async search(args) {
      searches.push(args);
      return { items: items || [item(1)], hasMore: false };
    },
    ...(waveform ? { waveform } : {}),
  };
  const sources = fakeSources || [fake, ...registry];
  const settingsState = {
    globalRoot: 'D:/Downloads', projectFolders: {}, saveTo: 'project', sharedRoot: 'D:/Shared', sources: {}, ...state,
  };
  const settings = { get: () => settingsState };
  const aggregator = createAggregator({ sources: sources.filter((s) => s.id === 'fake'), http: {}, secrets, settings });
  const bridge = {
    getContext: async () => ctx || { connected: true, projectName: 'My Proj', projectMediaLocation: 'E:/Media', timeline: null },
  };
  const added = [];
  const cancelled = [];
  const queue = Object.assign(new EventEmitter(), {
    add: (job) => { added.push(job); return `job-${added.length}`; },
    cancel: (id) => cancelled.push(id),
    list: () => [{ id: 'job-1', status: 'done', title: 'Ocean', entryId: 'e1', result: { path: 'E:/Media/x.mp4', entryId: 'e1' } }],
  });
  const held = new Map();
  const captures = {
    take: (id) => { const c = held.get(id); held.delete(id); return c || null; },
  };
  const placed = [];
  const placer = { place: async (req) => { placed.push(req); return { ok: true, mode: req.mode, warnings: [], entryId: req.entryId }; } };
  const creditsAsked = [];
  const credits = { list: async (base) => { creditsAsked.push(base); return creditsLines; } };
  const browsed = [];
  const openBrowse = (siteId, opts) => { browsed.push([siteId, opts]); return { not: 'serializable' }; };
  const opened = [];
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } };
  const auth = { logins: 0, loggedIn: () => false, login: async () => { auth.logins += 1; }, logout: async () => {} };
  const library = {
    get: (id) => (Object.prototype.hasOwnProperty.call(entries, id) ? entries[id] : null),
    entries: () => JSON.parse(JSON.stringify(Object.values(entries))),
  };
  const revealed = [];
  registerOpenShelfIpc(ipcMain, {
    bridge, settings, library, sources, aggregator, secrets, freesoundAuth: auth, queue, placer, credits, captures,
    capturesDir: path.join(dir, 'captures'), http, openBrowse,
    browseWindow: { createWindow: () => {} }, shell: { openExternal: async (u) => { opened.push(u); }, showItemInFolder: (p) => { revealed.push(p); } },
    getWindow: () => win, allowedSenderUrl: UI_URL, ...extraDeps,
  });
  const call = async (ch, ...args) => handlers[ch](SENDER, ...args);
  return { call, handlers, secrets, added, cancelled, queue, held, placed, creditsAsked, browsed, opened, sent, searches, auth, settingsState, dir, revealed };
}

const search = (call, extra = {}) => call('openshelf:search', { query: 'ocean', category: 'video', sourceIds: ['fake'], filters: {}, ...extra });

// ---- the brief's tests

test('openshelf:search with a 300-character query throws "That search is too long."', async () => {
  const { call, searches } = setup();
  await assert.rejects(search(call, { query: 'x'.repeat(300) }), { message: 'That search is too long.' });
  await assert.rejects(search(call, { query: '   ' }), { message: 'Type something to search.' });
  assert.equal(searches.length, 0);
});

test('a thumbnail whose host is not in previewHosts reaches the renderer as null', async () => {
  const { call } = setup({
    items: [item(1, { thumbnail: 'https://evil.example/t.jpg', preview: { kind: 'video', url: 'https://evil.example/p.mp4' } }), item(2)],
  });
  const r = await search(call);
  assert.equal(r.items[0].thumbnail, null);
  assert.equal(r.items[0].preview, null);
  assert.equal(r.items[1].thumbnail, 'https://img.fake.test/t/2.jpg');
  assert.deepEqual(r.items[1].preview, { kind: 'video', url: 'https://img.fake.test/p/2.mp4' });
});

test('openshelf:download with an unknown resultId throws "That result has expired — search again."', async () => {
  const { call, added } = setup();
  await assert.rejects(call('openshelf:download', { resultId: 'fake:nope', renditionId: 'hd' }), { message: EXPIRED });
  assert.equal(added.length, 0);
});

test('secrets:set never echoes the value, and openshelf:sources then shows hasKey.apiKey', async () => {
  const { call } = setup();
  const before = (await call('openshelf:sources')).find((s) => s.id === 'fake');
  assert.deepEqual(before.hasKey, { apiKey: false });
  const reply = await call('secrets:set', { sourceId: 'fake', field: 'apiKey', value: 'sk-very-secret' });
  assert.deepEqual(reply, { hasKey: true });
  const list = await call('openshelf:sources');
  assert.equal(list.find((s) => s.id === 'fake').hasKey.apiKey, true);
  assert.equal(JSON.stringify(list).includes('sk-very-secret'), false);
  await assert.rejects(call('secrets:set', { sourceId: 'fake', field: 'nope', value: 'sk-very-secret' }),
    (err) => !err.message.includes('sk-very-secret'));
});

test('every channel rejects a sender other than index.html', async () => {
  const { handlers, added, secrets } = setup();
  const channels = Object.keys(handlers);
  assert.equal(channels.length, 21); // + openshelf:discard, openshelf:revealCredits (T18), openshelf:browseSites
  for (const ch of channels) {
    for (const event of [{ senderFrame: { url: 'https://evil.example/' } }, { senderFrame: { url: pathToFileURL('C:/other/index.html').href } }, null]) {
      await assert.rejects(async () => handlers[ch](event, { sourceId: 'fake', field: 'apiKey', value: 'v' }),
        { message: 'Blocked IPC from an unknown sender' }, ch);
    }
  }
  assert.equal(added.length, 0);
  assert.equal(secrets.has('fake', 'apiKey'), false);
});

// ---- R11a: everything the renderer sends is checked

test('openshelf:search rejects a bad category, sourceIds, filters or cursor with "Invalid search request"', async () => {
  const { call, searches } = setup();
  const bad = [
    { category: 'broll' }, { category: 'bogus' }, { category: undefined },
    { sourceIds: 'fake' }, { sourceIds: ['fake', 'nope'] }, { sourceIds: [1] },
    { filters: [] }, { filters: { evil: 1 } }, { filters: { badge: 'maybe' } }, { filters: { badge: ['free', 'x'] } },
    { filters: { minSec: -1 } }, { filters: { maxSec: Infinity } }, { filters: { minSec: '3' } }, { filters: { orientation: 'round' } },
    { cursor: [] }, { cursor: { nope: { page: 1, skip: 0 } } }, { cursor: { fake: { page: 0, skip: 0 } } },
    { cursor: { fake: { page: 1.5, skip: 0 } } }, { cursor: { fake: { page: 1, skip: -1 } } }, { cursor: { fake: { page: 1 } } },
    { cursor: { fake: { done: false } } }, { cursor: { fake: { done: true, page: 2 } } }, { cursor: { fake: { page: 1, skip: 0, x: 1 } } },
    { cursor: { fake: 'done' } }, { query: 5 },
  ];
  for (const extra of bad) await assert.rejects(search(call, extra), { message: BAD_SEARCH }, JSON.stringify(extra));
  await assert.rejects(call('openshelf:search', null), { message: BAD_SEARCH });
  assert.equal(searches.length, 0);
});

test('openshelf:search passes a clean request on: known filters, the cursor and sourceIds', async () => {
  const { call, searches } = setup({ items: [item(1), item(2)] });
  const r = await search(call, {
    query: '  ocean  ',
    filters: { badge: ['free', 'credit'], minSec: 0, maxSec: 30, orientation: 'landscape' },
    cursor: { fake: { page: 2, skip: 1 }, pexels: { done: true } },
  });
  assert.equal(searches[0].query, 'ocean');
  assert.equal(searches[0].page, 2);
  assert.deepEqual(searches[0].filters, { badge: ['free', 'credit'], minSec: 0, maxSec: 30, orientation: 'landscape' });
  assert.deepEqual(r.items.map((i) => i.resultId), ['fake:2']);
  assert.equal(r.cursor, null);
  assert.equal(r.status.fake, 'ok');
  await search(call, { filters: { badge: 'nc', orientation: null }, sourceIds: undefined, cursor: null });
});

test('search items carry only what the cards need: no rendition URLs, links as flags, licence without its URL', async () => {
  const { call } = setup();
  const [card] = (await search(call)).items;
  assert.deepEqual(Object.keys(card).sort(), [
    'category', 'creator', 'duration', 'height', 'licence', 'links', 'preview', 'resultId', 'source', 'sourceId',
    'thumbnail', 'title', 'waveform', 'width',
  ]);
  assert.deepEqual(card.links, { source: true, creator: true, licence: true });
  assert.deepEqual(card.licence, {
    code: 'cc-by', name: 'CC BY 4.0', creditRequired: true, commercialOk: true, derivativesOk: true, creditLine: LICENCE.creditLine,
  });
  const urls = JSON.stringify(card).match(/https?:\/\/[^"\s]+/g) || [];
  assert.ok(urls.every((u) => u.startsWith('https://img.fake.test/')), urls.join(' '));
});

test('waveforms: an image off the preview hosts is dropped, peaks are kept as numbers, lazy stays lazy', async () => {
  const { call } = setup({
    items: [
      item(1, { waveform: { kind: 'image', url: 'https://evil.example/w.png' } }),
      item(2, { waveform: { kind: 'image', url: 'https://img.fake.test/w.png' } }),
      item(3, { waveform: { kind: 'peaks', peaks: [0.1, 'x', 0.9] } }),
      item(4, { waveform: { kind: 'lazy' } }),
      item(5, { waveform: { kind: 'other' } }),
    ],
  });
  const w = (await search(call)).items.map((i) => i.waveform);
  assert.deepEqual(w, [null, { kind: 'image', url: 'https://img.fake.test/w.png' }, { kind: 'peaks', peaks: [0.1, 0.9] }, { kind: 'lazy' }, null]);
});

test('R15: Internet Archive previews never reach the renderer (they redirect outside the CSP)', async () => {
  const archive = {
    ...registry.find((a) => a.id === 'archive'),
    async search() {
      return { items: [{ ...item(1), source: 'archive', thumbnail: 'https://archive.org/services/img/x', preview: { kind: 'video', url: 'https://archive.org/download/x/x.mp4' } }], hasMore: false };
    },
  };
  const handlers = {};
  const settings = { get: () => ({ sources: {} }) };
  const secrets = { has: () => false };
  registerOpenShelfIpc({ handle: (c, f) => { handlers[c] = f; } }, {
    bridge: {}, settings, sources: [archive], aggregator: createAggregator({ sources: [archive], http: {}, secrets, settings }),
    secrets, queue: Object.assign(new EventEmitter(), { list: () => [] }), placer: {}, credits: {}, captures: {},
    getWindow: () => null, allowedSenderUrl: UI_URL,
  });
  const r = await handlers['openshelf:search'](SENDER, { query: 'film', category: 'video' });
  assert.equal(r.items[0].preview, null);
  assert.equal(r.items[0].thumbnail, 'https://archive.org/services/img/x');
});

// ---- detail, download, jobs

test('openshelf:detail gives the card and the renditions without their URLs', async () => {
  const { call } = setup();
  await search(call);
  const d = await call('openshelf:detail', 'fake:1');
  assert.equal(d.result.resultId, 'fake:1');
  assert.deepEqual(d.renditions, [{ id: 'hd', label: '1920×1080', ext: 'mp4', width: 1920, height: 1080, fps: 25, sizeBytes: 1000, auth: null }]);
  await assert.rejects(call('openshelf:detail', 'fake:9'), { message: EXPIRED });
  await assert.rejects(call('openshelf:detail', 42), { message: 'Invalid result id' });
});

test('openshelf:download queues a job with the destination read at the click', async () => {
  const { call, added, settingsState } = setup();
  await search(call);
  assert.equal(await call('openshelf:download', { resultId: 'fake:1', renditionId: 'hd' }), 'job-1');
  assert.deepEqual(added[0], {
    resultId: 'fake:1', renditionId: 'hd', title: 'Ocean 1', thumbnail: 'https://img.fake.test/t/1.jpg',
    category: 'video', location: 'project', destDir: path.join('E:/Media', 'My Proj', 'Open Shelf', 'Videos'), projectName: 'My Proj',
  });
  await call('openshelf:download', { resultId: 'fake:1', renditionId: 'hd', location: 'global' });
  assert.equal(added[1].destDir, path.join('D:/Shared', 'Open Shelf', 'Videos'));
  settingsState.saveTo = 'global';
  settingsState.projectFolders = { 'My Proj': 'F:/Mine' };
  await call('openshelf:download', { resultId: 'fake:1', renditionId: 'hd', location: 'project' });
  assert.equal(added[2].destDir, path.join('F:/Mine', 'Open Shelf', 'Videos'));
  await call('openshelf:download', { resultId: 'fake:1', renditionId: 'hd' });
  assert.equal(added[3].location, 'global');
});

test('openshelf:download rejects a bad request or an unknown rendition', async () => {
  const { call, added } = setup();
  await search(call);
  for (const req of [null, { resultId: 5, renditionId: 'hd' }, { resultId: 'fake:1' }, { resultId: 'fake:1', renditionId: 'hd', location: 'cloud' }]) {
    await assert.rejects(call('openshelf:download', req), { message: 'Invalid download request' }, JSON.stringify(req));
  }
  await assert.rejects(call('openshelf:download', { resultId: 'fake:1', renditionId: '4k' }),
    { message: "That version of the file isn't offered any more — search again." });
  assert.equal(added.length, 0);
});

test('openshelf:list and openshelf:jobs never carry file paths', async () => {
  const { call, queue, sent } = setup();
  const list = await call('openshelf:list');
  assert.deepEqual(list, [{ id: 'job-1', status: 'done', title: 'Ocean', entryId: 'e1' }]);
  queue.emit('update', [{ id: 'j', status: 'done', entryId: 'e2', result: { path: 'C:/secret/place.mp4', entryId: 'e2' } }]);
  assert.deepEqual(sent, [['openshelf:jobs', [{ id: 'j', status: 'done', entryId: 'e2' }]]]);
});

test('openshelf:cancel passes a job id through and ignores anything else', async () => {
  const { call, cancelled } = setup();
  await call('openshelf:cancel', 'job-1');
  await call('openshelf:cancel', { id: 'job-1' });
  assert.deepEqual(cancelled, ['job-1']);
});

// ---- waveform

test('openshelf:waveform fetches lazy peaks through the adapter, at most 2 at a time', async () => {
  let inFlight = 0;
  let most = 0;
  const releases = [];
  const waveform = async ({ sourceId }) => {
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise((r) => releases.push(r));
    inFlight -= 1;
    return [Number(sourceId) / 10, 'x'];
  };
  const { call } = setup({ waveform, items: [1, 2, 3, 4, 5].map((n) => item(n, { waveform: { kind: 'lazy' } })) });
  await search(call);
  let finished = false;
  const asks = Promise.all([1, 2, 3, 4, 5].map((n) => call('openshelf:waveform', `fake:${n}`))).then((v) => { finished = true; return v; });
  while (!finished) {
    await new Promise((r) => setImmediate(r));
    if (releases.length) releases.shift()();
  }
  const all = await asks;
  assert.equal(most, 2);
  assert.deepEqual(all.map((a) => a.peaks), [[0.1], [0.2], [0.3], [0.4], [0.5]]);
});

test('openshelf:waveform refuses a result without a lazy waveform and an expired one', async () => {
  const { call } = setup({ waveform: async () => [1] });
  await search(call);
  await assert.rejects(call('openshelf:waveform', 'fake:1'), { message: 'No waveform for this result.' });
  await assert.rejects(call('openshelf:waveform', 'fake:9'), { message: EXPIRED });
});

test('createLimiter runs at most n tasks at once and passes rejections through', async () => {
  const limit = createLimiter(1);
  const order = [];
  const a = limit(async () => { order.push('a'); throw new Error('boom'); });
  const b = limit(async () => { order.push('b'); return 2; });
  await assert.rejects(a, { message: 'boom' });
  assert.equal(await b, 2);
  assert.deepEqual(order, ['a', 'b']);
});

// ---- browse, ingest, paste a link

test('openshelf:browse opens a known site with the shared captures and forwards openshelf:captured', async () => {
  const { call, browsed, sent } = setup();
  assert.equal(await call('openshelf:browse', 'tenor'), undefined, 'the window itself never crosses IPC');
  const [[siteId, opts]] = browsed;
  assert.equal(siteId, 'tenor');
  assert.equal(typeof opts.captures.take, 'function');
  assert.match(opts.capturesDir, /captures$/);
  assert.equal(typeof opts.createWindow, 'function');
  opts.onCaptured({ captureId: 'c1', suggested: { title: 'Cat' } });
  opts.toast('Opened outside Open Shelf');
  assert.deepEqual(sent, [
    ['openshelf:captured', { captureId: 'c1', suggested: { title: 'Cat' } }],
    ['openshelf:toast', { message: 'Opened outside Open Shelf' }],
  ]);
  await assert.rejects(call('openshelf:browse', 'evil'), { message: 'Unknown site.' });
  await assert.rejects(call('openshelf:browse', '__proto__'), { message: 'Unknown site.' });
});

test('openshelf:browseSites leaves LottieFiles out until the Lottie renderer is vendored, and browse refuses it', async () => {
  const missing = setup({ extraDeps: { lottieLibPath: path.join(os.tmpdir(), 'no-such-dir', 'lottie_light.min.js') } });
  assert.deepEqual(await missing.call('openshelf:browseSites'), ['pixabay-music', 'pixabay-sfx', 'pixabay-gifs', 'tenor']);
  await assert.rejects(missing.call('openshelf:browse', 'lottiefiles'), { message: "LottieFiles isn't available yet: the Lottie renderer isn't installed." });
  assert.equal(missing.browsed.length, 0);

  const lib = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'os-lottie-')), 'lottie_light.min.js');
  fs.writeFileSync(lib, '/* lottie */');
  const present = setup({ extraDeps: { lottieLibPath: lib } });
  const ids = await present.call('openshelf:browseSites');
  assert.ok(ids.includes('lottiefiles'));
  assert.ok(ids.every((id) => typeof id === 'string' && !id.includes('\\') && !id.includes('/')), 'ids only, never paths');
  await present.call('openshelf:browse', 'lottiefiles');
  assert.equal(present.browsed[0][0], 'lottiefiles');
});

const CAPTURE_ID = '0b5d1b6e-7c3e-4c0a-9a43-1f4f2b8d9e10';

test('openshelf:ingest takes the capture once and queues it with the user\'s names', async () => {
  const { call, held, added } = setup();
  held.set(CAPTURE_ID, { file: 'C:/tmp/c.gif', suggested: { siteId: 'tenor' } });
  const req = { captureId: CAPTURE_ID, category: 'gif', title: ' Cat ', creator: 'Bob', licenceCode: 'tenor', location: 'global' };
  assert.equal(await call('openshelf:ingest', req), 'job-1');
  assert.deepEqual(added[0], {
    capture: { file: 'C:/tmp/c.gif', suggested: { siteId: 'tenor' } },
    meta: { title: 'Cat', creator: 'Bob', licenceCode: 'tenor', creditLine: '' }, title: 'Cat',
    category: 'gif', location: 'global', destDir: path.join('D:/Shared', 'Open Shelf', 'GIFs'), projectName: 'My Proj',
  });
  await assert.rejects(call('openshelf:ingest', req), { message: 'The captured file is gone. Capture it again.' });
});

test('openshelf:discard takes the capture and deletes its file only inside the captures folder', async () => {
  const { call, held, dir } = setup();
  const capturesDir = path.join(dir, 'captures');
  fs.mkdirSync(capturesDir, { recursive: true });
  const inside = path.join(capturesDir, `${CAPTURE_ID}.gif`);
  fs.writeFileSync(inside, 'gif');
  held.set(CAPTURE_ID, { file: inside, suggested: {} });
  assert.deepEqual(await call('openshelf:discard', CAPTURE_ID), { discarded: true });
  assert.equal(fs.existsSync(inside), false);
  assert.equal(held.has(CAPTURE_ID), false);
  // Gone already: nothing to do.
  assert.deepEqual(await call('openshelf:discard', CAPTURE_ID), { discarded: false });
  // A file anywhere else is let go of but never deleted.
  const outside = path.join(dir, 'keep.gif');
  fs.writeFileSync(outside, 'gif');
  held.set(CAPTURE_ID, { file: outside, suggested: {} });
  assert.deepEqual(await call('openshelf:discard', CAPTURE_ID), { discarded: false });
  assert.equal(fs.existsSync(outside), true);
  const nested = path.join(capturesDir, 'sub', 'x.gif');
  fs.mkdirSync(path.dirname(nested), { recursive: true });
  fs.writeFileSync(nested, 'gif');
  held.set(CAPTURE_ID, { file: nested, suggested: {} });
  assert.deepEqual(await call('openshelf:discard', CAPTURE_ID), { discarded: false });
  assert.equal(fs.existsSync(nested), true);
  for (const bad of ['x', 42, null, { captureId: CAPTURE_ID }]) {
    await assert.rejects(call('openshelf:discard', bad), { message: 'Invalid capture request' });
  }
});

test('openshelf:ingest checks every field before it takes the capture', async () => {
  const { call, held, added } = setup();
  held.set(CAPTURE_ID, { file: 'C:/tmp/c.gif', suggested: {} });
  const good = { captureId: CAPTURE_ID, category: 'gif', title: 'Cat', creator: '', licenceCode: 'by-sa' };
  for (const extra of [
    { captureId: 'x' }, { category: 'broll' }, { title: 5 }, { title: 'x'.repeat(201) }, { creator: {} },
    { licenceCode: 'mine' }, { licenceCode: 'https://creativecommons.org/licenses/by/4.0/' }, { creditLine: 'x'.repeat(501) },
    { location: 'cloud' },
  ]) {
    await assert.rejects(call('openshelf:ingest', { ...good, ...extra }), { message: 'Invalid capture request' }, JSON.stringify(extra));
  }
  assert.ok(held.has(CAPTURE_ID));
  assert.equal(added.length, 0);
  await call('openshelf:ingest', good);
  assert.equal(added[0].meta.licenceCode, 'by-sa');
});

test('openshelf:pasteLink checks the link up front, then queues a paste job', async () => {
  const { call, added } = setup();
  const req = { url: 'https://cdn.example.com/a/Big%20Splash.mp3', category: 'sfx', title: '', licenceCode: 'unknown' };
  assert.equal(await call('openshelf:pasteLink', req), 'job-1');
  assert.deepEqual(added[0], {
    paste: { url: 'https://cdn.example.com/a/Big%20Splash.mp3' },
    meta: { title: '', creator: '', licenceCode: 'unknown', creditLine: '' }, title: 'Big Splash',
    category: 'sfx', location: 'project', destDir: path.join('E:/Media', 'My Proj', 'Open Shelf', 'SFX'), projectName: 'My Proj',
  });
  await assert.rejects(call('openshelf:pasteLink', { ...req, url: 'http://cdn.example.com/a.mp3' }), { message: 'Only https links can be added.' });
  await assert.rejects(call('openshelf:pasteLink', { ...req, url: 'https://127.0.0.1/a.mp3' }), { message: "Links to this computer or your local network can't be added." });
  await assert.rejects(call('openshelf:pasteLink', { ...req, url: 'https://cdn.example.com/page.html' }), { message: "That link isn't a media file Open Shelf can add." });
  await assert.rejects(call('openshelf:pasteLink', { ...req, url: 'not a url' }), { message: "That doesn't look like a web link." });
  await assert.rejects(call('openshelf:pasteLink', { ...req, url: 5 }), { message: 'Invalid capture request' });
  assert.equal(added.length, 1);
});

test('the job runner downloads a pasted link into the shared captures, then hands the capture to the service', async () => {
  const taken = [];
  const captures = { take: (id) => { taken.push(id); return { file: 'C:/caps/x.mp3', suggested: { siteId: 'link' } }; } };
  const ran = [];
  const service = { runJob: async (job, opts) => { ran.push([job, opts]); return { entryId: 'e9' }; } };
  const pasted = [];
  const pasteLink = async (args) => {
    pasted.push(args);
    args.onProgress({ received: 50, total: 100 });
    return 'cap-1';
  };
  const progress = [];
  const run = createShelfJobRunner({ service, captures, capturesDir: 'C:/caps', pasteLink });
  const signal = new AbortController().signal;
  const out = await run({ id: 'j1', paste: { url: 'https://x.example/a.mp3' }, category: 'sfx', meta: { title: 'A', creator: 'B' }, destDir: 'D:/d' },
    { signal, onProgress: (p) => progress.push(p) });
  assert.deepEqual(out, { entryId: 'e9' });
  assert.equal(pasted[0].url, 'https://x.example/a.mp3');
  assert.equal(pasted[0].captures, captures);
  assert.equal(pasted[0].capturesDir, 'C:/caps');
  assert.equal(pasted[0].signal, signal);
  assert.equal(progress[0].phase, 'downloading');
  assert.equal(progress[0].percent, 50);
  assert.deepEqual(taken, ['cap-1']);
  assert.deepEqual(ran[0][0], { id: 'j1', capture: { file: 'C:/caps/x.mp3', suggested: { siteId: 'link' } }, category: 'sfx', meta: { title: 'A', creator: 'B' }, destDir: 'D:/d' });
  // A job that isn't a paste goes straight to the service.
  await run({ id: 'j2', resultId: 'fake:1' }, {});
  assert.equal(ran[1][0].resultId, 'fake:1');
  assert.equal(pasted.length, 1);
});

test('the job runner re-holds a capture whose job failed and offers it again; a cancelled one is not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'os-runner-'));
  const file = path.join(dir, `${CAPTURE_ID}.json`);
  fs.writeFileSync(file, '{}');
  const added = [];
  const captures = {
    take: () => null,
    add: (f, suggested) => { added.push([f, suggested]); return 'cap-2'; },
  };
  const offered = [];
  let fail = Object.assign(new Error("The Lottie renderer isn't installed yet."), { code: 'LOTTIE_RENDERER_MISSING' });
  const service = { runJob: async () => { throw fail; } };
  const run = createShelfJobRunner({ service, captures, capturesDir: dir, onRecaptured: (p) => offered.push(p) });
  const job = {
    id: 'j1', capture: { file, suggested: { siteId: 'lottiefiles', pageUrl: 'https://lottiefiles.com/x', title: 'Old' } },
    category: 'sticker', meta: { title: 'Wave', creator: 'Ann', licenceCode: 'lottie-simple', creditLine: '' }, destDir: 'D:/d',
  };
  await assert.rejects(run(job, {}), { code: 'LOTTIE_RENDERER_MISSING' });
  assert.deepEqual(added, [[file, {
    siteId: 'lottiefiles', pageUrl: 'https://lottiefiles.com/x', title: 'Wave', creator: 'Ann', category: 'sticker', licenceCode: 'lottie-simple',
  }]]);
  assert.deepEqual(offered, [{ captureId: 'cap-2', suggested: added[0][1], error: "The Lottie renderer isn't installed yet." }]);

  // Cancelled: nothing re-held.
  fail = new Error('CANCELLED');
  await assert.rejects(run(job, {}), { message: 'CANCELLED' });
  assert.equal(added.length, 1);
  // A file that is gone, or not one of ours, is not re-held either.
  fail = new Error('boom');
  await assert.rejects(run({ ...job, capture: { file: path.join(dir, 'gone.mp3'), suggested: {} } }, {}), { message: 'boom' });
  const outside = path.join(os.tmpdir(), `os-runner-outside-${process.pid}.mp3`);
  fs.writeFileSync(outside, 'x');
  await assert.rejects(run({ ...job, capture: { file: outside, suggested: {} } }, {}), { message: 'boom' });
  fs.rmSync(outside, { force: true });
  assert.equal(added.length, 1);
});

// ---- place, credits, links

test('openshelf:place cleans the request (shelf fields included) and passes it to the placer', async () => {
  const { call, placed } = setup();
  const r = await call('openshelf:place', {
    entryId: 'e1', mode: 'slot', startSec: 0, endSec: 4, loop: true, fadeInSec: 0.5, fadeOutSec: 1, durationSec: 3, evil: 'x',
    expect: { timelineId: 'tl', mode: 'slot', marks: { in: 0, out: 95 } },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(placed[0], {
    entryId: 'e1', mode: 'slot', startSec: 0, endSec: 4, loop: true, fadeInSec: 0.5, fadeOutSec: 1, durationSec: 3,
    expect: { timelineId: 'tl', mode: 'slot', marks: { in: 0, out: 95 } },
  });
  for (const extra of [{ mode: 'nope' }, { loop: 'yes' }, { fadeInSec: -1 }, { fadeOutSec: 31 }, { durationSec: 0 }, { durationSec: NaN }, { startSec: -1 }]) {
    await assert.rejects(call('openshelf:place', { entryId: 'e1', mode: 'pool', startSec: 0, ...extra }), { message: 'Invalid place request' }, JSON.stringify(extra));
  }
  assert.equal(placed.length, 1);
});

test('openshelf:credits reads credits.txt from the current project\'s base folder', async () => {
  const { call, creditsAsked } = setup({ creditsLines: ['"Ocean" by Ann'], state: { projectFolders: {} } });
  assert.deepEqual(await call('openshelf:credits'), {
    baseDir: path.join('E:/Media', 'My Proj'), lines: [{ text: '"Ocean" by Ann', category: null }], nonCommercial: [],
  });
  assert.deepEqual(creditsAsked, [path.join('E:/Media', 'My Proj')]);
  const none = setup({ ctx: { connected: true, projectName: null } });
  assert.deepEqual(await none.call('openshelf:credits'), { baseDir: null, lines: [], nonCommercial: [] });
});

test('openshelf:credits: each line\'s category from the library entry with that credit line; placed non-commercial items of this project', async () => {
  const NC = { code: 'giphy', name: 'GIPHY (non-commercial only)', url: '', creditRequired: false, commercialOk: false, derivativesOk: false };
  const entries = {
    m: { id: 'm', kind: 'music', project: 'My Proj', title: 'Morning', licence: { ...LICENCE, creditLine: 'Morning by Lena' } },
    v: { id: 'v', kind: 'video', project: 'Other', location: 'global', title: 'Ocean 1', creator: 'Ann', source: 'fake', licence: { ...LICENCE, creditLine: '' } },
    g: { id: 'g', kind: 'gif', project: 'My Proj', title: 'Thumbs up', source: 'giphy', licence: NC, lastUsedAt: '2026-11-29T10:00:00Z' },
    g2: { id: 'g2', kind: 'gif', project: 'My Proj', title: 'Not placed', source: 'giphy', licence: NC, lastUsedAt: null },
    g3: { id: 'g3', kind: 'gif', project: 'Other', title: 'Elsewhere', source: 'giphy', licence: NC, lastUsedAt: '2026-11-29T10:00:00Z' },
    b: { id: 'b', kind: 'broll', project: 'My Proj', title: 'YouTube clip', lastUsedAt: '2026-11-29T10:00:00Z' },
  };
  const lines = ['Morning by Lena', '"Ocean 1" by Ann (fake) \u2014 CC BY 4.0 https://creativecommons.org/licenses/by/4.0/', 'Someone else'];
  const { call } = setup({ creditsLines: lines, entries });
  const r = await call('openshelf:credits');
  assert.deepEqual(r.lines, [
    { text: 'Morning by Lena', category: 'music' },
    { text: lines[1], category: 'video' },
    { text: 'Someone else', category: null },
  ]);
  assert.deepEqual(r.nonCommercial, [{ title: 'Thumbs up', source: 'GIPHY' }]);
});

test('openshelf:revealCredits shows this project\'s credits.txt, or says there is none', async () => {
  const s = setup({ ctx: { connected: true, projectName: 'My Proj', projectMediaLocation: null, timeline: null } });
  const base = path.join(s.dir, 'root');
  s.settingsState.globalRoot = base;
  await assert.rejects(s.call('openshelf:revealCredits'), { message: "There's no credits.txt for this project yet." });
  fs.mkdirSync(path.join(base, 'My Proj'), { recursive: true });
  fs.writeFileSync(path.join(base, 'My Proj', 'credits.txt'), 'x\r\n');
  await s.call('openshelf:revealCredits', 'C:/Windows/evil.txt');
  assert.deepEqual(s.revealed, [path.join(base, 'My Proj', 'credits.txt')]);
  const none = setup({ ctx: { connected: true, projectName: null } });
  await assert.rejects(none.call('openshelf:revealCredits'), { message: 'Open a project in Resolve first.' });
});

test('openshelf:openLink opens a result\'s https source or creator page and a source\'s key page, by id only', async () => {
  const { call, opened } = setup({ items: [item(1), item(2, { creatorUrl: null })] });
  await search(call);
  await call('openshelf:openLink', { resultId: 'fake:1', link: 'source' });
  await call('openshelf:openLink', { resultId: 'fake:1', link: 'creator' });
  await call('openshelf:openLink', { sourceId: 'fake', link: 'key' });
  assert.deepEqual(opened, ['https://fake.example/v/1', 'https://fake.example/ann', 'https://fake.example/keys']);
  await assert.rejects(call('openshelf:openLink', { resultId: 'fake:2', link: 'creator' }), { message: 'No link to open.' });
  await assert.rejects(call('openshelf:openLink', { url: 'https://evil.example', link: 'url' }), { message: 'Invalid link request' });
  await assert.rejects(call('openshelf:openLink', { sourceId: 'archive', link: 'key' }), { message: 'No link to open.' });
  assert.equal(opened.length, 3);
});

test('openshelf:openLink licence: the https licence page of a result or of a library entry (R24)', async () => {
  const entries = {
    e1: { id: 'e1', licence: { code: 'pexels', name: 'Pexels License', url: 'https://www.pexels.com/license/' } },
    e2: { id: 'e2', licence: { code: 'unknown', name: 'Licence unclear', url: '' } },
    e3: { id: 'e3', licence: { code: 'x', name: 'X', url: 'http://plain.example/licence' } },
    e4: { id: 'e4', licence: { code: 'x', name: 'X', url: 'javascript:alert(1)' } },
    e5: { id: 'e5', licence: { code: 'x', name: 'X', url: 'https://' } },
    e6: { id: 'e6' },
  };
  const { call, opened } = setup({ items: [item(1), item(2, { licence: { ...LICENCE, url: 'ftp://x.example/l' } })], entries });
  await search(call);
  await call('openshelf:openLink', { link: 'licence', resultId: 'fake:1' });
  await call('openshelf:openLink', { link: 'licence', entryId: 'e1' });
  assert.deepEqual(opened, ['https://creativecommons.org/licenses/by/4.0/', 'https://www.pexels.com/license/']);
  for (const entryId of ['e2', 'e3', 'e4', 'e5', 'e6']) {
    await assert.rejects(call('openshelf:openLink', { link: 'licence', entryId }), { message: 'No link to open.' }, entryId);
  }
  await assert.rejects(call('openshelf:openLink', { link: 'licence', resultId: 'fake:2' }), { message: 'No link to open.' });
  await assert.rejects(call('openshelf:openLink', { link: 'licence', entryId: 'gone' }), { message: 'No link to open.' });
  await assert.rejects(call('openshelf:openLink', { link: 'licence', resultId: 'fake:9' }), { message: EXPIRED });
  await assert.rejects(call('openshelf:openLink', { link: 'licence' }), { message: 'Invalid link request' });
  await assert.rejects(call('openshelf:openLink', { link: 'licence', entryId: 42 }), { message: 'Invalid link request' });
  assert.equal(opened.length, 2);
});

// ---- sources, keys, Freesound

test('openshelf:sources lists every registry entry, browse-only ones included, with enabled and loggedIn', async () => {
  const { call, settingsState } = setup();
  settingsState.sources = { pexels: { enabled: false } };
  const list = await call('openshelf:sources');
  assert.deepEqual(list.map((s) => s.id), ['fake', ...registry.map((a) => a.id)]);
  const pexels = list.find((s) => s.id === 'pexels');
  assert.equal(pexels.enabled, false);
  assert.deepEqual(pexels.hasKey, { apiKey: false });
  const lottie = list.find((s) => s.id === 'lottiefiles');
  assert.deepEqual(lottie, {
    id: 'lottiefiles', name: 'LottieFiles', categories: ['sticker'], keyFields: [], requiredKeys: [], hasKey: {}, enabled: true,
    keyUrl: '', browseOnly: true, attribution: null,
  });
  // Which keys a search needs: Openverse's are optional, Freesound needs only the secret.
  assert.deepEqual(list.find((s) => s.id === 'openverse').requiredKeys, []);
  assert.deepEqual(list.find((s) => s.id === 'freesound').requiredKeys, ['clientSecret']);
  assert.deepEqual(pexels.requiredKeys, ['apiKey']);
  assert.equal(list.find((s) => s.id === 'freesound').loggedIn, false);
  assert.equal('loggedIn' in pexels, false);
});

test('secrets:clear forgets a source\'s keys; secrets:set and clear reject unknown sources and bad values', async () => {
  const { call, secrets } = setup();
  await call('secrets:set', { sourceId: 'fake', field: 'apiKey', value: 'k' });
  await call('secrets:clear', 'fake');
  assert.equal(secrets.has('fake', 'apiKey'), false);
  for (const req of [
    { sourceId: 'nope', field: 'apiKey', value: 'k' }, { sourceId: 'fake', field: 'apiKey', value: '' },
    { sourceId: 'fake', field: 'apiKey', value: 'k'.repeat(501) }, { sourceId: 'fake', field: 'apiKey', value: 5 },
    { sourceId: 'lottiefiles', field: 'apiKey', value: 'k' }, null,
  ]) {
    await assert.rejects(call('secrets:set', req), { message: 'Invalid key request' }, JSON.stringify(req));
  }
  await assert.rejects(call('secrets:clear', 'nope'), { message: 'Invalid key request' });
});

test('secrets:test runs one search for "test" and answers {ok, message}', async () => {
  const { call, searches } = setup();
  assert.deepEqual(await call('secrets:test', 'fake'), { ok: true, message: 'Works.' });
  assert.equal(searches[0].query, 'test');
  assert.equal(searches[0].page, 1);
  // The test never reads the http cache: a key that changed must really be tried.
  const gets = [];
  const { call: call2 } = setup({
    http: { getJson: async (url, opts) => { gets.push(opts); return {}; } },
    fakeSources: [{
      id: 'fake', name: 'Fake', categories: ['video'], keyFields: ['apiKey'], requiredKeys: ['apiKey'], keyUrl: '', previewHosts: [],
      async search({ http }) { await http.getJson('https://api.fake/x'); throw Object.assign(new Error('HTTP 401'), { code: 'KEY_REJECTED' }); },
    }],
  });
  assert.deepEqual(await call2('secrets:test', 'fake'), { ok: false, message: 'Add a key first.' });
  await call2('secrets:set', { sourceId: 'fake', field: 'apiKey', value: 'k' });
  assert.deepEqual(await call2('secrets:test', 'fake'), { ok: false, message: 'Key rejected' });
  assert.deepEqual(gets, [{ cache: false }]);
  await assert.rejects(call('secrets:test', 'lottiefiles'), { message: 'Invalid key request' });
});

test('freesound:login and logout go through the auth module; failures become sentences', async () => {
  const { call, auth } = setup();
  assert.deepEqual(await call('freesound:login'), { loggedIn: true });
  assert.equal(auth.logins, 1);
  auth.login = async () => { throw Object.assign(new Error('No Freesound key'), { code: 'NO_KEY' }); };
  await assert.rejects(call('freesound:login'), { message: 'Add your Freesound client id and secret first.' });
  auth.login = async () => { throw Object.assign(new Error('Login cancelled'), { code: 'LOGIN_CANCELLED' }); };
  await assert.rejects(call('freesound:login'), { message: 'Login cancelled.' });
  assert.deepEqual(await call('freesound:logout'), { loggedIn: false });
});

// ---- preload

test('preload exposes suite.shelf, suite.secrets and suite.freesound, every one a registered channel', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'preload.js'), 'utf8');
  const { handlers } = setup();
  const invoked = [...src.matchAll(/invoke\('((?:openshelf|secrets|freesound):[^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(invoked.sort(), Object.keys(handlers).sort());
  for (const ev of ['openshelf:jobs', 'openshelf:captured', 'openshelf:toast']) assert.match(src, new RegExp(`subscribe\\('${ev}'\\)`));
  assert.match(src, /shelf: \{/);
  assert.match(src, /secrets: \{/);
  assert.match(src, /freesound: \{/);
});
