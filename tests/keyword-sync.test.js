'use strict';

const test = require('node:test');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createKeywordSync } = require('../plugin/core/keyword-sync');

const A = { id: 'a', path: path.join('D:', 'proj', 'Clip Grabber', 'a.mp4'), tags: ['B-roll', 'rain'], suiteTagHistory: ['old'] };
const B = { id: 'b', path: path.join('D:', 'proj', 'Clip Grabber', 'b.mp4'), tags: ['B-roll'], suiteTagHistory: [] };

function setup({ entries = [A, B], clips, projectName = 'Proj', syncImpl } = {}) {
  const calls = { find: [], sync: [], note: [] };
  const library = {
    entries: () => entries.map((e) => ({ ...e })),
    get: (id) => { const e = entries.find((x) => x.id === id); return e ? { ...e } : null; },
    noteSuiteTagsMany: (notes) => { calls.note.push(...notes.map((n) => [n.id, n.tags])); },
  };
  const bridge = {
    findClipsUnder: async (bin) => { calls.find.push(bin); return clips; },
    syncKeywords: async (item, o) => { calls.sync.push([item, o]); return syncImpl ? syncImpl(item) : true; },
  };
  const sync = createKeywordSync({ bridge, library, getProjectName: async () => projectName });
  return { sync, calls };
}

test('syncOpenProject updates only the clips whose path is in the library', async () => {
  const { sync, calls } = setup({
    clips: [
      { item: 'i-a', filePath: 'd:/proj/clip grabber/A.mp4' },
      { item: 'i-other', filePath: path.join('D:', 'elsewhere', 'other.mp4') },
      { item: 'i-none', filePath: null },
      { item: 'i-b', filePath: B.path },
    ],
  });
  assert.deepEqual(await sync.syncOpenProject(), { updated: 2 });
  assert.deepEqual(calls.find, [['Editing Suite']]);
  assert.deepEqual(calls.sync.map((c) => c[0]), ['i-a', 'i-b']);
  assert.deepEqual(calls.sync[0][1], { add: ['B-roll', 'rain'], owned: ['old', 'B-roll', 'rain'] });
  assert.deepEqual(calls.note, [['a', ['B-roll', 'rain']], ['b', ['B-roll']]]);
});

test('one clip failing does not stop the rest, and only written clips count', async () => {
  const { sync, calls } = setup({
    clips: [{ item: 'i-a', filePath: A.path }, { item: 'i-b', filePath: B.path }],
    syncImpl: (item) => { if (item === 'i-a') throw new Error('boom'); return true; },
  });
  const orig = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await sync.syncOpenProject(), { updated: 1 });
  } finally {
    console.error = orig;
  }
  assert.deepEqual(calls.sync.map((c) => c[0]), ['i-a', 'i-b']);
});

test('a clip whose Keywords could not be written is not counted', async () => {
  const { sync, calls } = setup({ clips: [{ item: 'i-a', filePath: A.path }], syncImpl: () => false });
  assert.deepEqual(await sync.syncOpenProject(), { updated: 0 });
  assert.deepEqual(calls.note, [], 'tags Resolve rejected are not recorded as written');
});

test('no open project: nothing is read or written', async () => {
  const { sync, calls } = setup({ clips: [], projectName: null });
  assert.deepEqual(await sync.syncOpenProject(), { updated: 0 });
  assert.equal(await sync.syncEntry('a'), false);
  assert.equal(calls.find.length, 0);
});

test('syncEntry writes one entry\'s tags onto its Resolve clips', async () => {
  const { sync, calls } = setup({
    clips: [{ item: 'i-a', filePath: A.path }, { item: 'i-b', filePath: B.path }],
  });
  assert.equal(await sync.syncEntry('a'), true);
  assert.deepEqual(calls.sync.map((c) => c[0]), ['i-a']);
  assert.deepEqual(calls.note, [['a', ['B-roll', 'rain']]]);
});

test('syncEntry is false for an unknown entry, one not in the project, or a failed write', async () => {
  const s1 = setup({ clips: [{ item: 'i-b', filePath: B.path }] });
  assert.equal(await s1.sync.syncEntry('a'), false, 'not in the project');
  assert.equal(await s1.sync.syncEntry('nope'), false, 'unknown');
  const s2 = setup({ clips: [{ item: 'i-a', filePath: A.path }], syncImpl: () => false });
  assert.equal(await s2.sync.syncEntry('a'), false, 'write failed');
});

test('a whole-project sync of 200 clips writes library.json at most once', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { createLibrary } = require('../plugin/core/library');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-ksync-'));
  try {
    const library = createLibrary(dir, { exists: () => true });
    const clips = [];
    for (let i = 0; i < 200; i++) {
      const p = path.join(dir, 'Clip Grabber', `c${i}.mp4`);
      library.add({ path: p, tags: ['B-roll', 'tag' + i] });
      clips.push({ item: 'i' + i, filePath: p });
    }
    const real = fs.writeFileSync;
    let saves = 0;
    t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
      if (String(file).endsWith('library.json.tmp')) saves++;
      return real.call(fs, file, ...rest);
    });
    const bridge = { findClipsUnder: async () => clips, syncKeywords: async () => true };
    const sync = createKeywordSync({ bridge, library, getProjectName: async () => 'Proj' });
    assert.deepEqual(await sync.syncOpenProject(), { updated: 200 });
    assert.ok(saves <= 1, `saves: ${saves}`);
    assert.deepEqual(library.findByPath(clips[7].filePath).suiteTagHistory, ['B-roll', 'tag7']);
    // A second sync changes nothing and writes nothing.
    assert.deepEqual(await sync.syncOpenProject(), { updated: 200 });
    assert.ok(saves <= 1, `saves after an unchanged sync: ${saves}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
