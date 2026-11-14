'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yt = require('../plugin/apps/clip-grabber/ytdlp');

const {
  PROGRESS_TEMPLATE,
  parseProgressLine,
  buildProbeArgs,
  buildDownloadArgs,
  buildTranscodeArgs,
  friendlyError,
  probe,
  download,
} = yt;

const hasPair = (args, a, b) => args.some((x, i) => x === a && args[i + 1] === b);

test('parseProgressLine computes percent, speed and eta', () => {
  assert.deepEqual(parseProgressLine('ES|1048576|10485760|NA|524288|18'), {
    percent: 10,
    speedBps: 524288,
    etaSec: 18,
  });
});

test('parseProgressLine falls back to the total estimate', () => {
  assert.equal(parseProgressLine('ES|1048576|NA|10485760|524288.0|18').percent, 10);
});

test('parseProgressLine returns nulls when everything is NA', () => {
  assert.deepEqual(parseProgressLine('ES|NA|NA|NA|NA|NA'), { percent: null, speedBps: null, etaSec: null });
});

test('parseProgressLine ignores other lines', () => {
  assert.equal(parseProgressLine('[download] foo'), null);
  assert.equal(parseProgressLine(''), null);
});

test('buildProbeArgs asks for JSON of a single video', () => {
  const args = buildProbeArgs('U', { node: 'C:\\node.exe' });
  assert.ok(args.includes('-J'));
  assert.ok(args.includes('--no-playlist'));
  assert.ok(hasPair(args, '--js-runtimes', 'node:C:\\node.exe'));
  assert.equal(args[args.length - 1], 'U');
});

test('buildDownloadArgs', () => {
  const args = buildDownloadArgs(
    { url: 'U', formatSpec: '137+140', tmpDir: 'T', baseName: 'B' },
    { node: 'C:\\node.exe', ffmpeg: 'C:\\ff\\ffmpeg.exe' },
  );
  assert.ok(hasPair(args, '-f', '137+140'));
  assert.ok(hasPair(args, '--merge-output-format', 'mp4'));
  assert.ok(hasPair(args, '--js-runtimes', 'node:C:\\node.exe'));
  assert.ok(hasPair(args, '--ffmpeg-location', 'C:\\ff'));
  assert.ok(hasPair(args, '-o', path.join('T', 'B.%(ext)s')));
  assert.ok(hasPair(args, '--progress-template', PROGRESS_TEMPLATE));
  assert.ok(args.includes('--no-playlist'));
  assert.ok(args.includes('--newline'));
  assert.ok(hasPair(args, '--print', 'after_move:filepath'));
  assert.equal(args[args.length - 1], 'U');
});

test('buildTranscodeArgs', () => {
  const v = buildTranscodeArgs('i.mp4', 'o.mp4', { video: true, audio: false, encoder: 'hevc_nvenc' });
  assert.ok(hasPair(v, '-c:v', 'hevc_nvenc'));
  assert.ok(hasPair(v, '-c:a', 'copy'));
  assert.ok(hasPair(v, '-i', 'i.mp4'));
  assert.ok(v.includes('-y'));
  assert.equal(v[v.length - 1], 'o.mp4');

  const a = buildTranscodeArgs('i.mp4', 'o.mp4', { video: false, audio: true, encoder: 'libx264' });
  assert.ok(hasPair(a, '-c:v', 'copy'));
  assert.ok(hasPair(a, '-c:a', 'aac'));
  assert.ok(hasPair(a, '-b:a', '192k'));
  assert.equal(a[a.length - 1], 'o.mp4');

  const x = buildTranscodeArgs('i.mp4', 'o.mp4', { video: true, audio: true, encoder: 'libx264' });
  assert.ok(hasPair(x, '-c:v', 'libx264'));
});

test('friendlyError', () => {
  assert.equal(friendlyError('ERROR: [youtube] x: Video unavailable'), 'This video is unavailable.');
  assert.equal(
    friendlyError('ERROR: [youtube] x: Sign in to confirm you are not a bot'),
    'YouTube wants a sign-in for this video (age-restricted or bot check).',
  );
  const forbidden = friendlyError('ERROR: unable to download: HTTP Error 403: Forbidden');
  assert.ok(forbidden.endsWith('Try "Update yt-dlp" in Settings.'));
  assert.equal(forbidden, 'YouTube refused this download. Try "Update yt-dlp" in Settings.');
  assert.ok(friendlyError('ERROR: Requested format is not available').endsWith('Try "Update yt-dlp" in Settings.'));
  assert.equal(friendlyError('first\nERROR: something odd\n\n'), 'ERROR: something odd');
  assert.equal(typeof friendlyError(''), 'string');
});

