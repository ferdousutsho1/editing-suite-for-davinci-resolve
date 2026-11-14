'use strict';

const path = require('path');
const { pickFormats } = require('./formats');
const { findCached } = require('./cache');
const { buildFilename } = require('../../core/paths');

const REFUSED_PREFIX = 'YouTube refused this download';

// One job end to end: choose formats -> cache check -> download/copy ->
// import into Resolve -> place on the timeline. History is recorded as soon as
// the file is in place, so a failed import still leaves a re-importable item.
//
// deps.fs needs existsSync, mkdirSync and a promise-returning copyFile
// (pass fs.promises.copyFile). deps.encoder is a string or an async function
// returning one; it is only awaited when a transcode is needed.
function createGrabberService({ settings, bridge, ytdlp, fs, tools, encoder }) {
  function throwIfAborted(signal) {
    if (signal && signal.aborted) throw new Error('CANCELLED');
  }

  async function resolveEncoder(transcode) {
    if (!(transcode && (transcode.video || transcode.audio))) return undefined;
    return typeof encoder === 'function' ? encoder() : encoder;
  }

  async function downloadWithRetry(args, opts) {
    try {
      return await ytdlp.download(args, tools, opts);
    } catch (err) {
      // YouTube refusals are often transient (a stale signature); try once more.
      if (err && typeof err.message === 'string' && err.message.startsWith(REFUSED_PREFIX)) {
        throwIfAborted(opts.signal);
        return ytdlp.download(args, tools, opts);
      }
      throw err;
    }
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
      formats = pickFormats(job.info, job.quality);
      height = formats.height;
    }
    const plan = findCached(
      state.history,
      { videoId: job.videoId, height, destDir: job.destDir },
      fs.existsSync,
    );
    if (job.cached && plan.action === 'download') throw new Error('FILE_MISSING');
    emit({ phase: 'downloading', height }); // lets the queue show it and place it again later

    // 2. Get the file into destDir.
    let filePath;
    if (plan.action === 'use') {
      filePath = plan.path;
    } else if (plan.action === 'copy') {
      fs.mkdirSync(job.destDir, { recursive: true });
      await fs.copyFile(plan.from, plan.to);
      filePath = plan.to;
    } else {
      const destPath = path.join(job.destDir, buildFilename(job.title, job.videoId, height));
      const tmpDir = path.join(job.destDir, '.editingsuite-tmp', job.id);
      const opts = { signal, onProgress };
      const enc = await resolveEncoder(formats.transcode);
      if (enc !== undefined) opts.encoder = enc;
      filePath = await downloadWithRetry(
        { url: job.url, formatSpec: formats.formatSpec, transcode: formats.transcode, destPath, tmpDir },
        opts,
      );
    }

    // 3. History first, so a failed import can be retried from history.
    settings.addHistory({
      videoId: job.videoId,
      url: job.url,
      title: job.title,
      channel: job.channel,
      thumbnail: job.thumbnail,
      height,
      path: filePath,
      project: (job.snapshot && job.snapshot.projectName) ?? null,
      at: new Date().toISOString(),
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
          bringAudio: state.bringAudio,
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
