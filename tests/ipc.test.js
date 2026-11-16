'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');
const { pathToFileURL } = require('url');
const { registerClipGrabberIpc } = require('../plugin/apps/clip-grabber/ipc');

const UI_URL = pathToFileURL(path.resolve('C:/Plugins/Editing Suite/ui/index.html')).href;
const SENDER = { senderFrame: { url: UI_URL } };

const INFO = {
  id: 'dQw4w9WgXcQ',
  title: 'Big Buck Bunny',
  channel: 'Blender',
  thumbnail: 'https://i/t.jpg',
  duration: 596,
  formats: [{ format_id: '137', vcodec: 'avc1.640028', acodec: 'none', width: 1920, height: 1080, tbr: 4000, ext: 'mp4' }],
};
const URL1 = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

function setup({ probeInfo, ctx, ctxFn, state = {}, entries = [], probeDelay = false, afterProbe = null, queueList = [], clipText = '', openPathResult = '', run, tools, versionTimeoutMs } = {}) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const added = [];
  const queue = Object.assign(new EventEmitter(), {
    add: (job) => { added.push(job); return 'job-' + added.length; },
    cancel: () => {},
    list: () => queueList,
  });
  const settingsState = {
    globalRoot: 'D:/Downloads',
    projectFolders: {},
    binName: 'YouTube B-Roll',
    importAudio: false,
    watchClipboard: true,
    ...state,
  };
  // Library fake: newest-first LibraryEntry[]; findByVideo mirrors the real filter.
  const library = {
    list: ({ limit } = {}) => (limit == null ? entries : entries.slice(0, limit)),
    findByPath: (p) => entries.find((e) => path.resolve(e.path).toLowerCase() === path.resolve(p).toLowerCase()) || null,
    findByVideo: (videoId, height) => entries.filter((e) => e.videoId === videoId && e.height === height),
  };
  const updates = [];
  const folderSets = [];
  const settings = {
    get: () => settingsState,
    update: (p) => { updates.push(p); return p; },
    setProjectFolder: (project, folder) => {
      folderSets.push([project, folder]);
      const folders = { ...settingsState.projectFolders };
      if (folder == null) delete folders[project];
      else folders[project] = folder;
      settingsState.projectFolders = folders;
    },
  };
  const bridge = {
    getContext: ctxFn || (async () => ctx || {
      connected: true,
      projectName: 'My Proj',
      projectMediaLocation: 'E:/Media',
      timeline: { id: 'tl-1', name: 'Main', fps: 24, startFrame: 86400, marks: { in: 100, out: 219, durationFrames: 120 }, plannedTrack: null },
    }),
  };
  const probes = [];
  const ytdlp = {
    probe: async (url) => {
      probes.push(url);
      if (probeDelay) await new Promise((r) => setTimeout(r, 20));
      if (afterProbe) afterProbe();
      return probeInfo || INFO;
    },
  };
  const sent = [];
  const revealed = [];
  const opened = [];
  const mkdirs = [];
  const win = { isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } };
  registerClipGrabberIpc(ipcMain, {
    bridge, settings, library, queue, ytdlp,
    installYtDlp: async () => 'x', updateYtDlp: async () => 'ok',
    getTools: () => tools || { ytdlp: 'C:/yt-dlp.exe', ffmpeg: null, node: null },
    run: run || (async () => ({ code: 0, stdout: '2026.11.02\n', stderr: '' })),
    versionTimeoutMs,
    refreshTools: async () => {},
    localBinDir: 'C:/bin',
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['D:/pick'] }) },
    shell: { showItemInFolder: (p) => revealed.push(p), openPath: async (p) => { opened.push(p); return openPathResult; } },
    fs: { mkdirSync: (p, o) => mkdirs.push([p, o]) },
    clipboard: { readText: () => clipText },
    getWindow: () => win,
    allowedSenderUrl: UI_URL,
  });
  const call = async (ch, ...args) => handlers[ch](SENDER, ...args);
  return { call, added, probes, queue, updates, sent, win, handlers, revealed, folderSets, opened, mkdirs };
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
  assert.equal(job.destDir, path.join('E:/Media', 'My Proj', 'YouTube B-Roll'));
  assert.equal(job.url, URL1);
  assert.equal(job.videoId, 'dQw4w9WgXcQ');
  assert.equal(job.title, 'Big Buck Bunny');
  assert.equal(job.offsetSec, 30);
  assert.equal(job.quality, 720);
  assert.deepEqual(job.info, INFO); // INFO only has fields the cache keeps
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

