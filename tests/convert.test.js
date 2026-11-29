'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {
  planConversion, buildConvertArgs, detectAlpha, parseDimensions,
} = require('../plugin/apps/open-shelf/convert');
const { renderLottie, readLottie } = require('../plugin/apps/open-shelf/lottie-render');

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'convert-test-'));

// ---- planConversion: one assertion per row of the plan's table

test('planConversion: a sticker GIF/WebP, or a transparent one, becomes ProRes 4444 .mov', () => {
  for (const ext of ['gif', 'webp']) {
    assert.deepEqual(planConversion({ category: 'sticker', ext, hasAlpha: false }), { action: 'prores4444', outExt: 'mov' });
    assert.deepEqual(planConversion({ category: 'gif', ext, hasAlpha: true }), { action: 'prores4444', outExt: 'mov' });
  }
});

test('planConversion: an opaque GIF/WebP becomes H.264 .mp4', () => {
  for (const ext of ['gif', 'webp', 'GIF']) {
    assert.deepEqual(planConversion({ category: 'gif', ext, hasAlpha: false }), { action: 'h264', outExt: 'mp4' });
  }
});

test('planConversion: WebM and OGV video becomes H.264', () => {
  assert.deepEqual(planConversion({ category: 'video', ext: 'webm' }), { action: 'h264', outExt: 'mp4' });
  assert.deepEqual(planConversion({ category: 'video', ext: 'ogv' }), { action: 'h264', outExt: 'mp4' });
});

test('planConversion: Ogg, Opus, OGA and audio WebM become WAV', () => {
  for (const ext of ['ogg', 'opus', 'oga', 'webm']) {
    assert.deepEqual(planConversion({ category: 'music', ext }), { action: 'wav', outExt: 'wav' }, ext);
    assert.deepEqual(planConversion({ category: 'sfx', ext }), { action: 'wav', outExt: 'wav' }, ext);
  }
});

test('planConversion: Lottie (.json, .lottie) is always rendered to ProRes 4444 (ruling R6)', () => {
  assert.deepEqual(planConversion({ category: 'sticker', ext: 'json' }), { action: 'lottie-render', outExt: 'mov' });
  assert.deepEqual(planConversion({ category: 'sticker', ext: '.lottie' }), { action: 'lottie-render', outExt: 'mov' });
});

test('planConversion: everything else is kept as it is', () => {
  assert.deepEqual(planConversion({ category: 'video', ext: 'mp4' }), { action: 'keep', outExt: 'mp4' });
  assert.deepEqual(planConversion({ category: 'music', ext: 'mp3' }), { action: 'keep', outExt: 'mp3' });
  assert.deepEqual(planConversion({ category: 'sfx', ext: 'wav' }), { action: 'keep', outExt: 'wav' });
  assert.deepEqual(planConversion({ category: 'image', ext: 'jpg' }), { action: 'keep', outExt: 'jpg' });
  assert.deepEqual(planConversion({ category: 'gif', ext: 'mp4' }), { action: 'keep', outExt: 'mp4' });
  // A still image stays a still image.
  assert.deepEqual(planConversion({ category: 'image', ext: 'webp' }), { action: 'keep', outExt: 'webp' });
});

// ---- buildConvertArgs

test("buildConvertArgs('prores4444') encodes ProRes 4444 with a 10-bit alpha plane and no audio", () => {
  const a = buildConvertArgs('prores4444', 'in.gif', 'out.mov');
  const s = a.join(' ');
  assert.ok(s.includes('-c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -an'));
  assert.equal(a[a.indexOf('-i') + 1], 'in.gif');
  assert.equal(a[a.length - 1], 'out.mov');
  assert.equal(a.includes('-framerate'), false);
});

test("buildConvertArgs('h264') uses the machine's encoder, yuv420p and faststart", () => {
  const sw = buildConvertArgs('h264', 'in.webm', 'out.mp4', { encoder: 'libx264' }).join(' ');
  assert.ok(sw.includes('-c:v libx264'));
  assert.ok(sw.includes('-pix_fmt yuv420p'));
  assert.ok(sw.includes('-movflags +faststart'));
  const hw = buildConvertArgs('h264', 'in.webm', 'out.mp4', { encoder: 'hevc_nvenc' }).join(' ');
  assert.ok(hw.includes('-c:v h264_nvenc'));
  assert.ok(hw.includes('-pix_fmt yuv420p'));
});

test("buildConvertArgs('wav') writes 16-bit PCM", () => {
  const a = buildConvertArgs('wav', 'in.ogg', 'out.wav');
  assert.ok(a.join(' ').includes('-c:a pcm_s16le'));
  assert.equal(a[a.length - 1], 'out.wav');
});

