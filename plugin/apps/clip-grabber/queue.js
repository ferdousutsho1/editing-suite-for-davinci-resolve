'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');

const PROGRESS_THROTTLE_MS = 200;
const KEEP_FINISHED = 50;
// Downloads only (v2): importing happens from the player, never in a job.
const PHASE_STATUS = { downloading: 'downloading', converting: 'converting' };
const FINISHED = new Set(['done', 'error', 'cancelled']);

// Runs jobs strictly one at a time, in the order they were added.
// runJob(job, {signal, onProgress}) -> Promise<result>; a result's entryId (the
// library entry of the download) is copied onto the done JobState. A rejection whose
// message is CANCELLED marks the job cancelled; any other rejection is an error.
// `now` is injectable so the progress throttle can be tested without timers.
function createQueue(runJob, { now = Date.now } = {}) {
  const emitter = new EventEmitter();
  const records = []; // in add order; each {job, state, controller, lastProgressEmit}
  const idleWaiters = [];
  let running = null;

  function list() {
    return records.map((r) => Object.assign({}, r.state));
  }

  // A listener that throws (e.g. an IPC send to a destroyed window) must not
  // stop the queue from advancing.
  function emitUpdate() {
    try {
      emitter.emit('update', list());
    } catch (err) {
      console.error('queue update listener failed:', err);
    }
  }

  function trimFinished() {
    let finished = records.filter((r) => FINISHED.has(r.state.status));
    while (finished.length > KEEP_FINISHED) {
      records.splice(records.indexOf(finished[0]), 1);
      finished = finished.slice(1);
    }
  }

  function checkIdle() {
    if (running || records.some((r) => r.state.status === 'queued')) return;
    while (idleWaiters.length) idleWaiters.shift()();
  }

  function finish(rec, patch) {
    Object.assign(rec.state, patch);
    rec.job = null; // do not retain the (large) job/info for finished entries
    trimFinished();
    emitUpdate();
  }

  function pump() {
    if (running) return;
    const rec = records.find((r) => r.state.status === 'queued');
    if (!rec) { checkIdle(); return; }
    running = rec;
    rec.state.status = 'downloading';
    emitUpdate();

    const onProgress = (p) => {
      if (running !== rec || !p) return;
      // The service reports the chosen height once, before any download progress.
      if (p.height != null) {
        rec.state.height = p.height;
        if (p.percent === undefined && p.speedBps === undefined && p.etaSec === undefined) {
          rec.state.status = PHASE_STATUS[p.phase] || rec.state.status;
          emitUpdate();
          return;
        }
      }
      const status = PHASE_STATUS[p.phase] || rec.state.status;
      const changed = status !== rec.state.status;
      rec.state.status = status;
      rec.state.percent = p.percent == null ? null : p.percent;
      rec.state.speedBps = p.speedBps == null ? null : p.speedBps;
      rec.state.etaSec = p.etaSec == null ? null : p.etaSec;
      if (changed) {
        emitUpdate();
        return;
      }
      const t = now();
      if (t - rec.lastProgressEmit >= PROGRESS_THROTTLE_MS) {
        rec.lastProgressEmit = t;
        emitUpdate();
      }
    };

    let p;
    try {
      p = Promise.resolve(runJob(Object.assign({}, rec.job, { id: rec.state.id }), { signal: rec.controller.signal, onProgress }));
    } catch (err) {
      p = Promise.reject(err);
    }
    const settle = (patch) => {
      try {
        finish(rec, patch);
      } finally {
        running = null;
        pump();
      }
    };
    p.then(
      (result) => settle({
        status: 'done',
        result,
        message: null,
        entryId: result && typeof result.entryId === 'string' ? result.entryId : null,
      }),
      (err) => {
        const message = err && err.message != null ? err.message : String(err);
        if (message === 'CANCELLED') settle({ status: 'cancelled', message: null });
        else settle({ status: 'error', message, code: err && typeof err.code === 'string' ? err.code : null });
      },
    );
  }

  function cancel(id) {
    const rec = records.find((r) => r.state.id === id);
    if (!rec) return;
    if (rec.state.status === 'queued') {
      finish(rec, { status: 'cancelled' });
      checkIdle();
    } else if (rec === running) {
      // Status flips to 'cancelled' when runJob rejects with CANCELLED.
      rec.controller.abort();
    }
  }

  function cancelAll() {
    records.slice().forEach((r) => cancel(r.state.id));
  }

  function add(job) {
    const id = crypto.randomUUID();
    records.push({
      job,
      controller: new AbortController(),
      lastProgressEmit: -Infinity,
      state: {
        id,
        url: job.url == null ? null : job.url,
        title: job.title == null ? null : job.title,
        thumbnail: job.thumbnail == null ? null : job.thumbnail,
        videoId: job.videoId == null ? null : job.videoId,
        height: null, // set by the service's first progress event
        entryId: null, // the library entry, once the job is done
        status: 'queued',
        percent: null,
        speedBps: null,
        etaSec: null,
        message: null,
        code: null, // error code, e.g. FILE_MISSING (the UI offers "Download again")
        result: null,
      },
    });
    emitUpdate();
    pump();
    return id;
  }

  function activeCount() {
    return records.filter((r) => !FINISHED.has(r.state.status)).length;
  }

  function whenIdle() {
    if (!running && !records.some((r) => r.state.status === 'queued')) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.push(resolve));
  }

  return Object.assign(emitter, { add, cancel, cancelAll, activeCount, list, whenIdle });
}

module.exports = { createQueue };
