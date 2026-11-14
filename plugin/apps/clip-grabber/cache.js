'use strict';

const path = require('path');

function sameFolder(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

// history is newest-first. Look for an earlier download of the same video at
// the same height whose file is still on disk. One already in destDir is used
// in place; otherwise the newest surviving one is copied into destDir.
function findCached(history, { videoId, height, destDir }, exists) {
  const matches = (history || []).filter(
    (h) => h && h.videoId === videoId && h.height === height && h.path && exists(h.path)
  );
  const inPlace = matches.find((h) => sameFolder(path.dirname(h.path), destDir));
  if (inPlace) return { action: 'use', path: inPlace.path };
  if (matches.length) {
    const from = matches[0].path;
    return { action: 'copy', from, to: path.join(destDir, path.basename(from)) };
  }
  return { action: 'download' };
}

module.exports = { findCached };
