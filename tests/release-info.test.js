'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const info = require('../plugin/core/release-info');

test('constants point at the public repo', () => {
  assert.equal(info.OWNER, 'ferdousutsho1');
  assert.equal(info.REPO, 'editing-suite-for-davinci-resolve');
  assert.equal(info.LATEST_URL, undefined);
  assert.equal(info.LATEST_MANIFEST_URL, 'https://github.com/ferdousutsho1/editing-suite-for-davinci-resolve/releases/latest/download/latest.json');
  assert.equal(info.RELEASES_PAGE, 'https://github.com/ferdousutsho1/editing-suite-for-davinci-resolve/releases');
});

test('release download and tag URLs are built from the version', () => {
  assert.equal(info.releaseAssetUrl('1.2.0', 'EditingSuite-Setup-1.2.0.exe'),
    'https://github.com/ferdousutsho1/editing-suite-for-davinci-resolve/releases/download/v1.2.0/EditingSuite-Setup-1.2.0.exe');
  assert.equal(info.releaseTagUrl('1.2.0'), 'https://github.com/ferdousutsho1/editing-suite-for-davinci-resolve/releases/tag/v1.2.0');
});

test('parseVersion accepts X.Y.Z with an optional v and rejects the rest', () => {
  assert.deepEqual(info.parseVersion('v1.2.3'), [1, 2, 3]);
  assert.deepEqual(info.parseVersion('1.0.0'), [1, 0, 0]);
  for (const bad of ['1.0.0-beta', '1.0', '', null]) assert.equal(info.parseVersion(bad), null, String(bad));
});

test('compareVersions orders numerically', () => {
  assert.equal(info.compareVersions('1.0.10', '1.0.9'), 1);
  assert.equal(info.compareVersions('v1.0.0', '1.0.0'), 0);
  assert.equal(info.compareVersions('0.9.9', '1.0.0'), -1);
});

test('currentVersion is the plugin package version', () => {
  assert.equal(info.currentVersion(), require('../plugin/package.json').version);
});

test('pluginDir is the plugin folder', () => {
  assert.equal(info.pluginDir(), path.resolve(__dirname, '..', 'plugin'));
});

const INSTALLED = 'C:\\ProgramData\\x';

test('isDevInstall: a junction (not a symlink to lstat) is a dev install', () => {
  const junction = {
    lstatSync: () => ({ isSymbolicLink: () => false }),
    realpathSync: () => 'G:\\repo\\plugin',
  };
  assert.equal(info.isDevInstall(INSTALLED, junction), true);
});

test('isDevInstall: a symlink is a dev install', () => {
  const link = { lstatSync: () => ({ isSymbolicLink: () => true }), realpathSync: () => INSTALLED };
  assert.equal(info.isDevInstall(INSTALLED, link), true);
});

test('isDevInstall: a plain folder is not', () => {
  const dir = path.resolve(INSTALLED);
  const plain = { lstatSync: () => ({ isSymbolicLink: () => false }), realpathSync: () => dir };
  assert.equal(info.isDevInstall(INSTALLED, plain), false);
});

test('isDevInstall: any error means not a dev install', () => {
  const broken = { lstatSync: () => { throw new Error('nope'); }, realpathSync: () => { throw new Error('nope'); } };
  assert.equal(info.isDevInstall(INSTALLED, broken), false);
});

test('isDevInstall: the same path differing only in case is not a dev install', () => {
  const dir = path.resolve(INSTALLED);
  const realpathSync = () => dir.toUpperCase();
  realpathSync.native = () => dir.toUpperCase();
  const plain = { lstatSync: () => ({ isSymbolicLink: () => false }), realpathSync };
  assert.equal(info.isDevInstall(dir.toLowerCase(), plain), false);
});

test('isDevInstall: a real junction is a dev install', { skip: process.platform !== 'win32' }, () => {
  const fs = require('fs');
  const os = require('os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-info-test-'));
  try {
    const target = path.join(root, 'target');
    const link = path.join(root, 'link');
    fs.mkdirSync(target);
    fs.symlinkSync(target, link, 'junction');
    assert.equal(info.isDevInstall(link), true);
    assert.equal(info.isDevInstall(target), false);
    assert.equal(info.isDevInstall(target.toUpperCase()), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
