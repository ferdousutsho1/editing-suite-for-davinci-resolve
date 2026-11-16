'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { QUALITIES, qualityOptions, pickFormats, availableQualities } = require('../plugin/apps/clip-grabber/formats');

const video = (id, vcodec, width, height, tbr) => ({ format_id: id, vcodec, acodec: 'none', width, height, tbr });
const audio = (id, acodec, abr) => ({ format_id: id, vcodec: 'none', acodec, width: null, height: null, abr, tbr: abr });

const info = {
  formats: [
    { ...video('137', 'avc1.640028', 1920, 1080, 4000), fps: 60, filesize: 150_000_000 },
    video('399', 'av01.0.08M.08', 1920, 1080, 5000),
    video('401', 'av01.0.12M.08', 3840, 2160, 12000),
    video('313', 'vp9', 3840, 2160, 15000),
    video('271', 'vp9', 2560, 1440, 8000),
    video('136', 'avc1.4d401f', 1280, 720, 2000),
    { ...audio('140', 'mp4a.40.2', 129), filesize: 30_000_000 },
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

test('pickFormats 1080 prefers H.264 even when AV1 has higher tbr', () => assert.deepEqual(pickFormats(info, 1080), {
  formatSpec: '137+140', height: 1080, codec: 'avc1', fps: 60, hdr: false, transcode: { video: false, audio: false },
}));

test('pickFormats reports the chosen stream fps, null when yt-dlp gives none', () => {
  const withFps = { formats: info.formats.map((f) => (f.format_id === '137' ? { ...f, fps: 29.97 } : f)) };
  assert.equal(pickFormats(withFps, 1080).fps, 29.97);
  const noFps = { formats: info.formats.map((f) => { const c = { ...f }; delete c.fps; return c; }) };
  assert.equal(pickFormats(noFps, 1080).fps, null);
});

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

const one = (w, h) => ({ formats: [video('v', 'avc1.640028', w, h, 3000), audio('140', 'mp4a.40.2', 129)] });

test('letterboxed and non-16:9 content keeps its nominal tier', () => {
  for (const [w, h, q] of [[1920, 804, 1080], [1920, 1038, 1080], [1440, 1080, 1080], [1280, 536, 720]]) {
    const i = one(w, h);
    assert.equal(qualityOptions(i).find((o) => o.key === q).available, true, `${w}x${h}`);
    const p = pickFormats(i, q);
    assert.equal(p.height, q, `${w}x${h}`);
    assert.equal(p.formatSpec, 'v+140');
  }
});

test('vertical 1080x1920 still lands in 1080', () => assert.equal(pickFormats(one(1080, 1920), 'best').height, 1080));

test('only a non-standard height: standards unavailable, best falls back to it', () => {
  const i = one(640, 360);
  const opts = qualityOptions(i);
  assert.deepEqual(opts.filter((o) => o.key !== 'best').map((o) => o.available), [false, false, false, false, false]);
  assert.equal(opts.find((o) => o.key === 'best').label, 'Best (360p)');
  assert.equal(opts.find((o) => o.key === 'best').available, true);
  assert.equal(pickFormats(i, 'best').height, 360);
});

test('audio ranking: skips DRC, prefers language_preference and original track', () => {
  const a = (id, extra) => ({ format_id: id, vcodec: 'none', acodec: 'mp4a.40.2', abr: 129, ...extra });
  const i = { formats: [
    video('137', 'avc1.640028', 1920, 1080, 4000),
    a('140-0', { language_preference: -1, format_note: 'English (United States) - dubbed-auto' }),
    a('140-1', { language_preference: 10, format_note: 'Japanese original (default)' }),
    a('140-drc', { language_preference: 10, abr: 130, format_note: 'Japanese original (default), DRC' }),
  ] };
  assert.equal(pickFormats(i, 1080).formatSpec, '137+140-1');
});

test('audio ranking also applies within the non-AAC fallback', () => {
  const o = (id, extra) => ({ format_id: id, vcodec: 'none', acodec: 'opus', abr: 160, ...extra });
  const i = { formats: [
    video('137', 'avc1.640028', 1920, 1080, 4000),
    o('251-0', { language_preference: -1 }),
    o('251-1', { language_preference: 10, abr: 100 }),
  ] };
  const p = pickFormats(i, 1080);
  assert.equal(p.formatSpec, '137+251-1');
  assert.equal(p.transcode.audio, true);
});

test('numeric-string quality is coerced', () => assert.equal(pickFormats(info, '1080').formatSpec, '137+140'));

test('DCI 4K (4096x2160) counts as 2160', () => {
  const i = one(4096, 2160);
  assert.equal(qualityOptions(i).find((o) => o.key === 2160).available, true);
  assert.equal(pickFormats(i, 2160).height, 2160);
});

// ---- HDR (final review #3)

const vdr = (id, vcodec, width, height, tbr, dynamic_range) => Object.assign(video(id, vcodec, width, height, tbr), { dynamic_range });

test('HDR: SDR AV1 is chosen over a higher-bitrate HDR AV1 at 2160', () => {
  const i = { formats: [
    vdr('701', 'av01.0.13M.10.0.110.09.16.09.0', 3840, 2160, 30000, 'HDR10'),
    vdr('401', 'av01.0.12M.08', 3840, 2160, 12000, 'SDR'),
    audio('140', 'mp4a.40.2', 129),
  ] };
  const p = pickFormats(i, 2160);
  assert.equal(p.formatSpec, '401+140');
  assert.equal(p.hdr, false);
  const o = qualityOptions(i).find((x) => x.key === 2160);
  assert.equal(o.hdr, false);
});

test('HDR: a missing dynamic_range counts as SDR', () => {
  const i = { formats: [
    vdr('701', 'av01.0.13M.10', 3840, 2160, 30000, 'HLG'),
    video('401', 'av01.0.12M.08', 3840, 2160, 12000),
    audio('140', 'mp4a.40.2', 129),
  ] };
  assert.equal(pickFormats(i, 2160).formatSpec, '401+140');
});

test('HDR: an SDR stream of a later codec family beats an HDR-only family', () => {
  const i = { formats: [
    vdr('701', 'av01.0.13M.10', 3840, 2160, 30000, 'HDR10'),
    vdr('313', 'vp9', 3840, 2160, 15000, 'SDR'),
    audio('140', 'mp4a.40.2', 129),
  ] };
  const p = pickFormats(i, 2160);
  assert.equal(p.formatSpec, '313+140');
  assert.equal(p.hdr, false);
});

test('HDR: an HDR-only bucket is still offered, flagged hdr: true', () => {
  const i = { formats: [
    vdr('701', 'av01.0.13M.10', 3840, 2160, 30000, 'HDR10'),
    vdr('702', 'av01.0.13M.10', 3840, 2160, 20000, 'HDR10'),
    vdr('137', 'avc1.640028', 1920, 1080, 4000, 'SDR'),
    audio('140', 'mp4a.40.2', 129),
  ] };
  const p = pickFormats(i, 2160);
  assert.equal(p.formatSpec, '701+140', 'bitrate breaks ties within HDR');
  assert.equal(p.hdr, true);
  const opts = qualityOptions(i);
  assert.equal(opts.find((x) => x.key === 2160).hdr, true);
  assert.equal(opts.find((x) => x.key === 'best').hdr, true);
  assert.equal(opts.find((x) => x.key === 1080).hdr, false);
  assert.equal(pickFormats(i, 1080).hdr, false);
});

// ---- availableQualities
test('availableQualities lists only real heights, descending', () => {
  assert.deepEqual(availableQualities(info).map((q) => q.height), [2160, 1440, 1080, 720]);
});

test('availableQualities 1080 entry: label, codec, exact size', () => {
  const q = availableQualities(info).find((x) => x.height === 1080);
  assert.equal(q.label, '1080p60');
  assert.equal(q.fps, 60);
  assert.equal(q.codec, 'avc1');
  assert.equal(q.codecLabel, 'H.264');
  assert.equal(q.sizeBytes, 180_000_000);
  assert.equal(q.sizeApprox, false);
  assert.equal(q.converts, false);
  assert.equal(q.hdr, false);
});

test('availableQualities: no fps suffix at 30 or below, rounds 59.94 and keeps 50', () => {
  const mk = (fps) => ({ formats: [{ ...video('v', 'avc1.640028', 1920, 1080, 3000), fps }, audio('140', 'mp4a.40.2', 129)] });
  assert.equal(availableQualities(mk(30))[0].label, '1080p');
  assert.equal(availableQualities(mk(24))[0].label, '1080p');
  assert.equal(availableQualities(mk(undefined))[0].label, '1080p');
  assert.equal(availableQualities(mk(59.94))[0].label, '1080p60');
  assert.equal(availableQualities(mk(50))[0].label, '1080p50');
});

test('availableQualities: label uses the bucket height for letterboxed content', () => {
  const i = { formats: [video('v', 'avc1.640028', 1920, 804, 3000), audio('140', 'mp4a.40.2', 129)] };
  const [q] = availableQualities(i);
  assert.equal(q.height, 1080);
  assert.equal(q.label, '1080p');
});

test('availableQualities: filesize_approx marks sizeApprox', () => {
  const i = { formats: [
    { ...video('v', 'avc1.640028', 1920, 1080, 3000), filesize_approx: 100_000_000 },
    { ...audio('140', 'mp4a.40.2', 129), filesize: 10_000_000 },
  ] };
  const [q] = availableQualities(i);
  assert.equal(q.sizeBytes, 110_000_000);
  assert.equal(q.sizeApprox, true);
  const j = { formats: [
    { ...video('v', 'avc1.640028', 1920, 1080, 3000), filesize: 100_000_000 },
    { ...audio('140', 'mp4a.40.2', 129), filesize_approx: 10_000_000 },
  ] };
  assert.equal(availableQualities(j)[0].sizeApprox, true);
});

test('availableQualities: unknown size is null', () => {
  assert.equal(availableQualities(one(1920, 1080))[0].sizeBytes, null);
  const i = { formats: [
    { ...video('v', 'avc1.640028', 1920, 1080, 3000), filesize: 100_000_000 },
    audio('140', 'mp4a.40.2', 129),
  ] };
  assert.equal(availableQualities(i)[0].sizeBytes, null);
});

test('availableQualities: VP9-only bucket converts to H.265', () => {
  const q = availableQualities(info).find((x) => x.height === 1440);
  assert.equal(q.codecLabel, 'VP9 → H.265');
  assert.equal(q.converts, true);
});

test('availableQualities: AV1 label', () => {
  assert.equal(availableQualities(info).find((x) => x.height === 2160).codecLabel, 'AV1');
});

test('availableQualities: HDR-only bucket is flagged hdr', () => {
  const i = { formats: [vdr('h', 'av01.0.12M.10', 3840, 2160, 12000, 'HDR10'), audio('140', 'mp4a.40.2', 129)] };
  const [q] = availableQualities(i);
  assert.equal(q.hdr, true);
});

test('availableQualities: combined stream uses its own size', () => {
  const c = { formats: [{ format_id: '18', vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', width: 1280, height: 720, tbr: 500, filesize: 5_000_000 }] };
  assert.equal(availableQualities(c)[0].sizeBytes, 5_000_000);
});

test('availableQualities: no usable bucket gives an empty list', () => {
  assert.deepEqual(availableQualities(one(640, 360)), []);
});
