'use strict';

// Copies a file without ever replacing what is at the target, and without a
// half-written target if the copy is interrupted. Used for every copy of a clip
// into a project folder: the placer (a clip from another project) and the
// download service (a cached file from another folder).
// `fs` is {copyFile, link, unlink}, each returning a promise (fs.promises).

const { constants: { COPYFILE_EXCL } } = require('fs');

// Puts the finished `part` at `target` without ever replacing a file there: a
// hard link fails with EEXIST instead of overwriting. Where links are not
// supported (exFAT, some network drives) an exclusive copy does the same.
// A target that appeared meanwhile is kept.
async function placeWithoutOverwrite(fs, part, target) {
  try {
    await fs.link(part, target);
    return;
  } catch (err) {
    if (err && err.code === 'EEXIST') return;
  }
  try {
    await fs.copyFile(part, target, COPYFILE_EXCL);
  } catch (err) {
    if (!(err && err.code === 'EEXIST')) throw err;
  }
}

// Copies `from` to `target` through `<target>.part`, so an interrupted copy
// never looks like a finished file; the .part is always removed.
async function copyNoOverwrite(fs, from, target) {
  const part = `${target}.part`;
  try {
    await fs.copyFile(from, part);
    await placeWithoutOverwrite(fs, part, target);
  } finally {
    try { await fs.unlink(part); } catch { /* best effort */ }
  }
}

module.exports = { copyNoOverwrite, placeWithoutOverwrite };
