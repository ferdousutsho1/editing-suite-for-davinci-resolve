'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { QUALITIES, qualityOptions, pickFormats } = require('../plugin/apps/clip-grabber/formats');

const video = (id, vcodec, width, height, tbr) => ({ format_id: id, vcodec, acodec: 'none', width, height, tbr });
const audio = (id, acodec, abr) => ({ format_id: id, vcodec: 'none', acodec, width: null, height: null, abr, tbr: abr });

const info = {
  formats: [
    video('137', 'avc1.640028', 1920, 1080, 4000),
    video('399', 'av01.0.08M.08', 1920, 1080, 2500),
    video('401', 'av01.0.12M.08', 3840, 2160, 12000),
    video('313', 'vp9', 3840, 2160, 15000),
    video('271', 'vp9', 2560, 1440, 8000),
    video('136', 'avc1.4d401f', 1280, 720, 2000),
    audio('140', 'mp4a.40.2', 129),
    audio('251', 'opus', 160),
    { format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none', width: 160, height: 90, tbr: null },
  ],
};

test('QUALITIES lists the options in order', () => {
  assert.deepEqual(QUALITIES, ['best', 2160, 1440, 1080, 720, 480]);
});

test('qualityOptions availability and converts', () => {
  const opts = qualityOptions(info);
  assert.deepEqual(opts.map((o) => o.key), QUALITIES);
  const by = (k) => opts.find((o) => o.key === k);
  assert.equal(by(2160).available, true);
  assert.equal(by(2160).converts, false);
  assert.equal(by(1440).available, true);
  assert.equal(by(1440).converts, true);
  assert.equal(by(480).available, false);
  assert.equal(by('best').label, 'Best (2160p)');
  assert.equal(by(1080).label, '1080p');
});

test('pickFormats 1080 prefers H.264', () => assert.deepEqual(pickFormats(info, 1080), {
  formatSpec: '137+140', height: 1080, codec: 'avc1', transcode: { video: false, audio: false },
}));

test('pickFormats 2160 falls back to AV1 over VP9', () => assert.equal(pickFormats(info, 2160).formatSpec, '401+140'));

test('pickFormats 1440 uses VP9 and flags transcode', () => {
  const p = pickFormats(info, 1440);
  assert.equal(p.formatSpec, '271+140');
  assert.equal(p.codec, 'vp9');
  assert.equal(p.transcode.video, true);
});

test('pickFormats best resolves to tallest height', () => assert.equal(pickFormats(info, 'best').height, 2160));

test('pickFormats throws for unavailable quality', () => assert.throws(() => pickFormats(info, 480), /QUALITY_UNAVAILABLE/));

test('vertical video uses short side', () => {
  const v = { formats: [{ format_id: 'v', vcodec: 'avc1.64', width: 1080, height: 1920 }, audio('140', 'mp4a.40.2', 129)] };
  assert.equal(qualityOptions(v).find((o) => o.key === 1080).available, true);
  assert.equal(pickFormats(v, 1080).formatSpec, 'v+140');
});

test('no AAC means audio transcode', () => {
  const o = { formats: [video('137', 'avc1.640028', 1920, 1080, 4000), audio('251', 'opus', 160)] };
  const p = pickFormats(o, 1080);
  assert.ok(p.formatSpec.endsWith('+251'));
  assert.equal(p.transcode.audio, true);
});

test('combined format without separate audio is used alone', () => {
  const c = { formats: [{ format_id: '18', vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', width: 640, height: 360, tbr: 500 }] };
  const p = pickFormats(c, 'best');
  assert.equal(p.formatSpec, '18');
  assert.equal(p.height, 360);
  assert.equal(p.transcode.audio, false);
});

test('null dimensions and storyboards are ignored', () => {
  const n = { formats: [
    { format_id: 'x', vcodec: 'avc1', acodec: 'none', width: null, height: null },
    { format_id: 'sb', ext: 'mhtml', vcodec: 'avc1', acodec: 'none', width: 160, height: 90 },
  ] };
  assert.equal(qualityOptions(n).some((o) => o.available), false);
});
