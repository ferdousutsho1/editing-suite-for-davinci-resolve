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
    noteSuiteTags: (id, tags) => { calls.note.push([id, tags]); },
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
