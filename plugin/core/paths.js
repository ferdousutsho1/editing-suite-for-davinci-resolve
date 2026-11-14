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

// Priority: explicit override, then <project media location>/<bin name>,
// then <global root>/<project name>.
function resolveDestination({ projectName, projectMediaLocation, override, globalRoot, binName } = {}) {
  if (override) return override;
  if (projectMediaLocation) return path.join(projectMediaLocation, binName || 'YouTube B-Roll');
  return path.join(globalRoot, sanitizeFilename(projectName));
}

module.exports = { sanitizeFilename, buildFilename, resolveDestination };
