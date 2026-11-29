'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCredits, lineFor } = require('../plugin/apps/open-shelf/credits');
const { fromCc, named } = require('../plugin/apps/open-shelf/licence');

const DASH = '—';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'credits-test-'));
}

const BY = { ...fromCc('by'), creditLine: `"Whoosh" by Ann (Freesound) ${DASH} CC BY 4.0 https://creativecommons.org/licenses/by/4.0/` };
const ENTRY = { id: 'e1', title: 'Whoosh', creator: 'Ann', source: 'freesound', sourceUrl: 'https://freesound.org/s/1/', licence: BY };

test('add writes <base>\\credits.txt with the entry\'s credit line, and list reads it back', async () => {
  const dir = tmpDir();
  const credits = createCredits();
  assert.deepEqual(await credits.list(dir), [], 'no file yet');
  assert.deepEqual(await credits.add(dir, ENTRY), { added: true });
  assert.deepEqual(await credits.list(dir), [BY.creditLine]);
  assert.equal(fs.readFileSync(path.join(dir, 'credits.txt'), 'utf8'), BY.creditLine + '\r\n');
  assert.deepEqual(fs.readdirSync(dir), ['credits.txt'], 'no temp file is left');
});

test('add twice with the same entry keeps one line', async () => {
  const dir = tmpDir();
  const credits = createCredits();
  assert.deepEqual(await credits.add(dir, ENTRY), { added: true });
  assert.deepEqual(await credits.add(dir, { ...ENTRY }), { added: false });
  assert.deepEqual(await credits.list(dir), [BY.creditLine]);
});

test('lines are de-duplicated by their exact text and kept in order', async () => {
  const dir = tmpDir();
  const credits = createCredits();
  const other = { ...ENTRY, licence: { ...BY, creditLine: 'Second line' } };
  const upper = { ...ENTRY, licence: { ...BY, creditLine: 'SECOND LINE' } };
  await Promise.all([credits.add(dir, ENTRY), credits.add(dir, other), credits.add(dir, other), credits.add(dir, upper)]);
  assert.deepEqual(await credits.list(dir), [BY.creditLine, 'Second line', 'SECOND LINE']);
});

test('without a recorded credit line, one is built from the entry and its source name', () => {
  const entry = { ...ENTRY, licence: { ...fromCc('by-nc'), creditLine: '' } };
  assert.equal(lineFor(entry), `"Whoosh" by Ann (Freesound) ${DASH} CC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/`);
});

test('a licence that needs no credit adds nothing', async () => {
  const dir = tmpDir();
  const credits = createCredits();
  assert.deepEqual(await credits.add(dir, { ...ENTRY, licence: named('pexels') }), { added: false });
  assert.deepEqual(await credits.add(dir, { ...ENTRY, licence: null }), { added: false });
  assert.equal(fs.existsSync(path.join(dir, 'credits.txt')), false);
});

test('a credit line is kept on one line', () => {
  assert.equal(lineFor({ ...ENTRY, licence: { ...BY, creditLine: 'A\r\nB\nC' } }), 'A B C');
});

test('add creates a missing base folder; list skips blank lines and a BOM', async () => {
  const dir = path.join(tmpDir(), 'Project');
  const credits = createCredits();
  assert.deepEqual(await credits.add(dir, ENTRY), { added: true });
  fs.writeFileSync(path.join(dir, 'credits.txt'), '﻿One\r\n\r\nTwo\n');
  assert.deepEqual(await credits.list(dir), ['One', 'Two']);
});
