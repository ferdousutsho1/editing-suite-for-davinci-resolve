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

test('resolveDestination: project media location plus bin name', () => {
  const dest = resolveDestination({
    projectName: 'My Project',
    projectMediaLocation: 'D:\\Media',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, path.join('D:\\Media', 'YouTube B-Roll'));
  assert.equal(dest, 'D:\\Media\\YouTube B-Roll');
});

test('resolveDestination: custom bin name', () => {
  const dest = resolveDestination({
    projectName: 'P',
    projectMediaLocation: 'D:\\Media',
    globalRoot: 'C:\\Root',
    binName: 'Stock',
  });
  assert.equal(dest, path.join('D:\\Media', 'Stock'));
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
