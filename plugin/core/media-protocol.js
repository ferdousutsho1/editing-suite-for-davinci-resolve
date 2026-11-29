'use strict';

// es-media:// protocol core. Lets the sandboxed renderer's <video>/<img> load only files this
// app downloaded, through opaque ids, with HTTP Range support so seeking works.
// main.js registers MEDIA_SCHEME with MEDIA_PRIVILEGES before app ready, then hands
// createProtocolHandler(registry) to protocol.handle (it wraps handleMediaRequest's result
// in `new Response(body, { status, headers })`).

const nodeFs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const MEDIA_SCHEME = 'es-media';
const MEDIA_PRIVILEGES = { standard: true, secure: true, stream: true, supportFetchAPI: true };

const MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.json': 'application/json',
};
const DEFAULT_MIME = 'application/octet-stream';

const ID_RE = /^[a-f0-9]{32}$/;

function mimeFor(filePath) {
  return MIME_TYPES[path.extname(String(filePath)).toLowerCase()] || DEFAULT_MIME;
}

// Parses a single-range `Range` header against a file of `size` bytes. `end` is inclusive.
// Returns null for "no usable range, serve the whole file with 200" (absent, malformed,
// non-bytes unit, multi-range), and 'unsatisfiable' when nothing in the file is covered (416).
function parseRange(header, size) {
  if (typeof header !== 'string') return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;

  if (m[1] === '') {
    // Suffix range: the last N bytes.
    const n = Number(m[2]);
    if (!Number.isSafeInteger(n)) return null;
    if (n === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - n), end: size - 1 };
  }

  const start = Number(m[1]);
  if (!Number.isSafeInteger(start)) return null;
  let end = m[2] === '' ? size - 1 : Number(m[2]);
  if (!Number.isSafeInteger(end)) return null;
  if (m[2] !== '' && end < start) return null; // invalid per RFC 9110: ignore the header
  if (start >= size) return 'unsatisfiable';
  end = Math.min(end, size - 1);
  return { start, end };
}

// Allow-list of files the renderer may load. Ids are opaque and stable per path
// (case-insensitive, matching Windows path semantics) and reveal nothing about the location.
function createMediaRegistry({ exists = nodeFs.existsSync } = {}) {
  const paths = new Map();

  function idFor(absPath) {
    const key = path.resolve(String(absPath)).toLowerCase();
    return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  }

  function register(absPath) {
    const id = idFor(absPath);
    paths.set(id, path.resolve(String(absPath)));
    return id;
  }

  function resolve(id) {
    if (typeof id !== 'string') return null;
    const p = paths.get(id);
    if (!p) return null;
    try {
      return exists(p) ? p : null;
    } catch {
      return null;
    }
  }

  // Forgets a path (a deleted library file): its id no longer resolves. True when it was known.
  function unregister(absPath) {
    return paths.delete(idFor(absPath));
  }

  function clear() {
    paths.clear();
  }

  return { idFor, register, unregister, resolve, clear };
}

// Only `es-media://file/<32 hex>` is valid; returns the id or null.
function parseMediaUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (u.protocol !== `${MEDIA_SCHEME}:` || u.hostname !== 'file') return null;
  if (u.search || u.hash || u.username || u.password || u.port) return null;
  const m = /^\/([^/]*)$/.exec(u.pathname);
  return m && ID_RE.test(m[1]) ? m[1] : null;
}

function getHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) return headers[k];
  }
  return undefined;
}

const notFound = () => ({ status: 404, headers: { 'Content-Type': 'text/plain' }, body: null });

async function handleMediaRequest(request, registry, { fs = nodeFs } = {}) {
  const id = parseMediaUrl(request && request.url);
  if (!id) return notFound();
  const filePath = registry.resolve(id);
  if (!filePath) return notFound();

  // Open first, then stat the open handle: a file deleted between the registry check and
  // here is a clean 404, and the stat and the stream are of the same file.
  let fh;
  try {
    fh = await fs.promises.open(filePath, 'r');
  } catch {
    return notFound();
  }
  const close = () => { fh.close().catch(() => {}); };
  let stat;
  try {
    stat = await fh.stat();
  } catch {
    close();
    return notFound();
  }
  if (!stat.isFile()) {
    close();
    return notFound();
  }

  const size = stat.size;
  const baseHeaders = {
    'Content-Type': mimeFor(filePath),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };

  const range = parseRange(getHeader(request.headers, 'range'), size);
  if (range === 'unsatisfiable') {
    close();
    return { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${size}` }, body: null };
  }

  const isHead = String(request.method || 'GET').toUpperCase() === 'HEAD';
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  const length = size === 0 ? 0 : end - start + 1;

  const headers = { ...baseHeaders, 'Content-Length': String(length) };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  const status = range ? 206 : 200;

  if (isHead || length === 0) {
    close();
    return { status, headers, body: null };
  }

  // The stream owns the handle from here (autoClose closes it when the stream ends or is destroyed).
  const stream = fh.createReadStream({ start, end });
  // Readable.toWeb destroys the node stream when the web stream is cancelled; the abort hook
  // covers a request that is aborted before anyone reads the body.
  if (request.signal && typeof request.signal.addEventListener === 'function') {
    const destroy = () => stream.destroy();
    if (request.signal.aborted) destroy();
    else request.signal.addEventListener('abort', destroy, { once: true });
  }
  return { status, headers, body: Readable.toWeb(stream) };
}

// The protocol.handle callback main.js registers: Electron passes a fetch Request and
// wants a Response back. The request's AbortSignal is passed on, so a cancelled
// <video> range request closes its file.
function createProtocolHandler(registry, { fs = nodeFs, Response: ResponseCtor = globalThis.Response } = {}) {
  return async (req) => {
    const r = await handleMediaRequest(
      { url: req.url, headers: req.headers, method: req.method, signal: req.signal },
      registry,
      { fs },
    );
    return new ResponseCtor(r.body, { status: r.status, headers: r.headers });
  };
}

module.exports = {
  MEDIA_SCHEME,
  MEDIA_PRIVILEGES,
  MIME_TYPES,
  mimeFor,
  parseRange,
  parseMediaUrl,
  createMediaRegistry,
  handleMediaRequest,
  createProtocolHandler,
};