test('probe parses -J output and passes the signal through', async () => {
  let seen;
  const run = async (cmd, args, opts) => {
    seen = { cmd, args, opts };
    return { code: 0, stdout: '{"id":"abc","formats":[]}', stderr: '' };
  };
  const ac = new AbortController();
  const info = await probe('U', { ytdlp: 'Y.exe', node: null }, { signal: ac.signal, run });
  assert.equal(info.id, 'abc');
  assert.equal(seen.cmd, 'Y.exe');
  assert.equal(seen.opts.signal, ac.signal);
});

test('probe throws a friendly error on failure', async () => {
  const run = async () => ({ code: 1, stdout: '', stderr: 'ERROR: [youtube] x: Video unavailable\n' });
  await assert.rejects(probe('U', { ytdlp: 'Y.exe' }, { run }), /This video is unavailable\./);
});

function scratch() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdlp-test-'));
  return { base, tmpDir: path.join(base, 'tmp'), destPath: path.join(base, 'out', 'clip.mp4') };
}

test('download without transcode moves the file and removes tmpDir', async () => {
  const { base, tmpDir, destPath } = scratch();
  const progress = [];
  const run = async (cmd, args, { onLine }) => {
    assert.equal(cmd, 'Y.exe');
    const file = path.join(tmpDir, 'media.mp4');
    fs.writeFileSync(file, 'video');
    onLine('ES|50|100|NA|10|5');
    onLine(file);
    return { code: 0, stdout: file + '\n', stderr: '' };
  };
  const out = await download(
    { url: 'U', formatSpec: 'f', transcode: { video: false, audio: false }, destPath, tmpDir },
    { ytdlp: 'Y.exe', ffmpeg: 'F.exe', node: null },
    { run, onProgress: (p) => progress.push(p), encoder: 'libx264' },
  );
  assert.equal(out, destPath);
  assert.equal(fs.readFileSync(destPath, 'utf8'), 'video');
  assert.equal(fs.existsSync(tmpDir), false);
  assert.deepEqual(progress[0], { phase: 'downloading', percent: 50, speedBps: 10, etaSec: 5 });
  assert.ok(!progress.some((p) => p.phase === 'converting'));
  fs.rmSync(base, { recursive: true, force: true });
});

test('download with transcode runs ffmpeg into destPath and reports converting', async () => {
  const { base, tmpDir, destPath } = scratch();
  const progress = [];
  const calls = [];
  const run = async (cmd, args, { onLine }) => {
    calls.push({ cmd, args });
    if (cmd === 'Y.exe') {
      const file = path.join(tmpDir, 'media.mp4');
      fs.writeFileSync(file, 'src');
      onLine(file);
      return { code: 0, stdout: file + '\n', stderr: '' };
    }
    fs.writeFileSync(args[args.length - 1], 'converted');
    return { code: 0, stdout: '', stderr: '' };
  };
  const out = await download(
    { url: 'U', formatSpec: 'f', transcode: { video: true, audio: false }, destPath, tmpDir },
    { ytdlp: 'Y.exe', ffmpeg: 'F.exe', node: null },
    { run, onProgress: (p) => progress.push(p), encoder: 'libx264' },
  );
  assert.equal(out, destPath);
  assert.equal(fs.readFileSync(destPath, 'utf8'), 'converted');
  assert.equal(fs.existsSync(tmpDir), false);
  assert.equal(calls[1].cmd, 'F.exe');
  assert.ok(hasPair(calls[1].args, '-c:v', 'libx264'));
  assert.ok(progress.some((p) => p.phase === 'converting' && p.percent === null));
  fs.rmSync(base, { recursive: true, force: true });
});

test('download surfaces a friendly error and still removes tmpDir', async () => {
  const { base, tmpDir, destPath } = scratch();
  const run = async () => ({ code: 1, stdout: '', stderr: 'ERROR: [youtube] x: Video unavailable' });
  await assert.rejects(
    download(
      { url: 'U', formatSpec: 'f', transcode: { video: false, audio: false }, destPath, tmpDir },
      { ytdlp: 'Y.exe' },
      { run },
    ),
    /This video is unavailable\./,
  );
  assert.equal(fs.existsSync(tmpDir), false);
  fs.rmSync(base, { recursive: true, force: true });
});

