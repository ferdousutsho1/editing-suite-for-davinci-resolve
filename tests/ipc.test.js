'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');
const { pathToFileURL } = require('url');
const { registerClipGrabberIpc } = require('../plugin/apps/clip-grabber/ipc');
const { createMediaRegistry } = require('../plugin/core/media-protocol');

const UI_URL = pathToFileURL(path.resolve('C:/Plugins/Editing Suite/ui/index.html')).href;
const SENDER = { senderFrame: { url: UI_URL } };

const INFO = {
  id: 'dQw4w9WgXcQ',
  title: 'Big Buck Bunny',
  channel: 'Blender',
  thumbnail: 'https://i/t.jpg',
  duration: 596,
  formats: [{ format_id: '137', vcodec: 'avc1.640028', acodec: 'none', width: 1920, height: 1080, tbr: 4000, fps: 30, ext: 'mp4' }],
};
const URL1 = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

function setup({
  probeInfo, ctx, ctxFn, state = {}, entries = [], probeDelay = false, afterProbe = null, queueList = [], clipText = '',
  openPathResult = '', run, tools, versionTimeoutMs, analysis = {}, existing = [], rmImpl, searchImpl,
  placeImpl, libraryStatus, proxyImpl, forgetImpl, bridgeExtra, keywordSync,
} = {}) {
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
    importAudio: false,
    watchClipboard: true,
    ...state,
  };
  // Library fake: newest-first LibraryEntry[]; the lookups mirror the real store.
  const lib = entries.map((e) => ({ ...e }));
  const listCalls = [];
  const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const library = {
    list: (filters = {}) => {
      listCalls.push(filters);
      const out = lib.map((e) => ({ ...e, missing: !!e.missing }));
      return filters.limit == null ? out : out.slice(0, filters.limit);
    },
    get: (id) => { const e = lib.find((x) => x.id === id); return e ? { ...e, missing: !!e.missing } : null; },
    findByPath: (p) => { const e = lib.find((x) => samePath(x.path, p)); return e ? { ...e } : null; },
    findByVideo: (videoId, height) => lib.filter((e) => e.videoId === videoId && e.height === height),
    entries: () => lib.map((e) => ({ ...e })),
    setTags: (id, tags) => {
      if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string')) throw new Error('Invalid tags');
      const e = lib.find((x) => x.id === id);
      if (!e) return null;
      e.tags = tags.map((t) => t.trim()).filter(Boolean);
      return { ...e, missing: false };
    },
    remove: (id) => {
      const i = lib.findIndex((x) => x.id === id);
      if (i === -1) return false;
      lib.splice(i, 1);
      return true;
    },
  };
  const updates = [];
  const folderSets = [];
  const settings = {
    get: () => settingsState,
    update: (p) => { updates.push(p); if (p && p.legacyBin) settingsState.legacyBin = p.legacyBin; return p; },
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
    ...bridgeExtra,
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
  // Analyzer fake: per-entry states, as analysis.js reports them.
  const enqueued = [];
  const analyzer = Object.assign(new EventEmitter(), {
    status: (entry) => analysis[entry.id] || { status: 'none' },
    enqueue: (entry) => { enqueued.push(entry); analysis[entry.id] = { status: 'queued' }; },
    proxy: async (entry) => (proxyImpl ? proxyImpl(entry) : path.join(path.dirname(entry.path), 'proxy.mp4')),
    forgotten: [],
    forget: async (id) => { analyzer.forgotten.push(id); if (forgetImpl) await forgetImpl(id); },
  });
  const mediaRegistry = createMediaRegistry({ exists: () => true });
  const searches = [];
  const search = async (opts, t) => {
    searches.push([opts, t]);
    if (searchImpl) return searchImpl(opts);
    return { results: [{ id: 'abc' }], hasMore: true };
  };
  const placed = [];
  const placer = {
    place: async (req) => {
      placed.push(req);
      if (placeImpl) return placeImpl(req);
      return { ok: true, mode: req.mode, trackIndex: 2, warnings: [], entryId: req.entryId };
    },
  };
  const files = new Set(existing);
  const rms = [];
  const sent = [];
  const revealed = [];
  const opened = [];
  const mkdirs = [];
  const win = { isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } };
  registerClipGrabberIpc(ipcMain, {
    bridge, settings, library, queue, ytdlp, analyzer, mediaRegistry, search, placer, keywordSync,
    libraryStatus: libraryStatus || { ok: true, error: null },
    installYtDlp: async () => 'x', updateYtDlp: async () => 'ok',
    getTools: () => tools || { ytdlp: 'C:/yt-dlp.exe', ffmpeg: null, node: null },
    run: run || (async () => ({ code: 0, stdout: '2026.11.02\n', stderr: '' })),
    versionTimeoutMs,
    refreshTools: async () => {},
    localBinDir: 'C:/bin',
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['D:/pick'] }) },
    shell: { showItemInFolder: (p) => revealed.push(p), openPath: async (p) => { opened.push(p); return openPathResult; } },
    fs: {
      mkdirSync: (p, o) => mkdirs.push([p, o]),
      existsSync: (p) => files.has(p),
      promises: {
        rm: async (p, o) => {
          rms.push([p, o]);
          if (rmImpl) return rmImpl(p, o);
          files.delete(p);
        },
      },
    },
    clipboard: { readText: () => clipText },
    getWindow: () => win,
    allowedSenderUrl: UI_URL,
  });
  const call = async (ch, ...args) => handlers[ch](SENDER, ...args);
  return {
    call, added, probes, queue, updates, sent, win, handlers, revealed, folderSets, opened, mkdirs,
    analyzer, enqueued, mediaRegistry, searches, placed, rms, files, lib, listCalls,
  };
}

test('grabber:probe returns meta, qualities and normalized, not the full info', async () => {
  const { call } = setup();
  const r = await call('grabber:probe', 'youtu.be/dQw4w9WgXcQ?t=30');
  assert.deepEqual(r.meta, { id: 'dQw4w9WgXcQ', title: 'Big Buck Bunny', channel: 'Blender', thumbnail: 'https://i/t.jpg', duration: 596 });
  assert.equal(r.normalized.url, URL1);
  assert.equal(r.normalized.startSec, 30);
  assert.equal('options' in r, false); // the v1 quality pills are gone
  assert.deepEqual(r.qualities.map((q) => q.height), [1080]);
  assert.equal(r.qualities[0].fps, 30);
  assert.equal('formats' in r, false);
});

test('grabber:probe rejects an invalid URL', async () => {
  const { call } = setup();
  await assert.rejects(call('grabber:probe', 'not a link'), { message: "That doesn't look like a video link." });
});

test('grabber:download uses the probe cache and does not probe twice', async () => {
  const { call, probes, added } = setup();
  await call('grabber:probe', URL1);
  await call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(probes.length, 1);
  assert.equal(added.length, 1);
});