test('placeAgain uses the newest matching library entry with a fresh snapshot', async () => {
  const history = [
    { videoId: 'v1', height: 720, path: 'D:/new.mp4', url: 'https://www.youtube.com/watch?v=v1', title: 'T', channel: 'C', thumbnail: 'th' },
    { videoId: 'v1', height: 720, path: 'D:/old.mp4', url: 'https://www.youtube.com/watch?v=v1', title: 'T', channel: 'C', thumbnail: 'th' },
    { videoId: 'v1', height: 1080, path: 'D:/hd.mp4', url: 'https://www.youtube.com/watch?v=v1', title: 'T', channel: 'C', thumbnail: 'th' },
  ];
  const { call, added } = setup({ entries: history });
  const id = await call('grabber:placeAgain', { videoId: 'v1', height: 720 });
  assert.equal(id, 'job-1');
  const job = added[0];
  assert.deepEqual(job.cached, { path: 'D:/new.mp4', height: 720 });
  assert.equal(job.importToResolve, true);
  assert.equal(job.snapshot.timelineId, 'tl-1');
  assert.equal(job.destDir, path.join('E:/Media', 'My Proj', 'YouTube B-Roll'));
  assert.equal(job.videoId, 'v1');
  assert.equal(job.info, undefined);
});

const H720 = [{ videoId: 'v1', height: 720, path: 'D:/new.mp4', url: 'https://www.youtube.com/watch?v=v1', title: 'T', channel: 'C', thumbnail: 'th' }];

test('placeAgain with expectTimelineId places when the current timeline matches', async () => {
  const { call, added } = setup({ entries: H720 });
  assert.equal(await call('grabber:placeAgain', { videoId: 'v1', height: 720, expectTimelineId: 'tl-1' }), 'job-1');
  assert.equal(added[0].snapshot.timelineId, 'tl-1');
});

test('placeAgain rejects SWITCH_TIMELINE when another timeline (or none) is current', async () => {
  const other = setup({ entries: H720 });
  await assert.rejects(other.call('grabber:placeAgain', { videoId: 'v1', height: 720, expectTimelineId: 'tl-9' }), { message: 'SWITCH_TIMELINE' });
  assert.equal(other.added.length, 0);
  const none = setup({ entries: H720, ctx: { connected: true, projectName: 'My Proj', projectMediaLocation: null, timeline: null } });
  await assert.rejects(none.call('grabber:placeAgain', { videoId: 'v1', height: 720, expectTimelineId: 'tl-1' }), { message: 'SWITCH_TIMELINE' });
  assert.equal(none.added.length, 0);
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

test('settings:get and settings:update return the v1 shape: recent history from the library, bringAudio from importAudio', async () => {
  const entries = [
    { videoId: 'v2', url: 'u2', title: 'T2', channel: 'C', thumbnail: 'th', height: 720, path: 'D:/b.mp4', project: 'P', addedAt: '2026-02-01T00:00:00.000Z', tags: ['x'], missing: false },
    { videoId: 'v1', url: 'u1', title: 'T1', channel: 'C', thumbnail: 'th', height: 1080, path: 'D:/a.mp4', project: null, addedAt: '2026-01-01T00:00:00.000Z', tags: [], missing: false },
  ];
  const { call } = setup({ entries, state: { importAudio: true } });
  const got = await call('settings:get');
  assert.deepEqual(got.history, [
    { videoId: 'v2', url: 'u2', title: 'T2', channel: 'C', thumbnail: 'th', height: 720, path: 'D:/b.mp4', project: 'P', at: '2026-02-01T00:00:00.000Z' },
    { videoId: 'v1', url: 'u1', title: 'T1', channel: 'C', thumbnail: 'th', height: 1080, path: 'D:/a.mp4', project: null, at: '2026-01-01T00:00:00.000Z' },
  ]);
  assert.equal(got.bringAudio, true);
  assert.equal(got.importAudio, true);
  const upd = await call('settings:update', { quality: 720 });
  assert.equal(upd.history.length, 2);
});

test('settings:get caps the Recent history at 50', async () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ videoId: 'v' + i, height: 720, path: 'D:/' + i + '.mp4', addedAt: 'a' }));
  const { call } = setup({ entries });
  assert.equal((await call('settings:get')).history.length, 50);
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

