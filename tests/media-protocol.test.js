'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  MEDIA_SCHEME,
  MEDIA_PRIVILEGES,
  MIME_TYPES,
  parseRange,
  createMediaRegistry,
  handleMediaRequest,
  createProtocolHandler,
} = require('../plugin/core/media-protocol');

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-media-'));
  const done = () => fs.rmSync(dir, { recursive: true, force: true });
  let result;
  try {
    result = fn(dir);
  } catch (e) {
    done();
    throw e;
  }
  if (result && typeof result.then === 'function') return result.finally(done);
  done();
  return result;
}

async function readAll(body) {
  if (!body) return Buffer.alloc(0);
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

const req = (id, range) => ({
  url: `es-media://file/${id}`,
  headers: range === undefined ? {} : { Range: range },
});

test('scheme constants', () => {
  assert.equal(MEDIA_SCHEME, 'es-media');
  assert.deepEqual(MEDIA_PRIVILEGES, { standard: true, secure: true, stream: true, supportFetchAPI: true });
  assert.equal(MIME_TYPES['.mp4'], 'video/mp4');
  assert.equal(MIME_TYPES['.jpg'], 'image/jpeg');
  assert.equal(MIME_TYPES['.json'], 'application/json');
});

test('parseRange cases', () => {
  assert.deepEqual(parseRange('bytes=0-', 1000), { start: 0, end: 999 });
  assert.deepEqual(parseRange('bytes=100-199', 1000), { start: 100, end: 199 });
  assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=900-5000', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=-5000', 1000), { start: 0, end: 999 });
  assert.equal(parseRange('bytes=1000-', 1000), 'unsatisfiable');
  assert.equal(parseRange('bytes=2000-3000', 1000), 'unsatisfiable');
  assert.equal(parseRange('bytes=-0', 1000), 'unsatisfiable');
  assert.equal(parseRange('bytes=0-', 0), 'unsatisfiable');
  assert.equal(parseRange('bytes=abc', 1000), null);
  assert.equal(parseRange(undefined, 1000), null);
  assert.equal(parseRange('', 1000), null);
  assert.equal(parseRange('bytes=0-1,5-6', 1000), null);
  assert.equal(parseRange('bytes=5-2', 1000), null);
  assert.equal(parseRange('items=0-5', 1000), null);
  assert.equal(parseRange('bytes=-', 1000), null);
});

test('registry: same path in different case gives the same id; unknown id resolves to null', () => {
  const reg = createMediaRegistry({ exists: () => true });
  const a = reg.idFor('C:\\Media\\Clip.mp4');
  const b = reg.idFor('c:\\media\\clip.MP4');
  assert.equal(a, b);
  assert.match(a, /^[a-f0-9]{32}$/);
  assert.notEqual(a, reg.idFor('C:\\Media\\Other.mp4'));
  assert.equal(reg.resolve('0'.repeat(32)), null);
  assert.equal(reg.resolve(undefined), null);
});

test('registry: register/resolve round trip, exists gate, clear', () => {
  let present = true;
  const reg = createMediaRegistry({ exists: () => present });
  const p = path.resolve('some', 'dir', 'clip.mp4');
  const id = reg.register(p);
  assert.equal(id, reg.idFor(p));
  assert.equal(reg.resolve(id), p);
  present = false;
  assert.equal(reg.resolve(id), null);
  present = true;
  reg.clear();
  assert.equal(reg.resolve(id), null);
});

test('handleMediaRequest: no Range gives 200 with the whole file', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'clip.mp4');
    fs.writeFileSync(file, Buffer.alloc(1000, 7));
    const reg = createMediaRegistry();
    const id = reg.register(file);
    const res = await handleMediaRequest(req(id), reg, { fs });
    assert.equal(res.status, 200);
    assert.equal(res.headers['Content-Length'], '1000');
    assert.equal(res.headers['Accept-Ranges'], 'bytes');
    assert.equal(res.headers['Content-Type'], 'video/mp4');
    assert.equal((await readAll(res.body)).length, 1000);
  }));

test('handleMediaRequest: Range gives 206 with the right slice', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'clip.mp4');
    fs.writeFileSync(file, Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)));
    const reg = createMediaRegistry();
    const id = reg.register(file);
    const res = await handleMediaRequest(req(id, 'bytes=10-19'), reg, { fs });
    assert.equal(res.status, 206);
    assert.equal(res.headers['Content-Range'], 'bytes 10-19/1000');
    assert.equal(res.headers['Content-Length'], '10');
    assert.equal(res.headers['Accept-Ranges'], 'bytes');
    const body = await readAll(res.body);
    assert.deepEqual([...body], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  }));