test('after abort, tmpDir does not exist', async () => {
  const { base, tmpDir, destPath } = scratch();
  const ac = new AbortController();
  const run = (cmd, args, { signal }) =>
    new Promise((resolve, reject) => {
      fs.writeFileSync(path.join(tmpDir, 'media.mp4.part'), 'partial');
      signal.addEventListener('abort', () => reject(new Error('CANCELLED')));
      setTimeout(() => ac.abort(), 20);
    });
  await assert.rejects(
    download(
      { url: 'U', formatSpec: 'f', transcode: { video: false, audio: false }, destPath, tmpDir },
      { ytdlp: 'Y.exe' },
      { signal: ac.signal, run },
    ),
    /CANCELLED/,
  );
  assert.equal(fs.existsSync(tmpDir), false);
  assert.equal(fs.existsSync(destPath), false);
  fs.rmSync(base, { recursive: true, force: true });
});

test('buildDownloadArgs escapes % in tmpDir for the -o template', () => {
  const args = buildDownloadArgs({ url: 'U', formatSpec: 'f', tmpDir: 'C:\\100% done', baseName: 'media' }, {});
  assert.ok(hasPair(args, '-o', path.join('C:\\100%% done', 'media.%(ext)s')));
});

test('download throws a clear error before downloading when ffmpeg is missing for a transcode', async () => {
  const { base, tmpDir, destPath } = scratch();
  let calls = 0;
  const run = async () => {
    calls += 1;
    return { code: 0, stdout: '', stderr: '' };
  };
  await assert.rejects(
    download(
      { url: 'U', formatSpec: 'f', transcode: { video: false, audio: true }, destPath, tmpDir },
      { ytdlp: 'Y.exe', ffmpeg: null },
      { run },
    ),
    /ffmpeg was not found\. Install it with: winget install Gyan\.FFmpeg/,
  );
  assert.equal(calls, 0);
  fs.rmSync(base, { recursive: true, force: true });
});

test('download retries a failed hevc_nvenc transcode once with libx264', async () => {
  const { base, tmpDir, destPath } = scratch();
  const ffmpegCalls = [];
  const run = async (cmd, args, { onLine }) => {
    if (cmd === 'Y.exe') {
      const file = path.join(tmpDir, 'media.mp4');
      fs.writeFileSync(file, 'src');
      onLine(file);
      return { code: 0, stdout: file + '\n', stderr: '' };
    }
    ffmpegCalls.push(args);
    if (ffmpegCalls.length === 1) return { code: 1, stdout: '', stderr: 'nvenc exploded' };
    fs.writeFileSync(args[args.length - 1], 'converted');
    return { code: 0, stdout: '', stderr: '' };
  };
  const out = await download(
    { url: 'U', formatSpec: 'f', transcode: { video: true, audio: false }, destPath, tmpDir },
    { ytdlp: 'Y.exe', ffmpeg: 'F.exe' },
    { run, encoder: 'hevc_nvenc' },
  );
  assert.equal(out, destPath);
  assert.equal(ffmpegCalls.length, 2);
  assert.ok(hasPair(ffmpegCalls[0], '-c:v', 'hevc_nvenc'));
  assert.ok(hasPair(ffmpegCalls[1], '-c:v', 'libx264'));
  fs.rmSync(base, { recursive: true, force: true });
});

test('download does not retry a failing libx264 transcode', async () => {
  const { base, tmpDir, destPath } = scratch();
  let ffmpegCalls = 0;
  const run = async (cmd, args, { onLine }) => {
    if (cmd === 'Y.exe') {
      const file = path.join(tmpDir, 'media.mp4');
      fs.writeFileSync(file, 'src');
      onLine(file);
      return { code: 0, stdout: file + '\n', stderr: '' };
    }
    ffmpegCalls += 1;
    return { code: 1, stdout: '', stderr: 'bad input' };
  };
  await assert.rejects(
    download(
      { url: 'U', formatSpec: 'f', transcode: { video: true, audio: false }, destPath, tmpDir },
      { ytdlp: 'Y.exe', ffmpeg: 'F.exe' },
      { run, encoder: 'libx264' },
    ),
    /bad input/,
  );
  assert.equal(ffmpegCalls, 1);
  fs.rmSync(base, { recursive: true, force: true });
});
