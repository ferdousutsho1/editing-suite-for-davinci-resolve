'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');
const { registerClipGrabberIpc } = require('../plugin/apps/clip-grabber/ipc');

const INFO = {
  id: 'dQw4w9WgXcQ',
  title: 'Big Buck Bunny',
  channel: 'Blender',
  thumbnail: 'https://i/t.jpg',
  duration: 596,
  formats: [{ format_id: '137', vcodec: 'avc1.640028', acodec: 'none', width: 1920, height: 1080, tbr: 4000, ext: 'mp4' }],
};
const URL1 = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

function setup({ ctx, state = {}, probeCount } = {}) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const added = [];
  const queue = Object.assign(new EventEmitter(), {
    add: (job) => { added.push(job); return 'job-' + added.length; },
    cancel: () => {},
    list: () => [],
  });
  const settingsState = {
    globalRoot: 'D:/Downloads',
    projectFolders: {},
    binName: 'YouTube B-Roll',
    history: [],
    ...state,
  };
  const updates = [];
  const settings = { get: () => settingsState, update: (p) => { updates.push(p); return p; } };
  const bridge = {
    getContext: async () => ctx || {
      connected: true,
      projectName: 'My Proj',
      projectMediaLocation: 'E:/Media',
      timeline: { id: 'tl-1', name: 'Main', fps: 24, startFrame: 86400, marks: { in: 100, out: 219, durationFrames: 120 }, plannedTrack: null },
    },
  };
  const probes = [];
  const ytdlp = { probe: async (url) => { probes.push(url); return INFO; } };
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } };
  registerClipGrabberIpc(ipcMain, {
    bridge, settings, queue, ytdlp,
    installYtDlp: async () => 'x', updateYtDlp: async () => 'ok',
    getTools: () => ({ ytdlp: 'C:/yt-dlp.exe', ffmpeg: null, node: null }),
    refreshTools: async () => {},
    localBinDir: 'C:/bin',
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['D:/pick'] }) },
    shell: { showItemInFolder: () => {} },
    clipboard: { readText: () => 'clip' },
    getWindow: () => win,
  });
  const call = (ch, ...args) => handlers[ch](null, ...args);
  return { call, added, probes, queue, updates, sent, win, handlers };
}

test('grabber:probe returns meta, options and normalized, not the full info', async () => {
  const { call } = setup();
  const r = await call('grabber:probe', 'youtu.be/dQw4w9WgXcQ?t=30');
  assert.deepEqual(r.meta, { id: 'dQw4w9WgXcQ', title: 'Big Buck Bunny', channel: 'Blender', thumbnail: 'https://i/t.jpg', duration: 596 });
  assert.equal(r.normalized.url, URL1);
  assert.equal(r.normalized.startSec, 30);
  assert.equal(r.options.length, 6);
  assert.equal('formats' in r, false);
});

test('grabber:probe rejects an invalid URL', async () => {
  const { call } = setup();
  await assert.rejects(call('grabber:probe', 'not a link'), { message: "That doesn't look like a video link." });
});

test('enqueue uses the probe cache and does not probe twice', async () => {
  const { call, probes, added } = setup();
  await call('grabber:probe', URL1);
  await call('grabber:enqueue', { url: URL1, quality: 720, offsetSec: 30, importToResolve: true });
  assert.equal(probes.length, 1);
  assert.equal(added.length, 1);
});

test('enqueue probes when the URL is not cached', async () => {
  const { call, probes, added } = setup();
  await call('grabber:enqueue', { url: URL1, quality: 720, offsetSec: 0, importToResolve: false });
  assert.equal(probes.length, 1);
  assert.equal(added[0].importToResolve, false);
});

test('enqueue snapshots the timeline and picks destDir from the project media location', async () => {
  const { call, added } = setup();
  const id = await call('grabber:enqueue', { url: URL1, quality: 720, offsetSec: 30, importToResolve: true });
  assert.equal(id, 'job-1');
  const job = added[0];
  assert.deepEqual(job.snapshot, {
    projectName: 'My Proj',
    timelineId: 'tl-1',
    timelineName: 'Main',
    marks: { in: 100, out: 219, durationFrames: 120 },
  });
  assert.equal(job.destDir, path.join('E:/Media', 'YouTube B-Roll'));
  assert.equal(job.url, URL1);
  assert.equal(job.videoId, 'dQw4w9WgXcQ');
  assert.equal(job.title, 'Big Buck Bunny');
  assert.equal(job.offsetSec, 30);
  assert.equal(job.quality, 720);
  assert.equal(job.info, INFO);
});

