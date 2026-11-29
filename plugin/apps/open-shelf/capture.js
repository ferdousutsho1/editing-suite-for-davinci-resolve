'use strict';

// Captures: files the browser panel or paste-a-link downloaded into a temp folder, waiting
// for the user to pick a category and send them to the download service (which deletes them
// after its job). Also paste-a-link itself. Main process only.

const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const nodeFs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { fetchToFile } = require('../../core/tools');
const { OPEN_SHELF_IDS } = require('../../core/categories');

const MAX_BYTES = 2 * 1024 ** 3;
const MAX_CAPTURES = 20;
const EXPIRE_MS = 3600e3;
const SWEEP_MS = 5 * 60e3;
const DOWNLOAD_TIMEOUT_MS = 6 * 3600e3;
const STALL_MS = 60e3;
const MAX_REDIRECTS = 5;
// Where captured files go. The service deletes a capture only when it is directly in here.
const CAPTURES_DIR = path.join(os.tmpdir(), 'EditingSuite', 'captures');
// The only file types a capture may have. Every one matches the service's /^[a-z0-9]{1,8}$/.
const MEDIA_EXTS = Object.freeze([
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'mp4', 'mov', 'webm', 'gif', 'webp', 'png', 'jpg', 'jpeg', 'json', 'lottie',
]);

const MESSAGES = {
  BAD_URL: "That doesn't look like a web link.",
  NOT_HTTPS: 'Only https links can be added.',
  PRIVATE_ADDRESS: "Links to this computer or your local network can't be added.",
  DNS_FAILED: "Couldn't find that website.",
  NOT_MEDIA: "That link isn't a media file Open Shelf can add.",
  FILE_TOO_LARGE: 'This file is over the 2 GB limit.',
  BAD_CATEGORY: 'Unknown category.',
};

const coded = (code, message) => Object.assign(new Error(message || MESSAGES[code] || code), { code });

// The lower-case extension of a file name or URL path when it is on the allow-list, else ''.
// (`.jpeg` stays `jpeg`; the service files both as jpg.)
function mediaExt(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name == null ? '' : name));
  const ext = m ? m[1].toLowerCase() : '';
  return MEDIA_EXTS.includes(ext) ? ext : '';
}

// The one name a capture's file may have. `ext` must be on the allow-list.
function captureFileName(captureId, ext) {
  if (!/^[0-9a-f-]{36}$/.test(String(captureId)) || !MEDIA_EXTS.includes(ext)) throw coded('NOT_MEDIA');
  return `${captureId}.${ext}`;
}

// ---- the held captures

function createCaptures({
  now = Date.now, rm = (f) => nodeFs.rmSync(f, { force: true }), randomUUID = crypto.randomUUID,
  max = MAX_CAPTURES, expireMs = EXPIRE_MS, sweepMs = SWEEP_MS,
} = {}) {
  const held = new Map(); // captureId -> {file, suggested, at}; insertion order = oldest first
  const drop = (id, entry) => {
    held.delete(id);
    try { rm(entry.file); } catch { /* best effort */ }
  };
  function sweep() {
    for (const [id, entry] of [...held]) if (now() - entry.at >= expireMs) drop(id, entry);
  }
  // Untaken captures also expire while nobody is calling in. Never keeps the process alive.
  const timer = sweepMs > 0 ? setInterval(sweep, sweepMs) : null;
  if (timer && timer.unref) timer.unref();

  return {
    // `captureId` may be given when the file was already named after it.
    add(file, suggested = {}, captureId = randomUUID()) {
      sweep();
      held.set(captureId, { file, suggested: { ...suggested }, at: now() });
      while (held.size > max) {
        const [oldestId, oldest] = held.entries().next().value;
        drop(oldestId, oldest);
      }
      return captureId;
    },
    // The capture, once: it is forgotten here and the file is the caller's to use or delete.
    take(captureId) {
      sweep();
      const entry = held.get(captureId);
      if (!entry) return null;
      held.delete(captureId);
      return { file: entry.file, suggested: entry.suggested };
    },
    sweep,
    get size() { return held.size; },
    close() { if (timer) clearInterval(timer); },
  };
}

// ---- local and private addresses

function privateV4(parts) {
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127); // carrier-grade NAT, also not the public internet
}

// An IP literal (no brackets) in loopback, private, link-local or unspecified space.
function isPrivateAddress(address) {
  const ip = String(address == null ? '' : address).replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(ip)) return privateV4(ip.split('.').map(Number));
  if (!net.isIPv6(ip)) return false;
  const lower = ip.toLowerCase();
  // ::ffff:a.b.c.d and ::ffff:aabb:ccdd carry an IPv4 address.
  const mapped = /^(?:0{0,4}:){0,5}ffff:(.+)$/.exec(lower);
  if (mapped) {
    const rest = mapped[1];
    if (net.isIPv4(rest)) return privateV4(rest.split('.').map(Number));
    const hex = rest.split(':').map((h) => parseInt(h, 16));
    if (hex.length === 2 && hex.every(Number.isFinite)) return privateV4([hex[0] >> 8, hex[0] & 255]);
  }
  const first = parseInt(lower.split(':')[0] || '0', 16);
  return lower === '::1' || lower === '::'
    || (first >= 0xfc00 && first <= 0xfdff) // fc00::/7
    || (first >= 0xfe80 && first <= 0xfebf); // fe80::/10
}