test('grabber:download queues a download-only job with the destination and project read at the click', async () => {
  const { call, added } = setup();
  const id = await call('grabber:download', { url: URL1, height: 720 });
  assert.equal(id, 'job-1');
  const job = added[0];
  assert.deepEqual(Object.keys(job).sort(), [
    'channel', 'destDir', 'duration', 'info', 'location', 'projectName', 'quality', 'thumbnail', 'title', 'url', 'videoId',
  ]);
  assert.equal(job.location, 'project');
  assert.equal(job.destDir, path.join('E:/Media', 'My Proj', 'Clip Grabber'));
  assert.equal(job.projectName, 'My Proj');
  assert.equal(job.url, URL1);
  assert.equal(job.videoId, 'dQw4w9WgXcQ');
  assert.equal(job.title, 'Big Buck Bunny');
  assert.equal(job.channel, 'Blender');
  assert.equal(job.duration, 596);
  assert.equal(job.quality, 720);
  assert.deepEqual(job.info, INFO); // INFO only has fields the cache keeps
});

test('grabber:download: per-project override wins; no project falls back to the global root', async () => {
  const over = setup({ state: { projectFolders: { 'My Proj': 'F:/Override' } } });
  await over.call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(over.added[0].destDir, path.join('F:/Override', 'Clip Grabber'));
  const none = setup({ ctx: { connected: true, projectName: null, projectMediaLocation: null, timeline: null } });
  await none.call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(none.added[0].destDir, path.join('D:/Downloads', 'No Project', 'Clip Grabber'));
  assert.equal(none.added[0].projectName, null);
});

test('grabber:download rejects an invalid URL or height', async () => {
  const { call, added } = setup();
  await assert.rejects(call('grabber:download', { url: '???', height: 720 }), /video link/);
  for (const height of [undefined, 'best', '720', 719, 0, -720, 1.5, NaN, 4320]) {
    await assert.rejects(call('grabber:download', { url: URL1, height }), { message: 'Invalid download request' }, String(height));
  }
  await assert.rejects(call('grabber:download', null), { message: 'Invalid download request' });
  assert.equal(added.length, 0);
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

test('settings:update only passes whitelisted keys', async () => {
  const { call, updates } = setup();
  await call('settings:update', { quality: 720, history: [], evil: 1 });
  assert.deepEqual(updates, [{ quality: 720 }]);
});

test('settings:get and settings:update return the settings as stored: no history, no bringAudio', async () => {
  const entries = [{ videoId: 'v1', url: 'u1', title: 'T1', height: 1080, path: 'D:/a.mp4', addedAt: 'a' }];
  const { call, listCalls } = setup({ entries, state: { importAudio: true, history: [{ path: 'D:/old.mp4' }] } });
  const got = await call('settings:get');
  assert.equal(got.importAudio, true);
  assert.equal('history' in got, false);
  assert.equal('bringAudio' in got, false);
  const upd = await call('settings:update', { quality: 720 });
  assert.equal('history' in upd, false);
  assert.equal('bringAudio' in upd, false);
  assert.equal(listCalls.length, 0, 'settings no longer read the library');
});

test('library:list clamps limit to 0..1000 and drops a non-numeric one', async () => {
  const { call, listCalls } = setup({ entries: [] });
  await call('library:list', { limit: 4 });
  await call('library:list', { limit: 1e9 });
  await call('library:list', { limit: -3 });
  await call('library:list', { limit: 2.7 });
  await call('library:list', { limit: '5' });
  await call('library:list', { limit: Infinity });
  assert.deepEqual(listCalls, [{ limit: 4 }, { limit: 1000 }, { limit: 0 }, { limit: 2 }, {}, {}]);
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

test('grabber:download reads the destination and project before a slow probe, not after', async () => {
  let current = 'A';
  const { call, added } = setup({
    probeDelay: true,
    afterProbe: () => { current = 'B'; }, // the user switches projects while yt-dlp runs
    ctxFn: async () => ({ connected: true, projectName: current, projectMediaLocation: null, timeline: null }),
  });
  await call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(added[0].projectName, 'A');
  assert.equal(added[0].destDir, path.join('D:/Downloads', 'A', 'Clip Grabber'));
});

const BS = String.fromCharCode(92); // avoids escape confusion in Windows path literals
const win = (...parts) => parts.join(BS);

test('shell:reveal allows library paths, case-insensitively, and nothing else', async () => {
  const { call, revealed } = setup({
    entries: [{ id: 'e1', videoId: 'v', height: 720, path: win('D:', 'Clips', 'a.mp4') }],
    queueList: [{ id: '1', status: 'done', result: { path: win('D:', 'Clips', 'b.mp4') } }],
  });
  await call('shell:reveal', win('d:', 'clips', 'A.MP4'));
  assert.equal(revealed.length, 1);
  // A finished job's file counts only through its library entry.
  await assert.rejects(call('shell:reveal', win('D:', 'Clips', 'b.mp4')), { message: 'Unknown file' });
});

test('shell:reveal also takes {entryId} for a library entry', async () => {
  const file = win('D:', 'Clips', 'a.mp4');
  const { call, revealed } = setup({ entries: [{ id: 'e1', videoId: 'v', height: 720, path: file }] });
  await call('shell:reveal', { entryId: 'e1' });
  assert.deepEqual(revealed, [path.resolve(file)]);
  await assert.rejects(call('shell:reveal', { entryId: 'nope' }), { message: 'Unknown file' });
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
    quality: '1080', globalRoot: root, binName: 'My Bin', defaultTags: ['x'], bringAudio: true, watchClipboard: false,
    projectFolders: { x: 'y' }, history: [], importAudio: true,
  });
  assert.deepEqual(updates, [{ quality: 1080, globalRoot: root, importAudio: true, watchClipboard: false }]);
  await call('settings:update', { quality: 'best' });
  assert.deepEqual(updates[1], { quality: 'best' });
});

test('settings:update rejects bad values with Invalid setting: <key>', async () => {
  const { call, updates } = setup();
  const bad = {
    quality: 999,
    globalRoot: 'relative/path',
    watchClipboard: 1,
  };
  for (const [key, value] of Object.entries(bad)) {
    await assert.rejects(call('settings:update', { [key]: value }), { message: `Invalid setting: ${key}` }, key);
  }
  await assert.rejects(call('settings:update', { globalRoot: '' }), { message: 'Invalid setting: globalRoot' });
  // retired: ignored, not rejected
  await call('settings:update', { binName: 'a?b', defaultTags: 'nope' });
  assert.deepEqual(updates, [{}]);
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
  assert.equal(await call('settings:setProjectFolder', folder), path.join(folder, 'Clip Grabber'));
  assert.deepEqual(folderSets, [['My Proj', folder]]);
  await call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(added[0].destDir, path.join(folder, 'Clip Grabber')); // download uses the same destination
});

test('setProjectFolder(null) resets to the default destination', async () => {
  const folder = win('F:', 'Shots');
  const { call, folderSets } = setup({ state: { projectFolders: { 'My Proj': folder } } });
  assert.equal(await call('settings:setProjectFolder', null), path.join('E:/Media', 'My Proj', 'Clip Grabber'));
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
  assert.deepEqual(await media.call('grabber:destination'), { path: path.join('E:/Media', 'My Proj', 'Clip Grabber'), overridden: false });
  const folder = win('F:', 'Shots');
  const over = setup({ state: { projectFolders: { 'My Proj': folder } } });
  assert.deepEqual(await over.call('grabber:destination'), { path: path.join(folder, 'Clip Grabber'), overridden: true });
  const noProject = setup({ ctx: { connected: false, projectName: null, projectMediaLocation: null, timeline: null } });
  assert.deepEqual(await noProject.call('grabber:destination'), { path: path.join('D:/Downloads', 'No Project', 'Clip Grabber'), overridden: false });
});

test('grabber:destination follows setProjectFolder', async () => {
  const { call } = setup();
  const folder = win('F:', 'Shots');
  await call('settings:setProjectFolder', folder);
  assert.deepEqual(await call('grabber:destination'), { path: path.join(folder, 'Clip Grabber'), overridden: true });
  await call('settings:setProjectFolder', null);
  assert.equal((await call('grabber:destination')).overridden, false);
});

test('shell:revealFolder creates the destination folder and opens it', async () => {
  const { call, opened, mkdirs } = setup();
  const dir = path.join('E:/Media', 'My Proj', 'Clip Grabber');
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
  assert.ok(channels.length >= 25, 'all channels are registered');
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
      { ...INFO.formats[0], url: 'https://googlevideo/...', http_headers: { a: 1 }, fragments: [1, 2, 3], dynamic_range: 'SDR', filesize: 1000, filesize_approx: 1100 },
      { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, tbr: 160, ext: 'webm', format_note: 'medium, original (default)', language_preference: 10, url: 'u', filesize_approx: 50 },
    ],
  };
  const { call, added } = setup({ probeInfo: full });
  await call('grabber:download', { url: URL1, height: 1080 });
  const info = added[0].info;
  assert.deepEqual(Object.keys(info).sort(), ['channel', 'duration', 'formats', 'id', 'thumbnail', 'title', 'uploader', 'webpage_url']);
  // fps and the sizes feed the quality list (availableQualities).
  assert.deepEqual(info.formats[0], { ...INFO.formats[0], dynamic_range: 'SDR', filesize: 1000, filesize_approx: 1100 });
  assert.deepEqual(info.formats[1], { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, tbr: 160, ext: 'webm', format_note: 'medium, original (default)', language_preference: 10, filesize_approx: 50 });
});

