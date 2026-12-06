'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { BROWSE_SITES, allowedHost, acceptDownload, cleanText, cleanMeta, captureTitle, openBrowse } = require('../plugin/apps/open-shelf/browse');
const { createCaptures } = require('../plugin/apps/open-shelf/capture');

const GiB = 1024 ** 3;
const UUID = '123e4567-e89b-42d3-a456-426614174000';

test('BROWSE_SITES: the five sites, deeply frozen', () => {
  assert.deepEqual(Object.keys(BROWSE_SITES), ['pixabay-music', 'pixabay-sfx', 'pixabay-gifs', 'tenor', 'lottiefiles']);
  assert.deepEqual(Object.values(BROWSE_SITES).map((s) => [s.startUrl, s.licence, s.category]), [
    ['https://pixabay.com/music/', 'pixabay', 'music'],
    ['https://pixabay.com/sound-effects/', 'pixabay', 'sfx'],
    ['https://pixabay.com/gifs/', 'pixabay', 'gif'],
    ['https://tenor.com/', 'tenor', 'gif'],
    ['https://lottiefiles.com/free-animations/', 'lottie-simple', 'sticker'],
  ]);
  assert.deepEqual(BROWSE_SITES['pixabay-sfx'].hosts, ['pixabay.com', 'cdn.pixabay.com']);
  assert.deepEqual(BROWSE_SITES.tenor.hosts, ['tenor.com', 'media.tenor.com', 'c.tenor.com']);
  assert.deepEqual(BROWSE_SITES.lottiefiles.hosts, ['lottiefiles.com', 'assets*.lottiefiles.com', 'lottie.host']);
  assert.ok(Object.isFrozen(BROWSE_SITES) && Object.isFrozen(BROWSE_SITES.tenor) && Object.isFrozen(BROWSE_SITES.tenor.hosts));
});

test('allowedHost: https only, exact or wildcard hosts', () => {
  assert.equal(allowedHost('lottiefiles', 'https://assets9.lottiefiles.com/a.json'), true);
  assert.equal(allowedHost('lottiefiles', 'https://assets.lottiefiles.com/a.json'), true);
  assert.equal(allowedHost('lottiefiles', 'https://assets9.lottiefiles.com.evil.example/a.json'), false);
  assert.equal(allowedHost('lottiefiles', 'https://xassets9.lottiefiles.com/a.json'), false);
  assert.equal(allowedHost('lottiefiles', 'https://lottie.host/a.lottie'), true);
  assert.equal(allowedHost('pixabay-music', 'http://pixabay.com'), false);
  assert.equal(allowedHost('pixabay-music', 'https://pixabay.com/music/'), true);
  assert.equal(allowedHost('pixabay-music', 'https://CDN.Pixabay.com./a.mp3'), true);
  assert.equal(allowedHost('pixabay-music', 'https://notpixabay.com/'), false);
  assert.equal(allowedHost('pixabay-music', 'https://pixabay.com@evil.example/'), false);
  assert.equal(allowedHost('pixabay-music', 'https://tenor.com/'), false);
  assert.equal(allowedHost('nope', 'https://pixabay.com/'), false);
  assert.equal(allowedHost('__proto__', 'https://pixabay.com/'), false);
  assert.equal(allowedHost('tenor', 'blob:https://tenor.com/1'), false);
  assert.equal(allowedHost('tenor', 'garbage'), false);
});

test('rejects non-media and off-list downloads', () => {
  assert.deepEqual(acceptDownload({ siteId: 'tenor', url: 'https://media.tenor.com/setup.exe', filename: 'setup.exe', totalBytes: 10 }), { ok: false, reason: 'NOT_MEDIA' });
  assert.deepEqual(acceptDownload({ siteId: 'tenor', url: 'https://evil.example/a.mp3', filename: 'a.mp3', totalBytes: 10 }), { ok: false, reason: 'HOST_NOT_ALLOWED' });
  assert.deepEqual(acceptDownload({ siteId: 'tenor', url: 'https://media.tenor.com/a.mp4', filename: 'a.mp4', totalBytes: 3 * GiB }), { ok: false, reason: 'FILE_TOO_LARGE' });
  assert.deepEqual(acceptDownload({ siteId: 'tenor', url: 'https://media.tenor.com/x.gif', filename: 'x.gif', totalBytes: 1000 }), { ok: true, ext: 'gif' });
  assert.deepEqual(acceptDownload({ siteId: 'tenor', url: 'https://media.tenor.com/x.gif', filename: 'x.gif', totalBytes: 2 * GiB }), { ok: true, ext: 'gif' });
});

