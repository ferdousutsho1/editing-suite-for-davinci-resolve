'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { registerUpdatesIpc } = require('../plugin/core/updates-ipc');

const ALLOWED = pathToFileURL(path.resolve('ui', 'index.html')).href;
const EVENT = { senderFrame: { url: ALLOWED } };

const AVAILABLE = {
  status: 'available',
  current: '1.0.0',
  latest: '1.2.0',
  asset: { name: 'EditingSuite-Setup-1.2.0.exe', url: 'https://github.com/o/r/a.exe', size: 10 },
  sha256Url: 'https://github.com/o/r/a.exe.sha256',
};

// Registers the handlers on a fake ipcMain; call(channel, ...args) invokes one as the UI page.
function setup(over = {}) {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const sent = [];
  const opened = [];
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } };
  const calls = { download: [], launch: [] };
  let last = over.last === undefined ? AVAILABLE : over.last;
  const updates = {
    check: async (opts) => { calls.check = opts; return { status: 'up-to-date' }; },
    last: () => last,
  };
  const install = {
    downloadInstaller: over.downloadInstaller || (async (opts) => {
      calls.download.push(opts);
      opts.onProgress({ received: 4, total: 10 });
      opts.onProgress({ received: 10, total: 10 });
      return 'C:\\tmp\\EditingSuite-Setup-1.2.0.exe';
    }),
    launchInstaller: over.launchInstaller || (async (file) => { calls.launch.push(file); return { ok: true }; }),
  };
  registerUpdatesIpc(ipcMain, {
    updates,
    install,
    getWindow: () => win,
    allowedSenderUrl: ALLOWED,
    currentVersion: '1.0.0',
    isDev: over.isDev || false,
    openExternal: (url) => opened.push(url),
  });
  const call = (channel, ...args) => handlers.get(channel)(EVENT, ...args);
  return { call, handlers, sent, opened, calls, setLast: (r) => { last = r; } };
}

const phases = (sent) => sent.filter((s) => s.channel === 'updates:progress').map((s) => s.payload.phase)
  .filter((p, i, all) => p !== all[i - 1]);

test('install refuses without an available check', async () => {
  for (const last of [null, { status: 'up-to-date' }, { status: 'error', message: 'x' }]) {
    const { call, calls } = setup({ last });
    const r = await call('updates:install');
    assert.equal(r.ok, false);
    assert.equal(r.message, 'Check for updates first.');
    assert.equal(calls.download.length, 0);
  }
});

test('install downloads then launches and reports progress', async () => {
  const { call, sent, calls } = setup();
  assert.deepEqual(await call('updates:install'), { ok: true, version: '1.2.0' });
  assert.equal(calls.download.length, 1);
  assert.deepEqual(calls.download[0].asset, AVAILABLE.asset);
  assert.equal(calls.download[0].sha256Url, AVAILABLE.sha256Url);
  assert.ok(calls.download[0].signal instanceof AbortSignal);
  assert.deepEqual(calls.launch, ['C:\\tmp\\EditingSuite-Setup-1.2.0.exe']);
  assert.deepEqual(phases(sent), ['download', 'verify', 'install']);
  const progress = sent.find((s) => s.payload.phase === 'download' && s.payload.received === 4);
  assert.deepEqual(progress.payload, { phase: 'download', received: 4, total: 10 });
});

test('second install while running is BUSY', async () => {
  let release;
  const { call, setLast } = setup({
    downloadInstaller: () => new Promise((resolve) => { release = () => resolve('C:\\f.exe'); }),
  });
  const first = call('updates:install');
  assert.deepEqual(await call('updates:install'), { ok: false, code: 'BUSY' });
  release();
  assert.equal((await first).ok, true);
  // Once it has finished, another install (of a newer release) may start.
  setLast({ ...AVAILABLE, latest: '1.3.0' });
  release = null;
  const third = call('updates:install');
  await new Promise(setImmediate);
  release();
  assert.equal((await third).ok, true);
});

test('declined UAC maps to Update cancelled.', async () => {
  const { call } = setup({ launchInstaller: async () => ({ ok: false, code: 'CANCELLED' }) });
  assert.deepEqual(await call('updates:install'), { ok: false, code: 'CANCELLED', message: 'Update cancelled.' });
});

test('a failed installer maps to the still-works message', async () => {
  const { call } = setup({ launchInstaller: async () => ({ ok: false, code: 'FAILED', exitCode: 5 }) });
  assert.deepEqual(await call('updates:install'), {
    ok: false, code: 'FAILED', message: "The update didn't finish. If Editing Suite doesn't open, download the installer from the Releases page.",
  });
});