test('grabber:probe with {force: true} bypasses the cache', async () => {
  const { call, probes } = setup();
  await call('grabber:probe', URL1);
  await call('grabber:probe', URL1);
  assert.equal(probes.length, 1);
  await call('grabber:probe', URL1, { force: true });
  assert.equal(probes.length, 2);
  await call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(probes.length, 2, 'the forced result is cached for download');
});

// ---- v2 channels (Task 7)

test('the v1 enqueue and placeAgain channels are gone; the v2 channels are registered', () => {
  const { handlers } = setup();
  assert.equal('grabber:enqueue' in handlers, false);
  assert.equal('grabber:placeAgain' in handlers, false);
  for (const ch of [
    'grabber:probe', 'grabber:search', 'grabber:download', 'grabber:cancel', 'grabber:list', 'grabber:place',
    'grabber:destination', 'library:list', 'library:get', 'library:setTags', 'library:delete', 'library:status',
    'analysis:get', 'analysis:proxy', 'resolve:context', 'bins:legacyState', 'bins:moveLegacy', 'bins:declineLegacy',
  ]) {
    assert.equal(typeof handlers[ch], 'function', ch);
  }
});

// grabber:place

test('grabber:place passes a valid request to the placer and returns its outcome', async () => {
  const { call, placed } = setup();
  const r = await call('grabber:place', { entryId: 'e1', mode: 'playhead', startSec: 1.5, endSec: 4, withAudio: true });
  assert.deepEqual(placed, [{ entryId: 'e1', mode: 'playhead', startSec: 1.5, endSec: 4, withAudio: true }]);
  assert.deepEqual(r, { ok: true, mode: 'playhead', trackIndex: 2, warnings: [], entryId: 'e1' });
  await call('grabber:place', { entryId: 'e1', mode: 'slot', startSec: 0 });
  assert.deepEqual(placed[1], { entryId: 'e1', mode: 'slot', startSec: 0, endSec: undefined, withAudio: false });
});

test('grabber:place rejects a bad mode, a non-finite or negative startSec, a bad endSec or entry id', async () => {
  const { call, placed } = setup();
  const ok = { entryId: 'e1', mode: 'slot', startSec: 0 };
  const bad = [
    null, 'slot', { ...ok, mode: 'timeline' }, { ...ok, mode: undefined },
    { ...ok, startSec: NaN }, { ...ok, startSec: Infinity }, { ...ok, startSec: '1' }, { ...ok, startSec: -1 },
    { ...ok, endSec: NaN }, { ...ok, endSec: 0 }, { ...ok, startSec: 5, endSec: 5 },
    { ...ok, entryId: '' }, { ...ok, entryId: 5 }, { ...ok, withAudio: 'yes' },
  ];
  for (const req of bad) {
    await assert.rejects(call('grabber:place', req), { message: 'Invalid place request' }, JSON.stringify(req));
  }
  assert.equal(placed.length, 0);
});

// grabber:search

test('grabber:search coerces page to a number and passes the tools', async () => {
  const { call, searches } = setup();
  const r = await call('grabber:search', { query: 'city night', cc: true, page: '2' });
  assert.deepEqual(r, { results: [{ id: 'abc' }], hasMore: true });
  assert.deepEqual(searches[0][0], { query: 'city night', cc: true, page: 2 });
  assert.equal(searches[0][1].ytdlp, 'C:/yt-dlp.exe');
  await call('grabber:search', { query: 'x' });
  assert.deepEqual(searches[1][0], { query: 'x', cc: false, page: 1 });
});

