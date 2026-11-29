'use strict';

// yt-dlp / ffmpeg wrapper for Clip Grabber: probe, download with progress, optional transcode.

const fs = require('fs');
const path = require('path');
const proc = require('../../core/proc');
const { ensureDir } = require('../../core/paths');

const PROGRESS_TEMPLATE =
  'download:ES|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s';

const BASE_NAME = 'media';
// Per-job temp folders live in <destDir>/.editingsuite-tmp/<job id>.
const TMP_PARENT = '.editingsuite-tmp';
const PROBE_TIMEOUT_MS = 60000;

function commonArgs(tools, { listing = false } = {}) {
  // --ignore-config: a user's yt-dlp.conf must not change formats, paths or output.
  // listing: search results are playlists, so --no-playlist (for single videos) is left out.
  const args = ['--ignore-config'];
  if (!listing) args.push('--no-playlist');
  args.push('--no-warnings');
  if (tools && tools.node) args.push('--js-runtimes', `node:${tools.node}`);
  return args;
}

function buildProbeArgs(url, tools) {
  return ['-J', ...commonArgs(tools), url];
}

function buildDownloadArgs({ url, formatSpec, tmpDir, baseName }, tools) {
  const args = [
    '-f', formatSpec,
    '--merge-output-format', 'mp4',
    ...commonArgs(tools),
  ];
  if (tools && tools.ffmpeg) args.push('--ffmpeg-location', path.dirname(tools.ffmpeg));
  args.push(
    // '%' in the directory would be read as a template field by yt-dlp.
    '-o', path.join(tmpDir.replace(/%/g, '%%'), `${baseName}.%(ext)s`),
    // --print implies --quiet, so progress has to be asked for explicitly.
    '--newline', '--progress', '--progress-template', PROGRESS_TEMPLATE,
    '--print', 'after_move:filepath',
    url,
  );
  return args;
}

// Shared with the NVENC capability trial so the trial exercises the real settings.
function videoEncodeArgs(encoder) {
  const args = ['-c:v', encoder];
  if (encoder === 'hevc_nvenc') args.push('-preset', 'p5', '-cq', '19', '-tag:v', 'hvc1');
  else args.push('-preset', 'medium', '-crf', '18');
  args.push('-pix_fmt', 'yuv420p');
  return args;
}

