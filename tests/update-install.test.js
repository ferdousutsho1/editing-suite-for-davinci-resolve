'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');
const {
  UPDATES_DIR, downloadInstaller, fetchText, sha256File, launchInstaller, cleanupOld,
} = require('../plugin/core/update-install');

const NAME = 'EditingSuite-Setup-1.2.0.exe';
const ASSET_URL = `https://github.com/o/r/releases/download/v1.2.0/${NAME}`;
const SHA_URL = `${ASSET_URL}.sha256`;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// https.get-compatible fake: plan(n, res, url) sets up the n-th response and returns {status, headers}.
function fakeGet(plan) {
  const urls = [];
  const get = (url, opts, cb) => {
    urls.push(url);
    const req = new EventEmitter();
    req.destroy = () => { req.destroyed = true; };
    const res = new PassThrough();
    const step = plan(urls.length, res, url) || {};
    res.statusCode = step.status || 200;
    res.headers = step.headers || {};
    setImmediate(() => cb(res));
    return req;
  };
  return { get, urls };
}

const serve = (body) => fakeGet((n, res) => { setImmediate(() => res.end(body)); return {}; });

function withDir(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-install-test-'));
    try { await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
}

const asset = (over = {}) => ({ name: NAME, url: ASSET_URL, size: 3, ...over });
const textOf = (hash) => async (url) => { assert.equal(url, SHA_URL); return `${hash}  ${NAME}\n`; };

test('UPDATES_DIR is under the temp folder', () => {
  assert.equal(UPDATES_DIR, path.join(os.tmpdir(), 'EditingSuite', 'updates'));
});

test('downloads, renames and verifies', withDir(async (dir) => {
  const { get, urls } = serve('abc');
  const file = await downloadInstaller({
    asset: asset(), sha256Url: SHA_URL, dir, get, fetchText: textOf(sha('abc').toUpperCase()),
  });
  assert.equal(file, path.join(dir, NAME));
  assert.equal(fs.readFileSync(file, 'utf8'), 'abc');
  assert.deepEqual(fs.readdirSync(dir), [NAME], 'no .part left');
  assert.deepEqual(urls, [ASSET_URL]);
}));

test('checksum mismatch deletes file', withDir(async (dir) => {
  const { get } = serve('abc');
  await assert.rejects(
    downloadInstaller({ asset: asset(), sha256Url: SHA_URL, dir, get, fetchText: textOf(sha('abd')) }),
    (err) => err.code === 'VERIFY_FAILED' && err.message === "This update couldn't be verified.",
  );
  assert.deepEqual(fs.readdirSync(dir), []);
}));

test('size mismatch is refused', withDir(async (dir) => {
  const { get } = serve('abcd');
  await assert.rejects(
    downloadInstaller({ asset: asset(), sha256Url: SHA_URL, dir, get, fetchText: textOf(sha('abcd')) }),
    (err) => err.code === 'VERIFY_FAILED',
  );
  assert.deepEqual(fs.readdirSync(dir), []);
}));

test('a malformed .sha256 file is refused before downloading', withDir(async (dir) => {
  const { get, urls } = serve('abc');
  await assert.rejects(
    downloadInstaller({ asset: asset(), sha256Url: SHA_URL, dir, get, fetchText: async () => 'not a hash' }),
    (err) => err.code === 'VERIFY_FAILED',
  );
  assert.deepEqual(urls, []);
  assert.deepEqual(fs.readdirSync(dir), []);
}));

test('redirect to another host is refused', withDir(async (dir) => {
  const { get, urls } = fakeGet((n, res) => {
    setImmediate(() => res.end(n === 1 ? '' : 'abc'));
    return n === 1 ? { status: 302, headers: { location: 'https://evil.example/x' } } : {};
  });
  await assert.rejects(
    downloadInstaller({ asset: asset(), sha256Url: SHA_URL, dir, get, fetchText: textOf(sha('abc')) }),
    (err) => err.code === 'VERIFY_FAILED',
  );
  assert.deepEqual(urls, [ASSET_URL], 'the other host is never requested');
  assert.deepEqual(fs.readdirSync(dir), []);
}));

test('an oversized download is refused as unverified', withDir(async (dir) => {
  const { get } = serve('x'.repeat(3 + 1025));
  await assert.rejects(
    downloadInstaller({ asset: asset(), sha256Url: SHA_URL, dir, get, fetchText: textOf(sha('abc')) }),
    (err) => err.code === 'VERIFY_FAILED' && err.message === "This update couldn't be verified.",
  );
  assert.deepEqual(fs.readdirSync(dir), []);
}));

test('redirect to a GitHub download host is followed', withDir(async (dir) => {
  const cdn = 'https://objects.githubusercontent.com/x';
  const { get, urls } = fakeGet((n, res) => {
    setImmediate(() => res.end(n === 1 ? '' : 'abc'));
    return n === 1 ? { status: 302, headers: { location: cdn } } : {};
  });
  const file = await downloadInstaller({ asset: asset(), sha256Url: SHA_URL, dir, get, fetchText: textOf(sha('abc')) });
  assert.equal(file, path.join(dir, NAME));
  assert.deepEqual(urls, [ASSET_URL, cdn]);
}));

test('untrusted asset or checksum URLs and odd names are refused without a request', withDir(async (dir) => {
  const { get, urls } = serve('abc');
  let fetched = 0;
  const fetchText = async () => { fetched++; return sha('abc'); };
  const cases = [
    { asset: asset({ url: 'https://evil.example/x.exe' }), sha256Url: SHA_URL },
    { asset: asset({ url: 'http://github.com/x.exe' }), sha256Url: SHA_URL },
    { asset: asset(), sha256Url: 'https://evil.example/x.sha256' },
    { asset: asset({ name: '..\\EditingSuite-Setup-1.2.0.exe' }), sha256Url: SHA_URL },
    { asset: asset({ name: 'evil.exe' }), sha256Url: SHA_URL },
    { asset: asset({ size: 0 }), sha256Url: SHA_URL },
  ];
  for (const c of cases) {
    await assert.rejects(downloadInstaller({ ...c, dir, get, fetchText }), (err) => err.code === 'VERIFY_FAILED');
  }
  assert.deepEqual(urls, []);
  assert.equal(fetched, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
}));

test('sha256File hashes the file', withDir(async (dir) => {
  const f = path.join(dir, 'f');
  fs.writeFileSync(f, 'hello');
  assert.equal(await sha256File(f, fs), sha('hello'));
}));

// spawn fake: records the call, then emits the given stdout and close.
function fakeSpawn(stdout, { code = 0, error } = {}) {
  const calls = [];
  const spawn = (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(() => {
      if (error) { child.emit('error', error); return; }
      child.stdout.end(stdout);
      child.stdout.on('end', () => setImmediate(() => child.emit('close', code)));
      child.stdout.resume();
    });
    return child;
  };
  return { spawn, calls };
}

const FILE = path.join(os.tmpdir(), 'EditingSuite', 'updates', NAME);

test('declined UAC resolves CANCELLED', async () => {
  const { spawn } = fakeSpawn('CANCELLED\r\n');
  assert.deepEqual(await launchInstaller(FILE, { spawn }), { ok: false, code: 'CANCELLED' });
});

test('installer exit 0 is ok, other codes FAILED', async () => {
  assert.deepEqual(await launchInstaller(FILE, { spawn: fakeSpawn('EXIT:0\r\n').spawn }), { ok: true });
  assert.deepEqual(await launchInstaller(FILE, { spawn: fakeSpawn('EXIT:5\r\n').spawn }), { ok: false, code: 'FAILED', exitCode: 5 });
});

test('other launch errors and an unknown exit code are FAILED', async () => {
  assert.deepEqual(await launchInstaller(FILE, { spawn: fakeSpawn('ERROR\r\n').spawn }), { ok: false, code: 'FAILED' });
  assert.deepEqual(await launchInstaller(FILE, { spawn: fakeSpawn('EXIT:unknown\r\n').spawn }), { ok: false, code: 'FAILED' });
});

test('the script reports CANCELLED only for Win32 error 1223 and waits on a cached handle', async () => {
  const { spawn, calls } = fakeSpawn('EXIT:0\r\n');
  await launchInstaller(FILE, { spawn });
  const script = calls[0].args[5];
  assert.match(script, /1223/);
  assert.match(script, /NativeErrorCode/);
  assert.match(script, /InnerException/);
  assert.match(script, /'ERROR'/);
  assert.match(script, /\$null = \$p\.Handle/);
  assert.match(script, /\$p\.WaitForExit\(\)/);
  assert.match(script, /EXIT:unknown/);
  assert.doesNotMatch(script, /-Wait\b/);
});

test('no recognisable output or a spawn error is FAILED', async () => {
  assert.deepEqual(await launchInstaller(FILE, { spawn: fakeSpawn('').spawn }), { ok: false, code: 'FAILED' });
  assert.deepEqual(await launchInstaller(FILE, { spawn: fakeSpawn('', { error: new Error('ENOENT') }).spawn }), { ok: false, code: 'FAILED' });
  const throwing = () => { throw new Error('spawn EPERM'); };
  assert.deepEqual(await launchInstaller(FILE, { spawn: throwing }), { ok: false, code: 'FAILED' });
});

test('path goes through the environment', async () => {
  const { spawn, calls } = fakeSpawn('EXIT:0\r\n');
  await launchInstaller(FILE, { spawn });
  const { cmd, args, options } = calls[0];
  assert.equal(cmd, 'powershell.exe');
  assert.deepEqual(args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
  const script = args[5];
  assert.equal(args.length, 6);
  assert.equal(options.env.ES_INSTALLER, FILE);
  assert.equal(options.env.PATH ?? options.env.Path, process.env.PATH ?? process.env.Path, 'the rest of the environment is kept');
  assert.equal(options.windowsHide, true);
  assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
  assert.ok(!script.includes(FILE));
  assert.ok(!script.includes(NAME));
  assert.match(script, /Start-Process -FilePath \$env:ES_INSTALLER -ArgumentList '\/SILENT','\/SUPPRESSMSGBOXES','\/NORESTART' -Verb RunAs -PassThru/);
  // A second launch for another file uses the same script text.
  const other = fakeSpawn('EXIT:0\r\n');
  await launchInstaller(path.join(os.tmpdir(), "it's; $(evil).exe"), { spawn: other.spawn });
  assert.equal(other.calls[0].args[5], script);
});

test('cleanupOld keeps newer installers', withDir(async (dir) => {
  for (const f of ['EditingSuite-Setup-1.1.0.exe', 'EditingSuite-Setup-1.2.0.exe', 'EditingSuite-Setup-1.3.0.exe', 'x.part']) {
    fs.writeFileSync(path.join(dir, f), 'x');
  }
  cleanupOld(dir, '1.2.0', fs);
  assert.deepEqual(fs.readdirSync(dir), ['EditingSuite-Setup-1.3.0.exe']);
}));

test('cleanupOld ignores a missing folder and leaves unrelated files', withDir(async (dir) => {
  cleanupOld(path.join(dir, 'nope'), '1.2.0', fs);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'EditingSuite-Setup-beta.exe'), 'x');
  cleanupOld(dir, '1.2.0', fs);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['EditingSuite-Setup-beta.exe', 'notes.txt']);
}));