test('buildConvertArgs: fps is the input rate of an image sequence', () => {
  const a = buildConvertArgs('prores4444', 'f%05d.png', 'out.mov', { fps: 30 });
  assert.equal(a[a.indexOf('-framerate') + 1], '30');
  assert.ok(a.indexOf('-framerate') < a.indexOf('-i'));
  assert.throws(() => buildConvertArgs('nope', 'a', 'b'), /Unknown conversion/);
});

// ---- detectAlpha

const ymin = (values) => values
  .map((v, i) => `[Parsed_metadata_2 @ 000001] frame:${i} pts:${i}\n[Parsed_metadata_2 @ 000001] lavfi.signalstats.YMIN=${v}`)
  .join('\n');

test('detectAlpha reads signalstats YMIN across frames', async () => {
  const calls = [];
  const runWith = (stderr, code = 0) => async (cmd, args) => { calls.push({ cmd, args }); return { code, stdout: '', stderr }; };
  assert.equal(await detectAlpha('ffmpeg.exe', 'a.gif', runWith(ymin([255, 255, 0]))), true);
  assert.equal(await detectAlpha('ffmpeg.exe', 'a.gif', runWith(ymin([255, 255, 255]))), false);
  const { cmd, args } = calls[0];
  assert.equal(cmd, 'ffmpeg.exe');
  assert.equal(args[args.indexOf('-i') + 1], 'a.gif');
  assert.equal(args[args.indexOf('-vf') + 1], 'alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN');
  assert.deepEqual(args.slice(-3), ['-f', 'null', '-']);
});

test('detectAlpha: a file with no alpha plane (alphaextract fails) has no transparency', async () => {
  const run = async () => ({ code: 1, stdout: '', stderr: 'Conversion failed!' });
  assert.equal(await detectAlpha('ffmpeg.exe', 'a.mp4', run), false);
});

test('parseDimensions reads the first video stream, never a codec tag', () => {
  const stderr = [
    '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 100x74 [SAR 1:1 DAR 50:37], 40 kb/s, 10 fps',
  ].join('\n');
  assert.deepEqual(parseDimensions(stderr), { width: 100, height: 74 });
  assert.deepEqual(parseDimensions('  Stream #0:0: Video: gif, bgra, 101x75 [SAR 64:64 DAR 101:75], 10 fps'), { width: 101, height: 75 });
  assert.equal(parseDimensions('  Stream #0:0: Audio: mp3, 44100 Hz'), null);
});

// ---- Lottie

const ANIM = { v: '5.7.0', fr: 30, ip: 0, op: 3, w: 64, h: 48, layers: [], assets: [] };

// A minimal zip: one deflated entry per file, with a central directory.
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(content));
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(content), 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(content), 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test('readLottie reads timing and size from .json, and the animation (images inlined) from .lottie', () => {
  const root = tmpRoot();
  const json = path.join(root, 'a.json');
  fs.writeFileSync(json, JSON.stringify(ANIM));
  assert.deepEqual(
    (({ fps, frames, width, height }) => ({ fps, frames, width, height }))(readLottie(json)),
    { fps: 30, frames: 3, width: 64, height: 48 },
  );
  const withImage = { ...ANIM, assets: [{ id: 'img_0', u: '/images/', p: 'img_0.png', e: 0 }] };
  const dot = path.join(root, 'b.lottie');
  fs.writeFileSync(dot, zip({ 'manifest.json': '{}', 'animations/b.json': JSON.stringify(withImage), 'images/img_0.png': 'PNGDATA' }));
  const r = readLottie(dot);
  assert.equal(r.frames, 3);
  assert.equal(r.data.assets[0].p, `data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}`);
  assert.equal(r.data.assets[0].e, 1);
});

test('readLottie refuses what is not an animation, and very long ones', () => {
  const root = tmpRoot();
  const write = (name, content) => { const p = path.join(root, name); fs.writeFileSync(p, content); return p; };
  assert.throws(() => readLottie(write('x.json', 'not json')), { code: 'LOTTIE_INVALID' });
  assert.throws(() => readLottie(write('y.json', JSON.stringify({ ...ANIM, op: 0 }))), { code: 'LOTTIE_INVALID' });
  assert.throws(() => readLottie(write('z.lottie', 'PK nothing')), { code: 'LOTTIE_INVALID' });
  assert.throws(() => readLottie(write('l.json', JSON.stringify({ ...ANIM, op: 5000 }))), { code: 'LOTTIE_TOO_LONG' });
});