function buildTranscodeArgs(input, output, { video, audio, encoder }) {
  const args = ['-hide_banner', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a:0?'];
  if (video) {
    args.push(...videoEncodeArgs(encoder));
  } else {
    args.push('-c:v', 'copy');
  }
  if (audio) args.push('-c:a', 'aac', '-b:a', '192k');
  else args.push('-c:a', 'copy');
  args.push('-movflags', '+faststart', output);
  return args;
}

const missing = (s) => s === undefined || s === '' || s === 'NA' || s === 'None';
function toNumber(s) {
  if (missing(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseProgressLine(line) {
  if (typeof line !== 'string' || !line.startsWith('ES|')) return null;
  const [, downloaded, total, estimate, speed, eta] = line.trim().split('|');
  const done = toNumber(downloaded);
  const size = toNumber(total) || toNumber(estimate);
  let percent = null;
  if (done !== null && size) percent = Math.min(100, Math.round((done / size) * 1000) / 10);
  return { percent, speedBps: toNumber(speed), etaSec: toNumber(eta) };
}

const UPDATE_HINT = 'Try "Update yt-dlp" in Settings.';

// What kind of failure yt-dlp reported: 'HTTP_403' | 'FORMAT_UNAVAILABLE' |
// 'SIGN_IN' | 'VIDEO_UNAVAILABLE' | null. The service retries on HTTP_403 only.
function errorCode(stderr) {
  const text = String(stderr || '');
  if (/Sign in to confirm/i.test(text)) return 'SIGN_IN';
  if (/HTTP Error 403/i.test(text)) return 'HTTP_403';
  if (/Requested format is not available/i.test(text)) return 'FORMAT_UNAVAILABLE';
  if (/Video unavailable/i.test(text)) return 'VIDEO_UNAVAILABLE';
  return null;
}

const MESSAGES = {
  SIGN_IN: 'YouTube wants a sign-in for this video (age-restricted or bot check).',
  HTTP_403: `YouTube refused this download. ${UPDATE_HINT}`,
  FORMAT_UNAVAILABLE: `YouTube no longer offers that format. ${UPDATE_HINT}`,
  VIDEO_UNAVAILABLE: 'This video is unavailable.',
};

function friendlyError(stderr) {
  const code = errorCode(stderr);
  if (code) return MESSAGES[code];
  const lines = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : 'The download failed for an unknown reason.';
}

// An Error with the friendly message, and errorCode() as .code when known.
function ytdlpError(stderr) {
  const err = new Error(friendlyError(stderr));
  const code = errorCode(stderr);
  if (code) err.code = code;
  return err;
}

function destExistsError() {
  const err = new Error('A file with that name is already in the folder.');
  err.code = 'DEST_EXISTS';
  return err;
}

// A probe that hangs (network, a stuck extractor) is killed after timeoutMs.
async function probe(url, tools, { signal, run = proc.run, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  let r;
  try {
    r = await run(tools.ytdlp, buildProbeArgs(url, tools), { signal: ac.signal });
  } catch (err) {
    if (timedOut && !(signal && signal.aborted)) {
      throw new Error('Reading the video took too long (over a minute). Check your connection and try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  if (r.code !== 0) throw ytdlpError(r.stderr);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error('yt-dlp returned data that could not be read.');
  }
}

function moveFile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(from, to);
      fs.unlinkSync(from);
    } else {
      throw err;
    }
  }
}

// Fallback when --print gave us nothing usable: the one finished file in tmpDir.
function findFinishedFile(tmpDir) {
  const names = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];
  const done = names.filter((n) => n.startsWith(BASE_NAME + '.') && !/\.(part|ytdl|temp)$/i.test(n));
  return done.length ? path.join(tmpDir, done[0]) : null;
}

async function download(
  { url, formatSpec, transcode, destPath, tmpDir },
  tools,
  { signal, onProgress, encoder = 'libx264', run = proc.run } = {},
) {
  const emit = (p) => { if (onProgress) onProgress(p); };
  const needsTranscode = !!(transcode && (transcode.video || transcode.audio));
  if (needsTranscode && !tools.ffmpeg) {
    throw new Error('ffmpeg was not found. Install it with: winget install Gyan.FFmpeg');
  }
  // Never overwrite (or later delete) a file this job did not create. The
  // service treats an existing destPath as already downloaded, so this only
  // trips on a race.
  if (fs.existsSync(destPath)) throw destExistsError();
  let wroteDest = false; // true while destPath holds this job's unfinished output
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    ensureDir(path.dirname(destPath), fs);

    let printed = null;
    const args = buildDownloadArgs({ url, formatSpec, tmpDir, baseName: BASE_NAME }, tools);
    const r = await run(tools.ytdlp, args, {
      signal,
      onLine: (line) => {
        const p = parseProgressLine(line);
        if (p) emit({ phase: 'downloading', ...p });
        else if (line.trim() && !line.startsWith('[')) printed = line.trim();
      },
    });
    if (r.code !== 0) throw ytdlpError(r.stderr);

    let source = printed && fs.existsSync(printed) ? printed : findFinishedFile(tmpDir);
    if (!source) throw new Error('The download finished but no file was produced.');

    if (fs.existsSync(destPath)) throw destExistsError(); // appeared while downloading
    if (needsTranscode) {
      emit({ phase: 'converting', percent: null, speedBps: null, etaSec: null });
      wroteDest = true;
      const convert = (enc) =>
        run(
          tools.ffmpeg,
          buildTranscodeArgs(source, destPath, { video: !!transcode.video, audio: !!transcode.audio, encoder: enc }),
          { signal },
        );
      let t = await convert(encoder);
      // NVENC can fail at runtime (driver, session limits); software encode still works.
      if (t.code !== 0 && transcode.video && encoder === 'hevc_nvenc') t = await convert('libx264');
      if (t.code !== 0) throw new Error(friendlyError(t.stderr) || 'Converting the video failed.');
    } else {
      moveFile(source, destPath);
    }
    wroteDest = false;
    return destPath;
  } catch (err) {
    if (wroteDest) fs.rmSync(destPath, { force: true });
    throw err;
  } finally {
    // A Windows lock must not mask the real error (or CANCELLED).
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch { /* best effort */ }
    // Then the shared temp parent, once no other job uses it (rmdir only removes an empty folder).
    const parent = path.dirname(tmpDir);
    if (path.basename(parent) === TMP_PARENT) {
      try { fs.rmdirSync(parent); } catch { /* not empty, or locked */ }
    }
  }
}

module.exports = {
  PROGRESS_TEMPLATE,
  commonArgs,
  buildProbeArgs,
  buildDownloadArgs,
  buildTranscodeArgs,
  videoEncodeArgs,
  parseProgressLine,
  friendlyError,
  errorCode,
  probe,
  download,
};
