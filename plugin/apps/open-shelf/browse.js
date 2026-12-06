'use strict';

// The browser panel: a window onto one stock site, kept to that site's hosts, where a
// download (or right-click > Add to Open Shelf on media) becomes a capture. Main process.
// The Electron pieces (window factory, session getter, shell.openExternal, toast, menu) are
// injected so this file has no `require('electron')`; Task 15 wires the real ones.

const crypto = require('crypto');
const nodeFs = require('fs');
const path = require('path');
const { MEDIA_EXTS, MAX_BYTES, CAPTURES_DIR, createCaptures, captureFileName, mediaExt } = require('./capture');

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
};

const PIXABAY = ['pixabay.com', 'cdn.pixabay.com'];
const BROWSE_SITES = deepFreeze({
  'pixabay-music': { title: 'Pixabay Music', startUrl: 'https://pixabay.com/music/', hosts: PIXABAY, licence: 'pixabay', category: 'music' },
  'pixabay-sfx': { title: 'Pixabay Sound effects', startUrl: 'https://pixabay.com/sound-effects/', hosts: PIXABAY, licence: 'pixabay', category: 'sfx' },
  'pixabay-gifs': { title: 'Pixabay GIFs', startUrl: 'https://pixabay.com/gifs/', hosts: PIXABAY, licence: 'pixabay', category: 'gif' },
  tenor: { title: 'Tenor', startUrl: 'https://tenor.com/', hosts: ['tenor.com', 'media.tenor.com', 'c.tenor.com'], licence: 'tenor', category: 'gif' },
  lottiefiles: {
    title: 'LottieFiles', startUrl: 'https://lottiefiles.com/free-animations/',
    hosts: ['lottiefiles.com', 'assets*.lottiefiles.com', 'lottie.host'], licence: 'lottie-simple', category: 'sticker',
  },
});

const TOAST_OUTSIDE = 'Opened outside Open Shelf';
const REASON_TEXT = {
  NOT_MEDIA: "That isn't a media file Open Shelf can add.",
  HOST_NOT_ALLOWED: "That download comes from outside this site, so it wasn't added.",
  FILE_TOO_LARGE: 'This file is over the 2 GB limit.',
};
const META_WORLD_ID = 1999;
const META_TIMEOUT_MS = 2000;
// Runs in the page's isolated world. Whatever it returns is untrusted.
const META_SCRIPT = `(() => {
  const m = (sel) => { const e = document.querySelector(sel); return e ? e.getAttribute('content') : ''; };
  return { title: document.title, ogTitle: m('meta[property="og:title"]'), author: m('meta[name="author"]') };
})()`;

const hostMatches = (pattern, host) => {
  if (pattern.startsWith('*.')) return host.length > pattern.length - 1 && host.endsWith(pattern.slice(1));
  if (pattern.includes('*')) {
    const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9-]*')}$`);
    return re.test(host);
  }
  return pattern === host;
};

// https: only, on one of the site's hosts: exact, `*.suffix`, or a `*` inside a label.
function allowedHost(siteId, url) {
  const site = Object.prototype.hasOwnProperty.call(BROWSE_SITES, siteId) ? BROWSE_SITES[siteId] : null;
  if (!site) return false;
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  return site.hosts.some((p) => hostMatches(p, host));
}