test('acceptDownload: ext rules', () => {
  const ok = (filename, url = 'https://cdn.pixabay.com/a/b') => acceptDownload({ siteId: 'pixabay-music', url, filename, totalBytes: 0 });
  for (const e of ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'mp4', 'mov', 'webm', 'gif', 'webp', 'png', 'jpg', 'jpeg', 'json', 'lottie']) assert.deepEqual(ok(`f.${e.toUpperCase()}`), { ok: true, ext: e }, e);
  assert.equal(ok('f.mp3.exe').reason, 'NOT_MEDIA');
  assert.equal(ok('f.svg').reason, 'NOT_MEDIA');
  assert.equal(ok('f.mp3\\..\\x').reason, 'NOT_MEDIA');
  // No extension in the file name: the URL's is used.
  assert.deepEqual(ok('download', 'https://cdn.pixabay.com/audio/x.mp3?token=1'), { ok: true, ext: 'mp3' });
  assert.equal(ok('', 'https://cdn.pixabay.com/audio/x').reason, 'NOT_MEDIA');
  // A named but disallowed extension is not rescued by the URL.
  assert.equal(ok('a.exe', 'https://cdn.pixabay.com/audio/x.mp3').reason, 'NOT_MEDIA');
  assert.equal(acceptDownload().reason, 'NOT_MEDIA');
});

test('page metadata is untrusted: strings only, 200 chars, no control characters', () => {
  assert.equal(cleanText('a\u0000b\u001b[31m\nc\u2028d'), 'a b [31m c d');
  assert.equal(cleanText('x'.repeat(500)).length, 200);
  assert.equal(cleanText({ toString: () => 'x' }), '');
  assert.equal(cleanText(12), '');
  assert.equal(cleanText(null), '');
  assert.deepEqual(cleanMeta({ title: 'Page', ogTitle: 'Og\u0007 title', author: ['x'] }), { title: 'Og title', creator: '' });
  assert.deepEqual(cleanMeta({ title: 'Page', ogTitle: '', author: 'Ann' }), { title: 'Page', creator: 'Ann' });
  assert.deepEqual(cleanMeta('junk'), { title: '', creator: '' });
  assert.deepEqual(cleanMeta(null), { title: '', creator: '' });
});

// ---- openBrowse wiring, with fakes for every Electron piece

function harness(over = {}) {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browse-test-'));
  const h = { capturesDir, toasts: [], external: [], menus: [], captured: [], loaded: [], downloads: [], opts: null, win: null };
  const wc = new EventEmitter();
  wc.loadURL = (u) => { h.loaded.push(u); return Promise.resolve(); };
  wc.getURL = () => 'https://tenor.com/view/cat-gif-1';
  wc.downloadURL = (u) => h.downloads.push(u);
  wc.setWindowOpenHandler = (fn) => { wc.openHandler = fn; };
  wc.executeJavaScriptInIsolatedWorld = over.meta || (async () => ({ title: 'Cat gif', ogTitle: 'Dancing cat', author: 'Ann' }));
  const win = new EventEmitter();
  win.webContents = wc;
  win.focus = () => { win.focused = true; };
  win.isDestroyed = () => false;
  h.win = win;
  const sess = new EventEmitter();
  sess.setPermissionRequestHandler = (fn) => { sess.requestHandler = fn; };
  sess.setPermissionCheckHandler = (fn) => { sess.checkHandler = fn; };
  sess.setDevicePermissionHandler = (fn) => { sess.deviceHandler = fn; };
  h.sess = sess;
  h.wc = wc;
  h.captures = createCaptures({ sweepMs: 0 });
  h.deps = {
    createWindow: (o) => { h.opts = o; return win; },
    getSession: (p) => { h.partition = p; return sess; },
    openExternal: (u) => h.external.push(u),
    toast: (m) => h.toasts.push(m),
    showContextMenu: (w, items) => h.menus.push(items),
    captures: h.captures, capturesDir, randomUUID: () => UUID,
    onCaptured: (c) => h.captured.push(c),
  };
  return h;
}

