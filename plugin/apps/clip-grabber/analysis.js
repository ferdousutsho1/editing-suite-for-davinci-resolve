'use strict';

// Background analysis of a downloaded clip: a thumbnail filmstrip, shot-change times and an
// on-demand preview proxy, all built with ffmpeg beside the clip. Main process only.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const proc = require('../../core/proc');

const SENSITIVITY = { low: 0.45, medium: 0.35, high: 0.25 };
const FRAME_WIDTH = 160;
const FILMSTRIP_FILE = 'filmstrip.jpg';
const SCENES_FILE = 'scenes.json';
const PROXY_FILE = 'proxy.mp4';
const FILMSTRIP_PART = 'filmstrip.part.jpg';
const PROXY_PART = 'proxy.part.mp4';

function filmstripCount(durationSec) {
  const n = Math.round((Number(durationSec) || 0) / 2);
  return Math.min(120, Math.max(20, n));
}

function buildFilmstripArgs(input, output, { durationSec, count }) {
  const fps = Number((count / durationSec).toPrecision(6));
  return [
    '-hide_banner', '-nostdin', '-nostats',
    '-i', input,
    '-vf', `fps=${fps},scale=${FRAME_WIDTH}:-2,tile=${count}x1`,
    '-frames:v', '1', '-q:v', '4', '-y',
    output,
  ];
}

function buildSceneArgs(input, threshold) {
  return [
    '-hide_banner', '-nostdin', '-nostats',
    '-i', input,
    '-vf', `select='gt(scene,${threshold})',showinfo`,
    '-an', '-f', 'null', '-',
  ];
}

// showinfo reports on stderr; one `pts_time:` per selected frame.
function parseSceneTimes(stderr, { minGapSec = 0.5 } = {}) {
  const times = [];
  const re = /pts_time:\s*(-?\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(String(stderr || ''))) !== null) {
    const t = Number(m[1]);
    if (Number.isFinite(t) && t >= 0) times.push(t);
  }
  times.sort((a, b) => a - b);
  const out = [];
  for (const t of times) {
    const rounded = Math.round(t * 1000) / 1000;
    const last = out[out.length - 1];
    // Strictly after the last kept cut (de-dupe), and at least minGapSec away from it.
    if (out.length === 0 || (rounded > last && rounded - last >= minGapSec - 1e-9)) out.push(rounded);
  }
  return out;
}

function buildProxyArgs(input, output) {
  return [
    '-hide_banner', '-nostdin', '-nostats',
    '-i', input,
    '-vf', 'scale=-2:540',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart', '-y',
    output,
  ];
}

function cacheDirFor(entry) {
  return path.join(path.dirname(entry.path), '.editingsuite-cache', `${entry.videoId}-${entry.height}`);
}

function parseProbeDuration(stderr) {
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(String(stderr || ''));
  if (!m) return null;
  const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return sec > 0 ? sec : null;
}

// NTSC rates are N x 1000/1001; ffmpeg prints them rounded ("23.98 fps").
const NTSC_BASES = [24, 30, 48, 60, 120];
function exactFps(fps) {
  for (const n of NTSC_BASES) {
    if (Math.abs(fps - (n * 1000) / 1001) < 0.01) return (n * 1000) / 1001;
  }
  return fps;
}