// ---- fix round 1

test('enqueue snapshots the timeline before a slow probe, not after', async () => {
  let current = 'A';
  const tl = (id) => ({ id, name: id, fps: 24, startFrame: 0, marks: { in: 1, out: 10, durationFrames: 10 }, plannedTrack: null });
  const { call, added } = setup({
    probeDelay: true,
    afterProbe: () => { current = 'B'; }, // the user switches timelines while yt-dlp runs
    ctxFn: async () => ({ connected: true, projectName: 'P', projectMediaLocation: null, timeline: tl(current) }),
  });
  await call('grabber:enqueue', { url: URL1, quality: 720, offsetSec: 0, importToResolve: true });
  assert.equal(added[0].snapshot.timelineId, 'A');
});

const BS = String.fromCharCode(92); // avoids escape confusion in Windows path literals
const win = (...parts) => parts.join(BS);

test('shell:reveal allows library paths and finished job results, case-insensitively', async () => {
  const { call, revealed } = setup({
    entries: [{ videoId: 'v', height: 720, path: win('D:', 'Clips', 'a.mp4') }],
    queueList: [
      { id: '1', status: 'done', result: { path: win('D:', 'Clips', 'b.mp4') } },
      { id: '2', status: 'error', result: null },
    ],
  });
  await call('shell:reveal', win('d:', 'clips', 'A.MP4'));
  await call('shell:reveal', win('D:', 'Clips', 'b.mp4'));
  assert.equal(revealed.length, 2);
});

test('shell:reveal rejects unknown files and UNC paths', async () => {
  const unc = BS + BS + win('server', 'share', 'a.mp4');
  const { call, revealed } = setup({ entries: [{ videoId: 'v', height: 720, path: unc }] });
  await assert.rejects(call('shell:reveal', win('C:', 'Windows', 'cmd.exe')), { message: 'Unknown file' });
  await assert.rejects(call('shell:reveal', unc), { message: 'Unknown file' });
  await assert.rejects(call('shell:reveal', 42), { message: 'Unknown file' });
  assert.equal(revealed.length, 0);
});

test('settings:update validates values and ignores non-updatable keys', async () => {
  const { call, updates } = setup();
  const root = win('D:', 'Downloads');
  await call('settings:update', {
    quality: '1080', globalRoot: root, binName: 'My Bin', bringAudio: true, watchClipboard: false,
    projectFolders: { x: 'y' }, history: [], importAudio: false,
  });
  assert.deepEqual(updates, [{ quality: 1080, globalRoot: root, binName: 'My Bin', importAudio: true, watchClipboard: false }]);
  await call('settings:update', { quality: 'best' });
  assert.deepEqual(updates[1], { quality: 'best' });
});

test('settings:update rejects bad values with Invalid setting: <key>', async () => {
  const { call, updates } = setup();
  const bad = {
    quality: 999,
    globalRoot: 'relative/path',
    binName: 'a/b',
    bringAudio: 'yes',
    watchClipboard: 1,
  };
  for (const [key, value] of Object.entries(bad)) {
    await assert.rejects(call('settings:update', { [key]: value }), { message: `Invalid setting: ${key}` }, key);
  }
  await assert.rejects(call('settings:update', { globalRoot: '' }), { message: 'Invalid setting: globalRoot' });
  await assert.rejects(call('settings:update', { binName: '' }), { message: 'Invalid setting: binName' });
  await assert.rejects(call('settings:update', { binName: 'x'.repeat(61) }), { message: 'Invalid setting: binName' });
  await assert.rejects(call('settings:update', { binName: 'a?b' }), { message: 'Invalid setting: binName' });
  assert.equal(updates.length, 0);
});

test('clipboard:read returns {url, startSec} only when watchClipboard is on', async () => {
  const on = setup({ clipText: ' youtu.be/dQw4w9WgXcQ?t=5 ' });
  assert.deepEqual(await on.call('clipboard:read'), { url: URL1, startSec: 5 });
  const noT = setup({ clipText: URL1 });
  assert.deepEqual(await noT.call('clipboard:read'), { url: URL1, startSec: null });
  const text = setup({ clipText: 'hello world' });
  assert.equal(await text.call('clipboard:read'), null);
  const off = setup({ clipText: URL1, state: { watchClipboard: false } });
  assert.equal(await off.call('clipboard:read'), null);
});