test('grabber:search turns the search error codes into sentences', async () => {
  const cases = {
    EMPTY_QUERY: 'Type something to search.',
    QUERY_TOO_LONG: 'That search is too long.',
    BAD_PAGE: 'Invalid page.',
    SEARCH_TIMEOUT: 'Search took too long. Try again.',
  };
  for (const [code, sentence] of Object.entries(cases)) {
    // search.js throws the first three as the message and SEARCH_TIMEOUT as .code.
    const err = code === 'SEARCH_TIMEOUT' ? Object.assign(new Error('slow'), { code }) : new Error(code);
    const { call } = setup({ searchImpl: async () => { throw err; } });
    await assert.rejects(call('grabber:search', { query: 'q', page: 1 }), { message: sentence }, code);
  }
  const other = setup({ searchImpl: async () => { throw new Error('yt-dlp said no'); } });
  await assert.rejects(other.call('grabber:search', { query: 'q' }), { message: 'yt-dlp said no' });
});

test('grabber:search without yt-dlp says so', async () => {
  const { call, searches } = setup({ tools: { ytdlp: null, ffmpeg: null, node: null } });
  await assert.rejects(call('grabber:search', { query: 'q' }), /yt-dlp was not found/);
  assert.equal(searches.length, 0);
});

// library

const LIB_FILE = path.resolve('D:/proj/media/Clip [abc] 1080p.mp4');
const LIB_ENTRY = {
  id: 'e1', videoId: 'abc', url: 'https://youtu.be/abc', title: 'Clip', channel: 'Chan', thumbnail: 'th',
  duration: 10, height: 1080, fps: 30, codec: 'avc1', path: LIB_FILE, project: 'P', tags: ['city'],
  addedAt: '2026-11-01T00:00:00Z', lastUsedAt: null,
};
const CACHE_DIR = path.join(path.dirname(LIB_FILE), '.editingsuite-cache', 'abc-1080');
const FILMSTRIP = path.join(CACHE_DIR, 'filmstrip.jpg');
const HEX32 = /^[a-f0-9]{32}$/;

test('library:list returns media ids, never paths, and passes only valid filters', async () => {
  const { call, mediaRegistry, listCalls } = setup({ entries: [LIB_ENTRY], existing: [FILMSTRIP] });
  const [e] = await call('library:list', { query: 'cl', project: 'P', height: 1080, tag: 'city', evil: 1 });
  assert.deepEqual(listCalls[0], { query: 'cl', project: 'P', height: 1080, tag: 'city' });
  assert.equal('path' in e, false);
  assert.match(e.mediaId, HEX32);
  assert.equal(mediaRegistry.resolve(e.mediaId), LIB_FILE);
  assert.match(e.cache.filmstrip, HEX32);
  assert.equal(mediaRegistry.resolve(e.cache.filmstrip), FILMSTRIP);
  assert.equal(e.missing, false);
  assert.equal(e.title, 'Clip');
  await call('library:list', { query: 5, height: '1080', project: {}, tag: null });
  assert.deepEqual(listCalls[1], {});
  await call('library:list');
  assert.deepEqual(listCalls[2], {});
});

test('library:list passes kind and badge only when valid', async () => {
  const { call, listCalls } = setup({ entries: [LIB_ENTRY], existing: [FILMSTRIP] });
  await call('library:list', { kind: 'sfx', badge: 'nc' });
  assert.deepEqual(listCalls[0], { kind: 'sfx', badge: 'nc' });
  await call('library:list', { kind: 'bogus', badge: 'maybe' });
  assert.deepEqual(listCalls[1], {});
  await call('library:list', { kind: 5, badge: null });
  assert.deepEqual(listCalls[2], {});
});

test('library:list gives a null filmstrip id until the filmstrip exists', async () => {
  const { call } = setup({ entries: [LIB_ENTRY] });
  const [e] = await call('library:list', {});
  assert.equal(e.cache.filmstrip, null);
});

test('library:get returns the media view, or null for an unknown id', async () => {
  const { call } = setup({ entries: [LIB_ENTRY] });
  const e = await call('library:get', 'e1');
  assert.equal(e.id, 'e1');
  assert.equal('path' in e, false);
  assert.match(e.mediaId, HEX32);
  assert.equal(await call('library:get', 'nope'), null);
  await assert.rejects(call('library:get', 42), { message: 'Invalid library id' });
});

test('library:setTags validates and returns the media view', async () => {
  const { call, lib } = setup({ entries: [LIB_ENTRY] });
  const e = await call('library:setTags', 'e1', [' night ', 'rain']);
  assert.deepEqual(e.tags, ['night', 'rain']);
  assert.equal('path' in e, false);
  assert.deepEqual(lib[0].tags, ['night', 'rain']);
  await assert.rejects(call('library:setTags', 'e1', 'night'), { message: 'Invalid tags' });
  await assert.rejects(call('library:setTags', 'e1', [1]), { message: 'Invalid tags' });
  await assert.rejects(call('library:setTags', 7, ['x']), { message: 'Invalid library id' });
  assert.equal(await call('library:setTags', 'nope', ['x']), null);
});

test('library:delete removes the file, the cache and the entry, and shell:reveal no longer allows the path', async () => {
  const { call, rms, lib, revealed } = setup({ entries: [LIB_ENTRY], existing: [LIB_FILE, FILMSTRIP] });
  await call('shell:reveal', LIB_FILE);
  assert.equal(revealed.length, 1);
  assert.equal(await call('library:delete', 'e1'), true);
  assert.deepEqual(rms, [
    [LIB_FILE, { force: true }],
    [CACHE_DIR, { recursive: true, force: true }],
  ]);
  assert.equal(lib.length, 0);
  await assert.rejects(call('shell:reveal', LIB_FILE), { message: 'Unknown file' });
  assert.equal(revealed.length, 1);
});

test('library:delete keeps the entry when the file cannot be deleted (in use)', async () => {
  const busy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
  const { call, lib, rms } = setup({ entries: [LIB_ENTRY], rmImpl: async () => { throw busy; } });
  await assert.rejects(call('library:delete', 'e1'), /could not be deleted/i);
  assert.equal(lib.length, 1);
  assert.equal(rms.length, 1, 'the cache is left alone too');
});

test('library:delete of an unknown id is false; a bad id is rejected', async () => {
  const { call, rms } = setup({ entries: [LIB_ENTRY] });
  assert.equal(await call('library:delete', 'nope'), false);
  await assert.rejects(call('library:delete', null), { message: 'Invalid library id' });
  assert.equal(rms.length, 0);
});

test('library:delete never removes anything outside the entry cache folder', async () => {
  // The entryKey is made safe as a folder name: '../../evil' can only name a folder
  // directly inside the clip's .editingsuite-cache.
  const odd = { ...LIB_ENTRY, videoId: '../../evil' };
  const { call, rms } = setup({ entries: [odd] });
  assert.equal(await call('library:delete', 'e1'), true);
  assert.equal(rms.length, 2);
  assert.deepEqual(rms[0], [LIB_FILE, { force: true }]);
  const cacheRoot = path.join(path.dirname(LIB_FILE), '.editingsuite-cache');
  assert.equal(path.dirname(rms[1][0]), cacheRoot);
  assert.ok(!['.', '..'].includes(path.basename(rms[1][0])));
});

