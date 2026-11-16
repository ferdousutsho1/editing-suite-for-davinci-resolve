'use strict';

const path = require('path');
const { pickFormats } = require('./formats');
const { findCached } = require('./cache');
const { buildFilename } = require('../../core/paths');

// Error codes that reach the user get a sentence here, in one place. The
// queue keeps .code on the job (the UI offers "Download again" for
// FILE_MISSING). CANCELLED is a status, not a message, and stays as it is.
const CODE_MESSAGES = {
  FILE_MISSING: 'The saved file was moved or deleted. Download it again?',
  QUALITY_UNAVAILABLE: "That quality isn't available for this video.",
};

function codedError(code) {
  const err = new Error(CODE_MESSAGES[code] || code);
  err.code = code;
  return err;
}

// pickFormats with its QUALITY_UNAVAILABLE turned into a sentence.
function pick(info, quality) {
  try {
    return pickFormats(info, quality);
  } catch (err) {
    if (err && err.message === 'QUALITY_UNAVAILABLE') throw codedError('QUALITY_UNAVAILABLE');
    throw err;
  }
}

// One job end to end: choose formats -> cache check -> download/copy ->
// import into Resolve -> place on the timeline. The library entry is recorded as soon as
// the file is in place, so a failed import still leaves a re-importable item.
//
// deps.fs needs existsSync, mkdirSync and a promise-returning copyFile
// (pass fs.promises.copyFile). deps.encoder is a string or an async function
// returning one; it is only awaited when a transcode is needed.
// deps.probe(url, {signal}) -> fresh yt-dlp info, bypassing any cache; used
// once when a download says the chosen format is no longer available.
// deps.library is the cross-project library store (core/library.js): every
// finished download is recorded in it, and the cache lookup reads it.
function createGrabberService({ settings, library, bridge, ytdlp, fs, tools, encoder, probe }) {
  function throwIfAborted(signal) {
    if (signal && signal.aborted) throw new Error('CANCELLED');
  }

  async function resolveEncoder(transcode) {
    if (!(transcode && (transcode.video || transcode.audio))) return undefined;
    return typeof encoder === 'function' ? encoder() : encoder;
  }

  async function runJob(job, { signal, onProgress } = {}) {
    const emit = (p) => { if (onProgress) onProgress(p); };
    const state = settings.get();
    throwIfAborted(signal);

    // 1. Formats and cache lookup. A re-import from history skips pickFormats.
    let formats = null;
    let height;
    if (job.cached) {
      height = job.cached.height;
    } else {
      formats = pick(job.info, job.quality);
      height = formats.height;
    }
    const plan = findCached(
      library.findByVideo(job.videoId, height),
      { videoId: job.videoId, height, destDir: job.destDir },
      fs.existsSync,
    );
    if (job.cached && plan.action === 'download') throw codedError('FILE_MISSING');
    emit({ phase: 'downloading', height }); // lets the queue show it and place it again later

    // Download `fm` into destDir. A file already at the destination (say, from
    // before history was cleared) counts as downloaded: it is never overwritten.
    async function fetch(fm) {
      const destPath = path.join(job.destDir, buildFilename(job.title, job.videoId, fm.height));
      if (fs.existsSync(destPath)) return destPath;
      const tmpDir = path.join(job.destDir, '.editingsuite-tmp', job.id);
      const opts = { signal, onProgress };
      const enc = await resolveEncoder(fm.transcode);
      if (enc !== undefined) opts.encoder = enc;
      return ytdlp.download(
        { url: job.url, formatSpec: fm.formatSpec, transcode: fm.transcode, destPath, tmpDir },
        tools,
        opts,
      );
    }

    // 2. Get the file into destDir.
    let filePath;
    if (plan.action === 'use') {
      filePath = plan.path;
    } else if (plan.action === 'copy') {
      if (fs.existsSync(plan.to)) {
        filePath = plan.to; // never copy over an existing file
      } else {
        fs.mkdirSync(job.destDir, { recursive: true });
        await fs.copyFile(plan.from, plan.to);
        filePath = plan.to;
      }
    } else {
      try {
        filePath = await fetch(formats);
      } catch (err) {
        throwIfAborted(signal);
        const code = err && err.code;
        if (code === 'HTTP_403') {
          // YouTube 403s are often transient (a stale signature); try once more.
          filePath = await fetch(formats);
        } else if (code === 'FORMAT_UNAVAILABLE' && typeof probe === 'function') {
          // The format list changed since the probe: read it again, re-pick, retry once.
          const fresh = await probe(job.url, { signal });
          throwIfAborted(signal);
          formats = pick(fresh, job.quality);
          if (formats.height !== height) {
            height = formats.height;
            emit({ phase: 'downloading', height });
          }
          filePath = await fetch(formats);
        } else {
          throw err;
        }
      }
    }

    // 3. Library first, so a failed import can be retried from the library.
    library.add({
      videoId: job.videoId,
      url: job.url,
      title: job.title,
      channel: job.channel,
      thumbnail: job.thumbnail,
      height,
      path: filePath,
      project: (job.snapshot && job.snapshot.projectName) ?? null,
      addedAt: new Date().toISOString(),
    });

    // 4. Import and place. If the user opened another project during the
    // download, importing would put the clip in the wrong project: keep the
    // file and let them import it from that project later.
    let placed = null;
    if (job.importToResolve) {
      throwIfAborted(signal);
      if (job.snapshot) {
        const currentProject = await bridge.getProjectName();
        if (job.snapshot.projectName !== currentProject) {
          return {
            path: filePath,
            placed: { placed: false, reason: 'PROJECT_CHANGED', projectName: job.snapshot.projectName ?? null },
          };
        }
      }
      emit({ phase: 'importing' });
      const item = await bridge.importFile(filePath, { binName: state.binName, comment: job.url });
      if (job.snapshot && job.snapshot.marks) {
        throwIfAborted(signal);
        placed = await bridge.placeClip(item, job.snapshot, {
          bringAudio: state.importAudio,
          offsetSec: job.offsetSec,
        });
      } else {
        placed = { placed: false, reason: 'NO_MARKS' };
      }
    }
    return { path: filePath, placed };
  }

  return { runJob };
}

module.exports = { createGrabberService };
