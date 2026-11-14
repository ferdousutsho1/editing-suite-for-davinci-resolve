'use strict';

// Locating and installing the external tools (yt-dlp, ffmpeg, node). Main process only.

const fs = require('fs');
const path = require('path');
const https = require('https');
const proc = require('./proc');
const { videoEncodeArgs } = require('../apps/clip-grabber/ytdlp');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const MAX_REDIRECTS = 5;
const INSTALL_TIMEOUT_MS = 120000; // the whole yt-dlp download
const INSTALL_STALL_MS = 30000; // no bytes for this long
const UPDATE_TIMEOUT_MS = 120000;

// First <dir>\<name>.exe on PATH (Windows: ';'-separated, entries may be quoted).
// Replaces where.exe: no process, and only .exe files count.
function findOnPath(name, { envPath = process.env.PATH, existsSync = fs.existsSync } = {}) {
  for (const raw of String(envPath || '').split(';')) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1').trim();
    if (!dir) continue;
    const candidate = path.win32.join(dir, `${name}.exe`);
    try {
      if (existsSync(candidate)) return candidate;
    } catch { /* unreadable entry: skip */ }
  }
  return null;
}

// yt-dlp: the app's own copy in localBinDir first, then PATH. ffmpeg and node: PATH.
async function locateTools({ localBinDir, envPath = process.env.PATH, existsSync = fs.existsSync } = {}) {
  const opts = { envPath, existsSync };
  let ytdlp = null;
  if (localBinDir) {
    const local = path.win32.join(localBinDir, 'yt-dlp.exe');
    if (existsSync(local)) ytdlp = local;
  }
  if (!ytdlp) ytdlp = findOnPath('yt-dlp', opts);
  return { ytdlp, ffmpeg: findOnPath('ffmpeg', opts), node: findOnPath('node', opts) };
}

// Downloads url to dest, following redirects. Rejects after timeoutMs overall,
// or stallMs without a byte. The file stream is closed before rejecting, so
// the caller can delete dest.
function fetchToFile(url, dest, { get, timeoutMs, stallMs, maxRedirects }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    let res = null;
    let out = null;
    let stallTimer = null;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      clearTimeout(stallTimer);
      if (!err) { resolve(); return; }
      if (res) res.destroy();
      if (req) req.destroy();
      if (out && !out.closed) {
        out.once('close', () => reject(err));
        out.destroy();
      } else {
        reject(err);
      }
    };
    const overallTimer = setTimeout(() => {
      finish(new Error('Downloading yt-dlp took too long. Check your connection and try again.'));
    }, timeoutMs);
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        finish(new Error('The yt-dlp download stalled. Check your connection and try again.'));
      }, stallMs);
    };

    const request = (u, redirectsLeft) => {
      armStall();
      req = get(u, { headers: { 'User-Agent': 'editing-suite' } }, (r) => {
        if (settled) { r.resume(); return; }
        res = r;
        armStall();
        const status = r.statusCode || 0;
        if (status >= 300 && status < 400 && r.headers.location) {
          r.resume();
          if (redirectsLeft <= 0) {
            finish(new Error('Too many redirects while downloading yt-dlp.'));
            return;
          }
          request(new URL(r.headers.location, u).toString(), redirectsLeft - 1);
          return;
        }
        if (status !== 200) {
          r.resume();
          finish(new Error(`Downloading yt-dlp failed (HTTP ${status}).`));
          return;
        }
        out = fs.createWriteStream(dest);
        r.on('data', armStall);
        r.on('error', finish);
        out.on('error', finish);
        out.on('finish', () => out.close((err) => finish(err || null)));
        r.pipe(out);
      });
      req.on('error', finish);
    };
    request(url, maxRedirects);
  });
}

async function installYtDlp(localBinDir, {
  get = https.get, timeoutMs = INSTALL_TIMEOUT_MS, stallMs = INSTALL_STALL_MS, url = YTDLP_URL,
} = {}) {
  fs.mkdirSync(localBinDir, { recursive: true });
  const final = path.join(localBinDir, 'yt-dlp.exe');
  const part = final + '.part';
  try {
    await fetchToFile(url, part, { get, timeoutMs, stallMs, maxRedirects: MAX_REDIRECTS });
    fs.renameSync(part, final);
  } catch (err) {
    try { fs.rmSync(part, { force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* best effort */ }
    throw err;
  }
  return final;
}

async function updateYtDlp(ytdlpPath, { run = proc.run, timeoutMs = UPDATE_TIMEOUT_MS } = {}) {
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  let r;
  try {
    r = await run(ytdlpPath, ['-U'], { signal: ac.signal });
  } catch (err) {
    if (timedOut) throw new Error('Updating yt-dlp took too long. Check your connection and try again.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (r.code !== 0) {
    const last = String(r.stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
    throw new Error(last || 'yt-dlp update failed.');
  }
  return r.stdout;
}

const encoderCache = new Map();
const ENCODER_TIMEOUT_MS = 10000;

async function probeEncoder(ffmpegPath, runFn, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const list = await runFn(ffmpegPath, ['-hide_banner', '-encoders'], { signal: ac.signal });
    if (list.code !== 0 || !/hevc_nvenc/.test(list.stdout)) return 'libx264';
    const trial = await runFn(
      ffmpegPath,
      [
        '-hide_banner', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=0.2',
        ...videoEncodeArgs('hevc_nvenc'),
        '-f', 'null', '-',
      ],
      { signal: ac.signal },
    );
    return trial.code === 0 ? 'hevc_nvenc' : 'libx264';
  } catch {
    return 'libx264';
  } finally {
    clearTimeout(timer);
  }
}

// NVENC shows up in the encoder list on machines with no NVIDIA GPU, so confirm it
// with a tiny trial encode using the real settings. Cached per ffmpeg path.
function detectEncoder(ffmpegPath, { run: runFn = proc.run, timeoutMs = ENCODER_TIMEOUT_MS } = {}) {
  if (!encoderCache.has(ffmpegPath)) encoderCache.set(ffmpegPath, probeEncoder(ffmpegPath, runFn, timeoutMs));
  return encoderCache.get(ffmpegPath);
}

module.exports = { locateTools, findOnPath, installYtDlp, updateYtDlp, detectEncoder };
