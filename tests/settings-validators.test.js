'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SETTINGS_VALIDATORS, validateSettingsPatch, CLIP_COLORS, MARKER_COLORS,
} = require('../plugin/core/settings-validators');

const ok = (patch) => validateSettingsPatch(patch);
const bad = (key, value) =>
  assert.throws(() => validateSettingsPatch({ [key]: value }), { message: `Invalid setting: ${key}` }, `${key}=${JSON.stringify(value)}`);

const CATEGORY_TAGS = {
  broll: ['B-roll'], music: ['BGM'], sfx: ['SFX'], video: ['Stock Video'],
  image: ['Stock Image'], gif: ['GIF'], sticker: ['Sticker'],
};
const COLORS = { music: 'Teal', sfx: 'Blue', video: 'Purple', image: 'Lime', gif: 'Pink', sticker: 'Pink' };

test('the colour lists are the 16 Resolve clip and marker colours', () => {
  assert.equal(CLIP_COLORS.length, 16);
  assert.equal(MARKER_COLORS.length, 16);
  assert.ok(CLIP_COLORS.includes('Orange') && !CLIP_COLORS.includes('Red'));
  assert.ok(MARKER_COLORS.includes('Red') && !MARKER_COLORS.includes('Orange'));
});

test('the ipc module still exports the colour lists', () => {
  const ipc = require('../plugin/apps/clip-grabber/ipc');
  assert.deepEqual(ipc.CLIP_COLORS, CLIP_COLORS);
  assert.deepEqual(ipc.MARKER_COLORS, MARKER_COLORS);
});

test('only known keys pass through; others (history, projectFolders, binName, defaultTags) are ignored', () => {
  assert.deepEqual(ok({ quality: '1080', bringAudio: true, projectFolders: { x: 'y' }, history: [], binName: 'My Bin', defaultTags: ['x'], watchClipboard: false }),
    { quality: 1080, watchClipboard: false });
  assert.equal('binName' in SETTINGS_VALIDATORS, false);
  assert.equal('defaultTags' in SETTINGS_VALIDATORS, false);
  assert.deepEqual(ok(null), {});
});

test('the Clip Grabber v1 keys validate as before', () => {
  assert.deepEqual(ok({ quality: 'best' }), { quality: 'best' });
  assert.deepEqual(ok({ globalRoot: 'D:\\Downloads', importAudio: true }), { globalRoot: 'D:\\Downloads', importAudio: true });
  assert.deepEqual(ok({
    scaling: 'fit',
    clipColor: { enabled: false, color: 'Teal' },
    creditMarker: { enabled: true, color: 'Cyan' },
    sceneDetection: { enabled: true, sensitivity: 'high' },
  }), {
    scaling: 'fit',
    clipColor: { enabled: false, color: 'Teal' },
    creditMarker: { enabled: true, color: 'Cyan' },
    sceneDetection: { enabled: true, sensitivity: 'high' },
  });
  bad('quality', 999);
  bad('globalRoot', 'relative/path');
  bad('globalRoot', '');
  bad('watchClipboard', 1);
  bad('importAudio', 'yes');
  bad('scaling', 'stretch');
  for (const v of [{ enabled: true, color: 'Red' }, { enabled: 'yes', color: 'Orange' }, { enabled: true }, 'Orange', null]) bad('clipColor', v);
  for (const v of [{ enabled: true, color: 'Orange' }, { enabled: 1, color: 'Blue' }, {}]) bad('creditMarker', v);
  for (const v of [{ enabled: true, sensitivity: 'max' }, { enabled: 'no', sensitivity: 'low' }, { sensitivity: 'low' }]) bad('sceneDetection', v);
});

test('saveTo accepts project or global', () => {
  assert.deepEqual(ok({ saveTo: 'global' }), { saveTo: 'global' });
  assert.deepEqual(ok({ saveTo: 'project' }), { saveTo: 'project' });
  bad('saveTo', 'cloud');
  bad('saveTo', true);
});

test('sharedRoot is an absolute, non-UNC path', () => {
  assert.deepEqual(ok({ sharedRoot: 'D:\\Shared' }), { sharedRoot: 'D:\\Shared' });
  bad('sharedRoot', 'relative');
  bad('sharedRoot', '');
  bad('sharedRoot', '\\\\server\\share');
  bad('sharedRoot', '//server/share');
  bad('sharedRoot', 5);
});

test('imageDurationSec is 0.1 to 3600', () => {
  assert.deepEqual(ok({ imageDurationSec: 0.1 }), { imageDurationSec: 0.1 });
  assert.deepEqual(ok({ imageDurationSec: 3600 }), { imageDurationSec: 3600 });
  bad('imageDurationSec', 0);
  bad('imageDurationSec', 0.05);
  bad('imageDurationSec', 3601);
  bad('imageDurationSec', '5');
  bad('imageDurationSec', NaN);
  bad('imageDurationSec', Infinity);
});

