'use strict';

// Locating and installing the external tools (yt-dlp, ffmpeg, node). Main process only.

const fs = require('fs');
const path = require('path');
const https = require('https');
const proc = require('./proc');
const { run } = proc;
const { videoEncodeArgs } = require('../apps/clip-grabber/ytdlp');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const MAX_REDIRECTS = 5;

async function whereFirst(name) {
  try {
    const r = await run('where.exe', [name]);
    if (r.code !== 0) return null;
    const first = r.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

async function locateTools({ localBinDir } = {}) {
  let ytdlp = null;
  if (localBinDir) {
    const local = path.join(localBinDir, 'yt-dlp.exe');
    if (fs.existsSync(local)) ytdlp = local;
  }
  if (!ytdlp) ytdlp = await whereFirst('yt-dlp');
  const [ffmpeg, node] = await Promise.all([whereFirst('ffmpeg'), whereFirst('node')]);
  return { ytdlp, ffmpeg, node };
}

function download(url, dest, redirectsLeft) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'editing-suite' } }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error('Too many redirects while downloading yt-dlp.'));
          return;
        }
        const next = new URL(res.headers.location, url).toString();
        download(next, dest, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`Downloading yt-dlp failed (HTTP ${status}).`));
        return;
      }
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close((err) => (err ? reject(err) : resolve())));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

async function installYtDlp(localBinDir) {
  fs.mkdirSync(localBinDir, { recursive: true });
  const final = path.join(localBinDir, 'yt-dlp.exe');
  const part = final + '.part';
  try {
    await download(YTDLP_URL, part, MAX_REDIRECTS);
    fs.renameSync(part, final);
  } catch (err) {
    fs.rmSync(part, { force: true });
    throw err;
  }
  return final;
}

async function updateYtDlp(ytdlpPath) {
  const r = await run(ytdlpPath, ['-U']);
  if (r.code !== 0) {
    const last = r.stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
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

module.exports = { locateTools, installYtDlp, updateYtDlp, detectEncoder };
