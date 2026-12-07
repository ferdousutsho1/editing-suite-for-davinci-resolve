'use strict';

// Where releases live, which version this is, and whether this copy is a developer install.
// The owner and repo are named here and nowhere else.

const path = require('path');

const OWNER = 'ferdousutsho1';
const REPO = 'editing-suite-for-davinci-resolve';
const RELEASES_PAGE = `https://github.com/${OWNER}/${REPO}/releases`;
// A release download, not the API: downloads are not held to the API's 60-an-hour limit.
const LATEST_MANIFEST_URL = `${RELEASES_PAGE}/latest/download/latest.json`;

function releaseAssetUrl(version, name) {
  return `${RELEASES_PAGE}/download/v${version}/${name}`;
}

function releaseTagUrl(version) {
  return `${RELEASES_PAGE}/tag/v${version}`;
}

function currentVersion() {
  return require('../package.json').version;
}

// 'v1.2.3' or '1.2.3' -> [1, 2, 3]. Anything else (pre-release suffixes included) -> null.
function parseVersion(s) {
  const m = typeof s === 'string' ? /^v?(\d+)\.(\d+)\.(\d+)$/.exec(s) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// -1, 0 or 1. Callers pass versions they have already checked with parseVersion.
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

function pluginDir() {
  return path.resolve(__dirname, '..');
}

// The plugin folder Resolve loads is a junction or symlink into the repo on a developer's machine.
// Windows paths are case-insensitive and the native realpath expands 8.3 names, so a real
// install whose path differs only in spelling is not mistaken for a dev install.
function isDevInstall(dir, fs = require('fs')) {
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) return true;
    const realpath = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
    return realpath(dir).toLowerCase() !== path.resolve(dir).toLowerCase();
  } catch {
    return false;
  }
}

module.exports = {
  OWNER, REPO, LATEST_MANIFEST_URL, RELEASES_PAGE, releaseAssetUrl, releaseTagUrl,
  currentVersion, parseVersion, compareVersions, isDevInstall, pluginDir,
};