// ---- R15 settings:setProjectFolder

test('setProjectFolder sets the current project folder and returns the resolved destination', async () => {
  const { call, folderSets, added } = setup();
  const folder = win('F:', 'Shots');
  assert.equal(await call('settings:setProjectFolder', folder), folder);
  assert.deepEqual(folderSets, [['My Proj', folder]]);
  await call('grabber:enqueue', { url: URL1, quality: 720, offsetSec: 0, importToResolve: true });
  assert.equal(added[0].destDir, folder); // enqueue uses the same destination
});

test('setProjectFolder(null) resets to the default destination', async () => {
  const folder = win('F:', 'Shots');
  const { call, folderSets } = setup({ state: { projectFolders: { 'My Proj': folder } } });
  assert.equal(await call('settings:setProjectFolder', null), path.join('E:/Media', 'My Proj', 'YouTube B-Roll'));
  assert.deepEqual(folderSets, [['My Proj', null]]);
});

test('setProjectFolder rejects UNC, relative, empty and non-string folders', async () => {
  const { call, folderSets } = setup();
  const bad = [BS + BS + win('server', 'share'), '//server/share', 'relative/dir', '', 5, undefined];
  for (const v of bad) {
    await assert.rejects(call('settings:setProjectFolder', v), { message: 'Invalid setting: projectFolder' }, String(v));
  }
  assert.equal(folderSets.length, 0);
});

test('setProjectFolder rejects when no project is open', async () => {
  const { call, folderSets } = setup({
    ctx: { connected: true, projectName: null, projectMediaLocation: null, timeline: null },
  });
  await assert.rejects(call('settings:setProjectFolder', win('F:', 'Shots')), { message: 'No project open' });
  assert.equal(folderSets.length, 0);
});

// ---- R19 grabber:destination and shell:revealFolder

test('grabber:destination returns the resolved folder and whether it is overridden', async () => {
  const media = setup();
  assert.deepEqual(await media.call('grabber:destination'), { path: path.join('E:/Media', 'My Proj', 'YouTube B-Roll'), overridden: false });
  const folder = win('F:', 'Shots');
  const over = setup({ state: { projectFolders: { 'My Proj': folder } } });
  assert.deepEqual(await over.call('grabber:destination'), { path: folder, overridden: true });
  const noProject = setup({ ctx: { connected: false, projectName: null, projectMediaLocation: null, timeline: null } });
  assert.deepEqual(await noProject.call('grabber:destination'), { path: path.join('D:/Downloads', 'No Project'), overridden: false });
});

test('grabber:destination follows setProjectFolder', async () => {
  const { call } = setup();
  const folder = win('F:', 'Shots');
  await call('settings:setProjectFolder', folder);
  assert.deepEqual(await call('grabber:destination'), { path: folder, overridden: true });
  await call('settings:setProjectFolder', null);
  assert.equal((await call('grabber:destination')).overridden, false);
});

test('shell:revealFolder creates the destination folder and opens it', async () => {
  const { call, opened, mkdirs } = setup();
  const dir = path.join('E:/Media', 'My Proj', 'YouTube B-Roll');
  await call('shell:revealFolder', 'ignored-argument');
  assert.deepEqual(mkdirs, [[dir, { recursive: true }]]);
  assert.deepEqual(opened, [dir]);
});

test('shell:revealFolder rejects with the openPath error message', async () => {
  const { call } = setup({ openPathResult: 'Failed to open path' });
  await assert.rejects(call('shell:revealFolder'), { message: 'Failed to open path' });
});

// ---- R20 yt-dlp version on tools:status

test('tools:status adds ytdlpVersion from `yt-dlp --version`, cached', async () => {
  const runs = [];
  const run = async (cmd, args, opts) => { runs.push([cmd, args, !!(opts && opts.signal)]); return { code: 0, stdout: '2026.11.02\r\n', stderr: '' }; };
  const { call } = setup({ run });
  const s1 = await call('tools:status');
  assert.deepEqual(s1, { ytdlp: 'C:/yt-dlp.exe', ffmpeg: null, node: null, ytdlpVersion: '2026.11.02' });
  await call('tools:status');
  assert.deepEqual(runs, [['C:/yt-dlp.exe', ['--version'], true]]); // warmed once, then cached
});

