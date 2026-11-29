'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { youtubeLicence } = require('../plugin/core/youtube-licence');

test('a Creative Commons licence text is the YouTube CC BY licence', () => {
  assert.deepEqual(youtubeLicence('Creative Commons Attribution license (reuse allowed)'), {
    code: 'youtube-cc-by',
    name: 'Creative Commons Attribution (YouTube)',
    url: 'https://creativecommons.org/licenses/by/3.0/',
    creditRequired: true,
    commercialOk: true,
    derivativesOk: true,
  });
});

test('anything else, or nothing, is the Standard YouTube License', () => {
  const standard = {
    code: 'youtube-standard',
    name: 'Standard YouTube License',
    url: 'https://www.youtube.com/static?template=terms',
    creditRequired: false,
    commercialOk: false,
    derivativesOk: false,
  };
  for (const v of [undefined, null, '', 'youtube', 'Standard YouTube License', 42, {}]) {
    assert.deepEqual(youtubeLicence(v), standard, String(v));
  }
});

test('each call returns its own object', () => {
  const a = youtubeLicence();
  a.name = 'changed';
  assert.equal(youtubeLicence().name, 'Standard YouTube License');
});
