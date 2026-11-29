'use strict';

// The project's credits list: `<base>\credits.txt`, UTF-8, one credit line per line,
// never the same line twice. Written by the Open Shelf placer for every item that needs
// credit, and read by the Credits panel. Main process only.

const path = require('path');
const { creditLine } = require('./licence');
const adapters = require('./sources');

const FILE_NAME = 'credits.txt';
const EOL = '\r\n';
const SOURCE_NAMES = Object.fromEntries(adapters.map((a) => [a.id, a.name]));

// The entry's credit line: the one recorded with its licence, else one built from the
// entry. On one line ('' when the licence needs no credit).
function lineFor(entry) {
  const e = entry || {};
  const l = e.licence;
  if (!l || !l.creditRequired) return '';
  const own = typeof l.creditLine === 'string' ? l.creditLine : '';
  const line = own.trim() ? own : creditLine({
    title: e.title, creator: e.creator, sourceName: SOURCE_NAMES[e.source] || e.source || '', licence: l, sourceUrl: e.sourceUrl,
  });
  return line.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * @param {{fs?: {readFile, writeFile, rename, mkdir}}} [deps] promise-based fs (fs.promises)
 * @returns {{add: (baseDir: string, entry: object) => Promise<{added: boolean}>, list: (baseDir: string) => Promise<string[]>}}
 */
function createCredits({ fs = require('fs').promises } = {}) {
  // Adds run one at a time, so two placements never lose each other's line.
  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  /** The lines of `<baseDir>\credits.txt`, in order; [] when there is no file yet. */
  async function list(baseDir) {
    let text;
    try {
      text = await fs.readFile(path.join(baseDir, FILE_NAME), 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return [];
      throw err;
    }
    return text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  }

  /** Appends the entry's credit line unless the file already has that exact line. Atomic (tmp + rename). */
  function add(baseDir, entry) {
    return serial(async () => {
      const line = lineFor(entry);
      if (!line) return { added: false };
      const lines = await list(baseDir);
      if (lines.includes(line)) return { added: false };
      const file = path.join(baseDir, FILE_NAME);
      const tmp = file + '.tmp';
      await fs.mkdir(baseDir, { recursive: true });
      await fs.writeFile(tmp, [...lines, line].join(EOL) + EOL, 'utf8');
      await fs.rename(tmp, file);
      return { added: true };
    });
  }

  return { add, list };
}

module.exports = { createCredits, lineFor };