test('handleMediaRequest: header lookup is case-insensitive for plain header objects', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'clip.mp4');
    fs.writeFileSync(file, Buffer.alloc(1000));
    const reg = createMediaRegistry();
    const id = reg.register(file);
    const res = await handleMediaRequest({ url: `es-media://file/${id}`, headers: { range: 'bytes=0-9' } }, reg, { fs });
    assert.equal(res.status, 206);
    // and a real Headers instance
    const res2 = await handleMediaRequest(
      { url: `es-media://file/${id}`, headers: new Headers({ Range: 'bytes=0-9' }) }, reg, { fs });
    assert.equal(res2.status, 206);
  }));

test('handleMediaRequest: unsatisfiable Range gives 416', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'clip.mp4');
    fs.writeFileSync(file, Buffer.alloc(1000));
    const reg = createMediaRegistry();
    const id = reg.register(file);
    const res = await handleMediaRequest(req(id, 'bytes=2000-'), reg, { fs });
    assert.equal(res.status, 416);
    assert.equal(res.headers['Content-Range'], 'bytes */1000');
    assert.equal(res.body, null);
  }));

test('handleMediaRequest: content types by extension', () =>
  withDir(async (dir) => {
    const reg = createMediaRegistry();
    const types = { 'a.jpg': 'image/jpeg', 'a.json': 'application/json', 'a.bin': 'application/octet-stream', 'a.MP4': 'video/mp4' };
    for (const [name, type] of Object.entries(types)) {
      const f = path.join(dir, name);
      fs.writeFileSync(f, 'x');
      const res = await handleMediaRequest(req(reg.register(f)), reg, { fs });
      assert.equal(res.headers['Content-Type'], type, name);
      await res.body.cancel();
    }
  }));

test('handleMediaRequest: unknown, missing and malformed targets give 404', () =>
  withDir(async (dir) => {
    const reg = createMediaRegistry();
    let res = await handleMediaRequest(req('a'.repeat(32)), reg, { fs });
    assert.equal(res.status, 404);
    assert.equal(res.body, null);

    const file = path.join(dir, 'gone.mp4');
    fs.writeFileSync(file, 'x');
    const id = reg.register(file);
    fs.rmSync(file);
    res = await handleMediaRequest(req(id), reg, { fs });
    assert.equal(res.status, 404);

    // a directory registered under an id is not servable
    const sub = path.join(dir, 'sub');
    fs.mkdirSync(sub);
    res = await handleMediaRequest(req(reg.register(sub)), reg, { fs });
    assert.equal(res.status, 404);

    const good = path.join(dir, 'ok.mp4');
    fs.writeFileSync(good, 'x');
    const goodId = reg.register(good);
    const bad = [
      `es-media://other/${goodId}`,
      `es-media://file/${goodId}/extra`,
      `es-media://file/${goodId}x`,
      `es-media://file/${goodId.toUpperCase()}`,
      `es-media://file/..%2F..%2Fsecret`,
      `es-media://file/`,
      `es-media://file`,
      'not a url',
      '',
    ];
    for (const url of bad) {
      res = await handleMediaRequest({ url, headers: {} }, reg, { fs });
      assert.equal(res.status, 404, url);
    }
    res = await handleMediaRequest({ url: `es-media://file/${goodId}`, headers: {} }, reg, { fs });
    assert.equal(res.status, 200);
    await res.body.cancel();
  }));

test('handleMediaRequest: empty file serves 200 with no body', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'empty.mp4');
    fs.writeFileSync(file, '');
    const reg = createMediaRegistry();
    const res = await handleMediaRequest(req(reg.register(file)), reg, { fs });
    assert.equal(res.status, 200);
    assert.equal(res.headers['Content-Length'], '0');
    assert.equal(res.body, null);
  }));

test('handleMediaRequest: HEAD returns headers without a body', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'clip.mp4');
    fs.writeFileSync(file, Buffer.alloc(1000));
    const reg = createMediaRegistry();
    const res = await handleMediaRequest({ ...req(reg.register(file)), method: 'HEAD' }, reg, { fs });
    assert.equal(res.status, 200);
    assert.equal(res.headers['Content-Length'], '1000');
    assert.equal(res.body, null);
  }));

