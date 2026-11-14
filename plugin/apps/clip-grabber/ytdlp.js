'use strict';

// yt-dlp / ffmpeg wrapper for Clip Grabber: probe, download with progress, optional transcode.

const fs = require('fs');
const path = require('path');
const proc = require('../../core/proc');

const PROGRESS_TEMPLATE =
  'download:ES|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s';

const BASE_NAME = 'media';

function commonArgs(tools) {
  const args = ['--no-playlist', '--no-warnings'];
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

function friendlyError(stderr) {
  const text = String(stderr || '');
  if (/Sign in to confirm/i.test(text)) {
    return 'YouTube wants a sign-in for this video (age-restricted or bot check).';
  }
  if (/HTTP Error 403|Requested format is not available/i.test(text)) {
    return `YouTube refused this download. ${UPDATE_HINT}`;
  }
  if (/Video unavailable/i.test(text)) return 'This video is unavailable.';
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : 'The download failed for an unknown reason.';
}

async function probe(url, tools, { signal, run = proc.run } = {}) {
  const r = await run(tools.ytdlp, buildProbeArgs(url, tools), { signal });
  if (r.code !== 0) throw new Error(friendlyError(r.stderr));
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
  let wroteDest = false;
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.mkdirSync(path.dirname(destPath), { recursive: true });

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
    if (r.code !== 0) throw new Error(friendlyError(r.stderr));

    let source = printed && fs.existsSync(printed) ? printed : findFinishedFile(tmpDir);
    if (!source) throw new Error('The download finished but no file was produced.');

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
  }
}

module.exports = {
  PROGRESS_TEMPLATE,
  buildProbeArgs,
  buildDownloadArgs,
  buildTranscodeArgs,
  videoEncodeArgs,
  parseProgressLine,
  friendlyError,
  probe,
  download,
};