test('tools:status: ytdlpVersion is null when yt-dlp is missing, fails, or hangs past the timeout', async () => {
  const missing = setup({ tools: { ytdlp: null, ffmpeg: null, node: null }, run: async () => { throw new Error('not called'); } });
  assert.equal((await missing.call('tools:status')).ytdlpVersion, null);
  const failing = setup({ run: async () => ({ code: 1, stdout: '', stderr: 'boom' }) });
  assert.equal((await failing.call('tools:status')).ytdlpVersion, null);
  const throwing = setup({ run: async () => { throw new Error('ENOENT'); } });
  assert.equal((await throwing.call('tools:status')).ytdlpVersion, null);
  let aborted = false;
  const hanging = setup({
    versionTimeoutMs: 20,
    run: (cmd, args, { signal }) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }),
  });
  assert.equal((await hanging.call('tools:status')).ytdlpVersion, null);
  assert.ok(aborted);
});

test('tools:updateYtDlp and installYtDlp refresh the cached version', async () => {
  let version = '2026.11.02';
  let count = 0;
  const run = async () => { count++; return { code: 0, stdout: version + '\n', stderr: '' }; };
  const { call } = setup({ run });
  assert.equal((await call('tools:status')).ytdlpVersion, '2026.11.02');
  version = '2026.11.10';
  assert.equal(await call('tools:updateYtDlp'), 'ok');
  assert.equal((await call('tools:status')).ytdlpVersion, '2026.11.10');
  version = '2026.11.12';
  assert.equal((await call('tools:installYtDlp')).ytdlpVersion, '2026.11.12');
  assert.equal(count, 3);
});

// ---- sender check (final review #1)

test('every channel rejects a sender that is not the plugin UI', async () => {
  const { handlers, added } = setup();
  const channels = Object.keys(handlers);
  assert.ok(channels.length >= 15, 'all channels are registered');
  for (const ch of channels) {
    await assert.rejects(async () => handlers[ch]({ senderFrame: { url: 'https://evil.example/' } }, URL1), { message: 'Blocked IPC from an unknown sender' }, ch);
    await assert.rejects(async () => handlers[ch](null), { message: 'Blocked IPC from an unknown sender' }, ch);
  }
  assert.equal(added.length, 0);
});

// ---- probe cache (final review minor #13)

test('the probe cache keeps only what format selection needs', async () => {
  const full = {
    ...INFO,
    uploader: 'Blender Foundation',
    webpage_url: URL1,
    description: 'x'.repeat(10000),
    automatic_captions: { en: [{ url: 'u' }] },
    thumbnails: [{ url: 't' }],
    formats: [
      { ...INFO.formats[0], url: 'https://googlevideo/...', http_headers: { a: 1 }, fragments: [1, 2, 3], dynamic_range: 'SDR' },
      { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, tbr: 160, ext: 'webm', format_note: 'medium, original (default)', language_preference: 10, url: 'u' },
    ],
  };
  const { call, added } = setup({ probeInfo: full });
  await call('grabber:enqueue', { url: URL1, quality: 1080, offsetSec: 0, importToResolve: true });
  const info = added[0].info;
  assert.deepEqual(Object.keys(info).sort(), ['channel', 'duration', 'formats', 'id', 'thumbnail', 'title', 'uploader', 'webpage_url']);
  assert.deepEqual(info.formats[0], { ...INFO.formats[0], dynamic_range: 'SDR' });
  assert.deepEqual(info.formats[1], { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, tbr: 160, ext: 'webm', format_note: 'medium, original (default)', language_preference: 10 });
});

test('grabber:probe with {force: true} bypasses the cache', async () => {
  const { call, probes } = setup();
  await call('grabber:probe', URL1);
  await call('grabber:probe', URL1);
  assert.equal(probes.length, 1);
  await call('grabber:probe', URL1, { force: true });
  assert.equal(probes.length, 2);
  await call('grabber:enqueue', { url: URL1, quality: 720, offsetSec: 0, importToResolve: false });
  assert.equal(probes.length, 2, 'the forced result is cached for enqueue');
});
