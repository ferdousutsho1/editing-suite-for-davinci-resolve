'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { renameTag } = require('../plugin/core/tags');
const { DEFAULTS } = require('../plugin/core/settings');

function fakeLibrary(entries) {
  const list = entries.map((e) => ({ ...e, tags: [...e.tags] }));
  const calls = [];
  return {
    calls,
    entries: () => JSON.parse(JSON.stringify(list)),
    setTags(id, tags) {
      calls.push([id, tags]);
      list.find((e) => e.id === id).tags = tags;
    },
    tagsOf: (id) => list.find((e) => e.id === id).tags,
  };
}

test('renameTag rewrites settings.tags, categoryTags and the library entries that have the tag', () => {
  const settings = DEFAULTS('C:\\Docs');
  const library = fakeLibrary([
    { id: 'a', tags: ['SFX', 'boom'] },
    { id: 'b', tags: ['b-roll'] },
    { id: 'c', tags: ['sfx'] },
  ]);
  const out = renameTag(settings, library, 'SFX', 'Sound FX');
  assert.deepEqual(out.tags, ['B-roll', 'BGM', 'Sound FX', 'Stock Video', 'Stock Image', 'GIF', 'Sticker']);
  assert.deepEqual(out.categoryTags.sfx, ['Sound FX']);
  assert.deepEqual(out.categoryTags.broll, ['B-roll']);
  assert.deepEqual(library.tagsOf('a'), ['Sound FX', 'boom']);
  assert.deepEqual(library.tagsOf('c'), ['Sound FX']); // case-insensitive match
  assert.deepEqual(library.tagsOf('b'), ['b-roll']);
  assert.deepEqual(library.calls.map((c) => c[0]), ['a', 'c']);
  // the input settings object is not mutated
  assert.deepEqual(settings.categoryTags.sfx, ['SFX']);
});

test('renameTag merges into an existing tag instead of duplicating it', () => {
  const settings = { tags: ['A', 'B'], categoryTags: { broll: ['A', 'B'] } };
  const library = fakeLibrary([{ id: 'a', tags: ['A', 'B'] }]);
  const out = renameTag(settings, library, 'A', 'b');
  assert.deepEqual(out.tags, ['b']);
  assert.deepEqual(out.categoryTags.broll, ['b']);
  assert.deepEqual(library.tagsOf('a'), ['b']);
});

test('renameTag with an unknown tag changes nothing', () => {
  const settings = DEFAULTS('C:\\Docs');
  const library = fakeLibrary([{ id: 'a', tags: ['x'] }]);
  const out = renameTag(settings, library, 'nope', 'y');
  assert.deepEqual(out, settings);
  assert.deepEqual(library.calls, []);
});

test('renameTag rejects an empty or over-long new name', () => {
  const settings = DEFAULTS('C:\\Docs');
  const library = fakeLibrary([]);
  assert.throws(() => renameTag(settings, library, 'SFX', '  '), /Invalid tags/);
  assert.throws(() => renameTag(settings, library, 'SFX', 'x'.repeat(41)), /Invalid tags/);
});