function fakeWindow(log) {
  return (options) => {
    log.options = options;
    const win = {
      destroyed: false,
      loadFile: async (file) => { log.loaded = file; },
      isDestroyed: () => win.destroyed,
      destroy: () => { win.destroyed = true; log.destroyed = true; },
      webContents: {
        setWindowOpenHandler: (fn) => { log.openHandler = fn; },
        on: () => {},
        executeJavaScript: async (code) => {
          (log.scripts = log.scripts || []).push(code);
          if (code.startsWith('window.lottieLoad(')) return 3;
          return `data:image/png;base64,${Buffer.from('frame').toString('base64')}`;
        },
      },
    };
    return win;
  };
}

test("renderLottie: without the vendored library it fails with LOTTIE_RENDERER_MISSING", async () => {
  const root = tmpRoot();
  const input = path.join(root, 'a.json');
  fs.writeFileSync(input, JSON.stringify(ANIM));
  const log = {};
  await assert.rejects(
    renderLottie({ input, output: path.join(root, 'o.mov'), workDir: root }, {
      createWindow: fakeWindow(log), run: async () => ({ code: 0 }), ffmpeg: 'ffmpeg.exe', libPath: path.join(root, 'missing.js'),
    }),
    { code: 'LOTTIE_RENDERER_MISSING', message: "The Lottie renderer isn't installed yet." },
  );
  assert.equal(log.options, undefined, 'no window was opened');
});

test('renderLottie: an offscreen transparent window with no preload renders each frame; ffmpeg encodes ProRes 4444', async () => {
  const root = tmpRoot();
  const input = path.join(root, 'a.json');
  fs.writeFileSync(input, JSON.stringify(ANIM));
  const lib = path.join(root, 'lottie_light.min.js');
  fs.writeFileSync(lib, '/* fake */');
  const log = {};
  const runs = [];
  const run = async (cmd, args) => { runs.push({ cmd, args }); return { code: 0, stdout: '', stderr: '' }; };
  const out = path.join(root, 'o.mov');
  const r = await renderLottie({ input, output: out, workDir: root }, { createWindow: fakeWindow(log), run, ffmpeg: 'ffmpeg.exe', libPath: lib });
  assert.deepEqual(r, { fps: 30, frames: 3, width: 64, height: 48 });
  const wp = log.options.webPreferences;
  assert.equal(wp.offscreen, true);
  assert.equal(wp.sandbox, true);
  assert.equal(wp.contextIsolation, true);
  assert.equal(wp.nodeIntegration, false);
  assert.equal('preload' in wp, false);
  assert.equal(log.options.transparent, true);
  assert.equal(log.options.show, false);
  assert.equal(path.basename(log.loaded), 'lottie-render.html');
  assert.deepEqual(log.openHandler(), { action: 'deny' });
  assert.equal(log.destroyed, true);
  // The animation goes in as a string literal the page parses.
  assert.equal(log.scripts[0], `window.lottieLoad(${JSON.stringify(JSON.stringify(ANIM))})`);
  assert.deepEqual(log.scripts.slice(1), ['window.lottieFrame(0)', 'window.lottieFrame(1)', 'window.lottieFrame(2)']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'frames')), ['f00000.png', 'f00001.png', 'f00002.png']);
  const a = runs[0].args;
  assert.equal(a[a.indexOf('-framerate') + 1], '30');
  assert.equal(a[a.indexOf('-i') + 1], path.join(root, 'frames', 'f%05d.png'));
  assert.ok(a.join(' ').includes('-c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le'));
  assert.equal(a[a.length - 1], out);
});

test('renderLottie: a frame that is not a PNG fails, and the window is still closed', async () => {
  const root = tmpRoot();
  const input = path.join(root, 'a.json');
  fs.writeFileSync(input, JSON.stringify(ANIM));
  const lib = path.join(root, 'lib.js');
  fs.writeFileSync(lib, '');
  const log = {};
  const createWindow = (o) => {
    const w = fakeWindow(log)(o);
    w.webContents.executeJavaScript = async (code) => (code.startsWith('window.lottieLoad(') ? 3 : 'javascript:alert(1)');
    return w;
  };
  await assert.rejects(
    renderLottie({ input, output: path.join(root, 'o.mov'), workDir: root }, { createWindow, run: async () => ({ code: 0 }), ffmpeg: 'f', libPath: lib }),
    { code: 'LOTTIE_RENDER_FAILED' },
  );
  assert.equal(log.destroyed, true);
});
