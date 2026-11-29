'use strict';

const path = require('path');
const { pickFormats } = require('./formats');
const { findCached } = require('./cache');
const { buildFilename, ensureDir } = require('../../core/paths');
const { copyNoOverwrite } = require('../../core/safe-copy');
const { normalizeTags } = require('../../core/library');
const { youtubeLicence } = require('../../core/youtube-licence');

// Error codes that reach the user get a sentence here, in one place. The
// queue keeps .code on the job. CANCELLED is a status, not a message, and stays as it is.
const CODE_MESSAGES = {
  QUALITY_UNAVAILABLE: "That quality isn't available for this video.",
};

// Tags a new download starts with: the b-roll category's tags.
const clipGrabberTags = (s) => (s.categoryTags && s.categoryTags.broll) || [];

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

// The codec of the file on disk: VP9 is converted to H.265 for Resolve.
const fileCodec = (formats) => (formats.transcode && formats.transcode.video ? 'hevc' : formats.codec);

// One download job: choose formats -> cache check -> download/copy -> library
// entry -> background analysis. Downloads never import or place: that happens
// only when the user clicks Place (placer.js).
//
// job: {id, url, videoId, title, channel, thumbnail, duration, info, quality,
//   destDir, projectName, location?, replacesEntryId?}. location is 'project' (default) or 'global':
//   which kind of folder destDir is, stored on the entry. replacesEntryId: Download again of a
//   missing library entry (see replaceMissing). destDir and projectName are read when the user clicks
//   Download (ipc.js), so the file goes where that project's files go.
// deps.fs needs existsSync, mkdirSync and promise-returning copyFile, link and
// unlink (fs.promises): a cached file is copied in through core/safe-copy.js. deps.encoder is a string or an async function
// returning one; it is only awaited when a transcode is needed.
// deps.probe(url, {signal}) -> fresh yt-dlp info, bypassing any cache; used
// once when a download says the chosen format is no longer available.
// deps.library is the cross-project library store (core/library.js): every
// finished download is recorded in it, and the cache lookup reads it.
// deps.analyzer (analysis.js) gets every new entry for its filmstrip and scene cuts.
function createGrabberService({ settings, library, analyzer, ytdlp, fs, tools, encoder, probe }) {
  function throwIfAborted(signal) {
    if (signal && signal.aborted) throw new Error('CANCELLED');
  }

  async function resolveEncoder(transcode) {
    if (!(transcode && (transcode.video || transcode.audio))) return undefined;
    return typeof encoder === 'function' ? encoder() : encoder;
  }

  async function runJob(job, { signal, onProgress } = {}) {
    const emit = (p) => { if (onProgress) onProgress(p); };
    throwIfAborted(signal);

    // 1. Formats and cache lookup.
    let formats = pick(job.info, job.quality);
    let height = formats.height;
    const plan = findCached(
      library.findByVideo(job.videoId, height),
      { videoId: job.videoId, height, destDir: job.destDir },
      fs.existsSync,
    );
    emit({ phase: 'downloading', height }); // lets the queue show the real height

    // Download `fm` into destDir. A file already at the destination (say, from
    // before the library was cleared) counts as downloaded: it is never overwritten.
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
        ensureDir(job.destDir, fs);
        // Through a .part, and never over a file that appears meanwhile.
        await copyNoOverwrite(fs, plan.from, plan.to);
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
    throwIfAborted(signal);

    // 3. The library entry, then background analysis (filmstrip, scene cuts).
    const info = job.info || {};
    const duration = typeof job.duration === 'number' ? job.duration : (typeof info.duration === 'number' ? info.duration : null);
    const entry = library.add({
      videoId: job.videoId,
      url: job.url,
      title: job.title,
      channel: job.channel,
      thumbnail: job.thumbnail,
      duration,
      height,
      fps: formats.fps ?? null,
      codec: fileCodec(formats),
      path: filePath,
      project: job.projectName ?? null,
      tags: clipGrabberTags(settings.get()),
      app: 'clip-grabber',
      kind: 'broll',
      location: job.location === 'global' ? 'global' : 'project',
      licence: youtubeLicence(info.license),
    });
    if (job.replacesEntryId) replaceMissing(job.replacesEntryId, entry);
    try {
      if (analyzer) analyzer.enqueue(entry);
    } catch (err) {
      // Analysis is a convenience: the download itself succeeded.
      console.error('Editing Suite: queueing the analysis failed', err);
    }
    return { path: filePath, entryId: entry.id };
  }

  // Download again finished. The same path was merged into the old entry by
  // library.add (tags kept); a new path (another project's folder, another
  // height) takes the old entry's tags, and the old entry, whose file is gone,
  // is removed. Never fails the download.
  function replaceMissing(oldId, entry) {
    try {
      const old = library.get(oldId);
      if (!old || old.id === entry.id || !old.missing) return;
      let tags;
      try {
        tags = normalizeTags([...(old.tags || []), ...(entry.tags || [])]);
      } catch {
        tags = old.tags || []; // over the tag limit together: the user's own tags win
      }
      library.setTags(entry.id, tags);
      library.remove(old.id);
    } catch (err) {
      console.error('Editing Suite: replacing the missing library entry failed', err);
    }
  }

  return { runJob };
}

module.exports = { createGrabberService };
