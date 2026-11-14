'use strict';

// Manual end-to-end check of the yt-dlp wrapper against real YouTube.
//   node scripts/smoke-download.js <url> <quality> <outDir>
// quality: best | 2160 | 1440 | 1080 | 720 | 480
// outDir: where yt-dlp.exe (outDir/bin) and the finished clip are written.
// Falls back to env SMOKE_OUT_DIR when <outDir> is omitted.

const fs = require('fs');
const path = require('path');
const { locateTools, installYtDlp, detectEncoder } = require('../plugin/core/tools');
const { probe, download, friendlyError } = require('../plugin/apps/clip-grabber/ytdlp');
const { pickFormats } = require('../plugin/apps/clip-grabber/formats');
const { buildFilename } = require('../plugin/core/paths');

async function main() {
  const [url, qualityArg = '720', outArg] = process.argv.slice(2);
  const outDir = outArg || process.env.SMOKE_OUT_DIR;
  if (!url || !outDir) {
    console.error('usage: node scripts/smoke-download.js <url> <quality> <outDir>');
    process.exit(2);
  }
  const quality = /^\d+$/.test(qualityArg) ? Number(qualityArg) : qualityArg;
  const binDir = path.join(outDir, 'bin');
  fs.mkdirSync(outDir, { recursive: true });

  let tools = await locateTools({ localBinDir: binDir });
  if (!tools.ytdlp) {
    console.log('yt-dlp not found, installing into', binDir);
    await installYtDlp(binDir);
    tools = await locateTools({ localBinDir: binDir });
  }
  console.log('tools', JSON.stringify(tools));
  if (!tools.ffmpeg) throw new Error('ffmpeg not found on PATH');

  const encoder = await detectEncoder(tools.ffmpeg);
  console.log('encoder', encoder);

  const info = await probe(url, tools, {});
  console.log('title', info.title, '| id', info.id);

  const picked = pickFormats(info, quality);
  console.log('picked', JSON.stringify(picked));

  const destPath = path.join(outDir, buildFilename(info.title, info.id, picked.height));
  const tmpDir = path.join(outDir, '.tmp-' + info.id);
  let last = -1;
  const out = await download(
    { url, formatSpec: picked.formatSpec, transcode: picked.transcode, destPath, tmpDir },
    tools,
    {
      encoder,
      onProgress: (p) => {
        const bucket = p.percent === null ? -1 : Math.floor(p.percent / 10);
        if (p.phase !== 'downloading' || bucket !== last) {
          last = bucket;
          console.log('progress', JSON.stringify(p));
        }
      },
    },
  );
  console.log('FINAL', out, fs.statSync(out).size, 'bytes');
}

main().catch((err) => {
  console.error('SMOKE FAILED:', err && err.message ? err.message : err);
  if (err && err.stderr) console.error('friendly:', friendlyError(err.stderr));
  process.exit(1);
});