test('download errors map to messages for the UI', async () => {
  const cases = [
    [Object.assign(new Error("This update couldn't be verified."), { code: 'VERIFY_FAILED' }),
      { ok: false, code: 'VERIFY_FAILED', message: "This update couldn't be verified." }],
    [new Error('CANCELLED'), { ok: false, code: 'CANCELLED', message: 'Update cancelled.' }],
    [Object.assign(new Error('stalled'), { code: 'STALLED' }),
      { ok: false, code: 'DOWNLOAD_FAILED', message: "Couldn't download the update. Check your internet connection." }],
  ];
  for (const [err, want] of cases) {
    const { call, calls } = setup({ downloadInstaller: async () => { throw err; } });
    assert.deepEqual(await call('updates:install'), want);
    assert.equal(calls.launch.length, 0);
  }
});

test('cancel aborts a running download', async () => {
  let signal;
  const { call } = setup({
    downloadInstaller: (opts) => new Promise((resolve, reject) => {
      signal = opts.signal;
      signal.addEventListener('abort', () => reject(new Error('CANCELLED')));
    }),
  });
  const running = call('updates:install');
  await new Promise(setImmediate);
  await call('updates:cancel');
  assert.equal(signal.aborted, true);
  assert.deepEqual(await running, { ok: false, code: 'CANCELLED', message: 'Update cancelled.' });
  await call('updates:cancel'); // nothing running: harmless
});

test('check passes manual through as a boolean', async () => {
  const { call, calls } = setup();
  assert.deepEqual(await call('updates:check', true), { status: 'up-to-date' });
  assert.deepEqual(calls.check, { manual: true });
  await call('updates:check', 'yes');
  assert.deepEqual(calls.check, { manual: false });
});

test('openPage only opens github https', async () => {
  const { call, opened } = setup();
  const good = 'https://github.com/o/r/releases/tag/v1.2.0';
  await call('updates:openPage', good);
  for (const bad of ['http://github.com/o', 'https://github.com.evil.example/x', 'https://evil.example/https://github.com/',
    'https://api.github.com/x', 'javascript:alert(1)', 42, null]) {
    await call('updates:openPage', bad);
  }
  assert.deepEqual(opened, [good]);
});

test('info reports version and dev', async () => {
  assert.deepEqual(await setup().call('updates:info'), { version: '1.0.0', dev: false });
  assert.deepEqual(await setup({ isDev: true }).call('updates:info'), { version: '1.0.0', dev: true });
});

test('handlers refuse other senders', async () => {
  const { handlers } = setup();
  const other = { senderFrame: { url: 'https://evil.example/' } };
  for (const [, fn] of handlers) assert.throws(() => fn(other));
});

test('preload exposes exactly the registered updates channels and the progress event', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'preload.js'), 'utf8');
  const invoked = [...src.matchAll(/invoke\('(updates:[^']+)'\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(invoked, [...setup().handlers.keys()].sort());
  assert.match(src, /onProgress: subscribe\('updates:progress'\)/);
});

test('cancel once the installer has launched is TOO_LATE', async () => {
  let finishLaunch;
  let signal;
  const { call } = setup({
    downloadInstaller: async (opts) => { signal = opts.signal; return 'C:\f.exe'; },
    launchInstaller: () => new Promise((resolve) => { finishLaunch = () => resolve({ ok: true }); }),
  });
  const running = call('updates:install');
  await new Promise(setImmediate);
  assert.equal(typeof finishLaunch, 'function', 'the installer is running');
  assert.deepEqual(await call('updates:cancel'), { ok: false, code: 'TOO_LATE' });
  assert.equal(signal.aborted, false);
  finishLaunch();
  assert.deepEqual(await running, { ok: true, version: '1.2.0' });
});

test('a second install of the version just installed is ALREADY_INSTALLED', async () => {
  const { call, calls } = setup();
  assert.equal((await call('updates:install')).ok, true);
  assert.deepEqual(await call('updates:install'), {
    ok: false, code: 'ALREADY_INSTALLED', message: 'Close and reopen Editing Suite to finish the update.',
  });
  assert.equal(calls.download.length, 1);
  assert.equal(calls.launch.length, 1);
});

test('a failed install can be tried again', async () => {
  let n = 0;
  const { call, calls } = setup({ launchInstaller: async () => (++n === 1 ? { ok: false, code: 'FAILED' } : { ok: true }) });
  assert.equal((await call('updates:install')).code, 'FAILED');
  assert.equal((await call('updates:install')).ok, true);
  assert.equal(calls.download.length, 2);
});