test('library:status reports an unavailable library', async () => {
  assert.deepEqual(await setup().call('library:status'), { ok: true, error: null });
  const bad = setup({ libraryStatus: { ok: false, error: 'Library could not be read: EACCES' } });
  assert.deepEqual(await bad.call('library:status'), { ok: false, error: 'Library could not be read: EACCES' });
});

// analysis

test('analysis:get returns media ids, frames and scenes for a ready entry', async () => {
  const { call, mediaRegistry } = setup({
    entries: [LIB_ENTRY],
    analysis: { e1: { status: 'ready', filmstrip: FILMSTRIP, frames: 20, scenes: [1.5, 4] } },
  });
  const r = await call('analysis:get', 'e1');
  assert.deepEqual(Object.keys(r).sort(), ['filmstripId', 'frames', 'scenes', 'status', 'video', 'waveformId']);
  assert.equal(r.status, 'ready');
  assert.match(r.filmstripId, HEX32);
  assert.equal(mediaRegistry.resolve(r.filmstripId), FILMSTRIP);
  assert.equal(r.frames, 20);
  assert.deepEqual(r.scenes, [1.5, 4]);
});

test('analysis:get on a never-analysed entry queues it and answers queued', async () => {
  const { call, enqueued } = setup({ entries: [LIB_ENTRY] });
  const r = await call('analysis:get', 'e1');
  assert.deepEqual(r, { status: 'queued', filmstripId: null, waveformId: null, frames: null, scenes: null, video: null });
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].id, 'e1');
  assert.equal(enqueued[0].path, LIB_FILE, 'the analyzer gets the real entry');
});

test('analysis:get passes a failure on with its error, and rejects unknown entries', async () => {
  const { call } = setup({ entries: [LIB_ENTRY], analysis: { e1: { status: 'failed', error: 'ANALYSIS_FAILED: filmstrip' } } });
  assert.deepEqual(await call('analysis:get', 'e1'),
    { status: 'failed', filmstripId: null, waveformId: null, frames: null, scenes: null, video: null, error: 'ANALYSIS_FAILED: filmstrip' });
  await assert.rejects(call('analysis:get', 'nope'), { message: 'Unknown library entry' });
});

test('analysis:proxy returns the media id of the proxy file', async () => {
  const { call, mediaRegistry } = setup({ entries: [LIB_ENTRY] });
  const id = await call('analysis:proxy', 'e1');
  assert.match(id, HEX32);
  assert.equal(mediaRegistry.resolve(id), path.join(path.dirname(LIB_FILE), 'proxy.mp4'));
  await assert.rejects(call('analysis:proxy', 'nope'), { message: 'Unknown library entry' });
});

test('the analyzer ready event is forwarded as analysis:ready with media ids, unless the window is gone', () => {
  const { analyzer, sent, win, mediaRegistry } = setup();
  analyzer.emit('ready', 'e1', { status: 'ready', filmstrip: FILMSTRIP, frames: 20, scenes: [2] });
  assert.equal(sent.length, 1);
  const [ch, payload] = sent[0];
  assert.equal(ch, 'analysis:ready');
  assert.equal(payload.entryId, 'e1');
  assert.equal(mediaRegistry.resolve(payload.filmstripId), FILMSTRIP);
  assert.equal(JSON.stringify(payload).includes('filmstrip.jpg'), false, 'no paths cross IPC');
  analyzer.emit('ready', 'e2', { status: 'failed', error: 'boom' });
  assert.deepEqual(sent[1], ['analysis:ready', { entryId: 'e2', status: 'failed', filmstripId: null, waveformId: null, frames: null, scenes: null, video: null, error: 'boom' }]);
  win.isDestroyed = () => true;
  analyzer.emit('ready', 'e3', { status: 'failed', error: 'x' });
  assert.equal(sent.length, 2);
});

// settings v2 keys

test('settings:update accepts the v2 keys', async () => {
  const { call, updates } = setup();
  await call('settings:update', {
    importAudio: true,
    scaling: 'fit',
    clipColor: { enabled: false, color: 'Teal' },
    creditMarker: { enabled: true, color: 'Cyan' },
    sceneDetection: { enabled: true, sensitivity: 'high' },
    categoryTags: {
      broll: [' broll ', 'BROLL', 'city'], music: ['BGM'], sfx: ['SFX'], video: ['Stock Video'],
      image: ['Stock Image'], gif: ['GIF'], sticker: ['Sticker'],
    },
  });
  assert.deepEqual(updates[0], {
    importAudio: true,
    scaling: 'fit',
    clipColor: { enabled: false, color: 'Teal' },
    creditMarker: { enabled: true, color: 'Cyan' },
    sceneDetection: { enabled: true, sensitivity: 'high' },
    categoryTags: {
      broll: ['broll', 'city'], music: ['BGM'], sfx: ['SFX'], video: ['Stock Video'],
      image: ['Stock Image'], gif: ['GIF'], sticker: ['Sticker'],
    },
  });
});

test('settings:update rejects bad v2 values', async () => {
  const { call, updates } = setup();
  const bad = {
    importAudio: 'yes',
    scaling: 'stretch',
    clipColor: [{ enabled: true, color: 'Red' }, { enabled: 'yes', color: 'Orange' }, { enabled: true }, 'Orange', null],
    creditMarker: [{ enabled: true, color: 'Orange' }, { enabled: 1, color: 'Blue' }, {}],
    sceneDetection: [{ enabled: true, sensitivity: 'max' }, { enabled: 'no', sensitivity: 'low' }, { sensitivity: 'low' }],
    tags: ['x', [1], ['x'.repeat(41)], Array.from({ length: 201 }, (_, i) => 't' + i)],
    saveTo: 'cloud',
  };
  for (const [key, values] of Object.entries(bad)) {
    for (const value of Array.isArray(values) ? values : [values]) {
      await assert.rejects(call('settings:update', { [key]: value }), { message: `Invalid setting: ${key}` }, `${key}=${JSON.stringify(value)}`);
    }
  }
  assert.equal(updates.length, 0);
});

test('every invoke channel preload.js exposes is registered, and it exposes no removed channel', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'preload.js'), 'utf8');
  // Open Shelf's channels (openshelf:, secrets:, freesound:) are checked in os-ipc.test.js,
  // the updates: channels in updates-ipc.test.js, projectMusic: in project-music.test.js.
  const invoked = [...src.matchAll(/invoke\('([^']+)'\)/g)].map((m) => m[1]).filter((ch) => !/^(openshelf|secrets|freesound|updates|projectMusic):/.test(ch));
  const { handlers } = setup();
  assert.ok(invoked.length >= 25);
  for (const ch of invoked) assert.equal(typeof handlers[ch], 'function', ch);
  assert.equal(/grabber:enqueue|grabber:placeAgain/.test(src), false);
  assert.match(src, /subscribe\('analysis:ready'\)/);
});

