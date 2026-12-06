'use strict';

// One Open Shelf download job: resolve the rendition -> reuse or copy an earlier download ->
// download into a per-job temp folder -> convert what Resolve can't read -> probe -> file
// it under its final name -> library entry -> background analysis. Like Clip Grabber,
// downloads never import or place. Main process only.

const crypto = require('crypto');
const nodeFs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const proc = require('../../core/proc');
const { fetchToFile } = require('../../core/tools');
const { copyNoOverwrite } = require('../../core/safe-copy');
const { buildShelfFilename, ensureDir, sanitizeFilename } = require('../../core/paths');
const { OPEN_SHELF_IDS } = require('../../core/categories');
const { videoInfo, parseProbeDuration } = require('../clip-grabber/analysis');
const { named, fromCc, creditLine } = require('./licence');
const { planConversion, buildConvertArgs, detectAlpha, parseDimensions } = require('./convert');
const lottieRender = require('./lottie-render');

const MAX_BYTES = 2 * 1024 ** 3;
const DOWNLOAD_TIMEOUT_MS = 6 * 3600e3;
const STALL_MS = 60e3;
const MAX_REDIRECTS = 5;
const AUDIO = new Set(['music', 'sfx']);
const ANIMATED = new Set(['gif', 'sticker']);
const TMP_ROOT = '.editingsuite-tmp';
// Where the browser panel and paste-a-link put captured files (Task 12).
const CAPTURES_DIR = path.join(os.tmpdir(), 'EditingSuite', 'captures');

const MESSAGES = {
  RESULT_EXPIRED: 'That result has expired — search again.',
  RENDITION_UNKNOWN: "That version of the file isn't offered any more — search again.",
  BAD_CATEGORY: 'Unknown category.',
  FILE_URL_NOT_HTTPS: 'This file is not offered over a secure (https) link.',
  FILE_TOO_LARGE: 'This file is over the 2 GB limit.',
  LOGIN_REQUIRED: 'Log in to Freesound (Settings) to download the original file.',
  CAPTURE_MISSING: 'The captured file is gone. Capture it again.',
  FFMPEG_MISSING: "ffmpeg wasn't found, and this file needs converting for Resolve.",
  CONVERT_FAILED: "This file couldn't be converted for Resolve.",
  WEBP_CONVERT_FAILED: "This animated WebP couldn't be converted. Try the GIF version.",
  BAD_FILE_NAME: "This file's name couldn't be made safe to save.",
};

function codedError(code, message) {
  return Object.assign(new Error(message || MESSAGES[code] || code), { code });
}

const sameFolder = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// Remote APIs name the extension and ids; they reach file names only in these safe forms.
const SAFE_EXT = /^[a-z0-9]{1,8}$/;
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const normExt = (e) => {
  const x = String(e == null ? '' : e).replace(/^\./, '').toLowerCase();
  return x === 'jpeg' ? 'jpg' : x;
};
function urlExt(url) {
  try {
    return normExt((/\.([^./]+)$/.exec(new URL(url).pathname) || [])[1]);
  } catch {
    return '';
  }
}
// The rendition's ext when it is plain letters and digits, else the URL's, else 'bin'.
function safeExt(ext, url) {
  for (const e of [normExt(ext), urlExt(url)]) if (SAFE_EXT.test(e)) return e;
  return 'bin';
}
// A source, source id or rendition id as it may appear in a file name. A SAFE_ID value is
// used as it is; anything else is sanitised, cut to 48 characters and followed by the first
// 8 hex of the SHA-256 of the whole id, so two different ids never share a file name.
function safeId(value) {
  const v = String(value == null ? '' : value);
  if (SAFE_ID.test(v)) return v;
  const hash = crypto.createHash('sha256').update(v).digest('hex').slice(0, 8);
  // No half of a surrogate pair at the cut, no trailing dot or space.
  const cut = sanitizeFilename(v).slice(0, 48).replace(/[\ud800-\udbff]$/, '').replace(/[. ]+$/, '');
  return `${cut}-${hash}`;
}
const extOfFile = (file) => safeExt(path.extname(String(file)));
// Fails unless `file` sits directly in `dir`.
function assertDirectlyIn(file, dir) {
  if (path.dirname(path.resolve(file)) !== path.resolve(dir)) throw codedError('BAD_FILE_NAME');
}
const httpsOrNull = (url) => (typeof url === 'string' && url.startsWith('https://') ? url : null);
const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
// A capture's licence code: one of licence.js's named licences (pexels, tenor, unknown...)
// or a Creative Commons code (cc0, pdm, by, by-sa, by-nc...). Anything else is unknown.
function licenceFor(code) {
  const l = named(code);
  return l.code === code ? l : fromCc(code);
}

