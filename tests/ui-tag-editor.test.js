'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTagModel } = require('../plugin/ui/apps/clip-grabber/tag-editor');

test('a save shows the new tags at once and keeps the stored result', () => {
  const m = createTagModel(['a']);
  const t = m.begin(['a', 'b']);
  assert.deepEqual(m.shown(), ['a', 'b']);
  assert.deepEqual(m.stored(), ['a']);
  assert.deepEqual(m.succeed(t, ['a', 'b']), { render: true, latest: true });
  assert.deepEqual(m.stored(), ['a', 'b']);
});

test('the store echoing the same list during a save changes nothing (the save still finishes)', () => {
  // store.updateSettings notifies subscribers (fill -> set) before the save promise resolves.
  const m = createTagModel(['a']);
  const t = m.begin(['a', 'b']);
  assert.equal(m.set(['a', 'b']), false, 'same list as shown: no-op');
  assert.deepEqual(m.succeed(t, ['a', 'b']), { render: true, latest: true });
});

test('a refused save goes back to the last stored tags', () => {
  const m = createTagModel(['a']);
  const t = m.begin(['a', 'x'.repeat(41)]);
  assert.deepEqual(m.fail(t), { render: true, latest: true });
  assert.deepEqual(m.shown(), ['a']);
});

test('a second save that fails reverts to what the first one stored, not to its optimistic list', () => {
  const m = createTagModel(['a']);
  const t1 = m.begin(['a', 'b']);
  const t2 = m.begin(['a', 'b', 'bad']);
  assert.deepEqual(m.succeed(t1, ['a', 'b']), { render: false, latest: false }, 'a later save is still running');
  assert.deepEqual(m.fail(t2), { render: true, latest: true });
  assert.deepEqual(m.shown(), ['a', 'b']);
});

test('a second save that fails before the first finishes: the first one, settling last, decides', () => {
  const m = createTagModel(['a']);
  const t1 = m.begin(['a', 'b']);
  const t2 = m.begin(['a', 'b', 'bad']);
  m.fail(t2);
  assert.deepEqual(m.shown(), ['a']);
  assert.deepEqual(m.succeed(t1, ['a', 'b']), { render: true, latest: false });
  assert.deepEqual(m.shown(), ['a', 'b']);
});

test('an older failure never overrides a newer save', () => {
  const m = createTagModel([]);
  const t1 = m.begin(['bad']);
  const t2 = m.begin(['ok']);
  assert.deepEqual(m.succeed(t2, ['ok']), { render: true, latest: true });
  assert.deepEqual(m.fail(t1), { render: false, latest: false });
  assert.deepEqual(m.shown(), ['ok']);
});

test('set: a different list replaces the chips and outdates saves in flight; force always replaces', () => {
  const m = createTagModel(['a']);
  const t = m.begin(['a', 'b']);
  assert.equal(m.set(['z']), true);
  assert.deepEqual(m.succeed(t, ['a', 'b']), { render: false, latest: false });
  assert.deepEqual(m.shown(), ['z']);
  assert.equal(m.set(['z'], { force: true }), true, 'another clip with the same tags');
  assert.equal(m.set(['z']), false);
});