function fakeItem({ url, filename, total = 100, received = 100 } = {}) {
  const item = new EventEmitter();
  item.getURL = () => url;
  item.getFilename = () => filename;
  item.getTotalBytes = () => total;
  item.getReceivedBytes = () => received;
  item.setSavePath = (p) => { item.savePath = p; };
  item.cancel = () => { item.cancelled = true; };
  return item;
}
const nav = (wc, evt, url) => {
  const e = { url, prevented: false, preventDefault() { this.prevented = true; } };
  wc.emit(evt, e, url);
  return e;
};

test('openBrowse: the window is sandboxed, isolated, preload-free, on its own persistent partition', () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  const wp = h.opts.webPreferences;
  assert.equal(wp.partition, 'persist:openshelf-tenor');
  assert.equal(h.partition, 'persist:openshelf-tenor');
  assert.equal(wp.sandbox, true);
  assert.equal(wp.contextIsolation, true);
  assert.equal(wp.nodeIntegration, false);
  assert.equal(wp.preload, undefined);
  assert.equal('preload' in wp, false);
  assert.deepEqual(h.loaded, ['https://tenor.com/']);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: a second click brings the open window forward; after close it opens again', () => {
  const h = harness();
  openBrowse('pixabay-music', h.deps);
  let created = 0;
  const again = { ...h.deps, createWindow: () => { created++; return h.win; } };
  openBrowse('pixabay-music', again);
  assert.equal(created, 0);
  assert.equal(h.win.focused, true);
  h.win.emit('closed');
  openBrowse('pixabay-music', again);
  assert.equal(created, 1);
  h.win.emit('closed');
  assert.throws(() => openBrowse('nope', h.deps), { code: 'UNKNOWN_SITE' });
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse denies every permission request and check', async () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  for (const p of ['media', 'notifications', 'geolocation', 'clipboard-read']) {
    assert.equal(await new Promise((r) => h.sess.requestHandler(h.wc, p, r)), false, p);
  }
  assert.equal(h.sess.checkHandler(h.wc, 'media'), false);
  assert.equal(h.sess.deviceHandler({}), false);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: leaving the site is cancelled and opened in the browser, http(s) only', () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  assert.equal(nav(h.wc, 'will-navigate', 'https://tenor.com/search/cat-gifs').prevented, false);
  assert.equal(nav(h.wc, 'will-redirect', 'https://media.tenor.com/a').prevented, false);
  assert.deepEqual(h.toasts, []);
  const off = nav(h.wc, 'will-navigate', 'https://example.com/x');
  assert.equal(off.prevented, true);
  assert.equal(nav(h.wc, 'will-redirect', 'http://tenor.com/x').prevented, true, 'http: on the site is off-list too');
  assert.deepEqual(h.toasts, ['Opened outside Open Shelf', 'Opened outside Open Shelf']);
  assert.deepEqual(h.external, ['https://example.com/x', 'http://tenor.com/x']);
  const js = nav(h.wc, 'will-navigate', 'javascript:alert(1)');
  const file = nav(h.wc, 'will-redirect', 'file:///C:/Windows/system.ini');
  assert.equal(js.prevented && file.prevented, true);
  assert.deepEqual(h.external, ['https://example.com/x', 'http://tenor.com/x'], 'never opens other schemes');
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: pop-ups load in the same window when allowed, and are denied otherwise', () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  assert.deepEqual(h.wc.openHandler({ url: 'https://tenor.com/view/x' }), { action: 'deny' });
  assert.deepEqual(h.wc.openHandler({ url: 'https://ads.example/x' }), { action: 'deny' });
  assert.deepEqual(h.loaded, ['https://tenor.com/', 'https://tenor.com/view/x']);
  assert.deepEqual(h.external, []);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: an accepted download is saved as <captureId>.<ext>, then held and reported', async () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  const item = fakeItem({ url: 'https://media.tenor.com/abc/cat.gif', filename: 'cat.gif' });
  h.sess.emit('will-download', {}, item, h.wc);
  assert.equal(item.savePath, path.join(h.capturesDir, `${UUID}.gif`));
  assert.equal(item.cancelled, undefined);
  assert.equal(fs.existsSync(h.capturesDir), true);
  item.emit('done', {}, 'completed');
  await new Promise((r) => setImmediate(r));
  assert.equal(h.captured.length, 1);
  assert.equal(h.captured[0].captureId, UUID);
  assert.deepEqual(h.captured[0].suggested, {
    category: 'gif', title: 'Dancing cat', creator: 'Ann', licenceCode: 'tenor',
    pageUrl: 'https://tenor.com/view/cat-gif-1', siteId: 'tenor',
  });
  assert.equal(h.captures.take(UUID).file, item.savePath);
  h.win.emit('closed');
  assert.equal(h.sess.listenerCount('will-download'), 0, 'the listener goes with the window');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: a hostile page cannot put anything unsafe in the suggestion', async () => {
  const h = harness({ meta: async () => ({ title: 'x'.repeat(900), ogTitle: 7, author: 'A\u0000\u001bB' }) });
  openBrowse('pixabay-sfx', h.deps);
  const item = fakeItem({ url: 'https://cdn.pixabay.com/a.mp3', filename: 'a.mp3' });
  h.wc.getURL = () => 'javascript:alert(1)';
  h.sess.emit('will-download', {}, item, h.wc);
  item.emit('done', {}, 'completed');
  await new Promise((r) => setImmediate(r));
  const s = h.captured[0].suggested;
  assert.equal(s.title.length, 200);
  assert.equal(s.creator, 'A B');
  assert.equal(s.pageUrl, '');
  assert.equal(s.category, 'sfx');
  assert.equal(s.licenceCode, 'pixabay');
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: metadata that fails or never comes falls back to the file name', async () => {
  const h = harness({ meta: () => Promise.reject(new Error('gone')) });
  openBrowse('tenor', h.deps);
  const item = fakeItem({ url: 'https://media.tenor.com/abc/cat-dance.gif', filename: 'cat-dance.gif' });
  h.sess.emit('will-download', {}, item, h.wc);
  item.emit('done', {}, 'completed');
  await new Promise((r) => setImmediate(r));
  assert.equal(h.captured[0].suggested.title, 'Cat Dance');
  assert.equal(h.captured[0].suggested.creator, '');
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: refused downloads are cancelled with a toast; interrupted ones leave no file', async () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  for (const [url, filename, total, text] of [
    ['https://media.tenor.com/setup.exe', 'setup.exe', 10, /isn't a media file/],
    ['https://evil.example/a.gif', 'a.gif', 10, /outside this site/],
    ['https://media.tenor.com/a.mp4', 'a.mp4', 3 * GiB, /2 GB/],
  ]) {
    const item = fakeItem({ url, filename, total });
    h.sess.emit('will-download', {}, item, h.wc);
    assert.equal(item.cancelled, true, filename);
    assert.equal(item.savePath, undefined);
    assert.match(h.toasts.pop(), text);
  }
  const item = fakeItem({ url: 'https://media.tenor.com/a.gif', filename: 'a.gif' });
  h.sess.emit('will-download', {}, item, h.wc);
  fs.writeFileSync(item.savePath, 'partial');
  item.emit('done', {}, 'interrupted');
  await new Promise((r) => setImmediate(r));
  assert.equal(fs.existsSync(item.savePath), false);
  assert.deepEqual(h.captured, []);
  assert.equal(h.captures.size, 0);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: a download that outgrows 2 GiB is cancelled', () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  const item = fakeItem({ url: 'https://media.tenor.com/a.mp4', filename: 'a.mp4', total: 0, received: 1 });
  h.sess.emit('will-download', {}, item, h.wc);
  item.emit('updated', {}, 'progressing');
  assert.equal(item.cancelled, undefined);
  item.getReceivedBytes = () => 2 * GiB + 1;
  item.emit('updated', {}, 'progressing');
  assert.equal(item.cancelled, true);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: the context menu offers Add to Open Shelf on site media only, and downloads through the same session', () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  const ask = (params) => h.wc.emit('context-menu', {}, params);
  ask({ mediaType: 'none', srcURL: '' });
  ask({ mediaType: 'image', srcURL: 'https://evil.example/a.gif' });
  ask({ mediaType: 'image', srcURL: 'blob:https://tenor.com/1' });
  assert.deepEqual(h.menus, []);
  for (const mediaType of ['image', 'video', 'audio']) ask({ mediaType, srcURL: 'https://media.tenor.com/a.gif' });
  assert.equal(h.menus.length, 3);
  assert.equal(h.menus[0][0].label, 'Add to Open Shelf');
  h.menus[0][0].click();
  assert.deepEqual(h.downloads, ['https://media.tenor.com/a.gif']);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

