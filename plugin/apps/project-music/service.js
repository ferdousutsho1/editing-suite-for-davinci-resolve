'use strict';

// Project Music: the audio files in the open Resolve project, and their key and tempo.
// Nothing is written to the project or beside its files: results are kept in one
// project-music.json in the suite's data folder, by file path, and are used for as long as
// the file keeps its size and date. Main process only.

const fs = require('fs');
const path = require('path');
const { createHash, randomUUID } = require('crypto');
const { EventEmitter } = require('events');
const proc = require('../../core/proc');
const { hearFile } = require('../../core/music-file');
const { isCurrent } = require('../../core/music-key');

const pathKey = (p) => path.resolve(String(p)).toLowerCase();
const idOf = (p) => createHash('sha1').update(pathKey(p)).digest('hex');

/**
 * @param {object} deps {bridge: {listAudio}, getFfmpeg() -> Promise<string|null>, cacheFile, tempDir,
 *   run?, hear?, stat?}
 * Emits 'changed' with an item view whenever its status or result changes.
 */
function createProjectMusic({
  bridge, getFfmpeg, cacheFile, tempDir, run = proc.run, hear = hearFile, stat = fs.statSync,
}) {
  const emitter = new EventEmitter();
  let project = null;
  let items = new Map(); // id -> {id, file, name, bin, durationSec, status, music, error}
  let queue = []; // items
  let current = null; // {ac, done} while a file is listened to
  let disposed = false;
  let cache = loadCache();

  function loadCache() {
    try {
      const j = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      return j && j.files && typeof j.files === 'object' ? j.files : {};
    } catch {
      return {}; // none yet, or unreadable: it is only a cache
    }
  }

  function saveCache() {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile + '.tmp', JSON.stringify({ version: 1, files: cache }));
      fs.renameSync(cacheFile + '.tmp', cacheFile);
    } catch (err) {
      console.error('Editing Suite: saving the project music results failed', err);
    }
  }

  // {size, mtimeMs} of a file on disk, or null when it isn't there.
  function stampOf(file) {
    try {
      const s = stat(file);
      return { size: s.size, mtimeMs: s.mtimeMs };
    } catch {
      return null;
    }
  }

  function cached(file, stamp) {
    const c = cache[pathKey(file)];
    return c && stamp && c.size === stamp.size && c.mtimeMs === stamp.mtimeMs ? c.music : null;
  }

  // What the window sees: never the path.
  function view(item) {
    const { file, ...rest } = item;
    return rest;
  }

  function change(item, patch) {
    Object.assign(item, patch);
    if (disposed) return;
    try { emitter.emit('changed', view(item)); } catch (err) { console.error('project music: listener threw', err); }
  }

  // Reads the project again. A file used in several bins is listed once.
  async function list() {
    const found = await bridge.listAudio();
    if (!found) {
      stop();
      project = null;
      items = new Map();
      return { project: null, items: [] };
    }
    if (project !== null && found.projectName !== project) stop();
    project = found.projectName;
    const next = new Map();
    for (const c of found.clips) {
      const id = idOf(c.filePath);
      if (next.has(id)) continue;
      const stamp = stampOf(c.filePath);
      const music = cached(c.filePath, stamp);
      const old = items.get(id);
      const base = { id, file: c.filePath, name: c.name, bin: c.bin, durationSec: c.durationSec };
      // An item being worked on keeps its object, so its result still reaches the list.
      if (old && (old.status === 'queued' || old.status === 'running')) next.set(id, Object.assign(old, base));
      else next.set(id, { ...base, status: !stamp ? 'missing' : music ? 'ready' : 'none', music, error: null });
    }
    items = next;
    // Results from an older detector are shown, and worked out again.
    detect([...items.values()].filter((i) => i.status === 'ready' && !isCurrent(i.music)).map((i) => i.id));
    return { project, items: [...items.values()].map(view) };
  }

  // Queues the given items; unknown, missing and already queued ones are skipped.
  function detect(ids) {
    if (disposed) return 0;
    let n = 0;
    for (const id of ids) {
      const item = items.get(id);
      if (!item || ['missing', 'queued', 'running'].includes(item.status)) continue;
      change(item, { status: 'queued', error: null });
      queue.push(item);
      n += 1;
    }
    pump();
    return n;
  }

  async function work(item, signal) {
    const stamp = stampOf(item.file);
    if (!stamp) { change(item, { status: 'missing' }); return; }
    const ffmpeg = await getFfmpeg();
    if (!ffmpeg) throw new Error('ffmpeg was not found. Open Clip Grabber for how to install it.');
    fs.mkdirSync(tempDir, { recursive: true });
    const decode = async (args) => {
      const r = await run(ffmpeg, args, { signal });
      if (!r || r.code !== 0) throw new Error("This file couldn't be read.");
    };
    const music = await hear(item.file, path.join(tempDir, `${randomUUID()}.pcm`), { decode, signal });
    if (signal.aborted) throw new Error('CANCELLED');
    cache[pathKey(item.file)] = { ...stamp, music };
    saveCache();
    change(item, { status: 'ready', music });
  }

  async function pump() {
    if (current) return;
    while (queue.length && !disposed) {
      const item = queue.shift();
      const ac = new AbortController();
      current = { ac, done: null };
      current.done = (async () => {
        change(item, { status: 'running' });
        try {
          await work(item, ac.signal);
        } catch (err) {
          if (ac.signal.aborted) change(item, { status: item.music ? 'ready' : 'none' });
          else {
            console.error('Editing Suite: finding the key and tempo failed', err);
            change(item, { status: 'failed', error: (err && err.message) || String(err) });
          }
        }
      })();
      await current.done;
      current = null;
    }
  }

  // Drops the queue and ends the running one; resolves once ffmpeg has let go of the file.
  function stop() {
    const dropped = queue;
    queue = [];
    for (const item of dropped) change(item, { status: item.music ? 'ready' : 'none' });
    if (!current) return Promise.resolve();
    current.ac.abort();
    return current.done;
  }

  return Object.assign(emitter, {
    list,
    detect,
    stop,
    dispose() { disposed = true; return stop(); },
  });
}

module.exports = { createProjectMusic };