// The frame rate of the first real video stream (not cover art) in `ffmpeg -i`
// stderr: its "<N> fps", else its "<N> tbr". Null when there is none.
function parseVideoStream(stderr) {
  for (const line of String(stderr || '').split(/\r?\n/)) {
    if (!/Stream #\d+:\d+.*?: Video:/.test(line) || /attached pic/.test(line)) continue;
    const m = /,\s*(\d+(?:\.\d+)?)(k?) fps\b/.exec(line) || /,\s*(\d+(?:\.\d+)?)(k?) tbr\b/.exec(line);
    const fps = m ? Number(m[1]) * (m[2] ? 1000 : 1) : NaN;
    return fps > 0 && Number.isFinite(fps) ? exactFps(fps) : null;
  }
  return null;
}

// {fps, frames} of the clip as the player should count it, or null. The length
// comes from ffmpeg's Duration when printed (yt-dlp's duration is whole seconds).
function videoInfo(stderr, fallbackDurationSec) {
  const fps = parseVideoStream(stderr);
  if (!fps) return null;
  const durationSec = parseProbeDuration(stderr) || Number(fallbackDurationSec);
  const frames = Math.round(durationSec * fps);
  return frames > 0 ? { fps, frames } : null;
}

function createAnalyzer({
  run = proc.run,
  getFfmpeg,
  settings,
  exists = fs.existsSync,
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  writeFile = fs.writeFileSync,
  readFile = (file) => fs.readFileSync(file, 'utf8'),
  rename = fs.renameSync,
  unlink = fs.unlinkSync,
  lowPriority = true,
} = {}) {
  const emitter = new EventEmitter();
  // id -> {status: 'queued'|'running'|'ready'|'failed', ...result}
  const states = new Map();
  const proxies = new Map(); // id -> Promise<string>
  const jobs = [];
  let pumping = false;

  const onSpawn = lowPriority
    ? (child) => {
        try {
          os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch { /* the process may already have exited */ }
      }
    : undefined;

  // A non-zero exit is a failure: never let a crashed ffmpeg leave a "ready" cache behind.
  async function runFfmpeg(ffmpeg, args, step) {
    const r = await run(ffmpeg, args, onSpawn ? { onSpawn } : {});
    if (!r || r.code !== 0) throw new Error(`ANALYSIS_FAILED: ${step}`);
    return r;
  }

  function removeQuietly(file) {
    try { if (exists(file)) unlink(file); } catch { /* best effort */ }
  }

  function safeEmit(...args) {
    try {
      emitter.emit('ready', ...args);
    } catch (err) {
      console.error('analysis: ready listener threw', err);
    }
  }

  async function ffmpegPath() {
    const p = await getFfmpeg();
    if (!p) throw new Error('ffmpeg not found');
    return p;
  }

  function readCache(entry) {
    const dir = cacheDirFor(entry);
    const filmstrip = path.join(dir, FILMSTRIP_FILE);
    const scenesFile = path.join(dir, SCENES_FILE);
    try {
      if (!exists(filmstrip) || !exists(scenesFile)) return null;
      const j = JSON.parse(readFile(scenesFile));
      if (!j || !Array.isArray(j.scenes) || !Number.isFinite(j.frames)) return null;
      const v = j.video;
      const video = v && v.fps > 0 && Number.isInteger(v.frames) && v.frames > 0 ? { fps: v.fps, frames: v.frames } : null;
      return { status: 'ready', filmstrip, frames: j.frames, scenes: j.scenes, video };
    } catch {
      return null;
    }
  }

  function view(s) {
    return Object.assign({}, s, s.scenes ? { scenes: s.scenes.slice() } : {}, s.video ? { video: { ...s.video } } : {});
  }

  // `ffmpeg -i` alone: its stderr describes the file (duration, streams).
  async function probe(ffmpeg, entry) {
    const r = await run(ffmpeg, ['-hide_banner', '-i', entry.path], onSpawn ? { onSpawn } : {});
    return (r && r.stderr) || '';
  }

  async function analyze(entry) {
    const ffmpeg = await ffmpegPath();
    const dir = cacheDirFor(entry);
    mkdir(dir);

    let durationSec = Number(entry.duration);
    let probed = null;
    if (!(durationSec > 0)) {
      probed = await probe(ffmpeg, entry);
      durationSec = parseProbeDuration(probed);
    }
    if (!(durationSec > 0)) throw new Error('could not determine clip duration');

    const count = filmstripCount(durationSec);
    const filmstrip = path.join(dir, FILMSTRIP_FILE);
    const part = path.join(dir, FILMSTRIP_PART);
    let video;
    try {
      const r = await runFfmpeg(ffmpeg, buildFilmstripArgs(entry.path, part, { durationSec, count }), 'filmstrip');
      // The filmstrip run prints the same input description as a probe: no extra run.
      video = videoInfo(probed || (r && r.stderr), durationSec);
      if (!exists(part)) throw new Error('ANALYSIS_FAILED: filmstrip');
      rename(part, filmstrip);
    } catch (err) {
      removeQuietly(part);
      throw err;
    }

    let scenes = [];
    const cfg = (settings && settings.get && settings.get().sceneDetection) || {};
    if (cfg.enabled !== false) {
      const threshold = SENSITIVITY[cfg.sensitivity] || SENSITIVITY.medium;
      const r = await runFfmpeg(ffmpeg, buildSceneArgs(entry.path, threshold), 'scenes');
      scenes = parseSceneTimes(r && r.stderr);
    }

    // scenes.json is written last: its presence marks a complete analysis.
    // `frames` is the filmstrip's frame count; `video` the clip's own rate and length.
    writeFile(path.join(dir, SCENES_FILE), JSON.stringify({ scenes, frames: count, durationSec, video }));
    return { status: 'ready', filmstrip, frames: count, scenes, video };
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (jobs.length) {
        const job = jobs.shift();
        try {
          await job();
        } catch (err) {
          console.error('analysis: job crashed', err);
        }
      }
    } finally {
      pumping = false;
    }
  }

  function schedule(job) {
    jobs.push(job);
    pump();
  }

  function finish(entry, state) {
    states.set(entry.id, state);
    safeEmit(entry.id, view(state));
  }

  emitter.enqueue = (entry) => {
    if (!entry) return;
    const known = states.get(entry.id);
    if (known && known.status !== 'failed') return; // a failed entry is retried
    const cached = readCache(entry);
    if (cached) {
      states.set(entry.id, cached);
      // Deferred so a listener attached right after enqueue still hears it.
      process.nextTick(() => safeEmit(entry.id, view(cached)));
      return;
    }
    states.set(entry.id, { status: 'queued' });
    schedule(async () => {
      states.set(entry.id, { status: 'running' });
      let state;
      try {
        state = await analyze(entry);
      } catch (err) {
        state = { status: 'failed', error: err && err.message ? err.message : String(err) };
      }
      finish(entry, state);
    });
  };

  emitter.status = (entry) => {
    const known = states.get(entry.id);
    if (known) return view(known);
    const cached = readCache(entry);
    if (cached) {
      states.set(entry.id, cached);
      return view(cached);
    }
    return { status: 'none' };
  };

  emitter.proxy = (entry) => {
    const dir = cacheDirFor(entry);
    const out = path.join(dir, PROXY_FILE);
    if (exists(out)) return Promise.resolve(out);
    if (proxies.has(entry.id)) return proxies.get(entry.id);
    const p = new Promise((resolve, reject) => {
      schedule(async () => {
        try {
          if (exists(out)) { resolve(out); return; }
          const ffmpeg = await ffmpegPath();
          mkdir(dir);
          const part = path.join(dir, PROXY_PART);
          await runFfmpeg(ffmpeg, buildProxyArgs(entry.path, part), 'proxy');
          rename(part, out);
          resolve(out);
        } catch (err) {
          removeQuietly(path.join(dir, PROXY_PART));
          reject(err);
        }
      });
    });
    proxies.set(entry.id, p);
    // A failed build may be retried; a finished one is found on disk next time.
    p.then(() => proxies.delete(entry.id), () => proxies.delete(entry.id));
    return p;
  };

  return emitter;
}

module.exports = {
  SENSITIVITY, filmstripCount, buildFilmstripArgs, buildSceneArgs, parseSceneTimes,
  buildProxyArgs, cacheDirFor, parseProbeDuration, parseVideoStream, createAnalyzer,
};