test('cancelling the body closes the underlying file descriptor', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'big.mp4');
    fs.writeFileSync(file, Buffer.alloc(5 * 1024 * 1024, 1));
    const reg = createMediaRegistry();
    const id = reg.register(file);
    const streams = [];
    // The stream comes from the FileHandle opened for the request.
    const spyFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async open(...args) {
          const fh = await fs.promises.open(...args);
          const create = fh.createReadStream.bind(fh);
          fh.createReadStream = (...a) => {
            const s = create(...a);
            streams.push(s);
            return s;
          };
          return fh;
        },
      },
    };
    const res = await handleMediaRequest(req(id), reg, { fs: spyFs });
    assert.equal(streams.length, 1);
    const reader = res.body.getReader();
    await reader.read();
    await reader.cancel();
    const deadline = Date.now() + 2000;
    while (!streams[0].closed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(streams[0].closed, true);
    assert.equal(streams[0].destroyed, true);
  }));

test('a file deleted after the registry check gives 404 (open first, then stat)', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'gone.mp4');
    // The registry still believes the file exists: the deletion lands between resolve and open.
    const reg = createMediaRegistry({ exists: () => true });
    const id = reg.register(file);
    const res = await handleMediaRequest(req(id), reg, { fs });
    assert.equal(res.status, 404);
    assert.equal(res.body, null);
  }));

test('the file is opened once and the handle is closed when nothing is streamed', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'a.mp4');
    fs.writeFileSync(file, Buffer.alloc(100));
    const reg = createMediaRegistry();
    const id = reg.register(file);
    const handles = [];
    const spyFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async open(...args) {
          const fh = await fs.promises.open(...args);
          handles.push(fh);
          return fh;
        },
        stat() { throw new Error('stat by path must not be used'); },
      },
    };
    let res = await handleMediaRequest({ ...req(id), method: 'HEAD' }, reg, { fs: spyFs });
    assert.equal(res.status, 200);
    res = await handleMediaRequest(req(id, 'bytes=500-'), reg, { fs: spyFs });
    assert.equal(res.status, 416);
    assert.equal(handles.length, 2);
    // A closed FileHandle has fd -1.
    for (const fh of handles) assert.equal(fh.fd, -1);
  }));

test('createProtocolHandler wraps the result in a Response for protocol.handle', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'a.mp4');
    fs.writeFileSync(file, Buffer.from(Array.from({ length: 100 }, (_, i) => i)));
    const reg = createMediaRegistry();
    const id = reg.register(file);
    const handler = createProtocolHandler(reg, { fs });
    const res = await handler(new Request(`es-media://file/${id}`, { headers: { Range: 'bytes=10-19' } }));
    assert.ok(res instanceof Response);
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('Content-Range'), 'bytes 10-19/100');
    assert.equal(res.headers.get('Content-Type'), 'video/mp4');
    assert.deepEqual([...Buffer.from(await res.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    const missing = await handler(new Request(`es-media://file/${'b'.repeat(32)}`));
    assert.equal(missing.status, 404);
  }));

test('registry: unregister makes an id unknown (case-insensitively); unknown paths are a no-op', () => {
  const reg = createMediaRegistry({ exists: () => true });
  const id = reg.register('D:/Clips/A.mp4');
  assert.equal(reg.unregister('d:/clips/a.MP4'), true);
  assert.equal(reg.resolve(id), null);
  assert.equal(reg.unregister('D:/never.mp4'), false);
  // registering again brings back the same id
  assert.equal(reg.register('D:/Clips/A.mp4'), id);
});

test('MIME types cover what Open Shelf files: .mov is video/quicktime', () => {
  const { mimeFor } = require('../plugin/core/media-protocol');
  assert.equal(mimeFor('C:\a\clip.mov'), 'video/quicktime');
  assert.equal(mimeFor('C:\a\clip.MOV'), 'video/quicktime');
  assert.equal(mimeFor('a.wav'), 'audio/wav');
  assert.equal(mimeFor('a.mp3'), 'audio/mpeg');
  assert.equal(mimeFor('a.flac'), 'audio/flac');
  assert.equal(mimeFor('a.png'), 'image/png');
  assert.equal(mimeFor('a.gif'), 'image/gif');
  assert.equal(mimeFor('a.webp'), 'image/webp');
  assert.equal(MIME_TYPES['.mp4'], 'video/mp4');
});
