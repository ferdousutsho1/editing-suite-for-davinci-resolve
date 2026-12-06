'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  sanitizeFilename, buildFilename, resolveDestination, projectBase, suiteFolder, binPath, buildShelfFilename,
} = require('../plugin/core/paths');
const { CATEGORIES } = require('../plugin/core/categories');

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

test('resolveDestination: override wins over everything, files go in Clip Grabber under it', () => {
  const dest = resolveDestination({
    projectName: 'My Project',
    projectMediaLocation: 'D:\\Media',
    override: 'E:\\Custom',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, 'E:\\Custom\\Clip Grabber');
});

test('resolveDestination: project media location, then project name, then Clip Grabber', () => {
  const dest = resolveDestination({
    projectName: 'My Project',
    projectMediaLocation: 'D:\\Media',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, 'D:\\Media\\My Project\\Clip Grabber');
});

test('resolveDestination: two projects sharing one media location get separate folders', () => {
  const a = resolveDestination({ projectName: 'Client A', projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' });
  const b = resolveDestination({ projectName: 'Client B', projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' });
  assert.notEqual(a, b);
});

test('resolveDestination: project names are sanitized as folder names', () => {
  const dest = resolveDestination({
    projectName: 'Ep. 1: "Pilot"?',
    projectMediaLocation: 'D:\\Media',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, path.join('D:\\Media', 'Ep. 1 Pilot', 'Clip Grabber'));
});

test('resolveDestination: no project open uses a No Project folder', () => {
  assert.equal(resolveDestination({ projectName: null, globalRoot: 'C:\\Root' }), path.join('C:\\Root', 'No Project', 'Clip Grabber'));
  assert.equal(
    resolveDestination({ projectName: undefined, projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' }),
    path.join('D:\\Media', 'No Project', 'Clip Grabber'),
  );
  assert.equal(resolveDestination({ projectName: '  ', globalRoot: 'C:\\Root' }), path.join('C:\\Root', 'No Project', 'Clip Grabber'));
});

test('resolveDestination: a binName is ignored (the bin no longer names the folder)', () => {
  const dest = resolveDestination({ projectName: 'P', projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root', binName: 'Stock' });
  assert.equal(dest, path.join('D:\\Media', 'P', 'Clip Grabber'));
});

test('resolveDestination: falls back to globalRoot/project', () => {
  const dest = resolveDestination({ projectName: 'My Project', globalRoot: 'C:\\Root' });
  assert.equal(dest, path.join('C:\\Root', 'My Project', 'Clip Grabber'));
});

test('resolveDestination: empty strings count as unset and project name is sanitized', () => {
  const dest = resolveDestination({
    projectName: 'My: Project?',
    projectMediaLocation: '',
    override: '',
    globalRoot: 'C:\\Root',
  });
  assert.equal(dest, path.join('C:\\Root', 'My Project', 'Clip Grabber'));
});

test('projectBase: an override is used as is, even a drive root', () => {
  assert.equal(projectBase({ projectName: 'P', projectMediaLocation: 'D:\\Media', override: 'E:\\', globalRoot: 'C:\\Root' }), 'E:\\');
});

test('projectBase: media location + project, else global root + project, else No Project', () => {
  assert.equal(projectBase({ projectName: 'P', projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' }), 'D:\\Media\\P');
  assert.equal(projectBase({ projectName: 'P', globalRoot: 'C:\\Root' }), 'C:\\Root\\P');
  assert.equal(projectBase({ globalRoot: 'C:\\Root' }), 'C:\\Root\\No Project');
  assert.equal(projectBase({ projectName: null, projectMediaLocation: 'D:\\Media', globalRoot: 'C:\\Root' }), 'D:\\Media\\No Project');
});

test('suiteFolder: Clip Grabber for b-roll, Open Shelf\\<folder> for the rest', () => {
  assert.equal(suiteFolder('E:\\', 'broll'), 'E:\\Clip Grabber');
  assert.equal(suiteFolder('E:\\', 'gif'), 'E:\\Open Shelf\\GIFs');
  assert.equal(suiteFolder('D:\\Media\\P', 'music'), 'D:\\Media\\P\\Open Shelf\\Music');
  assert.throws(() => suiteFolder('E:\\', 'nope'), /Unknown category/);
});

test('binPath: the Resolve bin path of a category', () => {
  assert.deepEqual(binPath('sfx'), ['Editing Suite', 'Open Shelf', 'SFX']);
  assert.deepEqual(binPath('broll'), ['Editing Suite', 'Clip Grabber']);
  assert.throws(() => binPath('nope'), /Unknown category/);
});

test('buildShelfFilename: title [source-id-rendition].ext, title sanitized', () => {
  assert.equal(buildShelfFilename('Whoosh: big/fast', 'freesound', '123', 'original', 'wav'), 'Whoosh big fast [freesound-123-original].wav');
  assert.equal(buildShelfFilename('Rain', 'pixabay', 'a1', 'mp3', '.mp3'), 'Rain [pixabay-a1-mp3].mp3');
});

test('CATEGORIES: frozen, the 7 ids with app, folder, bin and label', () => {
  assert.deepEqual(Object.keys(CATEGORIES), ['broll', 'music', 'sfx', 'video', 'image', 'gif', 'sticker']);
  assert.equal(Object.isFrozen(CATEGORIES), true);
  assert.equal(Object.isFrozen(CATEGORIES.broll), true);
  assert.deepEqual(CATEGORIES.broll, { id: 'broll', app: 'clip-grabber', folder: 'Clip Grabber', bin: 'Clip Grabber', label: 'B-roll' });
  assert.deepEqual(CATEGORIES.sticker, { id: 'sticker', app: 'open-shelf', folder: 'Stickers', bin: 'Stickers', label: 'Stickers' });
  assert.deepEqual(Object.values(CATEGORIES).map((c) => c.folder), ['Clip Grabber', 'Music', 'SFX', 'Videos', 'Images', 'GIFs', 'Stickers']);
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