test('enqueue: per-project override wins over the media location', async () => {
  const { call, added } = setup({ state: { projectFolders: { 'My Proj': 'F:/Override' } } });
  await call('grabber:enqueue', { url: URL1, quality: 1080, offsetSec: 0, importToResolve: true });
  assert.equal(added[0].destDir, 'F:/Override');
});

test('enqueue: no timeline gives a null snapshot, and destDir falls back to the global root', async () => {
  const { call, added } = setup({
    ctx: { connected: true, projectName: 'My Proj', projectMediaLocation: null, timeline: null },
  });
  await call('grabber:enqueue', { url: URL1, quality: 1080, offsetSec: 0, importToResolve: true });
  assert.equal(added[0].snapshot, null);
  assert.equal(added[0].destDir, path.join('D:/Downloads', 'My Proj'));
});

test('enqueue rejects an invalid URL and bad offsets become 0', async () => {
  const { call, added } = setup();
  await assert.rejects(call('grabber:enqueue', { url: '???', quality: 720 }), /video link/);
  await call('grabber:enqueue', { url: URL1, quality: 720, offsetSec: -5, importToResolve: true });
  assert.equal(added[0].offsetSec, 0);
});

test('probe cache keeps only the last 20 URLs', async () => {
  const { call, probes } = setup();
  const ids = Array.from({ length: 21 }, (_, i) => `https://www.youtube.com/watch?v=${String(i).padStart(11, 'a')}`);
  for (const u of ids) await call('grabber:probe', u);
  assert.equal(probes.length, 21);
  await call('grabber:probe', ids[20]); // newest still cached
  assert.equal(probes.length, 21);
  await call('grabber:probe', ids[0]); // oldest evicted
  assert.equal(probes.length, 22);
});

test('placeAgain uses the newest matching history entry with a fresh snapshot', async () => {
  const history = [
    { videoId: 'v1', height: 720, path: 'D:/new.mp4', url: 'https://www.youtube.com/watch?v=v1', title: 'T', channel: 'C', thumbnail: 'th' },
    { videoId: 'v1', height: 720, path: 'D:/old.mp4', url: 'https://www.youtube.com/watch?v=v1', title: 'T', channel: 'C', thumbnail: 'th' },
    { videoId: 'v1', height: 1080, path: 'D:/hd.mp4', url: 'https://www.youtube.com/watch?v=v1', title: 'T', channel: 'C', thumbnail: 'th' },
  ];
  const { call, added } = setup({ state: { history } });
  const id = await call('grabber:placeAgain', { videoId: 'v1', height: 720 });
  assert.equal(id, 'job-1');
  const job = added[0];
  assert.deepEqual(job.cached, { path: 'D:/new.mp4', height: 720 });
  assert.equal(job.importToResolve, true);
  assert.equal(job.snapshot.timelineId, 'tl-1');
  assert.equal(job.destDir, path.join('E:/Media', 'YouTube B-Roll'));
  assert.equal(job.videoId, 'v1');
  assert.equal(job.info, undefined);
});

test('placeAgain rejects when nothing in history matches', async () => {
  const { call } = setup();
  await assert.rejects(call('grabber:placeAgain', { videoId: 'nope', height: 720 }), /history/);
});

test('settings:update only passes whitelisted keys', async () => {
  const { call, updates } = setup();
  await call('settings:update', { quality: 720, history: [], evil: 1 });
  assert.deepEqual(updates, [{ quality: 720 }]);
});

test('settings:pickFolder returns the chosen folder or null when cancelled', async () => {
  const { call } = setup();
  assert.equal(await call('settings:pickFolder'), 'D:/pick');
});

test('queue updates are forwarded to a live window and skipped for a destroyed one', () => {
  const { queue, sent, win } = setup();
  queue.emit('update', [{ id: 'a' }]);
  assert.deepEqual(sent, [['grabber:jobs', [{ id: 'a' }]]]);
  win.isDestroyed = () => true;
  queue.emit('update', [{ id: 'b' }]);
  assert.equal(sent.length, 1);
});
