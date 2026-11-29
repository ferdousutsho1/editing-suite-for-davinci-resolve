'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');
const { detectEncoder, locateTools, findOnPath, fetchToFile, installYtDlp, updateYtDlp } = require('../plugin/core/tools');

const listing = { code: 0, stdout: ' V....D hevc_nvenc NVIDIA NVENC hevc\n V....D libx264 x264\n', stderr: '' };

test('detectEncoder picks hevc_nvenc when the trial encode succeeds, and memoizes per path', async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    return args.includes('-encoders') ? listing : { code: 0, stdout: '', stderr: '' };
  };
  assert.equal(await detectEncoder('ff-a.exe', { run }), 'hevc_nvenc');
  const trial = calls[1];
  assert.ok(trial.includes('hevc_nvenc'));
  for (const flag of ['-preset', 'p5', '-cq', '19', '-tag:v', 'hvc1']) assert.ok(trial.includes(flag), flag);
  const n = calls.length;
  assert.equal(await detectEncoder('ff-a.exe', { run }), 'hevc_nvenc');
  assert.equal(calls.length, n, 'second call is served from the cache');
});

test('detectEncoder falls back to libx264 when the trial fails', async () => {
  const run = async (cmd, args) =>
    args.includes('-encoders') ? listing : { code: 1, stdout: '', stderr: 'no device' };
  assert.equal(await detectEncoder('ff-b.exe', { run }), 'libx264');
});

test('detectEncoder falls back to libx264 on timeout', async () => {
  const run = (cmd, args, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('CANCELLED'))));
  assert.equal(await detectEncoder('ff-c.exe', { run, timeoutMs: 30 }), 'libx264');
});

// ---- tool lookup without where.exe (final review minor #12)

const W = path.win32;

test('findOnPath searches PATH in order for <name>.exe only, ignoring quotes and empty entries', () => {
  const existing = new Set([W.join('C:\\b', 'ffmpeg.exe'), W.join('C:\\c', 'ffmpeg.exe'), W.join('C:\\a', 'node')]);
  const existsSync = (p) => existing.has(p);
  const envPath = 'C:\\a;;"C:\\b";C:\\c';
  assert.equal(findOnPath('ffmpeg', { envPath, existsSync }), W.join('C:\\b', 'ffmpeg.exe'));
  assert.equal(findOnPath('node', { envPath, existsSync }), null, 'no extensionless or other-extension matches');
  assert.equal(findOnPath('ffmpeg', { envPath: '', existsSync }), null);
  assert.equal(findOnPath('ffmpeg', { envPath: undefined, existsSync }), null);
});

test('locateTools: the local yt-dlp wins over PATH; ffmpeg and node come from PATH', async () => {
  const local = W.join('C:\\local', 'yt-dlp.exe');
  const existing = new Set([local, W.join('C:\\tools', 'yt-dlp.exe'), W.join('C:\\tools', 'ffmpeg.exe'), W.join('C:\\node', 'node.exe')]);
  const existsSync = (p) => existing.has(p);
  const envPath = 'C:\\tools;C:\\node';
  assert.deepEqual(await locateTools({ localBinDir: 'C:\\local', envPath, existsSync }), {
    ytdlp: local, ffmpeg: W.join('C:\\tools', 'ffmpeg.exe'), node: W.join('C:\\node', 'node.exe'),
  });
  existing.delete(local);
  assert.equal((await locateTools({ localBinDir: 'C:\\local', envPath, existsSync })).ytdlp, W.join('C:\\tools', 'yt-dlp.exe'));
  assert.deepEqual(await locateTools({ localBinDir: 'C:\\local', envPath: '', existsSync }), { ytdlp: null, ffmpeg: null, node: null });
});

// ---- install/update timeouts (final review minor #14)

function fakeGet(plan) {
  const urls = [];
  const get = (url, opts, cb) => {
    urls.push(url);
    const req = new EventEmitter();
    req.destroy = (err) => { req.destroyed = true; if (err) setImmediate(() => req.emit('error', err)); };
    const res = new PassThrough();
    const step = plan(urls.length, res, req);
    res.statusCode = step.status || 200;
    res.headers = step.headers || {};
    setImmediate(() => cb(res));
    return req;
  };
  return { get, urls };
}

const tmpBin = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tools-test-'));

