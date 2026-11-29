'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { sanitizeFilename, buildFilename, resolveDestination } = require('../plugin/core/paths');

test('sanitizeFilename: replaces illegal characters and collapses whitespace', () => {
  assert.equal(sanitizeFilename('What: is "this"? <ok>/\\|*'), 'What is this ok');
});

test('sanitizeFilename: control characters become spaces', () => {
  assert.equal(sanitizeFilename('a\u0001b\tc'), 'a b c');
});

test('sanitizeFilename: reserved Windows names get a prefix', () => {
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('com3'), '_com3');
  assert.equal(sanitizeFilename('LPT9'), '_LPT9');
  assert.equal(sanitizeFilename('CONSOLE'), 'CONSOLE');
});

test('sanitizeFilename: strips trailing dots and spaces', () => {
  assert.equal(sanitizeFilename('name...'), 'name');
  assert.equal(sanitizeFilename('name. . '), 'name');
});

test('sanitizeFilename: truncates to 120 characters', () => {
  assert.equal(sanitizeFilename('a'.repeat(300)).length, 120);
});

test('sanitizeFilename: keeps emoji and unicode', () => {
  assert.equal(sanitizeFilename('\u{1F3AC} Drone'), '\u{1F3AC} Drone');
});

test('sanitizeFilename: empty result becomes clip', () => {
  assert.equal(sanitizeFilename(''), 'clip');
  assert.equal(sanitizeFilename('???'), 'clip');
  assert.equal(sanitizeFilename('...'), 'clip');
  assert.equal(sanitizeFilename(undefined), 'clip');
});

test('buildFilename: title, video id and height', () => {
  assert.equal(buildFilename('Drone: Lisbon', 'abc123def45', 1080), 'Drone Lisbon [abc123def45] 1080p.mp4');
});

test('resolveDestination: override wins over everything', () => {
  const dest = resolveDestination({
    projectName: 'My Project',
    projectMediaLocation: 'D:\\Media',
    override: 'E:\\Custom',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, 'E:\\Custom');
});

test('resolveDestination: project media location, then project name, then bin name', () => {
  const dest = resolveDestination({
    projectName: 'My Project',
    projectMediaLocation: 'D:\\Media',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, path.join('D:\\Media', 'My Project', 'YouTube B-Roll'));
  assert.equal(dest, 'D:\\Media\\My Project\\YouTube B-Roll');
});

test('resolveDestination: two projects sharing one media location get separate folders', () => {
  const a = resolveDestination({ projectName: 'Client A', projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' });
  const b = resolveDestination({ projectName: 'Client B', projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' });
  assert.notEqual(a, b);
});

test('resolveDestination: project and bin names are sanitized as folder names', () => {
  const dest = resolveDestination({
    projectName: 'Ep. 1: "Pilot"?',
    projectMediaLocation: 'D:\\Media',
    globalRoot: 'C:\\Root',
    binName: 'CON',
  });
  assert.equal(dest, path.join('D:\\Media', 'Ep. 1 Pilot', '_CON'));
});

test('resolveDestination: no project open uses a No Project folder', () => {
  assert.equal(resolveDestination({ projectName: null, globalRoot: 'C:\\Root' }), path.join('C:\\Root', 'No Project'));
  assert.equal(
    resolveDestination({ projectName: undefined, projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' }),
    path.join('D:\\Media', 'No Project', 'YouTube B-Roll'),
  );
  assert.equal(resolveDestination({ projectName: '  ', globalRoot: 'C:\\Root' }), path.join('C:\\Root', 'No Project'));
});

test('resolveDestination: custom bin name', () => {
  const dest = resolveDestination({
    projectName: 'P',
    projectMediaLocation: 'D:\\Media',
    globalRoot: 'C:\\Root',
    binName: 'Stock',
  });
  assert.equal(dest, path.join('D:\\Media', 'P', 'Stock'));
});

test('resolveDestination: falls back to globalRoot/project', () => {
  const dest = resolveDestination({ projectName: 'My Project', globalRoot: 'C:\\Root' });
  assert.equal(dest, path.join('C:\\Root', 'My Project'));
});

test('resolveDestination: empty strings count as unset and project name is sanitized', () => {
  const dest = resolveDestination({
    projectName: 'My: Project?',
    projectMediaLocation: '',
    override: '',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, path.join('C:\\Root', 'My Project'));
});

test('ensureDir: an existing folder (even a drive root) is left alone', () => {
  const { ensureDir } = require('../plugin/core/paths');
  const made = [];
  const fakeFs = { existsSync: () => true, mkdirSync: (p, o) => made.push([p, o]) };
  ensureDir('E:\\', fakeFs);
  assert.deepEqual(made, []);
});

test('ensureDir: a missing folder is created recursively', () => {
  const { ensureDir } = require('../plugin/core/paths');
  const made = [];
  const fakeFs = { existsSync: () => false, mkdirSync: (p, o) => made.push([p, o]) };
  ensureDir('E:\\B-roll\\Project', fakeFs);
  assert.deepEqual(made, [['E:\\B-roll\\Project', { recursive: true }]]);
});

test('ensureDir: a missing drive root gives a clear error', () => {
  const { ensureDir } = require('../plugin/core/paths');
  const fakeFs = { existsSync: () => false, mkdirSync: () => { throw new Error('EPERM'); } };
  assert.throws(() => ensureDir('Q:\\', fakeFs), /Q:\\ isn't available/);
});

test('ensureDir: the real drive root of this checkout does not throw', () => {
  const { ensureDir } = require('../plugin/core/paths');
  ensureDir(path.parse(process.cwd()).root);
});