test('audioFades: music and sfx, each in/out from 0 to 30', () => {
  const fades = { music: { in: 0, out: 30 }, sfx: { in: 2.5, out: 0 } };
  assert.deepEqual(ok({ audioFades: fades }), { audioFades: fades });
  bad('audioFades', { music: { in: 0, out: 31 }, sfx: { in: 0, out: 0 } });
  bad('audioFades', { music: { in: -1, out: 0 }, sfx: { in: 0, out: 0 } });
  bad('audioFades', { music: { in: 0, out: 0 } });
  bad('audioFades', { music: { in: 0, out: '1' }, sfx: { in: 0, out: 0 } });
  bad('audioFades', { music: { in: 0 }, sfx: { in: 0, out: 0 } });
  bad('audioFades', null);
});

test('hideNonCommercial is a boolean', () => {
  assert.deepEqual(ok({ hideNonCommercial: true }), { hideNonCommercial: true });
  bad('hideNonCommercial', 'yes');
});

test('previewVolume is 0 to 1', () => {
  assert.deepEqual(ok({ previewVolume: 0 }), { previewVolume: 0 });
  assert.deepEqual(ok({ previewVolume: 0.35 }), { previewVolume: 0.35 });
  assert.deepEqual(ok({ previewVolume: 1 }), { previewVolume: 1 });
  bad('previewVolume', -0.1);
  bad('previewVolume', 1.5);
  bad('previewVolume', '0.5');
  bad('previewVolume', NaN);
});

test('tags are normalized, up to 200', () => {
  assert.deepEqual(ok({ tags: [' broll ', 'BROLL', 'city'] }), { tags: ['broll', 'city'] });
  assert.deepEqual(ok({ tags: Array.from({ length: 200 }, (_, i) => 't' + i) }).tags.length, 200);
  bad('tags', Array.from({ length: 201 }, (_, i) => 't' + i));
  bad('tags', ['x', [1]]);
  bad('tags', ['x'.repeat(41)]);
  bad('tags', 'x');
});

test('categoryTags: every category id present, each a valid tag list', () => {
  assert.deepEqual(ok({ categoryTags: { ...CATEGORY_TAGS, sfx: [' SFX ', 'sfx', 'Hit'] } }).categoryTags.sfx, ['SFX', 'Hit']);
  const { sticker, ...missing } = CATEGORY_TAGS;
  bad('categoryTags', missing);
  bad('categoryTags', { ...CATEGORY_TAGS, extra: [] });
  bad('categoryTags', { ...CATEGORY_TAGS, music: ['x'.repeat(41)] });
  bad('categoryTags', { ...CATEGORY_TAGS, music: Array.from({ length: 21 }, (_, i) => 't' + i) });
  bad('categoryTags', { ...CATEGORY_TAGS, music: 'BGM' });
  bad('categoryTags', []);
});

test('categoryColors: the 6 Open Shelf ids, each a clip colour', () => {
  assert.deepEqual(ok({ categoryColors: COLORS }), { categoryColors: COLORS });
  bad('categoryColors', { ...COLORS, music: 'Red' });
  bad('categoryColors', { ...COLORS, music: 'Orange', broll: 'Orange' });
  const { gif, ...missing } = COLORS;
  bad('categoryColors', missing);
  bad('categoryColors', 'Teal');
});

test('sources: {id: {enabled: boolean}}, ids from the adapter registry only', () => {
  assert.deepEqual(ok({ sources: {} }), { sources: {} });
  assert.deepEqual(ok({ sources: { freesound: { enabled: true }, pixabay: { enabled: false }, lottiefiles: { enabled: true } } }),
    { sources: { freesound: { enabled: true }, pixabay: { enabled: false }, lottiefiles: { enabled: true } } });
  bad('sources', { 'pixabay-2': { enabled: false } });
  bad('sources', { __proto__: null, constructor: { enabled: true } });
  bad('sources', { freesound: { enabled: 'yes' } });
  bad('sources', { freesound: true });
  bad('sources', { 'Bad Id': { enabled: true } });
  bad('sources', { ['x'.repeat(41)]: { enabled: true } });
  bad('sources', []);
  bad('sources', null);
});

test('sources keeps only the enabled flag (no extra keys such as a key or a url)', () => {
  assert.deepEqual(ok({ sources: { freesound: { enabled: true, apiKey: 'secret' } } }), { sources: { freesound: { enabled: true } } });
});

test('update settings: check-on-startup is a boolean, skipped version is blank or X.Y.Z', () => {
  assert.deepEqual(ok({ updateCheckOnStartup: false }), { updateCheckOnStartup: false });
  bad('updateCheckOnStartup', 'yes');
  assert.deepEqual(ok({ updateSkippedVersion: '' }), { updateSkippedVersion: '' });
  assert.deepEqual(ok({ updateSkippedVersion: '1.2.3' }), { updateSkippedVersion: '1.2.3' });
  for (const v of ['v1.2.3', 'abc', 7]) bad('updateSkippedVersion', v);
});

test('updateLastCheckedAt is main-only: a renderer patch drops it', () => {
  assert.deepEqual(validateSettingsPatch({ updateLastCheckedAt: 5 }), {});
});