// ---- fetchText

test('fetchText follows a GitHub redirect and returns the body', async () => {
  const { get, urls } = fakeGet((n, res) => {
    if (n === 1) { setImmediate(() => res.end()); return { status: 302, headers: { location: 'https://objects.githubusercontent.com/x.sha256' } }; }
    setImmediate(() => { res.write('ab'); res.end('cd\n'); });
    return {};
  });
  assert.equal(await fetchText(SHA_URL, { get }), 'abcd\n');
  assert.deepEqual(urls, [SHA_URL, 'https://objects.githubusercontent.com/x.sha256']);
});

test('fetchText refuses a redirect to another host', async () => {
  const { get, urls } = fakeGet((n, res) => {
    setImmediate(() => res.end());
    return { status: 302, headers: { location: 'https://evil.example/x.sha256' } };
  });
  await assert.rejects(fetchText(SHA_URL, { get }), (err) => err.code === 'VERIFY_FAILED');
  assert.deepEqual(urls, [SHA_URL]);
});

test('fetchText refuses an untrusted first URL without a request', async () => {
  const { get, urls } = serve('x');
  await assert.rejects(fetchText('http://github.com/x', { get }), (err) => err.code === 'VERIFY_FAILED');
  assert.deepEqual(urls, []);
});

test('fetchText refuses a body over 4 KB', async () => {
  const { get } = serve('x'.repeat(4097));
  await assert.rejects(fetchText(SHA_URL, { get }), (err) => err.code === 'VERIFY_FAILED');
  const ok = serve('x'.repeat(4096));
  assert.equal((await fetchText(SHA_URL, { get: ok.get })).length, 4096);
});

