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

const coded = (code, message) => Object.assign(new Error(message), { code });

// Downloads url to dest, following redirects. Rejects after timeoutMs overall,
// or stallMs without a byte. The file stream is closed before rejecting, so
// the caller can delete dest. `name` words the timeout messages ("Downloading
// <name> took too long"). Options for Open Shelf's downloads:
//   headers      sent on the first request, and on redirects to the same origin
//                (Authorization never follows a redirect to another host);
//   httpsOnly    every URL, redirects included, must be https: (FILE_URL_NOT_HTTPS);
//   maxBytes     a larger Content-Length or body fails with FILE_TOO_LARGE;
//   onProgress   ({received, total}) per chunk; total is null without a Content-Length;
//   signal       aborting rejects with CANCELLED.
function fetchToFile(url, dest, {
  get, timeoutMs, stallMs, maxRedirects, name = 'yt-dlp', headers, httpsOnly = false, maxBytes, onProgress, signal,
}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    let res = null;
    let out = null;
    let stallTimer = null;
    let overallTimer = null;
    const onAbort = () => finish(new Error('CANCELLED'));
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      clearTimeout(stallTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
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
    if (signal && signal.aborted) { finish(new Error('CANCELLED')); return; }
    if (signal) signal.addEventListener('abort', onAbort);
    overallTimer = setTimeout(() => {
      finish(coded('TIMEOUT', `Downloading ${name} took too long. Check your connection and try again.`));
    }, timeoutMs);
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        finish(coded('STALLED', `The ${name} download stalled. Check your connection and try again.`));
      }, stallMs);
    };
    const tooLarge = () => coded('FILE_TOO_LARGE', 'This file is over the 2 GB limit.');

    const request = (u, redirectsLeft, sendHeaders) => {
      if (httpsOnly && !/^https:/i.test(u)) {
        finish(coded('FILE_URL_NOT_HTTPS', 'This file is not offered over a secure (https) link.'));
        return;
      }
      armStall();
      req = get(u, { headers: { 'User-Agent': 'editing-suite', ...sendHeaders } }, (r) => {
        if (settled) { r.resume(); return; }
        res = r;
        armStall();
        const status = r.statusCode || 0;
        if (status >= 300 && status < 400 && r.headers.location) {
          r.resume();
          if (redirectsLeft <= 0) {
            finish(coded('TOO_MANY_REDIRECTS', `Too many redirects while downloading ${name}.`));
            return;
          }
          let next;
          try {
            next = new URL(r.headers.location, u);
          } catch {
            finish(coded('BAD_REDIRECT', `Downloading ${name} failed (bad redirect).`));
            return;
          }
          const sameOrigin = next.origin === new URL(u).origin;
          request(next.toString(), redirectsLeft - 1, sameOrigin ? sendHeaders : {});
          return;
        }
        if (status !== 200) {
          r.resume();
          finish(coded(`HTTP_${status}`, `Downloading ${name} failed (HTTP ${status}).`));
          return;
        }
        const length = Number(r.headers['content-length']);
        const total = Number.isFinite(length) && length >= 0 && r.headers['content-length'] !== '' ? length : null;
        if (maxBytes != null && total != null && total > maxBytes) {
          r.resume();
          finish(tooLarge());
          return;
        }
        let received = 0;
        out = fs.createWriteStream(dest);
        r.on('data', (chunk) => {
          armStall();
          received += chunk.length;
          if (maxBytes != null && received > maxBytes) { finish(tooLarge()); return; }
          if (onProgress) {
            try { onProgress({ received, total }); } catch { /* a listener never stops the download */ }
          }
        });
        r.on('error', finish);
        out.on('error', finish);
        out.on('finish', () => out.close((err) => finish(err || null)));
        r.pipe(out);
      });
      req.on('error', finish);
    };
    request(url, maxRedirects, headers || {});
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

module.exports = { locateTools, findOnPath, fetchToFile, installYtDlp, updateYtDlp, detectEncoder };
