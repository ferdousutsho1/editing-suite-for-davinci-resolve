'use strict';

// Background analysis of a downloaded clip: a thumbnail filmstrip, shot-change times and an
// on-demand preview proxy, all built with ffmpeg beside the clip. Music and SFX get a
// waveform picture instead (and music its key and tempo); images need nothing. Main process only.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const proc = require('../../core/proc');
const { entryKey } = require('../../core/library');
const { sanitizeFilename } = require('../../core/paths');
const { hearFile } = require('../../core/music-file');
const { isCurrent } = require('../../core/music-key');

const SENSITIVITY = { low: 0.45, medium: 0.35, high: 0.25 };
const FRAME_WIDTH = 160;
const FILMSTRIP_FILE = 'filmstrip.jpg';
const SCENES_FILE = 'scenes.json';
const PROXY_FILE = 'proxy.mp4';
const FILMSTRIP_PART = 'filmstrip.part.jpg';
const PROXY_PART = 'proxy.part.mp4';
const WAVEFORM_FILE = 'waveform.png';
const WAVEFORM_PART = 'waveform.part.png';
const MUSIC_FILE = 'music.json';
const PCM_PART = 'music.part.pcm';
const AUDIO_KINDS = new Set(['music', 'sfx']);
// Background passes stay light: two decoder threads (with below-normal priority),
// and the scene score is computed on a 320 px wide picture, which finds the same
// cuts. The proxy is not limited: the user is waiting for it.
const BACKGROUND_THREADS = ['-threads', '2'];
const SCENE_WIDTH = 320;

function filmstripCount(durationSec) {
  const n = Math.round((Number(durationSec) || 0) / 2);
  return Math.min(120, Math.max(20, n));
}

function buildFilmstripArgs(input, output, { durationSec, count }) {
  const fps = Number((count / durationSec).toPrecision(6));
  return [
    '-hide_banner', '-nostdin', '-nostats',
    ...BACKGROUND_THREADS,
    '-i', input,
    '-vf', `fps=${fps},scale=${FRAME_WIDTH}:-2,tile=${count}x1`,
    '-frames:v', '1', '-q:v', '4', '-y',
    output,
  ];
}

