'use strict';

// Renders a Lottie animation (.json, or a .lottie archive) to ProRes 4444 with alpha.
// Resolve imports Lottie as a 'Geometry' item with no FPS or frame count, and a ranged
// append crashed it (facts file, "Lottie import"), so Lottie downloads are always rendered
// (controller ruling R6). Main process only.
//
// A hidden offscreen, transparent BrowserWindow (no preload, sandboxed) loads the local
// lottie-render.html, which runs the vendored lottie_light.min.js. Each frame comes back as
// a PNG data URL; ffmpeg encodes the PNGs. The window factory is injected (tests use a fake).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { buildConvertArgs } = require('./convert');

const HTML_PATH = path.join(__dirname, 'lottie-render.html');
const LIB_PATH = path.join(__dirname, '..', '..', 'vendor', 'lottie_light.min.js');
const MAX_SIDE = 4096;
const MAX_FRAMES = 3600;
const MAX_JSON_BYTES = 64 * 1024 * 1024;
const PNG_PREFIX = 'data:image/png;base64,';

const coded = (code, message) => Object.assign(new Error(message), { code });
const badLottie = () => coded('LOTTIE_INVALID', "This Lottie file couldn't be read.");

// ---- .lottie archives (zip): the first animation, with its images inlined.

function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw badLottie();
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw badLottie();
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    entries.set(name, { method, size, local });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function zipRead(buf, entry) {
  const at = entry.local;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) throw badLottie();
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const data = buf.subarray(start, start + entry.size);
  if (entry.method === 0) return data;
  if (entry.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_JSON_BYTES });
  throw badLottie();
}

const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

function fromDotLottie(buf) {
  const entries = zipEntries(buf);
  const name = [...entries.keys()].find((k) => /^(animations|a)\/[^/]+\.json$/i.test(k));
  if (!name) throw badLottie();
  const data = JSON.parse(zipRead(buf, entries.get(name)).toString('utf8'));
  // Images live beside the animation in the archive: inline them as data URLs.
  for (const asset of Array.isArray(data && data.assets) ? data.assets : []) {
    if (!asset || typeof asset.p !== 'string' || asset.e === 1 || /^data:/.test(asset.p)) continue;
    const file = ['images/', 'i/'].map((d) => d + path.posix.basename(asset.p)).find((k) => entries.has(k));
    const type = IMAGE_TYPES[path.extname(asset.p).slice(1).toLowerCase()];
    if (!file || !type) continue;
    asset.p = `data:${type};base64,${zipRead(buf, entries.get(file)).toString('base64')}`;
    asset.u = '';
    asset.e = 1;
  }
  return data;
}

// The animation's data and timing from a .json or .lottie file. Throws LOTTIE_INVALID for
// anything that isn't a usable animation, LOTTIE_TOO_LONG past 3600 frames.
function readLottie(file, { readFile = fs.readFileSync } = {}) {
  let data;
  try {
    const buf = readFile(file);
    if (buf.length > MAX_JSON_BYTES) throw badLottie();
    data = /\.lottie$/i.test(file) ? fromDotLottie(buf) : JSON.parse(buf.toString('utf8'));
  } catch (err) {
    if (err && err.code === 'LOTTIE_INVALID') throw err;
    throw badLottie();
  }
  const fr = Number(data && data.fr);
  const ip = Number(data && data.ip);
  const op = Number(data && data.op);
  const w = Number(data && data.w);
  const h = Number(data && data.h);
  const valid = fr > 0 && fr <= 120 && Number.isFinite(ip) && op > ip
    && Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE;
  if (!valid) throw badLottie();
  const frames = Math.ceil(op - ip);
  if (frames > MAX_FRAMES) throw coded('LOTTIE_TOO_LONG', 'This Lottie animation is too long to render.');
  return { data, fps: fr, frames, width: w, height: h };
}

// Renders `input` to ProRes 4444 at `output`, with PNG frames in `workDir`. Resolves
// {fps, frames, width, height}. deps: createWindow(options) -> BrowserWindow-like
// ({loadFile, webContents: {executeJavaScript}, destroy, isDestroyed}), run (proc.run),
// ffmpeg (path), fs, libPath (the vendored lottie_light.min.js).
async function renderLottie({ input, output, workDir, signal }, {
  createWindow, run, ffmpeg, fs: fsx = fs, libPath = LIB_PATH,
}) {
  if (!fsx.existsSync(libPath)) throw coded('LOTTIE_RENDERER_MISSING', "The Lottie renderer isn't installed yet.");
  if (typeof createWindow !== 'function') throw coded('LOTTIE_RENDERER_MISSING', "The Lottie renderer isn't installed yet.");
  const throwIfAborted = () => { if (signal && signal.aborted) throw new Error('CANCELLED'); };
  const anim = readLottie(input, { readFile: fsx.readFileSync });
  const framesDir = path.join(workDir, 'frames');
  fsx.mkdirSync(framesDir, { recursive: true });

  const win = createWindow({
    show: false,
    width: anim.width,
    height: anim.height,
    frame: false,
    transparent: true,
    webPreferences: {
      offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
    },
  });
  try {
    const wc = win.webContents;
    if (typeof wc.setWindowOpenHandler === 'function') wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    if (typeof wc.on === 'function') wc.on('will-navigate', (e) => e.preventDefault());
    await win.loadFile(HTML_PATH);
    throwIfAborted();
    // A JSON string literal: the page parses it, nothing in the file is ever evaluated.
    const total = await wc.executeJavaScript(`window.lottieLoad(${JSON.stringify(JSON.stringify(anim.data))})`);
    const frames = Math.min(anim.frames, Number.isInteger(total) && total > 0 ? total : anim.frames);
    for (let i = 0; i < frames; i += 1) {
      throwIfAborted();
      const url = await wc.executeJavaScript(`window.lottieFrame(${i})`);
      if (typeof url !== 'string' || !url.startsWith(PNG_PREFIX)) throw coded('LOTTIE_RENDER_FAILED', "The Lottie animation couldn't be rendered.");
      fsx.writeFileSync(path.join(framesDir, `f${String(i).padStart(5, '0')}.png`), Buffer.from(url.slice(PNG_PREFIX.length), 'base64'));
    }
    anim.frames = frames;
  } finally {
    try { if (!win.isDestroyed || !win.isDestroyed()) win.destroy(); } catch { /* already gone */ }
  }

  throwIfAborted();
  const r = await run(ffmpeg, buildConvertArgs('prores4444', path.join(framesDir, 'f%05d.png'), output, { fps: anim.fps }), { signal });
  throwIfAborted();
  if (!r || r.code !== 0) throw coded('LOTTIE_RENDER_FAILED', "The Lottie animation couldn't be rendered.");
  return { fps: anim.fps, frames: anim.frames, width: anim.width, height: anim.height };
}

module.exports = { renderLottie, readLottie, HTML_PATH, LIB_PATH };