// Fields an entry copied from another folder takes from the original.
const COPY_FIELDS = [
  'url', 'title', 'thumbnail', 'duration', 'height', 'fps', 'frames', 'codec', 'tags', 'app', 'kind',
  'source', 'sourceId', 'rendition', 'sourceUrl', 'creator', 'licence', 'hasAlpha', 'width', 'suiteTagHistory',
];

// deps:
//   settings {get}, library (core/library.js), analyzer {enqueue}, aggregator {result},
//   http {get}: an https.get-compatible function for file downloads,
//   freesoundAuth {accessToken}, tools {ffmpeg}, run (proc.run), fs (node fs),
//   encoder: string or async () => string (tools.detectEncoder),
//   createWindow(options) -> BrowserWindow, for the Lottie renderer;
//   capturesDir: a captured file is deleted after its job (filed or cancelled; a failed job
//   keeps it for another try) only when it is in this folder.
// job: {id, resultId | capture: {file, suggested}, renditionId, category, location, destDir,
//   projectName, meta}. A capture (browser panel / paste-a-link) is a local file already
//   downloaded; meta {title, creator, licenceCode, creditLine} names it.
function createShelfService({
  settings, library, analyzer, http = { get: https.get }, aggregator, freesoundAuth, tools = {},
  run = proc.run, fs = nodeFs, encoder, createWindow, lottieLibPath, capturesDir = CAPTURES_DIR,
}) {
  const throwIfAborted = (signal) => { if (signal && signal.aborted) throw new Error('CANCELLED'); };

  // ---- what the job is about

  function fromResult(job) {
    const result = aggregator && aggregator.result(job.resultId);
    if (!result) throw codedError('RESULT_EXPIRED');
    const r = (result.renditions || []).find((x) => x && x.id === job.renditionId);
    if (!r) throw codedError('RENDITION_UNKNOWN');
    if (!httpsOrNull(r.url)) throw codedError('FILE_URL_NOT_HTTPS');
    if (typeof r.sizeBytes === 'number' && r.sizeBytes > MAX_BYTES) throw codedError('FILE_TOO_LARGE');
    return {
      category: job.category || result.category,
      source: result.source, sourceId: String(result.sourceId), rendition: r.id,
      ext: safeExt(r.ext, r.url), url: r.url, auth: r.auth || null,
      title: result.title, creator: result.creator || '', sourceUrl: httpsOrNull(result.sourceUrl),
      thumbnail: result.thumbnail || null, licence: result.licence || null,
      duration: typeof result.duration === 'number' ? result.duration : null,
      width: r.width || result.width || null, height: r.height || result.height || null,
    };
  }

  function hashFile(file) {
    return new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
    });
  }

  async function fromCapture(job) {
    const { file, suggested = {} } = job.capture || {};
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      throw codedError('CAPTURE_MISSING');
    }
    if (size > MAX_BYTES) throw codedError('FILE_TOO_LARGE');
    const meta = job.meta || {};
    const site = /^[a-z0-9-]{1,40}$/.test(suggested.siteId || '') ? suggested.siteId : 'link';
    const title = text(meta.title) || text(suggested.title) || 'Untitled';
    const creator = text(meta.creator) || text(suggested.creator);
    const licence = licenceFor(meta.licenceCode || suggested.licenceCode || 'unknown');
    const line = text(meta.creditLine) || creditLine({ title, creator, sourceName: site, licence });
    return {
      category: job.category || suggested.category,
      // The file's own content names it, so capturing the same file twice finds the first.
      source: site, sourceId: (await hashFile(file)).slice(0, 12), rendition: 'capture',
      ext: extOfFile(file), file,
      title, creator, sourceUrl: httpsOrNull(suggested.pageUrl), thumbnail: null,
      licence: { ...licence, creditLine: line }, duration: null, width: null, height: null,
    };
  }

  // ---- an earlier download of the same rendition

  const locationOf = (job) => (job.location === 'global' ? 'global' : 'project');

  function enqueueAnalysis(entry) {
    try {
      if (analyzer) analyzer.enqueue(entry);
    } catch (err) {
      console.error('Editing Suite: queueing the analysis failed', err);
    }
  }

  async function reuse(item, job) {
    const matches = library.findBySource(item.source, item.sourceId, item.rendition)
      .filter((e) => e && e.path && fs.existsSync(e.path));
    if (!matches.length) return null;
    const inPlace = matches.find((e) => sameFolder(path.dirname(e.path), job.destDir));
    if (inPlace) {
      enqueueAnalysis(inPlace);
      return { path: inPlace.path, entryId: inPlace.id };
    }
    const from = matches[0];
    const target = path.join(job.destDir, path.basename(from.path));
    assertDirectlyIn(target, job.destDir);
    if (!fs.existsSync(target)) {
      ensureDir(job.destDir, fs);
      await copyNoOverwrite(fs.promises, from.path, target);
    }
    const fields = {};
    for (const k of COPY_FIELDS) fields[k] = from[k];
    const entry = library.add({ ...fields, path: target, project: job.projectName ?? null, location: locationOf(job) });
    enqueueAnalysis(entry);
    return { path: target, entryId: entry.id };
  }


  // A file already at its final name counts as downloaded. A GIF's name depends on its
  // measured transparency (.mov or .mp4), so both are looked for.
  function existingFinal(item, destDir) {
    const alphas = item.category === 'gif' && ['gif', 'webp'].includes(item.ext) ? [true, false] : [ANIMATED.has(item.category)];
    for (const hasAlpha of alphas) {
      const plan = planConversion({ category: item.category, ext: item.ext, hasAlpha });
      const p = path.join(destDir, buildShelfFilename(item.title, safeId(item.source), safeId(item.sourceId), safeId(item.rendition), plan.outExt));
      if (fs.existsSync(p)) return { path: p, plan };
    }
    return null;
  }

  // ---- download, convert, probe

  async function download(item, dest, signal, emit) {
    const headers = {};
    if (item.auth === 'freesound') {
      const token = freesoundAuth ? await freesoundAuth.accessToken() : null;
      if (!token) throw codedError('LOGIN_REQUIRED');
      headers.Authorization = `Bearer ${token}`;
    }
    const started = Date.now();
    await fetchToFile(item.url, dest, {
      get: http.get, timeoutMs: DOWNLOAD_TIMEOUT_MS, stallMs: STALL_MS, maxRedirects: MAX_REDIRECTS,
      name: 'the file', headers, httpsOnly: true, maxBytes: MAX_BYTES, signal,
      onProgress: ({ received, total }) => {
        const sec = (Date.now() - started) / 1000;
        const speedBps = sec > 0 ? Math.round(received / sec) : null;
        emit({
          phase: 'downloading',
          percent: total ? Math.min(100, Math.round((received / total) * 1000) / 10) : null,
          speedBps,
          etaSec: total && speedBps ? Math.round((total - received) / speedBps) : null,
        });
      },
    });
  }

  function ffmpegOrThrow() {
    if (!tools.ffmpeg) throw codedError('FFMPEG_MISSING');
    return tools.ffmpeg;
  }

  async function ffmpegRun(args, signal, failCode) {
    throwIfAborted(signal);
    const r = await run(ffmpegOrThrow(), args, { signal });
    throwIfAborted(signal);
    if (!r || r.code !== 0) throw codedError(failCode);
    return r;
  }

  async function convert(plan, item, input, output, workDir, signal) {
    if (plan.action === 'lottie-render') {
      await lottieRender.renderLottie({ input, output, workDir, signal }, {
        createWindow, run, ffmpeg: ffmpegOrThrow(), fs, ...(lottieLibPath ? { libPath: lottieLibPath } : {}),
      });
      return;
    }
    const failCode = item.ext === 'webp' ? 'WEBP_CONVERT_FAILED' : 'CONVERT_FAILED';
    if (plan.action !== 'h264') {
      await ffmpegRun(buildConvertArgs(plan.action, input, output), signal, failCode);
      return;
    }
    const enc = typeof encoder === 'function' ? await encoder() : encoder;
    try {
      await ffmpegRun(buildConvertArgs('h264', input, output, { encoder: enc }), signal, failCode);
    } catch (err) {
      // NVENC refuses some sizes (tiny GIFs): the software encoder always works.
      if (err.message === 'CANCELLED' || enc !== 'hevc_nvenc') throw err;
      await ffmpegRun(buildConvertArgs('h264', input, output, { encoder: 'libx264' }), signal, failCode);
    }
  }

  // Duration, size and frame rate of the filed file. Without ffmpeg, what the source said.
  async function probe(file, item, signal) {
    const out = { duration: item.duration, width: item.width, height: item.height, fps: null, frames: null };
    if (!tools.ffmpeg) return out;
    const r = await run(tools.ffmpeg, ['-hide_banner', '-nostdin', '-i', file], { signal });
    throwIfAborted(signal);
    const stderr = (r && r.stderr) || '';
    const duration = parseProbeDuration(stderr);
    if (AUDIO.has(item.category)) return { ...out, duration: duration || out.duration, width: null, height: null };
    const dims = parseDimensions(stderr);
    if (dims) Object.assign(out, dims);
    if (item.category === 'image') return { ...out, duration: null };
    const v = videoInfo(stderr, duration || item.duration);
    if (v) Object.assign(out, v);
    out.duration = duration || (v ? v.frames / v.fps : out.duration);
    return out;
  }

  async function removeTmp(tmpDir) {
    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (err) {
      console.error('Editing Suite: removing the download temp folder failed', err);
    }
    // The shared temp root goes too once no other job uses it.
    try { await fs.promises.rmdir(path.dirname(tmpDir)); } catch { /* not empty, or gone */ }
  }

  async function runJob(job, { signal, onProgress } = {}) {
    throwIfAborted(signal);
    const jobId = typeof job.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(job.id) ? job.id : crypto.randomUUID();
    const tmpDir = path.join(job.destDir, TMP_ROOT, jobId);
    // A capture's file is this job's download: once filed, or when the job is cancelled,
    // it isn't kept. When the job fails it stays, so the capture can be tried again.
    let dropCapture = false;
    try {
      const out = await fileJob(job, tmpDir, signal, onProgress);
      dropCapture = true;
      return out;
    } catch (err) {
      if ((err && err.message === 'CANCELLED') || (signal && signal.aborted)) dropCapture = true;
      throw err;
    } finally {
      await removeTmp(tmpDir);
      const captured = job.capture && job.capture.file;
      if (dropCapture && captured && sameFolder(path.dirname(captured), capturesDir)) {
        try { await fs.promises.rm(captured, { force: true }); } catch { /* best effort */ }
      }
    }
  }

  async function fileJob(job, tmpDir, signal, onProgress) {
    const emit = (p) => { if (onProgress) onProgress(p); };
    emit({ phase: 'downloading' });
    const item = job.capture ? await fromCapture(job) : fromResult(job);
    if (!OPEN_SHELF_IDS.includes(item.category)) throw codedError('BAD_CATEGORY');
    throwIfAborted(signal);

    const reused = await reuse(item, job);
    if (reused) return reused;

    let filed = existingFinal(item, job.destDir);
    let hasAlpha;
    if (filed) {
      hasAlpha = filed.plan.outExt === 'mov' && ANIMATED.has(item.category);
    } else {
      ensureDir(job.destDir, fs);
      fs.mkdirSync(tmpDir, { recursive: true });
      let source = item.file;
      if (!source) {
        source = path.join(tmpDir, `source.${item.ext}`);
        assertDirectlyIn(source, tmpDir);
        await download(item, source, signal, emit);
      }
      throwIfAborted(signal);
      hasAlpha = item.category === 'sticker';
      if (item.category === 'gif' && ['gif', 'webp'].includes(item.ext)) {
        hasAlpha = await detectAlpha(ffmpegOrThrow(), source, run, { signal });
        throwIfAborted(signal);
      }
      const plan = planConversion({ category: item.category, ext: item.ext, hasAlpha });
      if (plan.action === 'lottie-render') hasAlpha = true;
      let ready = source;
      if (plan.action !== 'keep') {
        emit({ phase: 'converting' });
        ready = path.join(tmpDir, `converted.${plan.outExt}`);
        await convert(plan, item, source, ready, tmpDir, signal);
      }
      const target = path.join(job.destDir, buildShelfFilename(item.title, safeId(item.source), safeId(item.sourceId), safeId(item.rendition), plan.outExt));
      assertDirectlyIn(target, job.destDir);
      await copyNoOverwrite(fs.promises, ready, target);
      filed = { path: target, plan };
    }
    throwIfAborted(signal);

    const info = await probe(filed.path, item, signal);
    const cfg = (settings && settings.get()) || {};
    const tags = (cfg.categoryTags && cfg.categoryTags[item.category]) || [];
    const entry = library.add({
      url: item.sourceUrl, title: item.title, thumbnail: item.thumbnail,
      duration: info.duration, width: info.width, height: info.height, fps: info.fps, frames: info.frames, codec: null,
      path: filed.path, project: job.projectName ?? null, tags,
      app: 'open-shelf', kind: item.category, source: item.source, sourceId: item.sourceId, rendition: item.rendition,
      sourceUrl: item.sourceUrl, creator: item.creator, licence: item.licence, hasAlpha: !!hasAlpha,
      location: locationOf(job),
    });
    enqueueAnalysis(entry);
    return { path: filed.path, entryId: entry.id };
  }

  return { runJob };
}

module.exports = { createShelfService, licenceFor, MAX_BYTES };