function buildSceneArgs(input, threshold) {
  return [
    '-hide_banner', '-nostdin', '-nostats',
    ...BACKGROUND_THREADS,
    '-i', input,
    '-vf', `scale=${SCENE_WIDTH}:-2,select='gt(scene,${threshold})',showinfo`,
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

// The waveform picture of an audio file: one mono channel, 1600 x 120, in the suite's amber.
function buildWaveformArgs(input, output) {
  return [
    '-hide_banner', '-nostdin', '-nostats',
    ...BACKGROUND_THREADS,
    '-i', input,
    '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1600x120:colors=#f0a24a',
    '-frames:v', '1', '-y',
    output,
  ];
}

// <clip folder>\.editingsuite-cache\<entryKey>, the key made safe as a folder name (an
// Open Shelf rendition id may hold characters a folder name can't).
function cacheDirFor(entry) {
  return path.join(path.dirname(entry.path), '.editingsuite-cache', sanitizeFilename(entryKey(entry)));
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

// One job runs at a time. Each job is {entryId, run(signal), cancel()}: run gets
// an AbortSignal that every ffmpeg run of the job is given (proc.run kills the
// process tree on abort), and cancel settles a job dropped before it started.
//   dispose()        aborts the running job, drops the queue, refuses later work.
//   forget(entryId)  drops the entry's queued jobs, aborts its running one and
//                    forgets its state (library:delete, before removing files).
// Both resolve once the aborted run has ended, so its files are released.
function createAnalyzer({
  run = proc.run,
  getFfmpeg,
  settings,
  exists = fs.existsSync,
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  writeFile = fs.writeFileSync,
  readFile = (file) => fs.readFileSync(file, 'utf8'),
  analyzeMusic, // core/music-key.js unless a test gives its own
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
  let disposed = false;
  let current = null; // {entryId, ac, done} while a job runs

  const onSpawn = lowPriority
    ? (child) => {
        try {
          os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch { /* the process may already have exited */ }
      }
    : undefined;

  function runOpts(signal) {
    const o = { signal };
    if (onSpawn) o.onSpawn = onSpawn;
    return o;
  }

  function throwIfAborted(signal) {
    if (signal && signal.aborted) throw new Error('CANCELLED');
  }

  // A non-zero exit is a failure: never let a crashed ffmpeg leave a "ready" cache behind.
  async function runFfmpeg(ffmpeg, args, step, signal) {
    throwIfAborted(signal);
    const r = await run(ffmpeg, args, runOpts(signal));
    throwIfAborted(signal);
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

  // An image has nothing to analyze; music and SFX have a waveform instead of a filmstrip.
  function readCache(entry) {
    if (entry.kind === 'image') return { status: 'ready', filmstrip: null, frames: 0, scenes: [], video: null };
    const dir = cacheDirFor(entry);
    const filmstrip = path.join(dir, FILMSTRIP_FILE);
    const scenesFile = path.join(dir, SCENES_FILE);
    if (AUDIO_KINDS.has(entry.kind)) {
      const waveform = path.join(dir, WAVEFORM_FILE);
      try {
        if (!exists(waveform) || !exists(scenesFile)) return null;
        const state = { status: 'ready', filmstrip: null, waveform, frames: 0, scenes: [], video: null };
        if (entry.kind !== 'music') return state;
        // No music.json, or one from an older detector: analyze it.
        const music = JSON.parse(readFile(path.join(dir, MUSIC_FILE)));
        return isCurrent(music) ? { ...state, music } : null;
      } catch {
        return null;
      }
    }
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
  async function probe(ffmpeg, entry, signal) {
    const r = await run(ffmpeg, ['-hide_banner', '-i', entry.path], runOpts(signal));
    throwIfAborted(signal);
    return (r && r.stderr) || '';
  }

  // {key, bpm} of a piece of music, kept in music.json. The waveform matters more, so a
  // failure here is logged and gives null (it is tried again next session).
  async function detectMusic(ffmpeg, entry, dir, signal) {
    try {
      const decode = (args) => runFfmpeg(ffmpeg, args, 'music', signal);
      const music = await hearFile(entry.path, path.join(dir, PCM_PART), { decode, signal, analyzeMusic });
      throwIfAborted(signal);
      writeFile(path.join(dir, MUSIC_FILE), JSON.stringify(music));
      return music;
    } catch (err) {
      throwIfAborted(signal);
      console.error('analysis: finding the key and tempo failed', err);
      return null;
    }
  }

  // Music and SFX: the waveform picture (no filmstrip or scene cuts), and music's key and tempo.
  async function analyzeAudio(ffmpeg, entry, dir, signal) {
    const waveform = path.join(dir, WAVEFORM_FILE);
    const part = path.join(dir, WAVEFORM_PART);
    try {
      if (!exists(waveform)) {
        await runFfmpeg(ffmpeg, buildWaveformArgs(entry.path, part), 'waveform', signal);
        if (!exists(part)) throw new Error('ANALYSIS_FAILED: waveform');
        rename(part, waveform);
      }
    } catch (err) {
      removeQuietly(part);
      throw err;
    }
    const durationSec = Number(entry.duration) > 0 ? Number(entry.duration) : null;
    writeFile(path.join(dir, SCENES_FILE), JSON.stringify({ scenes: [], frames: 0, durationSec, video: null }));
    const state = { status: 'ready', filmstrip: null, waveform, frames: 0, scenes: [], video: null };
    return entry.kind === 'music' ? { ...state, music: await detectMusic(ffmpeg, entry, dir, signal) } : state;
  }

  async function analyze(entry, signal) {
    const ffmpeg = await ffmpegPath();
    throwIfAborted(signal);
    const dir = cacheDirFor(entry);
    mkdir(dir);
    if (AUDIO_KINDS.has(entry.kind)) return analyzeAudio(ffmpeg, entry, dir, signal);

    let durationSec = Number(entry.duration);
    let probed = null;
    if (!(durationSec > 0)) {
      probed = await probe(ffmpeg, entry, signal);
      durationSec = parseProbeDuration(probed);
    }
    if (!(durationSec > 0)) throw new Error('could not determine clip duration');

    const count = filmstripCount(durationSec);
    const filmstrip = path.join(dir, FILMSTRIP_FILE);
    const part = path.join(dir, FILMSTRIP_PART);
    let video;
    try {
      const r = await runFfmpeg(ffmpeg, buildFilmstripArgs(entry.path, part, { durationSec, count }), 'filmstrip', signal);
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
      const r = await runFfmpeg(ffmpeg, buildSceneArgs(entry.path, threshold), 'scenes', signal);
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
      while (jobs.length && !disposed) {
        const job = jobs.shift();
        const ac = new AbortController();
        const done = Promise.resolve()
          .then(() => job.run(ac.signal))
          .catch((err) => { console.error('analysis: job crashed', err); });
        current = { entryId: job.entryId, ac, done };
        await done;
        current = null;
      }
    } finally {
      pumping = false;
    }
  }

  // Analysis goes to the back of the queue; a proxy (the user is waiting) to the front.
  function schedule(job, { front = false } = {}) {
    if (front) jobs.unshift(job);
    else jobs.push(job);
    pump();
  }

  function finish(entry, state) {
    states.set(entry.id, state);
    safeEmit(entry.id, view(state));
  }

  // Drops queued jobs (all, or one entry's), settling each; returns how many.
  function dropQueued(entryId) {
    let n = 0;
    for (let i = jobs.length - 1; i >= 0; i -= 1) {
      if (entryId !== undefined && jobs[i].entryId !== entryId) continue;
      const [job] = jobs.splice(i, 1);
      try { job.cancel(); } catch { /* settling never throws */ }
      n += 1;
    }
    return n;
  }

  // Aborts the running job (all, or one entry's) and resolves when it has ended.
  function abortCurrent(entryId) {
    if (!current || (entryId !== undefined && current.entryId !== entryId)) return Promise.resolve();
    current.ac.abort();
    return current.done;
  }

  emitter.enqueue = (entry) => {
    if (!entry || disposed) return;
    const known = states.get(entry.id);
    if (known && known.status !== 'failed') return; // a failed entry is retried
    const cached = readCache(entry);
    if (cached) {
      states.set(entry.id, cached);
      // Deferred so a listener attached right after enqueue still hears it.
      process.nextTick(() => safeEmit(entry.id, view(cached)));
      return;
    }
    const queued = { status: 'queued' };
    states.set(entry.id, queued);
    schedule({
      entryId: entry.id,
      run: async (signal) => {
        const running = { status: 'running' };
        states.set(entry.id, running);
        let state;
        try {
          state = await analyze(entry, signal);
        } catch (err) {
          state = { status: 'failed', error: err && err.message ? err.message : String(err) };
        }
        // Aborted (forget / dispose): nothing to report, and nothing is kept.
        if (signal.aborted) {
          if (states.get(entry.id) === running) states.delete(entry.id);
          return;
        }
        finish(entry, state);
      },
      cancel: () => { if (states.get(entry.id) === queued) states.delete(entry.id); },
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
    if (disposed) return Promise.reject(new Error('ANALYZER_DISPOSED'));
    const dir = cacheDirFor(entry);
    const out = path.join(dir, PROXY_FILE);
    if (exists(out)) return Promise.resolve(out);
    if (proxies.has(entry.id)) return proxies.get(entry.id);
    const p = new Promise((resolve, reject) => {
      schedule({
        entryId: entry.id,
        run: async (signal) => {
          try {
            if (exists(out)) { resolve(out); return; }
            const ffmpeg = await ffmpegPath();
            mkdir(dir);
            const part = path.join(dir, PROXY_PART);
            await runFfmpeg(ffmpeg, buildProxyArgs(entry.path, part), 'proxy', signal);
            rename(part, out);
            resolve(out);
          } catch (err) {
            removeQuietly(path.join(dir, PROXY_PART));
            reject(signal.aborted ? new Error('CANCELLED') : err);
          }
        },
        cancel: () => reject(new Error('CANCELLED')),
      }, { front: true });
    });
    proxies.set(entry.id, p);
    // A failed build may be retried; a finished one is found on disk next time.
    p.then(() => proxies.delete(entry.id), () => proxies.delete(entry.id));
    return p;
  };

  emitter.forget = (entryId) => {
    dropQueued(entryId);
    const ended = abortCurrent(entryId);
    states.delete(entryId);
    return ended;
  };

  emitter.dispose = () => {
    disposed = true;
    dropQueued();
    return abortCurrent();
  };

  return emitter;
}

module.exports = {
  SENSITIVITY, filmstripCount, buildFilmstripArgs, buildSceneArgs, parseSceneTimes,
  buildProxyArgs, buildWaveformArgs, cacheDirFor, parseProbeDuration, parseVideoStream, videoInfo, createAnalyzer,
};