// Whether a download from a site's page may be kept: {ok: true, ext} or {ok: false, reason}.
function acceptDownload({ siteId, url, filename, totalBytes } = {}) {
  // The file name's extension decides when it has one; the URL's only when it has none.
  const named = /\.[A-Za-z0-9]+$/.test(String(filename || ''));
  let fromUrl = '';
  try { fromUrl = new URL(String(url)).pathname; } catch { /* no URL extension */ }
  const ext = named ? mediaExt(filename) : mediaExt(fromUrl);
  if (!ext) return { ok: false, reason: 'NOT_MEDIA' };
  if (!allowedHost(siteId, url)) return { ok: false, reason: 'HOST_NOT_ALLOWED' };
  if (typeof totalBytes === 'number' && totalBytes > MAX_BYTES) return { ok: false, reason: 'FILE_TOO_LARGE' };
  return { ok: true, ext };
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
// Page text is untrusted: a string, no control characters, at most 200 characters.
function cleanText(value) {
  return typeof value === 'string' ? value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}

function cleanMeta(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { title: cleanText(r.ogTitle) || cleanText(r.title), creator: cleanText(r.author) };
}

// ---- A capture's title
// The page's title only names the file on the file's own page; on a list or search page
// it is the same generic text for every download. So the download's file name decides,
// and the page title wins only when it names the same thing (it has nicer spelling).

// Page-title pieces that name the site or the kind of page, never the file.
const GENERIC_SEGMENT = [
  /^(pixabay|tenor|lottiefiles|giphy)$/i, /royalty[\s-]*free/i, /\bfree\b.*\b(download|music|sounds?|stock|animations?|gifs?|effects?)\b/i,
  /^download\b/i, /discover (&|and) share/i, /^(gifs?|stickers?|music|sound effects?|animations?)$/i,
];
// File names that say nothing about the file.
const GENERIC_NAME = /^(download|file|audio|sound|music|video|image|animation|untitled|tenor|giphy|media|output|clip|track|lottie|data|preview)$/i;

// The first piece of a page title that isn't about the site: "Rain - Royalty-free Music | Pixabay" -> "Rain".
function pageTitleName(title) {
  const parts = cleanText(title).split(/\s+[|–—-]\s+/).map((p) => p.trim()).filter(Boolean);
  return parts.find((p) => !GENERIC_SEGMENT.some((re) => re.test(p))) || '';
}

// A download's file name as words: "alexgrohl-epic-cinematic-trailer-500409.mp3" ->
// "Alexgrohl Epic Cinematic Trailer". '' when it is a hash, an id or a generic word.
function fileTitleName(filename) {
  let base = path.parse(cleanText(filename)).name;
  base = base.replace(/^freesound_community[-_]/i, '').replace(/[-_ ]+\d+$/, '');
  const words = base.replace(/[-_.+]+/g, ' ').replace(/\s+/g, ' ').trim();
  const letters = (words.match(/\p{L}/gu) || []).length;
  if (letters < 3 || GENERIC_NAME.test(words) || /^[0-9a-f\s]{8,}$/i.test(words)) return '';
  return words === words.toLowerCase() ? words.replace(/(^|\s)(\p{L})/gu, (_m, s, c) => s + c.toUpperCase()) : words;
}

const slugOf = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function captureTitle({ filename, pageTitle } = {}) {
  const fromPage = pageTitleName(pageTitle);
  const fromFile = fileTitleName(filename);
  if (fromFile && fromPage) {
    const a = slugOf(fromFile);
    const b = slugOf(fromPage);
    return a.includes(b) || b.includes(a) ? fromPage : fromFile;
  }
  return fromFile || fromPage || path.parse(cleanText(filename)).name || 'Untitled';
}

const safeOpenExternal =(openExternal, url) => {
  try {
    const u = new URL(String(url));
    if (u.protocol === 'https:' || u.protocol === 'http:') openExternal(u.toString());
  } catch { /* not a URL: nothing to open */ }
};

const OPEN = new Map(); // siteId -> window, so a second click on a site brings the first forward

// Opens (or brings forward) the panel for a site. `onCaptured({captureId, suggested})` is called
// for each downloaded file, which is now held by `captures`. Dependencies:
//   createWindow(options) -> BrowserWindow;  getSession(partition) -> Session;
//   openExternal(url);  toast(message);  showContextMenu(win, [{label, click}]);
//   captures (createCaptures());  capturesDir;  randomUUID;  fs;  parent (a window).
function openBrowse(siteId, {
  onCaptured, createWindow, getSession, openExternal, toast, showContextMenu,
  captures = createCaptures(), capturesDir = CAPTURES_DIR, randomUUID = crypto.randomUUID, fs = nodeFs, parent,
} = {}) {
  const site = Object.prototype.hasOwnProperty.call(BROWSE_SITES, siteId) ? BROWSE_SITES[siteId] : null;
  if (!site) throw Object.assign(new Error('Unknown site.'), { code: 'UNKNOWN_SITE' });
  const existing = OPEN.get(siteId);
  if (existing && !(existing.isDestroyed && existing.isDestroyed())) {
    if (existing.isMinimized && existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
  }

  const partition = `persist:openshelf-${siteId}`;
  const win = createWindow({
    width: 1100, height: 800, title: `${site.title} — Open Shelf`, autoHideMenuBar: true,
    ...(parent ? { parent } : {}),
    webPreferences: {
      partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, spellcheck: false,
    },
  });
  OPEN.set(siteId, win);
  const wc = win.webContents;
  const sess = getSession(partition);
  const tell = (m) => { try { toast(m); } catch { /* a toast never breaks the panel */ } };

  // A page asks for the camera, notifications, location...: no to everything.
  sess.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  if (sess.setPermissionCheckHandler) sess.setPermissionCheckHandler(() => false);
  if (sess.setDevicePermissionHandler) sess.setDevicePermissionHandler(() => false);

  // Moving off the site's hosts happens in the user's own browser instead.
  const leave = (event, ...args) => {
    const first = args[0];
    const target = typeof first === 'string' ? first : (event && event.url) || '';
    if (allowedHost(siteId, target)) return;
    event.preventDefault();
    // will-redirect also fires for iframes (ads, embeds): those are only stopped, never
    // sent to the user's browser. isMainFrame is on the event; older Electron passes it 3rd.
    const isMainFrame = event && typeof event.isMainFrame === 'boolean' ? event.isMainFrame : args[2] !== false;
    if (!isMainFrame) return;
    tell(TOAST_OUTSIDE);
    safeOpenExternal(openExternal, target);
  };
  wc.on('will-navigate', leave);
  wc.on('will-redirect', leave);
  wc.setWindowOpenHandler(({ url }) => {
    if (allowedHost(siteId, url)) wc.loadURL(url);
    return { action: 'deny' };
  });

  // Downloads: kept only when acceptDownload says so; metadata is read from the page at that moment.
  const onWillDownload = (event, item, sourceWc) => {
    // Not ours (another window on the same partition): cancel, or Electron asks where to save it.
    if (sourceWc && sourceWc !== wc) { item.cancel(); return; }
    const url = item.getURL();
    const verdict = acceptDownload({ siteId, url, filename: item.getFilename(), totalBytes: item.getTotalBytes() });
    if (!verdict.ok) {
      item.cancel();
      tell(REASON_TEXT[verdict.reason] || REASON_TEXT.NOT_MEDIA);
      return;
    }
    const captureId = randomUUID();
    const file = path.join(capturesDir, captureFileName(captureId, verdict.ext));
    try {
      fs.mkdirSync(capturesDir, { recursive: true });
    } catch {
      item.cancel(); // without a save path Electron would show Save As and keep the file anywhere
      tell("Couldn't save the download.");
      return;
    }
    item.setSavePath(file); // must happen now, or Electron asks where to save
    const pageUrl = (() => { try { return wc.getURL(); } catch { return ''; } })();
    const metaP = readMeta(wc);
    item.on('updated', () => { if (item.getReceivedBytes() > MAX_BYTES) { item.cancel(); tell(REASON_TEXT.FILE_TOO_LARGE); } });
    item.once('done', async (_e, state) => {
      if (state !== 'completed') {
        try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
        if (state === 'interrupted') tell("The download didn't finish.");
        return;
      }
      const meta = await metaP;
      const suggested = {
        category: site.category,
        title: captureTitle({ filename: item.getFilename(), pageTitle: meta.title }),
        creator: meta.creator,
        licenceCode: site.licence,
        pageUrl: /^https:/i.test(pageUrl) ? pageUrl : '',
        siteId,
      };
      const id = captures.add(file, suggested, captureId);
      try { if (onCaptured) onCaptured({ captureId: id, suggested }); } catch { /* the caller's problem */ }
    });
  };
  sess.on('will-download', onWillDownload);

  // Right-click on an image, video or audio from the site: Add to Open Shelf.
  wc.on('context-menu', (_event, params) => {
    if (!['image', 'video', 'audio'].includes(params && params.mediaType)) return;
    if (!allowedHost(siteId, params.srcURL)) return;
    if (showContextMenu) showContextMenu(win, [{ label: 'Add to Open Shelf', click: () => wc.downloadURL(params.srcURL) }]);
  });

  win.on('closed', () => {
    sess.removeListener('will-download', onWillDownload);
    if (OPEN.get(siteId) === win) OPEN.delete(siteId);
  });
  Promise.resolve(wc.loadURL(site.startUrl)).catch(() => { /* the window shows its own error page */ });
  return win;
}

// Title and author from the page, untrusted. Never rejects and never waits long.
async function readMeta(wc) {
  try {
    const raw = await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(META_WORLD_ID, [{ code: META_SCRIPT }]),
      new Promise((resolve) => { setTimeout(() => resolve(null), META_TIMEOUT_MS).unref(); }),
    ]);
    return cleanMeta(raw);
  } catch {
    return { title: '', creator: '' };
  }
}

module.exports = { BROWSE_SITES, MEDIA_EXTS, allowedHost, acceptDownload, cleanText, cleanMeta, captureTitle, openBrowse };
