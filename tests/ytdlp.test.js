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
  errorCode,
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

test('probe parses -J output and aborts with the caller signal', async () => {
  let seen;
  const run = async (cmd, args, opts) => {
    seen = { cmd, args, opts, before: opts.signal.aborted };
    return { code: 0, stdout: '{"id":"abc","formats":[]}', stderr: '' };
  };
  const ac = new AbortController();
  const info = await probe('U', { ytdlp: 'Y.exe', node: null }, { signal: ac.signal, run });
  assert.equal(info.id, 'abc');
  assert.equal(seen.cmd, 'Y.exe');
  assert.equal(seen.before, false);
  // A cancel while yt-dlp runs reaches the process.
  const ac2 = new AbortController();
  let during;
  const run2 = async (cmd, args, opts) => { ac2.abort(); during = opts.signal.aborted; throw new Error('CANCELLED'); };
  await assert.rejects(probe('U', { ytdlp: 'Y.exe' }, { signal: ac2.signal, run: run2 }), /CANCELLED/);
  assert.equal(during, true);
});

test('probe gives up after its timeout and kills yt-dlp', async () => {
  let aborted = false;
  const run = (cmd, args, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('CANCELLED')); });
  });
  await assert.rejects(probe('U', { ytdlp: 'Y.exe' }, { run, timeoutMs: 20 }), /took too long/);
  assert.equal(aborted, true);
});

test('probe: a caller cancel stays CANCELLED, not a timeout', async () => {
  const ac = new AbortController();
  const run = (cmd, args, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('CANCELLED')));
    setTimeout(() => ac.abort(), 5);
  });
  await assert.rejects(probe('U', { ytdlp: 'Y.exe' }, { run, signal: ac.signal, timeoutMs: 1000 }), /^Error: CANCELLED$/);
});

test('probe and download args include --ignore-config', () => {
  assert.ok(buildProbeArgs('U', {}).includes('--ignore-config'));
  assert.ok(buildDownloadArgs({ url: 'U', formatSpec: 'f', tmpDir: 'T', baseName: 'B' }, {}).includes('--ignore-config'));
});

test('errorCode classifies yt-dlp stderr', () => {
  assert.equal(errorCode('ERROR: unable to download video data: HTTP Error 403: Forbidden'), 'HTTP_403');
  assert.equal(errorCode('ERROR: [youtube] x: Requested format is not available. Use --list-formats'), 'FORMAT_UNAVAILABLE');
  assert.equal(errorCode('ERROR: [youtube] x: Sign in to confirm you are not a bot'), 'SIGN_IN');
  assert.equal(errorCode('ERROR: [youtube] x: Video unavailable'), 'VIDEO_UNAVAILABLE');
  assert.equal(errorCode('something else'), null);
});

test('download errors carry a code', async () => {
  const { base, tmpDir, destPath } = scratch();
  const run = async () => ({ code: 1, stdout: '', stderr: 'ERROR: HTTP Error 403: Forbidden' });
  await assert.rejects(
    download({ url: 'U', formatSpec: 'f', transcode: { video: false, audio: false }, destPath, tmpDir }, { ytdlp: 'Y.exe' }, { run }),
    (e) => e.code === 'HTTP_403' && /refused/.test(e.message),
  );
  const run2 = async () => ({ code: 1, stdout: '', stderr: 'ERROR: Requested format is not available' });
  await assert.rejects(
    download({ url: 'U', formatSpec: 'f', transcode: { video: false, audio: false }, destPath, tmpDir }, { ytdlp: 'Y.exe' }, { run: run2 }),
    (e) => e.code === 'FORMAT_UNAVAILABLE',
  );
  fs.rmSync(base, { recursive: true, force: true });
});

test('probe errors carry a code', async () => {
  const run = async () => ({ code: 1, stdout: '', stderr: 'ERROR: [youtube] x: Video unavailable' });
  await assert.rejects(probe('U', { ytdlp: 'Y.exe' }, { run }), (e) => e.code === 'VIDEO_UNAVAILABLE');
});

test('download removes the empty .editingsuite-tmp folder after the job folder', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdlp-test-'));
  const parent = path.join(base, '.editingsuite-tmp');
  const tmpDir = path.join(parent, 'job1');
  const destPath = path.join(base, 'clip.mp4');
  const run = async (cmd, args, { onLine }) => {
    const file = path.join(tmpDir, 'media.mp4');
    fs.writeFileSync(file, 'video');
    onLine(file);
    return { code: 0, stdout: '', stderr: '' };
  };
  await download({ url: 'U', formatSpec: 'f', transcode: { video: false, audio: false }, destPath, tmpDir }, { ytdlp: 'Y.exe' }, { run });
  assert.equal(fs.existsSync(parent), false);
  // Another job's folder keeps it.
  const other = path.join(parent, 'job2');
  fs.mkdirSync(other, { recursive: true });
  await download({ url: 'U', formatSpec: 'f', transcode: { video: false, audio: false }, destPath: path.join(base, 'b.mp4'), tmpDir }, { ytdlp: 'Y.exe' }, { run });
  assert.equal(fs.existsSync(other), true);
  fs.rmSync(base, { recursive: true, force: true });
});

test('download never overwrites or deletes a file that was already at destPath', async () => {
  const { base, tmpDir, destPath } = scratch();
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, 'theirs');
  let ran = 0;
  const run = async () => { ran++; return { code: 1, stdout: '', stderr: 'boom' }; };
  await assert.rejects(
    download({ url: 'U', formatSpec: 'f', transcode: { video: true, audio: false }, destPath, tmpDir }, { ytdlp: 'Y.exe', ffmpeg: 'F.exe' }, { run }),
    (e) => e.code === 'DEST_EXISTS',
  );
  assert.equal(ran, 0);
  assert.equal(fs.readFileSync(destPath, 'utf8'), 'theirs');
  fs.rmSync(base, { recursive: true, force: true });
});

test('a failed transcode removes the partial output this job created', async () => {
  const { base, tmpDir, destPath } = scratch();
  const run = async (cmd, args, { onLine }) => {
    if (cmd === 'Y.exe') {
      const file = path.join(tmpDir, 'media.mp4');
      fs.writeFileSync(file, 'src');
      onLine(file);
      return { code: 0, stdout: '', stderr: '' };
    }
    fs.writeFileSync(args[args.length - 1], 'partial');
    return { code: 1, stdout: '', stderr: 'encode failed' };
  };
  await assert.rejects(download(
    { url: 'U', formatSpec: 'f', transcode: { video: true, audio: false }, destPath, tmpDir },
    { ytdlp: 'Y.exe', ffmpeg: 'F.exe' }, { run, encoder: 'libx264' }));
  assert.equal(fs.existsSync(destPath), false);
  fs.rmSync(base, { recursive: true, force: true });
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