// ---- fix round 1

test('openBrowse: a subframe redirect off the site is cancelled silently; a main-frame one still opens externally', () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  const redirect = (url, isMainFrame, positional) => {
    const e = { url, preventDefault() { this.prevented = true; } };
    if (isMainFrame !== undefined && !positional) e.isMainFrame = isMainFrame;
    if (positional) h.wc.emit('will-redirect', e, url, false, isMainFrame);
    else h.wc.emit('will-redirect', e);
    return e;
  };
  const sub = redirect('https://ads.example/x', false);
  assert.equal(sub.prevented, true);
  const subOld = redirect('https://ads.example/y', false, true);
  assert.equal(subOld.prevented, true, 'the deprecated positional isMainFrame is read too');
  assert.deepEqual(h.toasts, []);
  assert.deepEqual(h.external, []);
  assert.equal(redirect('https://media.tenor.com/ok', false).prevented, undefined, 'an allowed subframe redirect is left alone');
  assert.equal(redirect('https://example.com/main', true).prevented, true);
  assert.deepEqual(h.toasts, ['Opened outside Open Shelf']);
  assert.deepEqual(h.external, ['https://example.com/main']);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: if the captures folder cannot be made, the download is cancelled, not left to a Save As dialog', () => {
  const h = harness();
  const fsFail = { ...fs, mkdirSync: () => { throw new Error('EACCES'); } };
  openBrowse('tenor', { ...h.deps, fs: fsFail });
  const item = fakeItem({ url: 'https://media.tenor.com/a.gif', filename: 'a.gif' });
  h.sess.emit('will-download', {}, item, h.wc);
  assert.equal(item.cancelled, true);
  assert.equal(item.savePath, undefined);
  assert.deepEqual(h.toasts, ["Couldn't save the download."]);
  assert.equal(h.captures.size, 0);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('openBrowse: a download from another webContents on the same partition is cancelled, not left to a Save As dialog', () => {
  const h = harness();
  openBrowse('tenor', h.deps);
  const item = fakeItem({ url: 'https://media.tenor.com/a.gif', filename: 'a.gif' });
  h.sess.emit('will-download', {}, item, new EventEmitter());
  assert.equal(item.cancelled, true);
  assert.equal(item.savePath, undefined);
  assert.deepEqual(h.captured, []);
  h.win.emit('closed');
  fs.rmSync(h.capturesDir, { recursive: true, force: true });
});

test('captureTitle: a list page’s generic title never names a download; the file name does', () => {
  // Pixabay Music's list page: every track would get this title.
  assert.equal(captureTitle({ filename: 'alexgrohl-energetic-action-sport-500409.mp3', pageTitle: 'Royalty-free music | Pixabay' }), 'Alexgrohl Energetic Action Sport');
  assert.equal(captureTitle({ filename: 'freesound_community-whoosh-6316.mp3', pageTitle: 'Free Sound Effects Download - Pixabay' }), 'Whoosh');
  // A search page names the search, not the track.
  assert.equal(captureTitle({ filename: 'epic-cinematic-trailer-12345.mp3', pageTitle: 'Cinematic Music - Royalty Free Download | Pixabay' }), 'Epic Cinematic Trailer');
});

test('captureTitle: on the file’s own page the page title wins (it names the same thing)', () => {
  assert.equal(captureTitle({ filename: 'alexgrohl-energetic-action-sport-500409.mp3', pageTitle: 'Energetic Action Sport | Royalty-free Music - Pixabay' }), 'Energetic Action Sport');
  assert.equal(captureTitle({ filename: 'cat.gif', pageTitle: 'Dancing cat' }), 'Dancing cat');
});

test('captureTitle: a meaningless file name falls back to the page title, then the raw name', () => {
  assert.equal(captureTitle({ filename: 'tenor.gif', pageTitle: 'Cat Dance GIF - Cat Dance - Discover & Share GIFs' }), 'Cat Dance GIF');
  assert.equal(captureTitle({ filename: '3f9a1c2b7d4e.json', pageTitle: 'Loading Spinner - Free Animation | LottieFiles' }), 'Loading Spinner');
  assert.equal(captureTitle({ filename: 'download.mp3', pageTitle: 'Royalty-free music | Pixabay' }), 'download');
  assert.equal(captureTitle({ filename: '', pageTitle: '' }), 'Untitled');
  // Mixed case in a file name is kept as written.
  assert.equal(captureTitle({ filename: 'Big_Splash_v2.wav', pageTitle: '' }), 'Big Splash v2');
});