test('installYtDlp downloads through a redirect and renames the .part file', async () => {
  const dir = tmpBin();
  const { get, urls } = fakeGet((n, res) => {
    if (n === 1) { setImmediate(() => res.end()); return { status: 302, headers: { location: 'https://cdn.example/yt-dlp.exe' } }; }
    setImmediate(() => { res.write('MZ'); res.end('rest'); });
    return {};
  });
  const final = await installYtDlp(dir, { get });
  assert.equal(urls[1], 'https://cdn.example/yt-dlp.exe');
  assert.equal(fs.readFileSync(final, 'utf8'), 'MZrest');
  assert.equal(fs.existsSync(final + '.part'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('installYtDlp rejects when the response stalls, and removes the .part file', async () => {
  const dir = tmpBin();
  const { get } = fakeGet(() => ({})); // headers arrive, then nothing
  await assert.rejects(installYtDlp(dir, { get, stallMs: 30, timeoutMs: 5000 }), /stalled/);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.existsSync(path.join(dir, 'yt-dlp.exe.part')), false);
  assert.equal(fs.existsSync(path.join(dir, 'yt-dlp.exe')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('installYtDlp rejects a download that trickles past the overall timeout', async () => {
  const dir = tmpBin();
  let timer;
  const { get } = fakeGet((n, res) => { timer = setInterval(() => res.write('x'), 5); return {}; });
  await assert.rejects(installYtDlp(dir, { get, stallMs: 1000, timeoutMs: 60 }), /took too long/);
  clearInterval(timer);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('updateYtDlp rejects with a friendly message after its timeout and stops yt-dlp', async () => {
  let aborted = false;
  const run = (cmd, args, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('CANCELLED')); });
  });
  await assert.rejects(updateYtDlp('Y.exe', { run, timeoutMs: 20 }), /took too long/);
  assert.equal(aborted, true);
});

test('updateYtDlp returns stdout, and the last stderr line on failure', async () => {
  assert.equal(await updateYtDlp('Y.exe', { run: async () => ({ code: 0, stdout: 'Updated', stderr: '' }) }), 'Updated');
  await assert.rejects(updateYtDlp('Y.exe', { run: async () => ({ code: 1, stdout: '', stderr: 'a\nERROR: no\n' }) }), /ERROR: no/);
});

// ---- fetchToFile options for Open Shelf downloads (Task 11)

const recordingGet = (plan) => {
  const seen = [];
  const { get } = fakeGet((n, res, req) => plan(n, res, req));
  return {
    seen,
    get: (url, opts, cb) => { seen.push({ url, headers: opts.headers }); return get(url, opts, cb); },
  };
};
const FETCH = { timeoutMs: 5000, stallMs: 5000, maxRedirects: 5, name: 'the file' };

test('fetchToFile reports {received, total} progress', async () => {
  const dir = tmpBin();
  const progress = [];
  const { get } = fakeGet((n, res) => { setImmediate(() => { res.write('abc'); res.end('def'); }); return { headers: { 'content-length': '6' } }; });
  await fetchToFile('https://a.example/f', path.join(dir, 'f'), { ...FETCH, get, onProgress: (p) => progress.push(p) });
  assert.deepEqual(progress, [{ received: 3, total: 6 }, { received: 6, total: 6 }]);
  assert.equal(fs.readFileSync(path.join(dir, 'f'), 'utf8'), 'abcdef');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fetchToFile: maxBytes refuses a large Content-Length, and a body that grows past it', async () => {
  const dir = tmpBin();
  const big = fakeGet((n, res) => { setImmediate(() => res.end()); return { headers: { 'content-length': '100' } }; });
  await assert.rejects(fetchToFile('https://a.example/f', path.join(dir, 'f'), { ...FETCH, get: big.get, maxBytes: 10 }), { code: 'FILE_TOO_LARGE' });
  const sneaky = fakeGet((n, res) => { setImmediate(() => { res.write('123456'); res.write('789012'); }); return {}; });
  await assert.rejects(fetchToFile('https://a.example/f', path.join(dir, 'g'), { ...FETCH, get: sneaky.get, maxBytes: 10 }), { code: 'FILE_TOO_LARGE' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fetchToFile httpsOnly refuses an http: URL and an http: redirect; headers stay on their origin', async () => {
  const dir = tmpBin();
  await assert.rejects(
    fetchToFile('http://a.example/f', path.join(dir, 'f'), { ...FETCH, get: () => { throw new Error('requested'); }, httpsOnly: true }),
    { code: 'FILE_URL_NOT_HTTPS' },
  );
  const down = recordingGet((n, res) => { setImmediate(() => res.end()); return { status: 302, headers: { location: 'http://b.example/f' } }; });
  await assert.rejects(
    fetchToFile('https://a.example/f', path.join(dir, 'f'), { ...FETCH, get: down.get, httpsOnly: true }),
    { code: 'FILE_URL_NOT_HTTPS' },
  );
  assert.equal(down.seen.length, 1);
  const hops = recordingGet((n, res) => {
    if (n === 1) { setImmediate(() => res.end()); return { status: 302, headers: { location: '/same' } }; }
    if (n === 2) { setImmediate(() => res.end()); return { status: 302, headers: { location: 'https://cdn.example/f' } }; }
    setImmediate(() => res.end('ok'));
    return {};
  });
  await fetchToFile('https://a.example/f', path.join(dir, 'h'), { ...FETCH, get: hops.get, httpsOnly: true, headers: { Authorization: 'Bearer t' } });
  assert.deepEqual(hops.seen.map((s) => s.headers.Authorization), ['Bearer t', 'Bearer t', undefined]);
  assert.equal(hops.seen[1].url, 'https://a.example/same');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fetchToFile rejects with CANCELLED when its signal aborts', async () => {
  const dir = tmpBin();
  const ac = new AbortController();
  const { get } = fakeGet((n, res) => { setImmediate(() => { res.write('x'); ac.abort(); }); return {}; });
  await assert.rejects(fetchToFile('https://a.example/f', path.join(dir, 'f'), { ...FETCH, get, signal: ac.signal }), { message: 'CANCELLED' });
  fs.rmSync(dir, { recursive: true, force: true });
});
