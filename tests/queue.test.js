'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQueue } = require('../plugin/apps/clip-grabber/queue');

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const job = (extra) => Object.assign({ title: 'T', thumbnail: 'th.jpg' }, extra);
const tick = () => new Promise((r) => setImmediate(r));
const byId = (q, id) => q.list().find((j) => j.id === id);

// A runJob whose calls can be inspected and settled by hand.
function harness() {
  const calls = [];
  const runJob = (j, ctx) => {
    const d = deferred();
    calls.push({ job: j, ctx, d });
    return d.promise;
  };
  return { calls, runJob };
}

test('add returns a string id and the job starts downloading', () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const id = q.add(job());
  assert.equal(typeof id, 'string');
  assert.equal(byId(q, id).status, 'downloading');
  assert.equal(byId(q, id).title, 'T');
  assert.equal(byId(q, id).thumbnail, 'th.jpg');
});

test('the job passed to runJob carries the assigned id', () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const id = q.add(job());
  assert.equal(h.calls[0].job.id, id);
});

test('two jobs run in order; the second stays queued while the first runs', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job({ n: 'a' }));
  const b = q.add(job({ n: 'b' }));
  assert.equal(byId(q, a).status, 'downloading');
  assert.equal(byId(q, b).status, 'queued');
  assert.equal(h.calls.length, 1);

  h.calls[0].d.resolve({ path: 'x' });
  await tick();
  assert.equal(byId(q, a).status, 'done');
  assert.deepEqual(byId(q, a).result, { path: 'x' });
  assert.equal(byId(q, b).status, 'downloading');
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].job.n, 'b');
  h.calls[1].d.resolve({ path: 'y' });
  await tick();
  assert.equal(byId(q, b).status, 'done');
});

test('cancel on a queued job marks it cancelled and it never runs', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  q.add(job({ n: 'a' }));
  const b = q.add(job({ n: 'b' }));
  q.cancel(b);
  assert.equal(byId(q, b).status, 'cancelled');
  h.calls[0].d.resolve({});
  await tick();
  assert.equal(h.calls.length, 1);
  assert.equal(byId(q, b).status, 'cancelled');
});

test('cancel on the running job aborts its signal; cancelled once runJob rejects', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job());
  assert.equal(h.calls[0].ctx.signal.aborted, false);
  q.cancel(a);
  assert.equal(h.calls[0].ctx.signal.aborted, true);
  assert.equal(byId(q, a).status, 'downloading'); // not yet: runJob has not rejected
  h.calls[0].d.reject(new Error('CANCELLED'));
  await tick();
  assert.equal(byId(q, a).status, 'cancelled');
});

test('a CANCELLED rejection without cancel() is still cancelled', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job());
  h.calls[0].d.reject(new Error('CANCELLED'));
  await tick();
  assert.equal(byId(q, a).status, 'cancelled');
});

test('a rejection becomes error with the message, and the next job still runs', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job());
  const b = q.add(job());
  h.calls[0].d.reject(new Error('boom'));
  await tick();
  assert.equal(byId(q, a).status, 'error');
  assert.equal(byId(q, a).message, 'boom');
  assert.equal(byId(q, b).status, 'downloading');
});

test('a runJob that throws synchronously becomes error', async () => {
  const q = createQueue(() => { throw new Error('sync boom'); });
  const a = q.add(job());
  await tick();
  assert.equal(byId(q, a).status, 'error');
  assert.equal(byId(q, a).message, 'sync boom');
});

test('activeCount counts queued plus running', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  assert.equal(q.activeCount(), 0);
  q.add(job());
  q.add(job());
  q.add(job());
  assert.equal(q.activeCount(), 3);
  h.calls[0].d.resolve({});
  await tick();
  assert.equal(q.activeCount(), 2);
});

test('cancelAll cancels queued jobs and aborts the running one', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job());
  const b = q.add(job());
  const c = q.add(job());
  q.cancelAll();
  assert.equal(h.calls[0].ctx.signal.aborted, true);
  assert.equal(byId(q, b).status, 'cancelled');
  assert.equal(byId(q, c).status, 'cancelled');
  h.calls[0].d.reject(new Error('CANCELLED'));
  await tick();
  assert.equal(byId(q, a).status, 'cancelled');
  assert.equal(h.calls.length, 1);
  assert.equal(q.activeCount(), 0);
});

test('progress maps phase to status and copies percent/speed/eta', () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job());
  h.calls[0].ctx.onProgress({ phase: 'downloading', percent: 42, speedBps: 1000, etaSec: 9 });
  const s = byId(q, a);
  assert.equal(s.status, 'downloading');
  assert.equal(s.percent, 42);
  assert.equal(s.speedBps, 1000);
  assert.equal(s.etaSec, 9);
  h.calls[0].ctx.onProgress({ phase: 'converting', percent: null, speedBps: null, etaSec: null });
  assert.equal(byId(q, a).status, 'converting');
  // v2 jobs never import: an unknown phase keeps the status.
  h.calls[0].ctx.onProgress({ phase: 'importing' });
  assert.equal(byId(q, a).status, 'converting');
});

