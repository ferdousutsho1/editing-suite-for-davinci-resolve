'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { createCaptures, pasteLink, isPrivateAddress, isPrivateHost, captureFileName, mediaExt } = require('../plugin/apps/open-shelf/capture');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'capture-test-'));
const UUID = '123e4567-e89b-42d3-a456-426614174000';

// A fake https.get: plan(n, res, opts) returns {status, headers}; opts is what pasteLink passed.
function fakeHttp(plan) {
  const calls = [];
  const get = (url, opts, cb) => {
    calls.push({ url, opts });
    const req = new EventEmitter();
    req.destroy = () => {};
    const res = new PassThrough();
    const step = plan(calls.length, res, opts) || {};
    res.statusCode = step.status || 200;
    res.headers = step.headers || {};
    setImmediate(() => cb(res));
    return req;
  };
  return { get, calls };
}
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const body = (n, res) => { setImmediate(() => res.end('DATA')); };

function setup(over = {}) {
  const dir = tmp();
  const captures = createCaptures({ sweepMs: 0 });
  const http = fakeHttp(over.plan || body);
  return { dir, captures, http, args: { captures, capturesDir: dir, http, lookup: publicLookup, randomUUID: () => UUID, category: 'sfx', ...over.args } };
}
const clean = (...dirs) => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));

test('pasteLink refuses http:, file: and other schemes, with the https message', async () => {
  const { dir, args } = setup();
  for (const url of ['http://127.0.0.1/a.mp4', 'http://example.com/a.mp4', 'file:///C:/a.mp4', 'ftp://example.com/a.mp4']) {
    await assert.rejects(pasteLink({ ...args, url }), { code: 'NOT_HTTPS', message: 'Only https links can be added.' }, url);
  }
  await assert.rejects(pasteLink({ ...args, url: 'not a url' }), { code: 'BAD_URL' });
  clean(dir);
});

test('pasteLink refuses local and private hosts, by literal and by what the name resolves to', async () => {
  const { dir, args, http } = setup();
  for (const host of ['localhost', 'app.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.5', '169.254.1.1', '[::1]', '[fc00::1]', '[fd12::1]', '[fe80::1]', '[::ffff:127.0.0.1]', '2130706433']) {
    await assert.rejects(pasteLink({ ...args, url: `https://${host}/a.mp3` }), { code: 'PRIVATE_ADDRESS' }, host);
  }
  const mixed = async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.0.9', family: 4 }];
  await assert.rejects(pasteLink({ ...args, lookup: mixed, url: 'https://evil.example/a.mp3' }), { code: 'PRIVATE_ADDRESS' });
  await assert.rejects(pasteLink({ ...args, lookup: async () => { throw new Error('ENOTFOUND'); }, url: 'https://nope.example/a.mp3' }), { code: 'DNS_FAILED' });
  assert.equal(http.calls.length, 0, 'nothing was requested');
  clean(dir);
});

test('pasteLink also refuses a redirect into the local network, and a name that later resolves there', async () => {
  const redirect = setup({ plan: (n, res) => { setImmediate(() => res.end()); return { status: 302, headers: { location: 'https://192.168.1.1/a.mp3' } }; } });
  await assert.rejects(pasteLink({ ...redirect.args, url: 'https://example.com/a.mp3' }), { code: 'PRIVATE_ADDRESS' });
  assert.equal(redirect.http.calls.length, 1);

  // The connect-time lookup handed to http.get answers the public address, then refuses a private one.
  const ok = setup();
  await pasteLink({ ...ok.args, url: 'https://example.com/a.mp3' });
  await new Promise((resolve) => ok.http.calls[0].opts.lookup('example.com', { all: true }, (err, list) => {
    assert.equal(err, null);
    assert.equal(list[0].address, '93.184.216.34');
    resolve();
  }));
  const flip = setup();
  let n = 0;
  const flipping = async () => (++n === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '10.0.0.7', family: 4 }]);
  await pasteLink({ ...flip.args, lookup: flipping, url: 'https://example.com/a.mp3' });
  await new Promise((resolve) => flip.http.calls[0].opts.lookup('example.com', {}, (err) => {
    assert.equal(err.code, 'PRIVATE_ADDRESS');
    resolve();
  }));
  clean(redirect.dir, ok.dir, flip.dir);
});

test('pasteLink downloads to <captureId>.<ext>, holds the capture, and leaves no .part', async () => {
  const { dir, args, captures } = setup();
  const id = await pasteLink({ ...args, url: 'https://cdn.example.com/sounds/Big%20Splash.MP3?x=1', creator: ' Ann ' });
  assert.equal(id, UUID);
  const held = captures.take(id);
  assert.equal(held.file, path.join(dir, `${UUID}.mp3`));
  assert.equal(fs.readFileSync(held.file, 'utf8'), 'DATA');
  assert.deepEqual(fs.readdirSync(dir), [`${UUID}.mp3`]);
  assert.deepEqual(held.suggested, {
    category: 'sfx', title: 'Big Splash', creator: 'Ann', licenceCode: 'unknown',
    pageUrl: 'https://cdn.example.com/sounds/Big%20Splash.MP3?x=1', siteId: 'link',
  });
  clean(dir);
});