// The UI pages' CSP (the v2 policy plus Open Shelf's preview hosts) is checked in csp.test.js.

test('index.html and preview.html load the same app scripts, in the same order', () => {
  const fs = require('fs');
  const scripts = (page) => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'ui', page), 'utf8');
    return [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]).filter((s) => !s.startsWith('dev/'));
  };
  assert.deepEqual(scripts('preview.html'), scripts('index.html'));
  const order = scripts('index.html');
  const before = (a, b) => assert.ok(order.indexOf(a) !== -1 && order.indexOf(a) < order.indexOf(b), `${a} before ${b}`);
  before('../core/timeline-math.js', 'apps/clip-grabber/player-logic.js');
  before('apps/clip-grabber/format.js', 'apps/clip-grabber/player-logic.js');
  before('apps/clip-grabber/player-logic.js', 'apps/clip-grabber/player-scrubber.js');
  before('apps/clip-grabber/player-scrubber.js', 'apps/clip-grabber/player-view.js');
  before('apps/clip-grabber/player-view.js', 'apps/clip-grabber/view.js');
  // Clip Grabber is the rail's first app, the Library its second.
  before('apps/clip-grabber/view.js', 'apps/library/library-view.js');
  before('apps/clip-grabber/tag-editor.js', 'settings/tags-panel.js');
  before('apps/clip-grabber/legacy-bin.js', 'apps/clip-grabber/view.js');
  before('apps/open-shelf/shelf-logic.js', 'settings/sources-panel.js');
  before('settings/settings-logic.js', 'settings/general-panel.js');
  for (const panel of ['settings/general-panel.js', 'settings/tags-panel.js', 'settings/sources-panel.js']) before(panel, 'settings/settings-sheet.js');
  before('apps/clip-grabber/format.js', 'apps/clip-grabber/link-view.js');
  before('apps/clip-grabber/link-view.js', 'apps/clip-grabber/view.js');
  before('apps/clip-grabber/search-view.js', 'apps/clip-grabber/view.js');
  // The update bar starts after the shell has built its bar slot.
  before('shell.js', 'updates/update-bar.js');
});

test('analysis:get on an entry whose file is missing reports FILE_MISSING and queues nothing', async () => {
  const { call, enqueued } = setup({ entries: [{ ...LIB_ENTRY, missing: true }] });
  assert.deepEqual(await call('analysis:get', 'e1'),
    { status: 'failed', filmstripId: null, waveformId: null, frames: null, scenes: null, video: null, error: 'FILE_MISSING' });
  assert.equal(enqueued.length, 0);
});

test('library:delete unregisters the media ids of the file, its filmstrip and its proxy', async () => {
  const { call, mediaRegistry } = setup({ entries: [LIB_ENTRY], existing: [LIB_FILE, FILMSTRIP] });
  const [view] = await call('library:list', {});
  const proxyId = mediaRegistry.register(path.join(CACHE_DIR, 'proxy.mp4'));
  assert.equal(mediaRegistry.resolve(view.mediaId), LIB_FILE);
  assert.equal(await call('library:delete', 'e1'), true);
  assert.equal(mediaRegistry.resolve(view.mediaId), null);
  assert.equal(mediaRegistry.resolve(view.cache.filmstrip), null);
  assert.equal(mediaRegistry.resolve(proxyId), null);
});

// R18: a downloaded sound's waveform.png (its analysis) reaches the renderer as an es-media id.
const SOUND_FILE = path.resolve('D:/proj/Open Shelf/SFX/Boom [freesound-42].mp3');
const SOUND_ENTRY = {
  id: 's1', app: 'open-shelf', kind: 'sfx', source: 'freesound', sourceId: '42', rendition: 'preview-hq',
  title: 'Boom', path: SOUND_FILE, project: 'P', tags: ['SFX'], addedAt: '2026-11-01T00:00:00Z', lastUsedAt: null,
};
const SOUND_WAVE = path.join(require('../plugin/apps/clip-grabber/analysis').cacheDirFor(SOUND_ENTRY), 'waveform.png');

test('library:list and analysis:get give an audio entry its waveform as a media id, never a path', async () => {
  const { call, mediaRegistry, analyzer, sent } = setup({
    entries: [SOUND_ENTRY], existing: [SOUND_WAVE],
    analysis: { s1: { status: 'ready', filmstrip: null, waveform: SOUND_WAVE, frames: 0, scenes: [], video: null } },
  });
  const [e] = await call('library:list', {});
  assert.match(e.cache.waveform, HEX32);
  assert.equal(mediaRegistry.resolve(e.cache.waveform), SOUND_WAVE);
  assert.equal(e.cache.filmstrip, null);
  const r = await call('analysis:get', 's1');
  assert.equal(r.status, 'ready');
  assert.equal(r.filmstripId, null);
  assert.equal(mediaRegistry.resolve(r.waveformId), SOUND_WAVE);
  analyzer.emit('ready', 's1', { status: 'ready', filmstrip: null, waveform: SOUND_WAVE, frames: 0, scenes: [] });
  assert.equal(mediaRegistry.resolve(sent[0][1].waveformId), SOUND_WAVE);
  assert.equal(JSON.stringify([e, r, sent]).includes('waveform.png'), false, 'no paths cross IPC');
});

test('a video entry has no waveform id; library:delete unregisters the waveform', async () => {
  const { call, mediaRegistry } = setup({ entries: [LIB_ENTRY, SOUND_ENTRY], existing: [SOUND_FILE, SOUND_WAVE] });
  const views = await call('library:list', {});
  assert.equal(views.find((v) => v.id === 'e1').cache.waveform, null);
  const sound = views.find((v) => v.id === 's1');
  assert.equal(await call('library:delete', 's1'), true);
  assert.equal(mediaRegistry.resolve(sound.cache.waveform), null);
});

test('a library:delete that fails keeps the media ids', async () => {
  const busy = Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
  const { call, mediaRegistry } = setup({ entries: [LIB_ENTRY], rmImpl: async () => { throw busy; } });
  const [view] = await call('library:list', {});
  await assert.rejects(call('library:delete', 'e1'));
  assert.equal(mediaRegistry.resolve(view.mediaId), LIB_FILE);
});

// ---- final fix wave

test('grabber:place passes a valid expect through, cleaned', async () => {
  const { call, placed } = setup();
  await call('grabber:place', {
    entryId: 'e1', mode: 'slot', startSec: 0,
    expect: { timelineId: 'tl-1', mode: 'slot', marks: { in: 100, out: 219, extra: 1 }, junk: true },
  });
  assert.deepEqual(placed[0].expect, { timelineId: 'tl-1', mode: 'slot', marks: { in: 100, out: 219 } });
  await call('grabber:place', { entryId: 'e1', mode: 'pool', startSec: 0, expect: { timelineId: null, mode: 'free', marks: null } });
  assert.deepEqual(placed[1].expect, { timelineId: null, mode: 'free', marks: null });
  await call('grabber:place', { entryId: 'e1', mode: 'slot', startSec: 0 });
  assert.equal(placed[2].expect, undefined, 'expect stays optional');
});

