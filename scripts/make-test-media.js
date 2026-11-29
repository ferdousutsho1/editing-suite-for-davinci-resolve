'use strict';

// Builds the media files the Open Shelf Resolve checks use (Task 1 of the Open
// Shelf plan). Usage: node scripts/make-test-media.js <outDir> [ffmpegPath]
// Needs ffmpeg on PATH (or passed as the second argument).

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const outDir = process.argv[2];
if (!outDir) {
  console.error('Usage: node scripts/make-test-media.js <outDir> [ffmpegPath]');
  process.exit(1);
}
const ffmpeg = process.argv[3] || 'ffmpeg';
fs.mkdirSync(outDir, { recursive: true });
const out = (name) => path.join(outDir, name);
const run = (args) => execFileSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });

// 1920x1080 still.
run(['-f', 'lavfi', '-i', 'testsrc2=s=1920x1080', '-frames:v', '1', out('still.png')]);
// 3 s tones.
run(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3', '-c:a', 'pcm_s16le', out('tone-3s.wav')]);
run(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3', '-c:a', 'libmp3lame', '-b:a', '192k', out('tone-3s.mp3')]);
// ProRes 4444 with alpha: a red 400x400 square on a transparent background, 60 frames at 30 fps.
run([
  '-f', 'lavfi', '-i', 'color=c=black@0.0:s=400x400:r=30:d=2,format=rgba',
  '-vf', "geq=r='255':g='0':b='0':a='if(between(X,100,299)*between(Y,100,299),255,0)'",
  '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-frames:v', '60', out('alpha-2s.mov'),
]);
// 60-frame 30 fps H.264 clip.
run(['-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-frames:v', '60', out('clip-2s-30.mp4')]);
// Transparent GIF: a blue square moving across a transparent background, 30 frames
// at 10 fps. Every frame is transparent around the square: in a GIF, a pixel that
// turns transparent after being opaque reads as "unchanged from the last frame".
// -transdiff off so each frame is written whole.
run([
  '-f', 'lavfi', '-i', 'color=c=blue:s=200x200:r=10:d=3,format=rgba',
  '-vf', "geq=r='0':g='0':b='255':a='if(between(X\\,20+N*3\\,80+N*3)*between(Y\\,50\\,149)\\,255\\,0)',split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128",
  '-gifflags', '-transdiff', out('anim.gif'),
]);
// Minimal valid Lottie: one rectangle shape layer, 60 frames at 30 fps.
const lottie = {
  v: '5.7.4', fr: 30, ip: 0, op: 60, w: 400, h: 400, nm: 'test', ddd: 0, assets: [],
  layers: [{
    ddd: 0, ind: 1, ty: 4, nm: 'rect', sr: 1, ip: 0, op: 60, st: 0, bm: 0,
    ks: {
      o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [200, 200, 0] }, a: { a: 0, k: [0, 0, 0] },
      s: { a: 1, k: [{ t: 0, s: [50, 50, 100], o: { x: [0.5], y: [0.5] }, i: { x: [0.5], y: [0.5] } }, { t: 59, s: [100, 100, 100] }] },
    },
    shapes: [
      { ty: 'rc', nm: 'r', d: 1, s: { a: 0, k: [200, 200] }, p: { a: 0, k: [0, 0] }, r: { a: 0, k: 0 } },
      { ty: 'fl', nm: 'f', c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 }, r: 1 },
    ],
  }],
};
fs.writeFileSync(out('lottie.json'), JSON.stringify(lottie));
console.log('Test media written to ' + outDir);