test('pasteLink refuses non-media links and unknown categories without requesting anything', async () => {
  const { dir, args, http } = setup();
  await assert.rejects(pasteLink({ ...args, url: 'https://example.com/setup.exe' }), { code: 'NOT_MEDIA' });
  await assert.rejects(pasteLink({ ...args, url: 'https://example.com/page' }), { code: 'NOT_MEDIA' });
  await assert.rejects(pasteLink({ ...args, url: 'https://example.com/a.mp3', category: 'broll' }), { code: 'BAD_CATEGORY' });
  assert.equal(http.calls.length, 0);
  clean(dir);
});

test('pasteLink: a failed or oversized download leaves nothing behind', async () => {
  const big = setup({ plan: (n, res) => { setImmediate(() => res.end()); return { headers: { 'content-length': String(3 * 1024 ** 3) } }; } });
  await assert.rejects(pasteLink({ ...big.args, url: 'https://example.com/a.mp4' }), { code: 'FILE_TOO_LARGE' });
  assert.deepEqual(fs.readdirSync(big.dir), []);
  const bad = setup({ plan: (n, res) => { setImmediate(() => res.end()); return { status: 404 }; } });
  await assert.rejects(pasteLink({ ...bad.args, url: 'https://example.com/a.mp4' }), { code: 'HTTP_404' });
  assert.deepEqual(fs.readdirSync(bad.dir), []);
  assert.equal(bad.captures.size, 0);
  clean(big.dir, bad.dir);
});

test('a capture is gone after take', () => {
  const rm = [];
  const c = createCaptures({ sweepMs: 0, rm: (f) => rm.push(f) });
  const id = c.add('C:\\t\\a.mp3', { title: 'A' });
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(c.take(id), { file: 'C:\\t\\a.mp3', suggested: { title: 'A' } });
  assert.equal(c.take(id), null);
  assert.deepEqual(rm, [], 'taking hands the file over; it is not deleted');
});

test('an untaken capture expires after 1 h and its file is deleted', () => {
  let t = 1000;
  const rm = [];
  const c = createCaptures({ sweepMs: 0, now: () => t, rm: (f) => rm.push(f) });
  const id = c.add('a.mp3');
  t += 3600e3 - 1;
  c.sweep();
  assert.equal(c.size, 1);
  t += 1;
  c.sweep();
  assert.equal(c.size, 0);
  assert.deepEqual(rm, ['a.mp3']);
  assert.equal(c.take(id), null);
  const late = c.add('b.mp3');
  t += 3600e3;
  assert.equal(c.take(late), null, 'take also sees the expiry');
  assert.deepEqual(rm, ['a.mp3', 'b.mp3']);
});

test('at most 20 captures are held: the oldest is dropped and deleted', () => {
  const rm = [];
  const c = createCaptures({ sweepMs: 0, rm: (f) => rm.push(f) });
  const ids = Array.from({ length: 21 }, (_, i) => c.add(`f${i}.png`));
  assert.equal(c.size, 20);
  assert.deepEqual(rm, ['f0.png']);
  assert.equal(c.take(ids[0]), null);
  assert.equal(c.take(ids[20]).file, 'f20.png');
  assert.equal(c.add('x.png', {}, UUID), UUID);
});

test('address and name helpers', () => {
  for (const a of ['127.0.0.1', '127.255.0.1', '10.0.0.1', '172.16.0.1', '172.31.0.1', '192.168.0.1', '169.254.169.254', '0.0.0.0', '::1', '::', 'fc00::1', 'fdff::1', 'fe80::1', 'febf::1', '::ffff:10.0.0.1', '::ffff:7f00:1']) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '93.184.216.34', '2606:4700::1111', 'fec0::1', '::ffff:8.8.8.8']) assert.equal(isPrivateAddress(a), false, a);
  assert.equal(isPrivateHost('LocalHost.'), true);
  assert.equal(isPrivateHost('a.b.localhost'), true);
  assert.equal(isPrivateHost('localhost.example.com'), false);
  assert.equal(isPrivateHost('pixabay.com'), false);
});

test('file names: only <uuid>.<allowed ext>', () => {
  assert.equal(captureFileName(UUID, 'gif'), `${UUID}.gif`);
  assert.throws(() => captureFileName(UUID, 'exe'), { code: 'NOT_MEDIA' });
  assert.throws(() => captureFileName('..\\x', 'gif'), { code: 'NOT_MEDIA' });
  assert.equal(mediaExt('x.JPG'), 'jpg');
  assert.equal(mediaExt('x.mp3.exe'), '');
  assert.equal(mediaExt('noext'), '');
});