// A host name that is, or is certainly local: localhost, *.localhost, a private IP literal.
function isPrivateHost(hostname) {
  const host = String(hostname == null ? '' : hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return isPrivateAddress(host);
}

// ---- paste-a-link

// A title from the link's file name: "Big%20Splash.mp3" -> "Big Splash".
function titleFromUrl(u) {
  let base = '';
  try { base = decodeURIComponent(path.posix.basename(u.pathname)); } catch { base = path.posix.basename(u.pathname); }
  return base.replace(/\.[A-Za-z0-9]{1,8}$/, '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200);
}

// Checks the link, downloads it into capturesDir as <captureId>.<ext> and holds it.
//   url, category, title?     what the user typed and chose;
//   captures                  a createCaptures() instance;  capturesDir   where files go;
//   http {get}                an https.get-compatible function (the download);
//   lookup                    dns.promises.lookup-compatible, so a name that resolves into
//                             the local network is refused (also at connect time, which
//                             covers redirects);
//   signal, onProgress        passed to the download.
// Resolves to the captureId. Rejects with a coded Error whose message is for the user.
async function pasteLink({
  url, category, title, creator,
  captures, capturesDir = CAPTURES_DIR, http = { get: https.get }, lookup = dns.promises.lookup,
  randomUUID = crypto.randomUUID, fs = nodeFs, signal, onProgress,
  timeoutMs = DOWNLOAD_TIMEOUT_MS, stallMs = STALL_MS,
}) {
  if (!OPEN_SHELF_IDS.includes(category)) throw coded('BAD_CATEGORY');
  let u;
  try { u = new URL(String(url).trim()); } catch { throw coded('BAD_URL'); }
  if (u.protocol !== 'https:') throw coded('NOT_HTTPS'); // http:, file:, data: ... all the same answer
  if (isPrivateHost(u.hostname)) throw coded('PRIVATE_ADDRESS');
  const ext = mediaExt(u.pathname);
  if (!ext) throw coded('NOT_MEDIA');

  // Every address the name resolves to must be public.
  async function publicAddresses(hostname) {
    const bare = hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(bare)) return [{ address: bare, family: net.isIPv6(bare) ? 6 : 4 }];
    let found;
    try { found = await lookup(bare, { all: true }); } catch { throw coded('DNS_FAILED'); }
    const list = Array.isArray(found) ? found : [found];
    if (!list.length) throw coded('DNS_FAILED');
    if (list.some((a) => isPrivateAddress(a.address))) throw coded('PRIVATE_ADDRESS');
    return list;
  }
  await publicAddresses(u.hostname);

  // The same check at connect time for every hop, so a redirect or a second lookup that
  // answers differently (DNS rebinding) can't reach the local network.
  const guardedLookup = (hostname, options, cb) => {
    const done = typeof options === 'function' ? options : cb;
    const opts = typeof options === 'function' ? {} : options || {};
    publicAddresses(hostname).then((list) => {
      if (opts.all) done(null, list);
      else done(null, list[0].address, list[0].family);
    }, done);
  };
  const get = (target, opts, cb) => {
    let host = '';
    try { host = new URL(target).hostname; } catch { /* the download rejects it */ }
    if (host && isPrivateHost(host)) {
      const req = new EventEmitter();
      req.destroy = () => {};
      process.nextTick(() => req.emit('error', coded('PRIVATE_ADDRESS')));
      return req;
    }
    return http.get(target, { ...opts, lookup: guardedLookup }, cb);
  };

  const captureId = randomUUID();
  const file = path.join(capturesDir, captureFileName(captureId, ext));
  const part = `${file}.part`;
  fs.mkdirSync(capturesDir, { recursive: true });
  try {
    await fetchToFile(u.toString(), part, {
      get, timeoutMs, stallMs, maxRedirects: MAX_REDIRECTS, name: 'the file',
      httpsOnly: true, maxBytes: MAX_BYTES, onProgress, signal,
    });
    fs.renameSync(part, file);
  } catch (err) {
    try { fs.rmSync(part, { force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* best effort */ }
    throw err;
  }
  return captures.add(file, {
    category,
    title: (typeof title === 'string' && title.trim().slice(0, 200)) || titleFromUrl(u),
    creator: (typeof creator === 'string' && creator.trim().slice(0, 200)) || '',
    licenceCode: 'unknown',
    pageUrl: u.toString(),
    siteId: 'link',
  }, captureId);
}

module.exports = {
  MEDIA_EXTS, MAX_BYTES, CAPTURES_DIR, MESSAGES,
  createCaptures, captureFileName, mediaExt, isPrivateAddress, isPrivateHost, pasteLink, titleFromUrl,
};
