'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fromCc, named, classify, creditLine, markerFor, noteFor } = require('../plugin/apps/open-shelf/licence');
const { createLibrary } = require('../plugin/core/library');

const DASH = '\u2014';
const DOT = '\u00b7';

test('fromCc parses a creativecommons.org licence URL', () => {
  const l = fromCc('https://creativecommons.org/licenses/by-nc/4.0/');
  assert.equal(l.code, 'cc-by-nc');
  assert.equal(l.commercialOk, false);
  assert.equal(l.creditRequired, true);
  assert.equal(l.derivativesOk, true);
  assert.equal(l.url, 'https://creativecommons.org/licenses/by-nc/4.0/');
});

test('fromCc reads every licence type and version from a URL', () => {
  const cases = {
    by: [true, true], 'by-sa': [true, true], 'by-nc': [false, true],
    'by-nd': [true, false], 'by-nc-sa': [false, true], 'by-nc-nd': [false, false],
  };
  for (const [type, [commercialOk, derivativesOk]] of Object.entries(cases)) {
    const l = fromCc(`http://creativecommons.org/licenses/${type}/2.0/`);
    assert.equal(l.code, 'cc-' + type);
    assert.equal(l.commercialOk, commercialOk, type);
    assert.equal(l.derivativesOk, derivativesOk, type);
    assert.match(l.url, new RegExp(`/licenses/${type}/2\\.0/$`));
  }
});

test('fromCc maps the public-domain URLs and codes', () => {
  assert.equal(fromCc('https://creativecommons.org/publicdomain/zero/1.0/').code, 'cc0');
  assert.equal(fromCc('https://creativecommons.org/publicdomain/mark/1.0/').code, 'pdm');
  assert.equal(fromCc('cc0').creditRequired, false);
  assert.equal(fromCc('pdm').creditRequired, false);
  assert.equal(fromCc('cc0').commercialOk, true);
});

test('fromCc reads Openverse codes, with an optional version', () => {
  assert.equal(fromCc('by').code, 'cc-by');
  assert.equal(fromCc('BY-SA').code, 'cc-by-sa');
  assert.equal(fromCc('by', '3.0').url, 'https://creativecommons.org/licenses/by/3.0/');
  assert.equal(fromCc('by').url, 'https://creativecommons.org/licenses/by/4.0/');
  const s = fromCc('sampling+');
  assert.deepEqual([s.name, s.creditRequired, s.commercialOk, s.derivativesOk], ['CC Sampling+', true, true, true]);
  assert.equal(fromCc('nc-sampling+').commercialOk, false);
});

test('fromCc maps anything it does not recognise to unknown', () => {
  for (const x of ['', 'gpl', 'https://example.com/licence', 'https://creativecommons.org/licenses/xyz/4.0/', null, undefined, 5]) {
    assert.equal(fromCc(x).code, 'unknown', String(x));
  }
});

test('named returns the fixed licences', () => {
  assert.deepEqual(named('pexels'), {
    code: 'pexels', name: 'Pexels License', url: 'https://www.pexels.com/license/',
    creditRequired: false, commercialOk: true, derivativesOk: true,
  });
  assert.equal(named('giphy').commercialOk, false);
  assert.equal(named('tenor').derivativesOk, false);
  assert.equal(named('pixabay').url, 'https://pixabay.com/service/license-summary/');
  assert.equal(named('nasa').commercialOk, true);
  assert.equal(named('lottie-simple').creditRequired, false);
  assert.deepEqual(named('unknown'), {
    code: 'unknown', name: 'Licence unclear', url: '', creditRequired: false, commercialOk: false, derivativesOk: false,
  });
  assert.equal(named('nope').code, 'unknown');
});

test('classify: nc, no changes, unclear, credit and free', () => {
  assert.deepEqual(classify(fromCc('by-nc')), { badge: 'nc', label: 'Non-commercial only' });
  assert.deepEqual(classify(named('giphy')), { badge: 'nc', label: 'Non-commercial only' });
  assert.deepEqual(classify(fromCc('by-nd')), { badge: 'nc', label: 'No changes allowed' });
  assert.deepEqual(classify(named('unknown')), { badge: 'nc', label: 'Licence unclear' });
  assert.deepEqual(classify(fromCc('by')), { badge: 'credit', label: 'Credit required' });
  assert.deepEqual(classify(fromCc('cc0')), { badge: 'free', label: 'No credit needed' });
  assert.deepEqual(classify(named('pexels')), { badge: 'free', label: 'No credit needed' });
});