test('fetchText stops after 5 redirects', async () => {
  const { get, urls } = fakeGet((n, res) => {
    setImmediate(() => res.end());
    return { status: 302, headers: { location: `https://github.com/r${n}` } };
  });
  await assert.rejects(fetchText(SHA_URL, { get }), (err) => err.code === 'TOO_MANY_REDIRECTS');
  assert.equal(urls.length, 6);
});

test('fetchText rejects a non-2xx answer', async () => {
  const { get } = fakeGet((n, res) => { setImmediate(() => res.end('nope')); return { status: 404 }; });
  await assert.rejects(fetchText(SHA_URL, { get }), (err) => err.code === 'HTTP_404');
});

test('fetchText times out', async () => {
  const { get } = fakeGet(() => ({})); // headers arrive, the body never ends
  await assert.rejects(fetchText(SHA_URL, { get, timeoutMs: 20 }), (err) => err.code === 'TIMEOUT');
});

test('fetchText aborts with CANCELLED and destroys the request', async () => {
  const reqs = [];
  const { get } = fakeGet((n, res) => { reqs.push(res); return {}; }); // the body never ends
  const ac = new AbortController();
  const pending = fetchText(SHA_URL, { get, signal: ac.signal });
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  await assert.rejects(pending, (err) => err.message === 'CANCELLED');
  assert.equal(reqs[0].destroyed, true);
});

test('fetchText with an already-aborted signal makes no request', async () => {
  const { get, urls } = serve('x');
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(fetchText(SHA_URL, { get, signal: ac.signal }), (err) => err.message === 'CANCELLED');
  assert.deepEqual(urls, []);
});

test('downloadInstaller passes its signal to fetchText', withDir(async (dir) => {
  const { get } = serve('abc');
  const ac = new AbortController();
  let seen;
  await downloadInstaller({
    asset: asset(), sha256Url: SHA_URL, dir, get, signal: ac.signal,
    fetchText: async (url, opts) => { seen = opts && opts.signal; return sha('abc'); },
  });
  assert.equal(seen, ac.signal);
}));