test('every state change emits update with list(); progress-only updates are throttled to 200 ms', () => {
  let t = 1000;
  const h = harness();
  const q = createQueue(h.runJob, { now: () => t });
  const updates = [];
  q.on('update', (list) => updates.push(list));

  const a = q.add(job());
  const afterAdd = updates.length;
  assert.ok(afterAdd >= 1);
  assert.ok(Array.isArray(updates[0]));

  const p = h.calls[0].ctx.onProgress;
  p({ phase: 'downloading', percent: 1, speedBps: 1, etaSec: 1 });
  assert.equal(updates.length, afterAdd + 1); // first progress goes out
  t += 50;
  p({ phase: 'downloading', percent: 2, speedBps: 1, etaSec: 1 });
  t += 50;
  p({ phase: 'downloading', percent: 3, speedBps: 1, etaSec: 1 });
  assert.equal(updates.length, afterAdd + 1); // throttled
  assert.equal(byId(q, a).percent, 3); // state still current
  t += 150;
  p({ phase: 'downloading', percent: 4, speedBps: 1, etaSec: 1 });
  assert.equal(updates.length, afterAdd + 2);

  // A status change is never throttled.
  p({ phase: 'converting', percent: null, speedBps: null, etaSec: null });
  assert.equal(updates.length, afterAdd + 3);
  assert.equal(updates[updates.length - 1].find((j) => j.id === a).status, 'converting');
});

test('whenIdle resolves once nothing is queued or running', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  await q.whenIdle(); // idle already

  q.add(job());
  q.add(job());
  let idle = false;
  q.whenIdle().then(() => { idle = true; });
  h.calls[0].d.resolve({});
  await tick();
  assert.equal(idle, false);
  h.calls[1].d.reject(new Error('x'));
  await tick();
  assert.equal(idle, true);
});

test('finished jobs stay in list(), capped at the last 50', async () => {
  const q = createQueue(async () => ({ ok: true }));
  const ids = [];
  for (let i = 0; i < 55; i++) ids.push(q.add(job()));
  await q.whenIdle();
  const list = q.list();
  assert.equal(list.length, 50);
  assert.deepEqual(list.map((j) => j.id), ids.slice(5));
  assert.ok(list.every((j) => j.status === 'done'));
});

test('list() returns copies, not live state', () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job());
  q.list()[0].status = 'hacked';
  assert.equal(byId(q, a).status, 'downloading');
});

test('a throwing update listener does not wedge the queue', async () => {
  const origError = console.error;
  console.error = () => {};
  try {
    const q = createQueue(async () => ({ ok: true }));
    q.on('update', () => { throw new Error('window destroyed'); });
    const a = q.add(job());
    const b = q.add(job());
    await q.whenIdle();
    assert.equal(byId(q, a).status, 'done');
    assert.equal(byId(q, b).status, 'done');
    assert.equal(q.activeCount(), 0);
  } finally {
    console.error = origError;
  }
});

// ---- R19 job identity on JobState; v2 adds entryId

test('R19: JobState carries videoId; v1 timeline and offset fields are gone', () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const id = q.add(job({ videoId: 'v1', offsetSec: 45, snapshot: { timelineId: 'tl-1', timelineName: 'Main', marks: null } }));
  const s = byId(q, id);
  assert.equal(s.videoId, 'v1');
  assert.equal(s.height, null);
  assert.equal(s.entryId, null);
  for (const gone of ['offsetSec', 'timelineId', 'timelineName', 'placed']) assert.equal(gone in s, false, gone);
  const bare = q.add(job());
  assert.equal(byId(q, bare).videoId, null);
});

test('a done job carries the entryId from its result; failed and cancelled jobs keep null', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job({ videoId: 'v1' }));
  const b = q.add(job({ videoId: 'v2' }));
  const c = q.add(job({ videoId: 'v3' }));
  h.calls[0].d.resolve({ path: 'D:/x.mp4', entryId: 'entry-1' });
  await tick();
  assert.equal(byId(q, a).status, 'done');
  assert.equal(byId(q, a).entryId, 'entry-1');
  assert.deepEqual(byId(q, a).result, { path: 'D:/x.mp4', entryId: 'entry-1' });
  h.calls[1].d.reject(new Error('nope'));
  await tick();
  assert.equal(byId(q, b).entryId, null);
  q.cancel(c);
  h.calls[2].d.reject(new Error('CANCELLED'));
  await tick();
  assert.equal(byId(q, c).status, 'cancelled');
  assert.equal(byId(q, c).entryId, null);
});

test('R19: a height-only progress event sets height without clearing progress, and emits', () => {
  let t = 1000;
  const h = harness();
  const q = createQueue(h.runJob, { now: () => t });
  const updates = [];
  q.on('update', (l) => updates.push(l));
  const id = q.add(job());
  const p = h.calls[0].ctx.onProgress;
  p({ phase: 'downloading', percent: 10, speedBps: 5, etaSec: 3 });
  const before = updates.length;
  p({ phase: 'downloading', height: 1080 });
  assert.equal(updates.length, before + 1); // not throttled away
  const s = byId(q, id);
  assert.equal(s.height, 1080);
  assert.equal(s.percent, 10);
  assert.equal(s.speedBps, 5);
  h.calls[0].d.resolve({ path: 'x' });
});

test('job state carries the url, and an error keeps its code (null when none)', async () => {
  const h = harness();
  const q = createQueue(h.runJob);
  const a = q.add(job({ url: 'https://youtu.be/abc' }));
  assert.equal(byId(q, a).url, 'https://youtu.be/abc');
  assert.equal(byId(q, a).code, null);
  h.calls[0].d.reject(Object.assign(new Error('The saved file was moved or deleted. Download it again?'), { code: 'FILE_MISSING' }));
  await tick();
  assert.equal(byId(q, a).status, 'error');
  assert.equal(byId(q, a).code, 'FILE_MISSING');
  const b = q.add(job());
  h.calls[1].d.reject(new Error('plain'));
  await tick();
  assert.equal(byId(q, b).code, null);
  assert.equal(byId(q, b).url, null);
});
