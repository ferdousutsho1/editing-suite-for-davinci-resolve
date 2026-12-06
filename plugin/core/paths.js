'use strict';

const path = require('path');
const { CATEGORIES } = require('./categories');

const SUITE_BIN = 'Editing Suite';
const MAX_NAME_LENGTH = 120;
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
// Windows-illegal characters plus C0 control characters.
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;

function stripTrailing(s) {
  return s.replace(/[. ]+$/, '');
}

function sanitizeFilename(name) {
  let s = String(name == null ? '' : name)
    .replace(ILLEGAL, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = stripTrailing(s);
  if (RESERVED.test(s)) s = '_' + s;
  if (s.length > MAX_NAME_LENGTH) {
    s = s.slice(0, MAX_NAME_LENGTH);
    // Do not leave half of a surrogate pair (emoji) at the cut.
    const last = s.charCodeAt(s.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
    s = stripTrailing(s);
  }
  return s || 'clip';
}

function buildFilename(title, videoId, height) {
  return `${sanitizeFilename(title)} [${videoId}] ${height}p.mp4`;
}

const NO_PROJECT = 'No Project';

// Folder name for the current project ('No Project' when none is open).
function projectFolderName(projectName) {
  return projectName == null || !String(projectName).trim() ? NO_PROJECT : sanitizeFilename(projectName);
}

// Where one project's files live. Priority: the per-project override (used as it
// is), then <project media location>\<project name> (the media location is usually
// shared by every project, so the project name keeps them apart), then
// <global root>\<project name>. The project name is sanitized as a folder name.
function projectBase({ projectName, projectMediaLocation, override, globalRoot } = {}) {
  if (override) return override;
  const project = projectFolderName(projectName);
  return path.join(projectMediaLocation || globalRoot, project);
}

function category(categoryId) {
  const c = CATEGORIES[categoryId];
  if (!c) throw new Error(`Unknown category: ${categoryId}`);
  return c;
}

// <base>\Clip Grabber for b-roll, <base>\Open Shelf\<folder> for the rest.
function suiteFolder(base, categoryId) {
  const c = category(categoryId);
  return c.app === 'open-shelf' ? path.join(base, 'Open Shelf', c.folder) : path.join(base, c.folder);
}

// The category's bin in Resolve's Media Pool, from the root bin down.
function binPath(categoryId) {
  const c = category(categoryId);
  return c.app === 'open-shelf' ? [SUITE_BIN, 'Open Shelf', c.bin] : [SUITE_BIN, c.bin];
}

// `<title> [<source>-<sourceId>-<rendition>].<ext>`; the ext may come with its dot. The
// rendition keeps two versions of one item (720p and 4K) apart. Files saved before it
// was added (`<title> [<source>-<sourceId>].<ext>`) stay where they are: the library
// finds them by path.
function buildShelfFilename(title, source, sourceId, rendition, ext) {
  return `${sanitizeFilename(title)} [${source}-${sourceId}-${rendition}].${String(ext).replace(/^\./, '')}`;
}

// Clip Grabber's folder for a project's downloads. The old per-bin folder name is
// gone, so a `binName` passed by older callers is ignored.
function resolveDestination(args = {}) {
  return suiteFolder(projectBase(args), 'broll');
}

// Makes sure `dir` exists. Node's recursive mkdir throws EPERM on Windows when
// `dir` is a drive root (E:\), even one that exists, so existing folders are
// left alone, and a missing root (a disconnected drive) gets a clear message.
function ensureDir(dir, fs = require('fs')) {
  if (fs.existsSync(dir)) return;
  const parsed = path.win32.parse(dir);
  if (parsed.root && parsed.root === dir) {
    throw new Error(`${dir} isn't available. Is the drive connected?`);
  }
  fs.mkdirSync(dir, { recursive: true });
}

module.exports = {
  sanitizeFilename, buildFilename, buildShelfFilename, projectBase, suiteFolder, binPath, resolveDestination, ensureDir,
};
