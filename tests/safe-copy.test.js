'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { copyNoOverwrite, placeWithoutOverwrite } = require('../plugin/core/safe-copy');

const { COPYFILE_EXCL } = fs.constants;

// An in-memory fs: copyFile honours COPYFILE_EXCL, link never replaces a name.
function fakeFs({ files = [], linkError, onCopy } = {}) {
  const have = new Set(files);
  const calls = { copyFile: [], link: [], unlink: [] };
  return {
    have,
    calls,
    copyFile: async (from, to, mode) => {
      calls.copyFile.push([from, to, mode]);
      if (mode && have.has(to)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      if (onCopy) onCopy(have, to);
      have.add(to);
    },
    link: async (from, to) => {
      calls.link.push([from, to]);
      if (linkError) throw Object.assign(new Error(linkError), { code: linkError });
      if (have.has(to)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      have.add(to);
    },
    unlink: async (p) => { calls.unlink.push(p); have.delete(p); },
  };
}

test('copyNoOverwrite copies to <target>.part, links it into place and removes the .part', async () => {
  const f = fakeFs({ files: ['A'] });
  await copyNoOverwrite(f, 'A', 'B');
  assert.deepEqual(f.calls.copyFile, [['A', 'B.part', undefined]]);
  assert.deepEqual(f.calls.link, [['B.part', 'B']]);
  assert.deepEqual(f.calls.unlink, ['B.part']);
  assert.deepEqual([...f.have].sort(), ['A', 'B']);
});

test('a target that appears during the copy is kept, never overwritten', async () => {
  const f = fakeFs({ files: ['A'], onCopy: (have) => have.add('B') });
  await copyNoOverwrite(f, 'A', 'B');
  assert.equal(f.calls.copyFile.filter((c) => c[1] === 'B').length, 0);
  assert.equal(f.have.has('B.part'), false);
});

test('without hard links it falls back to an exclusive copy, which also keeps an existing target', async () => {
  const f = fakeFs({ files: ['A'], linkError: 'ENOTSUP' });
  await copyNoOverwrite(f, 'A', 'B');
  assert.deepEqual(f.calls.copyFile[1], ['B.part', 'B', COPYFILE_EXCL]);
  assert.ok(f.have.has('B'));
  assert.equal(f.have.has('B.part'), false);
  const g = fakeFs({ files: ['P', 'B'], linkError: 'EPERM' });
  await placeWithoutOverwrite(g, 'P', 'B');
  assert.equal(g.calls.copyFile.length, 1, 'tried once, EEXIST is fine');
});

test('a failed copy removes the .part and rejects', async () => {
  const f = fakeFs({ files: ['A'] });
  f.copyFile = async (from, to) => { f.calls.copyFile.push([from, to]); f.have.add(to); throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  await assert.rejects(copyNoOverwrite(f, 'A', 'B'), /disk full/);
  assert.equal(f.have.has('B.part'), false);
  assert.equal(f.have.has('B'), false);
});

test('copyNoOverwrite on the real file system', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-safecopy-'));
  try {
    const a = path.join(dir, 'a.mp4');
    const b = path.join(dir, 'b.mp4');
    fs.writeFileSync(a, 'new');
    const real = { copyFile: fs.promises.copyFile, link: fs.promises.link, unlink: fs.promises.unlink };
    await copyNoOverwrite(real, a, b);
    assert.equal(fs.readFileSync(b, 'utf8'), 'new');
    fs.writeFileSync(b, 'old');
    await copyNoOverwrite(real, a, b);
    assert.equal(fs.readFileSync(b, 'utf8'), 'old', 'an existing file is never replaced');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.mp4', 'b.mp4']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