test('creditLine formats the line and drops empty parts', () => {
  const licence = fromCc('https://creativecommons.org/licenses/by/4.0/');
  const lic = 'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/';
  assert.equal(
    creditLine({ title: 'Rain', creator: 'Ann', sourceName: 'Openverse', licence }),
    `"Rain" by Ann (Openverse) ${DASH} ${lic}`,
  );
  assert.equal(
    creditLine({ title: 'Rain', creator: '', sourceName: 'Openverse', licence }),
    `"Rain" (Openverse) ${DASH} ${lic}`,
  );
  assert.equal(creditLine({ title: '', creator: '', sourceName: '', licence }), lic);
});

test('creditLine is empty when no credit is required, and present for CC BY-NC', () => {
  assert.equal(creditLine({ title: 'Clip', creator: 'Bo', sourceName: 'Pixabay', licence: named('pixabay') }), '');
  assert.equal(creditLine({ title: 'Clip', licence: fromCc('cc0') }), '');
  const nc = creditLine({ title: 'Clip', creator: 'Bo', sourceName: 'Openverse', licence: fromCc('by-nc') });
  assert.match(nc, new RegExp(`^"Clip" by Bo \\(Openverse\\) ${DASH} CC BY-NC 4\\.0 `));
});

test('markerFor: nc is Red and credit is Yellow, both forced; free follows the setting', () => {
  const off = { enabled: false, color: 'Green' };
  const on = { enabled: true, color: 'Green' };
  assert.deepEqual(markerFor({ licence: fromCc('by'), creditMarker: off }), { color: 'Yellow', forced: true });
  assert.deepEqual(markerFor({ licence: fromCc('by-nc'), creditMarker: off }), { color: 'Red', forced: true });
  assert.deepEqual(markerFor({ licence: named('unknown'), creditMarker: off }), { color: 'Red', forced: true });
  assert.equal(markerFor({ licence: named('pexels'), creditMarker: off }), null);
  assert.deepEqual(markerFor({ licence: named('pexels'), creditMarker: on }), { color: 'Green', forced: false });
  assert.equal(markerFor({ licence: named('pexels') }), null);
});

test('noteFor joins licence, creator, source URL and credit line, skipping empty parts', () => {
  const licence = Object.assign(fromCc('by'), { creditLine: `"Rain" by Ann ${DASH} CC BY 4.0` });
  assert.equal(
    noteFor({ licence, creator: 'Ann', sourceUrl: 'https://x/y' }),
    `CC BY 4.0 ${DOT} Ann ${DOT} https://x/y ${DOT} "Rain" by Ann ${DASH} CC BY 4.0`,
  );
  assert.equal(noteFor({ licence: named('pexels'), creator: '', sourceUrl: 'https://x/y' }), `Pexels License ${DOT} https://x/y`);
  assert.equal(noteFor({ licence: null, creator: 'Ann' }), 'Ann');
  assert.equal(noteFor({}), '');
});

test('the library badge filter uses classify (nc returns the GIPHY entry)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-lic-'));
  try {
    const lib = createLibrary(dir, { exists: () => true });
    const add = (i, licence) => lib.add({
      app: 'open-shelf', kind: 'gif', source: 's', sourceId: String(i), rendition: 'hd',
      title: 'Item ' + i, path: `D:/shelf/${i}.gif`, licence,
    });
    add(1, named('pexels'));
    add(2, named('giphy'));
    add(3, fromCc('by'));
    add(4, null);
    assert.deepEqual(lib.list({ badge: 'nc' }).map((e) => e.title), ['Item 2']);
    assert.deepEqual(lib.list({ badge: 'free' }).map((e) => e.title), ['Item 1']);
    assert.deepEqual(lib.list({ badge: 'credit' }).map((e) => e.title), ['Item 3']);
    assert.deepEqual(lib.list({ badge: 'unknown' }).map((e) => e.title), ['Item 4']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loaded as a browser script it attaches globalThis.OpenShelfLicence', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'apps', 'open-shelf', 'licence.js'), 'utf8');
  const sandbox = {};
  new Function('globalThis', 'var module;\n' + src)(sandbox);
  assert.equal(typeof sandbox.OpenShelfLicence.classify, 'function');
  assert.equal(sandbox.OpenShelfLicence.fromCc('cc0').code, 'cc0');
});
