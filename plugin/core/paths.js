'use strict';

const path = require('path');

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
const DEFAULT_BIN = 'YouTube B-Roll';

// Folder name for the current project ('No Project' when none is open).
function projectFolderName(projectName) {
  return projectName == null || !String(projectName).trim() ? NO_PROJECT : sanitizeFilename(projectName);
}

// Priority: explicit override, then
// <project media location>/<project name>/<bin name> (the media location is
// usually shared by every project, so the project name keeps them apart),
// then <global root>/<project name>. Names are sanitized as folder names.
function resolveDestination({ projectName, projectMediaLocation, override, globalRoot, binName } = {}) {
  if (override) return override;
  const project = projectFolderName(projectName);
  if (projectMediaLocation) return path.join(projectMediaLocation, project, sanitizeFilename(binName || DEFAULT_BIN));
  return path.join(globalRoot, project);
}

module.exports = { sanitizeFilename, buildFilename, resolveDestination };