test('grabber:place rejects a malformed expect', async () => {
  const { call, placed } = setup();
  const ok = { entryId: 'e1', mode: 'slot', startSec: 0 };
  const marks = { in: 100, out: 219 };
  const bad = [
    'slot', [], { timelineId: 5, mode: 'slot', marks }, { timelineId: 'x'.repeat(300), mode: 'slot', marks },
    { timelineId: 'tl-1', mode: 'loop', marks }, { timelineId: 'tl-1', mode: 'slot', marks: { in: 1.5, out: 3 } },
    { timelineId: 'tl-1', mode: 'slot', marks: { in: 10, out: 5 } }, { timelineId: 'tl-1', mode: 'slot', marks: 'x' },
    { timelineId: 'tl-1', mode: 'slot' }, { timelineId: 'tl-1', mode: 'free', marks },
  ];
  for (const expect of bad) {
    await assert.rejects(call('grabber:place', { ...ok, expect }), { message: 'Invalid place request' }, JSON.stringify(expect));
  }
  assert.equal(placed.length, 0);
});

test("analysis:get returns the clip's own rate and length as video {fps, frames}, or null", async () => {
  const { call } = setup({
    entries: [LIB_ENTRY],
    analysis: { e1: { status: 'ready', filmstrip: FILMSTRIP, frames: 20, scenes: [], video: { fps: 30000 / 1001, frames: 300 } } },
  });
  assert.deepEqual((await call('analysis:get', 'e1')).video, { fps: 30000 / 1001, frames: 300 });
  const none = setup({ entries: [LIB_ENTRY], analysis: { e1: { status: 'ready', filmstrip: FILMSTRIP, frames: 20, scenes: [] } } });
  assert.equal((await none.call('analysis:get', 'e1')).video, null);
});

test('library:delete stops the analysis of that entry first, and only then removes its files', async () => {
  const order = [];
  const { call, analyzer } = setup({
    entries: [LIB_ENTRY], existing: [LIB_FILE],
    forgetImpl: async () => { await new Promise((r) => setTimeout(r, 10)); order.push('forgotten'); },
    rmImpl: async (p) => { order.push('rm ' + path.basename(p)); },
  });
  assert.equal(await call('library:delete', 'e1'), true);
  assert.deepEqual(analyzer.forgotten, ['e1']);
  assert.equal(order[0], 'forgotten', order.join(', '));
  assert.ok(order.length >= 2);
});

test('clipboard:read({explicit: true}) (Ctrl+V) reads even with watchClipboard off; the passive check does not', async () => {
  const off = setup({ clipText: URL1, state: { watchClipboard: false } });
  assert.deepEqual(await off.call('clipboard:read', { explicit: true }), { url: URL1, startSec: null });
  assert.equal(await off.call('clipboard:read'), null);
  assert.equal(await off.call('clipboard:read', { explicit: 'yes' }), null, 'only a real true counts');
  const text = setup({ clipText: 'not a link', state: { watchClipboard: false } });
  assert.equal(await text.call('clipboard:read', { explicit: true }), null);
});

test('grabber:download passes replacesEntryId (Download again) to the job, and rejects a bad one', async () => {
  const { call, added } = setup();
  await call('grabber:download', { url: URL1, height: 720, replacesEntryId: 'e1' });
  assert.equal(added[0].replacesEntryId, 'e1');
  await call('grabber:download', { url: URL1, height: 720 });
  assert.equal('replacesEntryId' in added[1], false);
  for (const bad of [5, '', 'x'.repeat(201)]) {
    await assert.rejects(call('grabber:download', { url: URL1, height: 720, replacesEntryId: bad }), { message: 'Invalid download request' });
  }
});

// ---- Open Shelf foundation (Task 5)

test('grabber:download: location global saves to <sharedRoot>\\Clip Grabber and the job carries it', async () => {
  const { call, added } = setup({ state: { sharedRoot: 'D:\\Shared' } });
  await call('grabber:download', { url: URL1, height: 1080, location: 'global' });
  assert.equal(added[0].destDir, path.join('D:\\Shared', 'Clip Grabber'));
  assert.equal(added[0].location, 'global');
});

test('grabber:download without a location follows the saveTo setting', async () => {
  const project = setup({ state: { sharedRoot: 'D:\\Shared', saveTo: 'project' } });
  await project.call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(project.added[0].destDir, path.join('E:/Media', 'My Proj', 'Clip Grabber'));
  assert.equal(project.added[0].location, 'project');
  const global = setup({ state: { sharedRoot: 'D:\\Shared', saveTo: 'global' } });
  await global.call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(global.added[0].destDir, path.join('D:\\Shared', 'Clip Grabber'));
  assert.equal(global.added[0].location, 'global');
  // an explicit location wins over the setting
  await global.call('grabber:download', { url: URL1, height: 1080, location: 'project' });
  assert.equal(global.added[1].location, 'project');
});

test('grabber:download rejects an unknown location', async () => {
  const { call, added } = setup();
  for (const location of ['cloud', 5, null]) {
    await assert.rejects(call('grabber:download', { url: URL1, height: 1080, location }), { message: 'Invalid download request' });
  }
  assert.equal(added.length, 0);
});

test('the probe cache keeps the licence field of the video info', async () => {
  const { call, added } = setup({ probeInfo: { ...INFO, license: 'Creative Commons Attribution license (reuse allowed)', extra: 'dropped' } });
  await call('grabber:download', { url: URL1, height: 1080 });
  assert.equal(added[0].info.license, 'Creative Commons Attribution license (reuse allowed)');
  assert.equal('extra' in added[0].info, false);
});

const legacyBridge = (log = []) => ({
  legacyBinState: async (name) => { log.push(['state', name]); return { exists: true, clipCount: 3 }; },
  moveLegacyBin: async (name) => { log.push(['move', name]); return { moved: 3 }; },
});

test('bins:legacyState reports the bin, and asked once the project declined', async () => {
  const { call } = setup({
    bridgeExtra: legacyBridge(),
    state: { legacyBin: { name: 'YouTube B-Roll', declined: [], done: [] } },
  });
  assert.deepEqual(await call('bins:legacyState'), { name: 'YouTube B-Roll', exists: true, clipCount: 3, asked: false });
  await call('bins:declineLegacy');
  assert.deepEqual(await call('bins:legacyState'), { name: 'YouTube B-Roll', exists: true, clipCount: 3, asked: true });
});

