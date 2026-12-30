'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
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

// ---- updating yt-dlp: release downloads only, never GitHub's rate-limited API

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const okRun = async () => ({ code: 0, stdout: '2026.12.12\n', stderr: '' });

// Serves the checksum file (listing `listed`) and the exe (`body`).
function release({ body = 'NEW', listed = sha(body), status = 200 } = {}) {
  const urls = [];
  const get = (url, opts, cb) => {
    urls.push(url);
    const sums = url.endsWith('/SHA2-256SUMS');
    const text = sums ? `${sha('other')}  yt-dlp\n${listed}  yt-dlp.exe\n${sha('x86')}  yt-dlp_x86.exe\n` : body;
    return fakeGet((n, res) => { setImmediate(() => res.end(text)); return { status }; }).get(url, opts, cb);
  };
  return { get, urls };
}

function installed(text = 'OLD') {
  const dir = tmpBin();
  const exe = path.join(dir, 'yt-dlp.exe');
  fs.writeFileSync(exe, text);
  return { dir, exe, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('updateYtDlp downloads, checks and swaps in the new version without the GitHub API', async () => {
  const { dir, exe, done } = installed();
  const { get, urls } = release();
  assert.equal(await updateYtDlp(exe, dir, { get, run: okRun }), 'Updated yt-dlp to 2026.12.12.');
  assert.equal(fs.readFileSync(exe, 'utf8'), 'NEW');
  assert.deepEqual(fs.readdirSync(dir), ['yt-dlp.exe'], 'no leftovers');
  assert.equal(urls.length, 2);
  for (const u of urls) assert.match(u, /^https:\/\/github\.com\/yt-dlp\/yt-dlp\/releases\/latest\/download\//);
  done();
});

test('updateYtDlp does not download when the installed copy is already the latest', async () => {
  const { dir, exe, done } = installed('NEW');
  const { get, urls } = release();
  assert.equal(await updateYtDlp(exe, dir, { get, run: okRun }), 'yt-dlp is already up to date.');
  assert.equal(urls.length, 1);
  done();
});

test('updateYtDlp keeps the old copy when the checksum is wrong, missing, or the new file will not run', async () => {
  const cases = [
    [release({ listed: sha('something else') }), okRun, /did not match its checksum/],
    [release({ listed: 'nonsense' }), okRun, /checksum/],
    [release({ status: 503 }), okRun, /HTTP 503/],
    [release(), async () => ({ code: 1, stdout: '', stderr: '' }), /did not start/],
    [release(), async () => { throw new Error('spawn EACCES'); }, /did not start/],
  ];
  for (const [{ get }, run, message] of cases) {
    const { dir, exe, done } = installed();
    await assert.rejects(updateYtDlp(exe, dir, { get, run }), message);
    assert.equal(fs.readFileSync(exe, 'utf8'), 'OLD');
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp.exe'], 'no leftovers');
    done();
  }
});

test('updateYtDlp puts the old copy back when the new one cannot be moved into place', async () => {
  const { dir, exe, done } = installed();
  const { get } = release();
  const rename = (from, to) => {
    if (from.endsWith('.new.exe')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    fs.renameSync(from, to);
  };
  await assert.rejects(updateYtDlp(exe, dir, { get, run: okRun, rename }), /EPERM/);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'OLD');
  done();
});

test('updateYtDlp leaves a yt-dlp found on PATH alone and installs the app’s own copy', async () => {
  const other = installed();
  const dir = path.join(tmpBin(), 'bin');
  const { get } = release();
  await updateYtDlp(other.exe, dir, { get, run: okRun });
  assert.equal(fs.readFileSync(other.exe, 'utf8'), 'OLD');
  assert.equal(fs.readFileSync(path.join(dir, 'yt-dlp.exe'), 'utf8'), 'NEW');
  other.done();
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

test('updateYtDlp gives up with a friendly message when the connection stalls', async () => {
  const { dir, exe, done } = installed();
  const { get } = fakeGet(() => ({}));
  await assert.rejects(updateYtDlp(exe, dir, { get, run: okRun, stallMs: 30, timeoutMs: 5000 }), /stalled/);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'OLD');
  done();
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