test('bins:legacyState is asked per project, and with no project there is nothing to ask', async () => {
  const other = setup({
    bridgeExtra: legacyBridge(),
    state: { legacyBin: { name: 'YouTube B-Roll', declined: ['Another'], done: [] } },
  });
  assert.equal((await other.call('bins:legacyState')).asked, false);
  const none = setup({
    ctx: { connected: true, projectName: null },
    bridgeExtra: legacyBridge(),
    state: { legacyBin: { name: 'YouTube B-Roll', declined: [], done: [] } },
  });
  assert.deepEqual(await none.call('bins:legacyState'), { name: 'YouTube B-Roll', exists: false, clipCount: 0, asked: false });
});

test('bins:moveLegacy moves the clips and records the project as done', async () => {
  const log = [];
  const { call, updates } = setup({
    bridgeExtra: legacyBridge(log),
    state: { legacyBin: { name: 'Old Bin', declined: ['X'], done: [] } },
  });
  assert.deepEqual(await call('bins:moveLegacy'), { moved: 3 });
  assert.deepEqual(log, [['move', 'Old Bin']]);
  assert.deepEqual(updates, [{ legacyBin: { name: 'Old Bin', declined: ['X'], done: ['My Proj'] } }]);
  assert.equal((await call('bins:legacyState')).asked, true);
});

test('bins:moveLegacy lets a failed move reach the UI and records nothing', async () => {
  const { call, updates } = setup({
    bridgeExtra: { moveLegacyBin: async () => { throw new Error('Resolve could not move the clips.'); } },
    state: { legacyBin: { name: 'Old Bin', declined: [], done: [] } },
  });
  await assert.rejects(call('bins:moveLegacy'), { message: 'Resolve could not move the clips.' });
  assert.deepEqual(updates, []);
});

test('the first read of each project context syncs its Keywords once; a failed sync is retried', async () => {
  const synced = [];
  let fail = true;
  let name = 'A';
  const keywordSync = { syncOpenProject: async () => { synced.push(name); if (fail) throw new Error('busy'); return { updated: 1 }; } };
  const { call } = setup({ keywordSync, ctxFn: async () => ({ connected: true, projectName: name }) });
  const orig = console.error;
  console.error = () => {};
  try {
    await call('resolve:context');
    await new Promise((r) => setImmediate(r));
    fail = false;
    await call('resolve:context'); // retried after the failure
    await call('resolve:context'); // already synced
    name = 'B';
    await call('resolve:context');
    await call('resolve:context');
    await new Promise((r) => setImmediate(r));
  } finally {
    console.error = orig;
  }
  assert.deepEqual(synced, ['A', 'A', 'B']);
});

test('a stale or project-less context syncs nothing', async () => {
  const synced = [];
  const keywordSync = { syncOpenProject: async () => { synced.push(1); } };
  const stale = setup({ keywordSync, ctx: { connected: true, projectName: 'A', stale: true } });
  await stale.call('resolve:context');
  const none = setup({ keywordSync, ctx: { connected: false, projectName: null } });
  await none.call('resolve:context');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(synced, []);
});

test('library:setTags syncs the entry Keywords without waiting, and still returns the entry', async () => {
  const synced = [];
  const keywordSync = { syncEntry: (id) => { synced.push(id); return new Promise(() => {}); } };
  const { call } = setup({ keywordSync, entries: [{ id: 'e1', path: 'D:/x/a.mp4', tags: [] }] });
  const r = await call('library:setTags', 'e1', ['rain']);
  assert.deepEqual(r.tags, ['rain']);
  assert.deepEqual(synced, ['e1']);
});

test('a failing Keywords sync after setTags does not fail it', async () => {
  const keywordSync = { syncEntry: async () => { throw new Error('boom'); } };
  const { call } = setup({ keywordSync, entries: [{ id: 'e1', path: 'D:/x/a.mp4', tags: [] }] });
  const orig = console.error;
  console.error = () => {};
  try {
    assert.deepEqual((await call('library:setTags', 'e1', ['a'])).tags, ['a']);
    await new Promise((r) => setImmediate(r));
  } finally {
    console.error = orig;
  }
});

// ---- Task 19: renaming a tag, the destination of a Project/Global choice

test('settings:renameTag renames the tag in the settings and the library, then syncs the Keywords', async () => {
  const synced = [];
  const { call, updates, lib } = setup({
    state: { tags: ['B-roll', 'SFX'], categoryTags: { broll: ['B-roll'], music: ['BGM'], sfx: ['SFX'], video: [], image: [], gif: [], sticker: [] } },
    entries: [{ id: 'e1', path: 'D:/a.mp4', tags: ['sfx', 'x'] }, { id: 'e2', path: 'D:/b.mp4', tags: ['y'] }],
    keywordSync: { syncOpenProject: async () => { synced.push('project'); }, syncEntry: async () => {} },
  });
  const out = await call('settings:renameTag', 'SFX', 'Sound FX');
  assert.deepEqual(updates, [{ tags: ['B-roll', 'Sound FX'], categoryTags: { broll: ['B-roll'], music: ['BGM'], sfx: ['Sound FX'], video: [], image: [], gif: [], sticker: [] } }]);
  assert.deepEqual(out.tags, ['B-roll', 'Sound FX']);
  assert.equal('history' in out, false);
  assert.deepEqual(lib.find((e) => e.id === 'e1').tags, ['Sound FX', 'x']);
  assert.deepEqual(lib.find((e) => e.id === 'e2').tags, ['y']);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(synced, ['project']);
});

test('settings:renameTag rejects bad names and changes nothing', async () => {
  const { call, updates } = setup({ state: { tags: ['SFX'], categoryTags: {} } });
  for (const [from, to] of [['SFX', '  '], ['SFX', 'x'.repeat(41)], [5, 'a'], ['', 'a'], ['SFX', null], ['x'.repeat(201), 'a']]) {
    await assert.rejects(call('settings:renameTag', from, to), { message: 'Invalid tags' }, JSON.stringify([from, to]));
  }
  assert.deepEqual(updates, []);
});

test('grabber:destination and shell:revealFolder take the Project/Global choice; anything else follows saveTo', async () => {
  const { call, opened } = setup({ state: { sharedRoot: 'D:\\Shared', saveTo: 'project' } });
  assert.deepEqual(await call('grabber:destination', 'global'), { path: path.join('D:\\Shared', 'Clip Grabber'), overridden: false });
  assert.equal((await call('grabber:destination', 'project')).path, path.join('E:/Media', 'My Proj', 'Clip Grabber'));
  assert.equal((await call('grabber:destination', 'cloud')).path, path.join('E:/Media', 'My Proj', 'Clip Grabber'));
  await call('shell:revealFolder', 'global');
  assert.deepEqual(opened, [path.join('D:\\Shared', 'Clip Grabber')]);
});
